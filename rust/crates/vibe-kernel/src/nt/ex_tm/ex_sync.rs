//! NT Executive synchronization and support primitives (`Ex*` and `Rtl*` atom table).
//!
//! All types are `#![no_std]` + `alloc` clean with zero external dependencies.

use alloc::boxed::Box;
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt;
use core::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

use super::{
	STATUS_ACCESS_DENIED, STATUS_CANNOT_DELETE, STATUS_INSUFFICIENT_RESOURCES,
	STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER, STATUS_OBJECT_NAME_INVALID,
	STATUS_OBJECT_NAME_NOT_FOUND,
};

// ======================================================================================
// ExPushLock: lightweight shared/exclusive push lock with waiter bit and lock upgrade
// ======================================================================================

/// Lock is held (either exclusively or by one or more shared owners).
pub const EX_PUSH_LOCK_LOCK: usize = 1 << 0;
/// One or more threads are waiting on this push lock.
pub const EX_PUSH_LOCK_WAITING: usize = 1 << 1;
/// A thread is actively waking waiters from the wait list.
pub const EX_PUSH_LOCK_WAKING: usize = 1 << 2;
/// Multiple shared owners hold the lock concurrently.
pub const EX_PUSH_LOCK_MULTIPLE_SHARED: usize = 1 << 3;
/// Bit shift for the shared owner count stored in the upper bits.
pub const EX_PUSH_LOCK_SHARE_SHIFT: usize = 4;
/// Increment for one shared owner in the upper bits.
pub const EX_PUSH_LOCK_SHARE_INC: usize = 1 << EX_PUSH_LOCK_SHARE_SHIFT;

/// Result returned when releasing an `ExPushLock`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PushLockReleaseAction {
	/// Lock released cleanly with no waiters requiring wakeup.
	None,
	/// Lock became unowned while the waiter bit was set; caller must wake waiters
	/// and then call `complete_wake`.
	WakeWaiters,
}

/// Lightweight NT Executive shared/exclusive push lock (`EX_PUSH_LOCK`).
///
/// State word layout:
/// - Bit 0: `EX_PUSH_LOCK_LOCK` (held)
/// - Bit 1: `EX_PUSH_LOCK_WAITING` (waiters queued)
/// - Bit 2: `EX_PUSH_LOCK_WAKING` (wake in progress)
/// - Bit 3: `EX_PUSH_LOCK_MULTIPLE_SHARED` (share count > 1)
/// - Bits 4..: shared owner count (0 while `LOCK` is set indicates exclusive ownership)
#[derive(Debug)]
pub struct ExPushLock {
	state: AtomicUsize,
}

impl Default for ExPushLock {
	fn default() -> Self {
		Self::new()
	}
}

impl ExPushLock {
	/// Creates an unlocked `ExPushLock`.
	pub const fn new() -> Self {
		Self {
			state: AtomicUsize::new(0),
		}
	}

	/// Resets the push lock to the unlocked state (`ExInitializePushLock`).
	pub fn initialize(&mut self) {
		*self.state.get_mut() = 0;
	}

	/// Returns the raw atomic state word.
	pub fn raw_state(&self) -> usize {
		self.state.load(Ordering::Acquire)
	}

	/// Returns `true` if the lock is currently held (exclusively or shared).
	pub fn is_locked(&self) -> bool {
		(self.state.load(Ordering::Acquire) & EX_PUSH_LOCK_LOCK) != 0
	}

	/// Returns `true` if the lock is currently held exclusively.
	pub fn is_exclusive(&self) -> bool {
		let s = self.state.load(Ordering::Acquire);
		(s & EX_PUSH_LOCK_LOCK) != 0 && (s >> EX_PUSH_LOCK_SHARE_SHIFT) == 0
	}

	/// Returns the number of active shared owners (0 if unlocked or held exclusively).
	pub fn shared_count(&self) -> usize {
		let s = self.state.load(Ordering::Acquire);
		if (s & EX_PUSH_LOCK_LOCK) == 0 {
			0
		} else {
			s >> EX_PUSH_LOCK_SHARE_SHIFT
		}
	}

	/// Returns `true` if the waiter bit is currently set.
	pub fn has_waiters(&self) -> bool {
		(self.state.load(Ordering::Acquire) & EX_PUSH_LOCK_WAITING) != 0
	}

	/// Returns `true` if the waking bit is currently set.
	pub fn is_waking(&self) -> bool {
		(self.state.load(Ordering::Acquire) & EX_PUSH_LOCK_WAKING) != 0
	}

	/// Attempts to acquire the push lock exclusively without blocking.
	pub fn try_acquire_exclusive(&self) -> bool {
		let mut cur = self.state.load(Ordering::Relaxed);
		loop {
			if (cur & EX_PUSH_LOCK_LOCK) != 0 {
				return false;
			}
			// Preserve WAITING/WAKING bits if a prior wake is still finishing.
			let next = cur | EX_PUSH_LOCK_LOCK;
			match self
				.state
				.compare_exchange_weak(cur, next, Ordering::Acquire, Ordering::Relaxed)
			{
				Ok(_) => return true,
				Err(observed) => cur = observed,
			}
		}
	}

	/// Attempts to acquire the push lock in shared mode without blocking.
	///
	/// Fails if held exclusively or if a waiter is already queued (prevents writer starvation).
	pub fn try_acquire_shared(&self) -> bool {
		let mut cur = self.state.load(Ordering::Relaxed);
		loop {
			let locked = (cur & EX_PUSH_LOCK_LOCK) != 0;
			let share_count = cur >> EX_PUSH_LOCK_SHARE_SHIFT;

			// Exclusive owner holds the lock when LOCK is set and share_count is 0.
			if locked && share_count == 0 {
				return false;
			}
			// Do not jump ahead of queued waiters.
			if (cur & EX_PUSH_LOCK_WAITING) != 0 {
				return false;
			}
			let new_count = share_count.checked_add(1);
			let Some(new_count) = new_count else {
				return false;
			};
			let mut next = (cur & (EX_PUSH_LOCK_WAITING | EX_PUSH_LOCK_WAKING))
				| EX_PUSH_LOCK_LOCK
				| (new_count << EX_PUSH_LOCK_SHARE_SHIFT);
			if new_count > 1 {
				next |= EX_PUSH_LOCK_MULTIPLE_SHARED;
			}
			match self
				.state
				.compare_exchange_weak(cur, next, Ordering::Acquire, Ordering::Relaxed)
			{
				Ok(_) => return true,
				Err(observed) => cur = observed,
			}
		}
	}

	/// Marks the waiter bit (`EX_PUSH_LOCK_WAITING`) when a contending thread parks.
	///
	/// Returns `true` if the lock was held and the waiter bit is now set; returns `false`
	/// if the lock became free before the bit could be set (caller should retry acquire).
	pub fn mark_waiter(&self) -> bool {
		let mut cur = self.state.load(Ordering::Relaxed);
		loop {
			if (cur & EX_PUSH_LOCK_LOCK) == 0 {
				return false;
			}
			if (cur & EX_PUSH_LOCK_WAITING) != 0 {
				return true;
			}
			let next = cur | EX_PUSH_LOCK_WAITING;
			match self
				.state
				.compare_exchange_weak(cur, next, Ordering::AcqRel, Ordering::Relaxed)
			{
				Ok(_) => return true,
				Err(observed) => cur = observed,
			}
		}
	}

	/// Attempts to atomically upgrade a single shared hold into an exclusive hold.
	///
	/// Succeeds only when the caller is the sole shared owner (`shared_count() == 1`).
	/// On failure, the caller retains its shared hold.
	pub fn try_upgrade_shared_to_exclusive(&self) -> bool {
		let mut cur = self.state.load(Ordering::Relaxed);
		loop {
			let locked = (cur & EX_PUSH_LOCK_LOCK) != 0;
			let share_count = cur >> EX_PUSH_LOCK_SHARE_SHIFT;
			if !locked || share_count != 1 {
				return false;
			}
			let next = (cur & (EX_PUSH_LOCK_WAITING | EX_PUSH_LOCK_WAKING)) | EX_PUSH_LOCK_LOCK;
			match self
				.state
				.compare_exchange_weak(cur, next, Ordering::AcqRel, Ordering::Relaxed)
			{
				Ok(_) => return true,
				Err(observed) => cur = observed,
			}
		}
	}

	/// Atomically downgrades an exclusive hold into a single shared hold.
	///
	/// Returns `false` if the lock is not currently held exclusively.
	pub fn downgrade_exclusive_to_shared(&self) -> bool {
		let mut cur = self.state.load(Ordering::Relaxed);
		loop {
			let locked = (cur & EX_PUSH_LOCK_LOCK) != 0;
			let share_count = cur >> EX_PUSH_LOCK_SHARE_SHIFT;
			if !locked || share_count != 0 {
				return false;
			}
			let next = (cur & (EX_PUSH_LOCK_WAITING | EX_PUSH_LOCK_WAKING))
				| EX_PUSH_LOCK_LOCK
				| EX_PUSH_LOCK_SHARE_INC;
			match self
				.state
				.compare_exchange_weak(cur, next, Ordering::Release, Ordering::Relaxed)
			{
				Ok(_) => return true,
				Err(observed) => cur = observed,
			}
		}
	}

	/// Releases an exclusive hold (`ExReleasePushLockExclusive`).
	///
	/// Returns `Err(STATUS_INVALID_PARAMETER)` if the lock is not held exclusively.
	pub fn release_exclusive(&self) -> Result<PushLockReleaseAction, u32> {
		let mut cur = self.state.load(Ordering::Relaxed);
		loop {
			let locked = (cur & EX_PUSH_LOCK_LOCK) != 0;
			let share_count = cur >> EX_PUSH_LOCK_SHARE_SHIFT;
			if !locked || share_count != 0 {
				return Err(STATUS_INVALID_PARAMETER);
			}
			let has_waiters = (cur & EX_PUSH_LOCK_WAITING) != 0;
			let already_waking = (cur & EX_PUSH_LOCK_WAKING) != 0;
			let (next, action) = if has_waiters && !already_waking {
				((cur & !EX_PUSH_LOCK_LOCK) | EX_PUSH_LOCK_WAKING, PushLockReleaseAction::WakeWaiters)
			} else {
				(cur & !EX_PUSH_LOCK_LOCK, PushLockReleaseAction::None)
			};
			match self
				.state
				.compare_exchange_weak(cur, next, Ordering::Release, Ordering::Relaxed)
			{
				Ok(_) => return Ok(action),
				Err(observed) => cur = observed,
			}
		}
	}

	/// Releases one shared hold (`ExReleasePushLockShared`).
	///
	/// Returns `Err(STATUS_INVALID_PARAMETER)` if the lock has no shared owners.
	pub fn release_shared(&self) -> Result<PushLockReleaseAction, u32> {
		let mut cur = self.state.load(Ordering::Relaxed);
		loop {
			let locked = (cur & EX_PUSH_LOCK_LOCK) != 0;
			let share_count = cur >> EX_PUSH_LOCK_SHARE_SHIFT;
			if !locked || share_count == 0 {
				return Err(STATUS_INVALID_PARAMETER);
			}
			let new_count = share_count - 1;
			let (next, action) = if new_count == 0 {
				let has_waiters = (cur & EX_PUSH_LOCK_WAITING) != 0;
				let already_waking = (cur & EX_PUSH_LOCK_WAKING) != 0;
				let flags = cur & (EX_PUSH_LOCK_WAITING | EX_PUSH_LOCK_WAKING);
				if has_waiters && !already_waking {
					(flags | EX_PUSH_LOCK_WAKING, PushLockReleaseAction::WakeWaiters)
				} else {
					(flags, PushLockReleaseAction::None)
				}
			} else {
				let mut flags =
					(cur & (EX_PUSH_LOCK_WAITING | EX_PUSH_LOCK_WAKING)) | EX_PUSH_LOCK_LOCK;
				if new_count > 1 {
					flags |= EX_PUSH_LOCK_MULTIPLE_SHARED;
				}
				(flags | (new_count << EX_PUSH_LOCK_SHARE_SHIFT), PushLockReleaseAction::None)
			};
			match self
				.state
				.compare_exchange_weak(cur, next, Ordering::Release, Ordering::Relaxed)
			{
				Ok(_) => return Ok(action),
				Err(observed) => cur = observed,
			}
		}
	}

	/// Clears the waking bit (and optionally the waiter bit when the wait list is drained).
	pub fn complete_wake(&self, remaining_waiters: bool) {
		let mut cur = self.state.load(Ordering::Relaxed);
		loop {
			let mut next = cur & !EX_PUSH_LOCK_WAKING;
			if !remaining_waiters {
				next &= !EX_PUSH_LOCK_WAITING;
			}
			match self
				.state
				.compare_exchange_weak(cur, next, Ordering::Release, Ordering::Relaxed)
			{
				Ok(_) => return,
				Err(observed) => cur = observed,
			}
		}
	}
}

/// Initializes an `ExPushLock` (`ExInitializePushLock`).
pub fn ex_initialize_push_lock(lock: &mut ExPushLock) {
	lock.initialize();
}

// ======================================================================================
// ExRundownRef: NT Executive rundown protection
// ======================================================================================

/// Bit 0 marks that rundown has been initiated and new acquisitions must fail.
pub const EX_RUNDOWN_ACTIVE: usize = 1 << 0;
/// Bit 1 is the unit increment for active rundown references.
pub const EX_RUNDOWN_COUNT_SHIFT: usize = 1;
/// Increment added to the state word per acquired reference.
pub const EX_RUNDOWN_COUNT_INC: usize = 1 << EX_RUNDOWN_COUNT_SHIFT;

/// Outcome of `ex_wait_for_rundown_protection_release`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RundownWaitStatus {
	/// All outstanding references are released and rundown is complete.
	Completed,
	/// Rundown is active (new acquisitions are blocked), waiting for `remaining` holders to release.
	Pending { remaining: usize },
}

/// NT Executive rundown protection reference (`EX_RUNDOWN_REF`).
#[derive(Debug)]
pub struct ExRundownRef {
	count: AtomicUsize,
}

impl Default for ExRundownRef {
	fn default() -> Self {
		Self::new()
	}
}

impl ExRundownRef {
	/// Creates a new rundown protection reference with zero active references.
	pub const fn new() -> Self {
		Self {
			count: AtomicUsize::new(0),
		}
	}

	/// Returns the number of currently active references.
	pub fn active_count(&self) -> usize {
		self.count.load(Ordering::Acquire) >> EX_RUNDOWN_COUNT_SHIFT
	}

	/// Returns `true` if rundown has been initiated.
	pub fn is_rundown_active(&self) -> bool {
		(self.count.load(Ordering::Acquire) & EX_RUNDOWN_ACTIVE) != 0
	}

	/// Returns `true` if rundown is active and all references have drained to zero.
	pub fn is_completed(&self) -> bool {
		self.count.load(Ordering::Acquire) == EX_RUNDOWN_ACTIVE
	}
}

/// Initializes a rundown protection structure (`ExInitializeRundownProtection`).
pub fn ex_initialize_rundown_protection(run_ref: &mut ExRundownRef) {
	*run_ref.count.get_mut() = 0;
}

/// Re-initializes a completed rundown protection structure for reuse
/// (`ExReInitializeRundownProtection`).
pub fn ex_reinitialize_rundown_protection(run_ref: &ExRundownRef) {
	run_ref.count.store(0, Ordering::Release);
}

/// Acquires one rundown protection reference (`ExAcquireRundownProtection`).
///
/// Returns `false` if rundown has already started.
pub fn ex_acquire_rundown_protection(run_ref: &ExRundownRef) -> bool {
	ex_acquire_rundown_protection_ex(run_ref, 1)
}

/// Acquires `count` rundown protection references atomically (`ExAcquireRundownProtectionEx`).
pub fn ex_acquire_rundown_protection_ex(run_ref: &ExRundownRef, count: usize) -> bool {
	if count == 0 {
		return !run_ref.is_rundown_active();
	}
	let Some(delta) = count.checked_shl(EX_RUNDOWN_COUNT_SHIFT as u32) else {
		return false;
	};
	let mut cur = run_ref.count.load(Ordering::Relaxed);
	loop {
		if (cur & EX_RUNDOWN_ACTIVE) != 0 {
			return false;
		}
		let Some(next) = cur.checked_add(delta) else {
			return false;
		};
		match run_ref
			.count
			.compare_exchange_weak(cur, next, Ordering::Acquire, Ordering::Relaxed)
		{
			Ok(_) => return true,
			Err(observed) => cur = observed,
		}
	}
}

/// Releases one rundown protection reference (`ExReleaseRundownProtection`).
///
/// Returns `true` if rundown was active and this release dropped the count to zero.
pub fn ex_release_rundown_protection(run_ref: &ExRundownRef) -> bool {
	ex_release_rundown_protection_ex(run_ref, 1)
}

/// Releases `count` rundown protection references atomically (`ExReleaseRundownProtectionEx`).
///
/// Returns `true` if rundown was active and this release dropped the count to zero.
pub fn ex_release_rundown_protection_ex(run_ref: &ExRundownRef, count: usize) -> bool {
	if count == 0 {
		return run_ref.is_completed();
	}
	let delta = count << EX_RUNDOWN_COUNT_SHIFT;
	let mut cur = run_ref.count.load(Ordering::Relaxed);
	loop {
		let active_refs = cur >> EX_RUNDOWN_COUNT_SHIFT;
		debug_assert!(active_refs >= count, "ExRundownRef underflow");
		if active_refs < count {
			return false;
		}
		let next = cur - delta;
		match run_ref
			.count
			.compare_exchange_weak(cur, next, Ordering::Release, Ordering::Relaxed)
		{
			Ok(_) => return next == EX_RUNDOWN_ACTIVE,
			Err(observed) => cur = observed,
		}
	}
}

/// Initiates rundown and checks whether all references have been released
/// (`ExWaitForRundownProtectionRelease`).
///
/// Sets `EX_RUNDOWN_ACTIVE` so no new acquisitions succeed. Returns
/// `RundownWaitStatus::Completed` once active count reaches 0, or
/// `RundownWaitStatus::Pending { remaining }` if references are still held.
pub fn ex_wait_for_rundown_protection_release(run_ref: &ExRundownRef) -> RundownWaitStatus {
	let prev = run_ref.count.fetch_or(EX_RUNDOWN_ACTIVE, Ordering::AcqRel);
	let remaining = prev >> EX_RUNDOWN_COUNT_SHIFT;
	if remaining == 0 {
		RundownWaitStatus::Completed
	} else {
		RundownWaitStatus::Pending { remaining }
	}
}

// ======================================================================================
// ExCallback: NT Executive callback objects
// ======================================================================================

/// Standard NT callback object notified when system time changes.
pub const CALLBACK_SET_SYSTEM_TIME: &str = "\\Callback\\SetSystemTime";
/// Standard NT callback object notified on system power state transitions.
pub const CALLBACK_POWER_STATE: &str = "\\Callback\\PowerState";
/// Standard NT callback object notified when a new processor is added.
pub const CALLBACK_PROCESSOR_ADD: &str = "\\Callback\\ProcessorAdd";

/// Handle identifying an `ExCallback` object.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CallbackObjectHandle(pub u64);

/// Handle identifying an individual callback registration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CallbackRegistrationHandle(pub u64);

/// Signature matching NT `CALLBACK_FUNCTION(CallbackContext, Argument1, Argument2)`.
pub type ExCallbackFn = Box<dyn Fn(usize, usize, usize)>;

struct CallbackRegistration {
	handle: CallbackRegistrationHandle,
	context: usize,
	func: ExCallbackFn,
}

struct ExCallbackObject {
	name: String,
	allow_multiple_callbacks: bool,
	registrations: Vec<CallbackRegistration>,
}

/// Registry and dispatcher for NT Executive callback objects (`ExCreateCallback`,
/// `ExRegisterCallback`, `ExUnregisterCallback`, `ExNotifyCallback`).
pub struct ExCallback {
	next_object_id: u64,
	next_reg_id: u64,
	objects: BTreeMap<CallbackObjectHandle, ExCallbackObject>,
	name_index: BTreeMap<String, CallbackObjectHandle>,
	reg_index: BTreeMap<CallbackRegistrationHandle, CallbackObjectHandle>,
}

impl Default for ExCallback {
	fn default() -> Self {
		Self::new()
	}
}

impl ExCallback {
	/// Creates a callback registry pre-populated with the standard NT system callbacks:
	/// `\Callback\SetSystemTime`, `\Callback\PowerState`, and `\Callback\ProcessorAdd`.
	pub fn new() -> Self {
		let mut mgr = Self {
			next_object_id: 1,
			next_reg_id: 1,
			objects: BTreeMap::new(),
			name_index: BTreeMap::new(),
			reg_index: BTreeMap::new(),
		};
		let _ = mgr.ex_create_callback(CALLBACK_SET_SYSTEM_TIME, true, true);
		let _ = mgr.ex_create_callback(CALLBACK_POWER_STATE, true, true);
		let _ = mgr.ex_create_callback(CALLBACK_PROCESSOR_ADD, true, true);
		mgr
	}

	/// Opens or creates a named callback object (`ExCreateCallback`).
	pub fn ex_create_callback(
		&mut self,
		name: &str,
		create: bool,
		allow_multiple_callbacks: bool,
	) -> Result<CallbackObjectHandle, u32> {
		if name.is_empty() {
			return Err(STATUS_OBJECT_NAME_INVALID);
		}
		let key = ascii_lowercase(name);
		if let Some(&existing) = self.name_index.get(&key) {
			return Ok(existing);
		}
		if !create {
			return Err(STATUS_OBJECT_NAME_NOT_FOUND);
		}
		let handle = CallbackObjectHandle(self.next_object_id);
		self.next_object_id += 1;
		self.objects.insert(
			handle,
			ExCallbackObject {
				name: name.to_string(),
				allow_multiple_callbacks,
				registrations: Vec::new(),
			},
		);
		self.name_index.insert(key, handle);
		Ok(handle)
	}

	/// Registers a callback routine on a callback object (`ExRegisterCallback`).
	pub fn ex_register_callback(
		&mut self,
		object: CallbackObjectHandle,
		func: ExCallbackFn,
		context: usize,
	) -> Result<CallbackRegistrationHandle, u32> {
		let obj = self.objects.get_mut(&object).ok_or(STATUS_INVALID_HANDLE)?;
		if !obj.allow_multiple_callbacks && !obj.registrations.is_empty() {
			return Err(STATUS_ACCESS_DENIED);
		}
		let reg_handle = CallbackRegistrationHandle(self.next_reg_id);
		self.next_reg_id += 1;
		obj.registrations.push(CallbackRegistration {
			handle: reg_handle,
			context,
			func,
		});
		self.reg_index.insert(reg_handle, object);
		Ok(reg_handle)
	}

	/// Unregisters a previously registered callback routine (`ExUnregisterCallback`).
	pub fn ex_unregister_callback(
		&mut self,
		registration: CallbackRegistrationHandle,
	) -> Result<(), u32> {
		let obj_handle = self
			.reg_index
			.remove(&registration)
			.ok_or(STATUS_INVALID_HANDLE)?;
		if let Some(obj) = self.objects.get_mut(&obj_handle) {
			obj.registrations.retain(|r| r.handle != registration);
		}
		Ok(())
	}

	/// Invokes all registered callbacks on `object` in registration order (`ExNotifyCallback`).
	///
	/// Returns the number of callbacks invoked.
	pub fn ex_notify_callback(
		&self,
		object: CallbackObjectHandle,
		arg1: usize,
		arg2: usize,
	) -> Result<usize, u32> {
		let obj = self.objects.get(&object).ok_or(STATUS_INVALID_HANDLE)?;
		for reg in &obj.registrations {
			(reg.func)(reg.context, arg1, arg2);
		}
		Ok(obj.registrations.len())
	}

	/// Returns the canonical name of a callback object.
	pub fn object_name(&self, object: CallbackObjectHandle) -> Option<&str> {
		self.objects.get(&object).map(|o| o.name.as_str())
	}

	/// Returns the number of active registrations on a callback object.
	pub fn registration_count(&self, object: CallbackObjectHandle) -> Option<usize> {
		self.objects.get(&object).map(|o| o.registrations.len())
	}
}

// ======================================================================================
// AtomTable: RTL integer (0x0001..0xBFFF) and refcounted string (0xC000..0xFFFF) atoms
// ======================================================================================

/// 16-bit NT RTL atom value.
pub type RtlAtom = u16;

/// First valid integer atom value.
pub const RTL_ATOM_MIN_INTEGER: RtlAtom = 0x0001;
/// Last valid integer atom value (`MAXINTATOM - 1`).
pub const RTL_ATOM_MAX_INTEGER: RtlAtom = 0xBFFF;
/// First valid string atom value (`MAXINTATOM`).
pub const RTL_ATOM_MIN_STRING: RtlAtom = 0xC000;
/// Last valid string atom value.
pub const RTL_ATOM_MAX_STRING: RtlAtom = 0xFFFF;
/// Maximum number of string atoms in a single table (`0x4000 = 16384`).
pub const RTL_ATOM_MAX_STRING_COUNT: usize = 0x4000;
/// Maximum length of an atom string name in characters.
pub const RTL_ATOM_MAX_NAME_LEN: usize = 255;

/// Information returned by `rtl_query_atom_in_atom_table`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AtomInfo {
	pub atom: RtlAtom,
	pub name: String,
	pub reference_count: u32,
	pub pinned: bool,
}

#[derive(Debug, Clone)]
struct StringAtomEntry {
	name: String,
	lower_name: String,
	reference_count: u32,
	pinned: bool,
}

/// NT Executive `RTL_ATOM_TABLE` supporting integer atoms (`0x0001..=0xBFFF`) and
/// case-insensitive, reference-counted string atoms (`0xC000..=0xFFFF`).
#[derive(Debug, Clone)]
pub struct AtomTable {
	number_of_buckets: usize,
	/// Maps string atom index `0..0x4000` (atom = `0xC000 + index`) to its entry.
	slots: BTreeMap<u16, StringAtomEntry>,
	/// Case-insensitive lookup index from lowercase name to string atom value.
	name_to_atom: BTreeMap<String, RtlAtom>,
	/// Cursor for slot allocation across `0..0x4000`.
	next_slot: u16,
}

/// Creates a new `AtomTable` (`RtlCreateAtomTable`).
///
/// If `number_of_buckets` is 0, defaults to 37 (the Windows NT default).
pub fn rtl_create_atom_table(number_of_buckets: usize) -> AtomTable {
	AtomTable::new(number_of_buckets)
}

impl Default for AtomTable {
	fn default() -> Self {
		Self::new(37)
	}
}

impl AtomTable {
	/// Creates a new atom table with the specified bucket count (0 defaults to 37).
	pub fn new(number_of_buckets: usize) -> Self {
		let buckets = if number_of_buckets == 0 {
			37
		} else {
			number_of_buckets
		};
		Self {
			number_of_buckets: buckets,
			slots: BTreeMap::new(),
			name_to_atom: BTreeMap::new(),
			next_slot: 0,
		}
	}

	/// Returns the configured bucket count.
	pub fn number_of_buckets(&self) -> usize {
		self.number_of_buckets
	}

	/// Returns the number of live string atoms currently in the table.
	pub fn string_atom_count(&self) -> usize {
		self.slots.len()
	}

	/// Adds an atom to the table (`RtlAddAtomToAtomTable`).
	///
	/// Names of the form `"#1"` through `"#49151"` resolve directly to integer atoms
	/// (`0x0001..=0xBFFF`) without occupying a string table slot. All other non-empty
	/// names (up to 255 characters) allocate or increment a reference-counted string
	/// atom in `0xC000..=0xFFFF`.
	pub fn rtl_add_atom_to_atom_table(&mut self, name: &str) -> Result<RtlAtom, u32> {
		if name.is_empty() || name.len() > RTL_ATOM_MAX_NAME_LEN {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if let Some(int_atom) = parse_integer_atom(name)? {
			return Ok(int_atom);
		}
		let lower = ascii_lowercase(name);
		if let Some(&existing_atom) = self.name_to_atom.get(&lower) {
			let idx = existing_atom - RTL_ATOM_MIN_STRING;
			if let Some(entry) = self.slots.get_mut(&idx) {
				entry.reference_count = entry
					.reference_count
					.checked_add(1)
					.ok_or(STATUS_INSUFFICIENT_RESOURCES)?;
				return Ok(existing_atom);
			}
		}
		if self.slots.len() >= RTL_ATOM_MAX_STRING_COUNT {
			return Err(STATUS_INSUFFICIENT_RESOURCES);
		}
		let slot = self.allocate_slot().ok_or(STATUS_INSUFFICIENT_RESOURCES)?;
		let atom = RTL_ATOM_MIN_STRING + slot;
		self.slots.insert(
			slot,
			StringAtomEntry {
				name: name.to_string(),
				lower_name: lower.clone(),
				reference_count: 1,
				pinned: false,
			},
		);
		self.name_to_atom.insert(lower, atom);
		Ok(atom)
	}

	/// Looks up an atom by name without modifying its reference count
	/// (`RtlLookupAtomInAtomTable`).
	pub fn rtl_lookup_atom_in_atom_table(&self, name: &str) -> Result<RtlAtom, u32> {
		if name.is_empty() || name.len() > RTL_ATOM_MAX_NAME_LEN {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if let Some(int_atom) = parse_integer_atom(name)? {
			return Ok(int_atom);
		}
		let lower = ascii_lowercase(name);
		self.name_to_atom
			.get(&lower)
			.copied()
			.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)
	}

	/// Decrements a string atom's reference count and deletes it when the count hits zero
	/// (`RtlDeleteAtomFromAtomTable`). Integer atoms (`0x0001..=0xBFFF`) are a no-op.
	pub fn rtl_delete_atom_from_atom_table(&mut self, atom: RtlAtom) -> Result<(), u32> {
		if atom == 0 {
			return Err(STATUS_INVALID_HANDLE);
		}
		if atom <= RTL_ATOM_MAX_INTEGER {
			return Ok(());
		}
		let idx = atom - RTL_ATOM_MIN_STRING;
		let entry = self.slots.get_mut(&idx).ok_or(STATUS_INVALID_HANDLE)?;
		if entry.pinned {
			return Err(STATUS_CANNOT_DELETE);
		}
		if entry.reference_count > 1 {
			entry.reference_count -= 1;
			return Ok(());
		}
		let removed = self.slots.remove(&idx).ok_or(STATUS_INVALID_HANDLE)?;
		self.name_to_atom.remove(&removed.lower_name);
		Ok(())
	}

	/// Pins a string atom so `rtl_delete_atom_from_atom_table` cannot remove it
	/// (`RtlPinAtomInAtomTable`).
	pub fn rtl_pin_atom_in_atom_table(&mut self, atom: RtlAtom) -> Result<(), u32> {
		if atom == 0 {
			return Err(STATUS_INVALID_HANDLE);
		}
		if atom <= RTL_ATOM_MAX_INTEGER {
			return Ok(());
		}
		let idx = atom - RTL_ATOM_MIN_STRING;
		let entry = self.slots.get_mut(&idx).ok_or(STATUS_INVALID_HANDLE)?;
		entry.pinned = true;
		Ok(())
	}

	/// Queries an atom's name, reference count, and pin state (`RtlQueryAtomInAtomTable`).
	pub fn rtl_query_atom_in_atom_table(&self, atom: RtlAtom) -> Result<AtomInfo, u32> {
		if atom == 0 {
			return Err(STATUS_INVALID_HANDLE);
		}
		if atom <= RTL_ATOM_MAX_INTEGER {
			return Ok(AtomInfo {
				atom,
				name: format!("#{atom}"),
				reference_count: 1,
				pinned: false,
			});
		}
		let idx = atom - RTL_ATOM_MIN_STRING;
		let entry = self.slots.get(&idx).ok_or(STATUS_INVALID_HANDLE)?;
		Ok(AtomInfo {
			atom,
			name: entry.name.clone(),
			reference_count: entry.reference_count,
			pinned: entry.pinned,
		})
	}

	fn allocate_slot(&mut self) -> Option<u16> {
		let max_slots = RTL_ATOM_MAX_STRING_COUNT as u16;
		for offset in 0..max_slots {
			let candidate = ((self.next_slot as u32 + offset as u32) % max_slots as u32) as u16;
			if !self.slots.contains_key(&candidate) {
				self.next_slot = ((candidate as u32 + 1) % max_slots as u32) as u16;
				return Some(candidate);
			}
		}
		None
	}
}

/// Parses `#<digits>` integer atom syntax.
///
/// Returns:
/// - `Ok(Some(atom))` when the string is a valid integer atom (`#1`..`#49151`).
/// - `Err(STATUS_INVALID_PARAMETER)` for `#0`.
/// - `Ok(None)` for regular string names (including `#` followed by non-digits or `>= 0xC000`).
fn parse_integer_atom(name: &str) -> Result<Option<RtlAtom>, u32> {
	let Some(rest) = name.strip_prefix('#') else {
		return Ok(None);
	};
	if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
		return Ok(None);
	}
	let Ok(value) = rest.parse::<u32>() else {
		return Ok(None);
	};
	if value == 0 {
		return Err(STATUS_INVALID_PARAMETER);
	}
	if value <= RTL_ATOM_MAX_INTEGER as u32 {
		Ok(Some(value as RtlAtom))
	} else {
		Ok(None)
	}
}

// ======================================================================================
// LuidAllocator (ExAllocateLocallyUniqueId) & UuidGenerator (ExUuidCreate)
// ======================================================================================

/// First dynamically allocated LUID in Windows NT (`0x3E8` = 1000; below this are
/// reserved well-known system LUIDs such as `SYSTEM_LUID = 0x3E7`).
pub const NT_DYNAMIC_LUID_START: u64 = 0x3E8;

/// 64-bit Locally Unique Identifier (`LUID`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(C)]
pub struct Luid {
	pub low_part: u32,
	pub high_part: i32,
}

impl Luid {
	/// Constructs a `Luid` from its 64-bit unsigned representation.
	pub const fn from_u64(raw: u64) -> Self {
		Self {
			low_part: (raw & 0xFFFF_FFFF) as u32,
			high_part: (raw >> 32) as i32,
		}
	}

	/// Converts this `Luid` into its 64-bit unsigned representation.
	pub const fn as_u64(self) -> u64 {
		((self.high_part as u32 as u64) << 32) | (self.low_part as u64)
	}
}

/// Atomic monotonic LUID allocator (`ExAllocateLocallyUniqueId`).
#[derive(Debug)]
pub struct LuidAllocator {
	next: AtomicU64,
}

impl Default for LuidAllocator {
	fn default() -> Self {
		Self::new()
	}
}

impl LuidAllocator {
	/// Creates a LUID allocator starting at `NT_DYNAMIC_LUID_START` (`0x3E8`).
	pub const fn new() -> Self {
		Self::with_start(NT_DYNAMIC_LUID_START)
	}

	/// Creates a LUID allocator starting at a caller-specified 64-bit value.
	pub const fn with_start(start: u64) -> Self {
		Self {
			next: AtomicU64::new(start),
		}
	}

	/// Allocates the next unique `Luid` (`ExAllocateLocallyUniqueId`).
	pub fn ex_allocate_locally_unique_id(&self) -> Luid {
		let value = self.next.fetch_add(1, Ordering::Relaxed);
		Luid::from_u64(value)
	}
}

/// 128-bit Universally Unique Identifier (`UUID` / `GUID`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(C)]
pub struct Uuid {
	pub data1: u32,
	pub data2: u16,
	pub data3: u16,
	pub data4: [u8; 8],
}

impl Uuid {
	/// Nil UUID (`00000000-0000-0000-0000-000000000000`).
	pub const NIL: Self = Self {
		data1: 0,
		data2: 0,
		data3: 0,
		data4: [0; 8],
	};

	/// Builds a `Uuid` from 16 raw bytes in standard big-endian RFC 4122 order.
	pub const fn from_bytes(bytes: [u8; 16]) -> Self {
		Self {
			data1: u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
			data2: u16::from_be_bytes([bytes[4], bytes[5]]),
			data3: u16::from_be_bytes([bytes[6], bytes[7]]),
			data4: [
				bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14],
				bytes[15],
			],
		}
	}

	/// Serializes this `Uuid` to 16 bytes in standard big-endian RFC 4122 order.
	pub const fn to_bytes(self) -> [u8; 16] {
		let d1 = self.data1.to_be_bytes();
		let d2 = self.data2.to_be_bytes();
		let d3 = self.data3.to_be_bytes();
		[
			d1[0], d1[1], d1[2], d1[3], d2[0], d2[1], d3[0], d3[1], self.data4[0], self.data4[1],
			self.data4[2], self.data4[3], self.data4[4], self.data4[5], self.data4[6],
			self.data4[7],
		]
	}

	/// Returns the RFC 4122 version nibble (4 for random UUIDs).
	pub const fn version(self) -> u8 {
		((self.data3 >> 12) & 0x0F) as u8
	}

	/// Returns the top 2 variant bits (0b10 for RFC 4122 variant).
	pub const fn variant_bits(self) -> u8 {
		(self.data4[0] >> 6) & 0x03
	}
}

impl fmt::Display for Uuid {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		write!(
			f,
			"{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
			self.data1,
			self.data2,
			self.data3,
			self.data4[0],
			self.data4[1],
			self.data4[2],
			self.data4[3],
			self.data4[4],
			self.data4[5],
			self.data4[6],
			self.data4[7],
		)
	}
}

/// Deterministic `#![no_std]` RFC 4122 Version 4 UUID generator (`ExUuidCreate`).
#[derive(Debug)]
pub struct UuidGenerator {
	seed: u64,
	counter: AtomicU64,
}

impl Default for UuidGenerator {
	fn default() -> Self {
		Self::new()
	}
}

impl UuidGenerator {
	/// Creates a `UuidGenerator` with the default kernel boot seed.
	pub const fn new() -> Self {
		Self::with_seed(0x9E37_79B9_7F4A_7C15)
	}

	/// Creates a `UuidGenerator` with a specific entropy seed.
	pub const fn with_seed(seed: u64) -> Self {
		Self {
			seed,
			counter: AtomicU64::new(1),
		}
	}

	/// Generates a fresh RFC 4122 Version 4 UUID (`ExUuidCreate`).
	pub fn ex_uuid_create(&self) -> Uuid {
		let seq = self.counter.fetch_add(1, Ordering::Relaxed);
		let hi = splitmix64(self.seed ^ seq.wrapping_mul(0xBF58_476D_1CE4_E5B9));
		let lo = splitmix64(self.seed.rotate_left(17) ^ seq.wrapping_mul(0x94D0_49BB_1331_11EB));

		let mut bytes = [0u8; 16];
		bytes[..8].copy_from_slice(&hi.to_be_bytes());
		bytes[8..].copy_from_slice(&lo.to_be_bytes());

		// Set RFC 4122 Version 4 and Variant 1 (10xxxxxx).
		bytes[6] = (bytes[6] & 0x0F) | 0x40;
		bytes[8] = (bytes[8] & 0x3F) | 0x80;

		Uuid::from_bytes(bytes)
	}
}

const fn splitmix64(mut x: u64) -> u64 {
	x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
	x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
	x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
	x ^ (x >> 31)
}

fn ascii_lowercase(s: &str) -> String {
	s.bytes().map(|b| (b.to_ascii_lowercase()) as char).collect()
}

// ======================================================================================
// Unit tests
// ======================================================================================

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::rc::Rc;
	use alloc::vec;
	use core::cell::RefCell;

	#[test]
	fn push_lock_exclusive_and_shared_transitions() {
		let mut lock = ExPushLock::new();
		ex_initialize_push_lock(&mut lock);
		assert!(!lock.is_locked());
		assert_eq!(lock.shared_count(), 0);

		// Exclusive acquire blocks both exclusive and shared.
		assert!(lock.try_acquire_exclusive());
		assert!(lock.is_exclusive());
		assert!(!lock.try_acquire_exclusive());
		assert!(!lock.try_acquire_shared());

		// Release exclusive returns to unlocked.
		assert_eq!(lock.release_exclusive(), Ok(PushLockReleaseAction::None));
		assert!(!lock.is_locked());

		// Multiple shared acquires set MULTIPLE_SHARED bit.
		assert!(lock.try_acquire_shared());
		assert_eq!(lock.shared_count(), 1);
		assert_eq!(lock.raw_state() & EX_PUSH_LOCK_MULTIPLE_SHARED, 0);

		assert!(lock.try_acquire_shared());
		assert_eq!(lock.shared_count(), 2);
		assert_ne!(lock.raw_state() & EX_PUSH_LOCK_MULTIPLE_SHARED, 0);
		assert!(!lock.try_acquire_exclusive());

		assert_eq!(lock.release_shared(), Ok(PushLockReleaseAction::None));
		assert_eq!(lock.shared_count(), 1);
		assert_eq!(lock.raw_state() & EX_PUSH_LOCK_MULTIPLE_SHARED, 0);

		assert_eq!(lock.release_shared(), Ok(PushLockReleaseAction::None));
		assert!(!lock.is_locked());
	}

	#[test]
	fn push_lock_waiter_bit_and_upgrade_downgrade() {
		let lock = ExPushLock::new();

		// Cannot mark waiter on unlocked lock.
		assert!(!lock.mark_waiter());

		// Acquire two shared holds: upgrade must fail until sole owner.
		assert!(lock.try_acquire_shared());
		assert!(lock.try_acquire_shared());
		assert!(!lock.try_upgrade_shared_to_exclusive());

		assert_eq!(lock.release_shared(), Ok(PushLockReleaseAction::None));
		assert!(lock.try_upgrade_shared_to_exclusive());
		assert!(lock.is_exclusive());
		assert_eq!(lock.shared_count(), 0);

		// Mark waiter while held exclusively; release must signal WakeWaiters.
		assert!(lock.mark_waiter());
		assert!(lock.has_waiters());
		assert_eq!(
			lock.release_exclusive(),
			Ok(PushLockReleaseAction::WakeWaiters)
		);
		assert!(lock.is_waking());
		lock.complete_wake(false);
		assert!(!lock.is_waking());
		assert!(!lock.has_waiters());

		// Downgrade exclusive -> shared.
		assert!(lock.try_acquire_exclusive());
		assert!(lock.downgrade_exclusive_to_shared());
		assert!(!lock.is_exclusive());
		assert_eq!(lock.shared_count(), 1);
		assert_eq!(lock.release_shared(), Ok(PushLockReleaseAction::None));
	}

	#[test]
	fn push_lock_waiter_blocks_new_shared_acquires() {
		let lock = ExPushLock::new();
		assert!(lock.try_acquire_shared());
		assert!(lock.mark_waiter());
		// New shared reader must not starve waiting writer.
		assert!(!lock.try_acquire_shared());
		assert_eq!(
			lock.release_shared(),
			Ok(PushLockReleaseAction::WakeWaiters)
		);
		lock.complete_wake(false);
		assert!(lock.try_acquire_exclusive());
		assert_eq!(lock.release_exclusive(), Ok(PushLockReleaseAction::None));
	}

	#[test]
	fn rundown_protection_lifecycle() {
		let mut run_ref = ExRundownRef::new();
		ex_initialize_rundown_protection(&mut run_ref);

		assert!(ex_acquire_rundown_protection(&run_ref));
		assert!(ex_acquire_rundown_protection(&run_ref));
		assert_eq!(run_ref.active_count(), 2);

		// Start rundown while 2 holders remain.
		assert_eq!(
			ex_wait_for_rundown_protection_release(&run_ref),
			RundownWaitStatus::Pending { remaining: 2 }
		);
		assert!(run_ref.is_rundown_active());
		assert!(!run_ref.is_completed());

		// New acquires must fail once rundown is active.
		assert!(!ex_acquire_rundown_protection(&run_ref));

		// First release leaves 1 remaining.
		assert!(!ex_release_rundown_protection(&run_ref));
		assert_eq!(run_ref.active_count(), 1);

		// Final release completes rundown.
		assert!(ex_release_rundown_protection(&run_ref));
		assert!(run_ref.is_completed());
		assert_eq!(
			ex_wait_for_rundown_protection_release(&run_ref),
			RundownWaitStatus::Completed
		);

		// Re-initialize allows fresh acquisitions.
		ex_reinitialize_rundown_protection(&run_ref);
		assert!(ex_acquire_rundown_protection(&run_ref));
		assert!(!ex_release_rundown_protection(&run_ref));
	}

	#[test]
	fn callback_standard_objects_and_notifications() {
		let mut cb = ExCallback::new();

		let time_obj = cb
			.ex_create_callback(CALLBACK_SET_SYSTEM_TIME, false, true)
			.unwrap();
		let power_obj = cb
			.ex_create_callback(CALLBACK_POWER_STATE, false, true)
			.unwrap();
		let cpu_obj = cb
			.ex_create_callback(CALLBACK_PROCESSOR_ADD, false, true)
			.unwrap();

		// Case-insensitive lookup returns the same handle.
		assert_eq!(
			cb.ex_create_callback("\\callback\\powerstate", false, true)
				.unwrap(),
			power_obj
		);
		assert_eq!(cb.object_name(cpu_obj), Some(CALLBACK_PROCESSOR_ADD));

		let log: Rc<RefCell<Vec<(usize, usize, usize)>>> = Rc::new(RefCell::new(Vec::new()));
		let log1 = log.clone();
		let reg1 = cb
			.ex_register_callback(
				power_obj,
				Box::new(move |ctx, a1, a2| log1.borrow_mut().push((ctx, a1, a2))),
				0x100,
			)
			.unwrap();

		let log2 = log.clone();
		let reg2 = cb
			.ex_register_callback(
				power_obj,
				Box::new(move |ctx, a1, a2| log2.borrow_mut().push((ctx, a1, a2))),
				0x200,
			)
			.unwrap();

		assert_eq!(cb.ex_notify_callback(power_obj, 3, 1), Ok(2));
		assert_eq!(*log.borrow(), vec![(0x100, 3, 1), (0x200, 3, 1)]);

		// Unregister first callback and notify again.
		cb.ex_unregister_callback(reg1).unwrap();
		assert_eq!(cb.ex_notify_callback(power_obj, 4, 0), Ok(1));
		assert_eq!(
			*log.borrow(),
			vec![(0x100, 3, 1), (0x200, 3, 1), (0x200, 4, 0)]
		);

		// Double unregister fails.
		assert_eq!(cb.ex_unregister_callback(reg1), Err(STATUS_INVALID_HANDLE));
		cb.ex_unregister_callback(reg2).unwrap();
		assert_eq!(cb.ex_notify_callback(time_obj, 0, 0), Ok(0));

		// Single-callback object rejects second registration.
		let single = cb
			.ex_create_callback("\\Callback\\SingleOnly", true, false)
			.unwrap();
		let _r = cb
			.ex_register_callback(single, Box::new(|_, _, _| {}), 1)
			.unwrap();
		assert_eq!(
			cb.ex_register_callback(single, Box::new(|_, _, _| {}), 2),
			Err(STATUS_ACCESS_DENIED)
		);
	}

	#[test]
	fn atom_table_integer_and_string_atoms() {
		let mut table = rtl_create_atom_table(0);
		assert_eq!(table.number_of_buckets(), 37);

		// Integer atoms: 0x0001..=0xBFFF.
		assert_eq!(table.rtl_add_atom_to_atom_table("#1"), Ok(1));
		assert_eq!(table.rtl_add_atom_to_atom_table("#49151"), Ok(0xBFFF));
		assert_eq!(
			table.rtl_add_atom_to_atom_table("#0"),
			Err(STATUS_INVALID_PARAMETER)
		);
		assert_eq!(table.string_atom_count(), 0);
		assert_eq!(table.rtl_lookup_atom_in_atom_table("#42"), Ok(42));
		assert_eq!(
			table.rtl_query_atom_in_atom_table(42),
			Ok(AtomInfo {
				atom: 42,
				name: "#42".to_string(),
				reference_count: 1,
				pinned: false,
			})
		);
		// Deleting integer atom is a no-op.
		assert_eq!(table.rtl_delete_atom_from_atom_table(42), Ok(()));

		// String atoms: case-insensitive, refcounted, range 0xC000..=0xFFFF.
		let a1 = table.rtl_add_atom_to_atom_table("VibeWindowClass").unwrap();
		assert!(a1 >= RTL_ATOM_MIN_STRING);
		let a2 = table.rtl_add_atom_to_atom_table("vibewindowclass").unwrap();
		assert_eq!(a1, a2);
		assert_eq!(table.rtl_lookup_atom_in_atom_table("VIBEWINDOWCLASS"), Ok(a1));

		let info = table.rtl_query_atom_in_atom_table(a1).unwrap();
		assert_eq!(info.name, "VibeWindowClass");
		assert_eq!(info.reference_count, 2);
		assert!(!info.pinned);

		// First delete decrements refcount to 1.
		table.rtl_delete_atom_from_atom_table(a1).unwrap();
		assert_eq!(table.rtl_query_atom_in_atom_table(a1).unwrap().reference_count, 1);

		// Pinning prevents deletion.
		table.rtl_pin_atom_in_atom_table(a1).unwrap();
		assert_eq!(
			table.rtl_delete_atom_from_atom_table(a1),
			Err(STATUS_CANNOT_DELETE)
		);

		// Unpinned atom deletes completely when refcount reaches 0.
		let b1 = table.rtl_add_atom_to_atom_table("#49152").unwrap();
		assert!(b1 >= RTL_ATOM_MIN_STRING);
		table.rtl_delete_atom_from_atom_table(b1).unwrap();
		assert_eq!(
			table.rtl_lookup_atom_in_atom_table("#49152"),
			Err(STATUS_OBJECT_NAME_NOT_FOUND)
		);
	}

	#[test]
	fn luid_allocator_and_uuid_generator() {
		let luids = LuidAllocator::new();
		let l1 = luids.ex_allocate_locally_unique_id();
		let l2 = luids.ex_allocate_locally_unique_id();
		assert_eq!(l1.as_u64(), NT_DYNAMIC_LUID_START);
		assert_eq!(l2.as_u64(), NT_DYNAMIC_LUID_START + 1);
		assert!(l2 > l1);

		// High-part rollover check.
		let hi_alloc = LuidAllocator::with_start(0x0000_0000_FFFF_FFFF);
		let a = hi_alloc.ex_allocate_locally_unique_id();
		let b = hi_alloc.ex_allocate_locally_unique_id();
		assert_eq!(a.low_part, 0xFFFF_FFFF);
		assert_eq!(a.high_part, 0);
		assert_eq!(b.low_part, 0);
		assert_eq!(b.high_part, 1);

		// UUID v4 format and uniqueness.
		let uuids = UuidGenerator::new();
		let u1 = uuids.ex_uuid_create();
		let u2 = uuids.ex_uuid_create();
		assert_ne!(u1, u2);
		assert_eq!(u1.version(), 4);
		assert_eq!(u1.variant_bits(), 0b10);
		assert_eq!(u2.version(), 4);
		assert_eq!(u2.variant_bits(), 0b10);
		assert_eq!(Uuid::from_bytes(u1.to_bytes()), u1);
		assert_eq!(format!("{u1}").len(), 36);
	}
}
