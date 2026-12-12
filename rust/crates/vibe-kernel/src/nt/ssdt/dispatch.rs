//! `KiSystemService` System Service Dispatch Table (`SSDT` and Win32k Shadow `SSDT`).
//!
//! Dispatches NT system calls across multi-era OS builds, validates user-mode
//! pointer probes (`ProbeForRead` / `ProbeForWrite`), tracks per-syscall call
//! counts and latency histograms, and records a bounded audit trail.

use alloc::boxed::Box;
use alloc::collections::{BTreeMap, VecDeque};
use core::fmt;

use super::numbers::{
	NtOsBuild, NtSyscall, SHADOW_SSDT_BASE, is_shadow_service, syscall_from_number,
};
use super::{
	STATUS_ACCESS_VIOLATION, STATUS_DATATYPE_MISALIGNMENT, STATUS_INVALID_PARAMETER,
	STATUS_INVALID_SYSTEM_SERVICE, STATUS_NOT_IMPLEMENTED, STATUS_SUCCESS,
};

/// Maximum number of arguments captured in a single `SyscallFrame`.
pub const MAX_SYSCALL_ARGS: usize = 16;

/// Number of logarithmic latency buckets in `LatencyHistogram`.
pub const LATENCY_BUCKET_COUNT: usize = 8;

/// Upper bounds (exclusive, in nanoseconds) for the first 7 latency buckets.
/// Bucket 7 collects all samples `>= 100_000_000` ns (100 ms).
pub const LATENCY_BUCKET_BOUNDS_NS: [u64; LATENCY_BUCKET_COUNT - 1] = [
	100,         // < 100 ns
	1_000,       // < 1 us
	10_000,      // < 10 us
	100_000,     // < 100 us
	1_000_000,   // < 1 ms
	10_000_000,  // < 10 ms
	100_000_000, // < 100 ms
];

/// Default maximum number of entries retained in the syscall audit ring buffer.
pub const DEFAULT_AUDIT_CAPACITY: usize = 256;

/// Caller privilege mode at the moment of the system service trap (`KTHREAD.PreviousMode`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PreviousMode {
	KernelMode,
	UserMode,
}

/// Validates that a user-mode read buffer `[addr, addr + length)` is aligned and
/// resides strictly below `MM_HIGHEST_USER_ADDRESS` for `build`.
///
/// Matches NT `ProbeForRead`: a zero-length probe succeeds immediately without
/// inspecting the address; misaligned pointers return `STATUS_DATATYPE_MISALIGNMENT`;
/// null, wrapping, or kernel-space pointers return `STATUS_ACCESS_VIOLATION`.
pub fn probe_for_read(
	build: NtOsBuild,
	addr: u64,
	length: usize,
	alignment: usize,
) -> Result<(), u32> {
	probe_user_range(build, addr, length, alignment)
}

/// Validates that a user-mode write buffer `[addr, addr + length)` is aligned and
/// resides strictly below `MM_HIGHEST_USER_ADDRESS` for `build`.
///
/// Matches NT `ProbeForWrite`: a zero-length probe succeeds immediately;
/// misaligned pointers return `STATUS_DATATYPE_MISALIGNMENT`; null, wrapping,
/// or kernel-space pointers return `STATUS_ACCESS_VIOLATION`.
pub fn probe_for_write(
	build: NtOsBuild,
	addr: u64,
	length: usize,
	alignment: usize,
) -> Result<(), u32> {
	probe_user_range(build, addr, length, alignment)
}

/// Mode-aware `ProbeForRead`: skips user-range checks when `mode == PreviousMode::KernelMode`.
pub fn probe_for_read_mode(
	build: NtOsBuild,
	mode: PreviousMode,
	addr: u64,
	length: usize,
	alignment: usize,
) -> Result<(), u32> {
	if mode == PreviousMode::KernelMode {
		return Ok(());
	}
	probe_for_read(build, addr, length, alignment)
}

/// Mode-aware `ProbeForWrite`: skips user-range checks when `mode == PreviousMode::KernelMode`.
pub fn probe_for_write_mode(
	build: NtOsBuild,
	mode: PreviousMode,
	addr: u64,
	length: usize,
	alignment: usize,
) -> Result<(), u32> {
	if mode == PreviousMode::KernelMode {
		return Ok(());
	}
	probe_for_write(build, addr, length, alignment)
}

/// Validates a user-mode write buffer and invokes `is_writable(addr, length)` to
/// verify page-table write permissions (for example rejecting read-only mappings).
pub fn probe_for_write_checked<F>(
	build: NtOsBuild,
	addr: u64,
	length: usize,
	alignment: usize,
	is_writable: F,
) -> Result<(), u32>
where
	F: FnOnce(u64, usize) -> bool,
{
	probe_for_write(build, addr, length, alignment)?;
	if length > 0 && !is_writable(addr, length) {
		return Err(STATUS_ACCESS_VIOLATION);
	}
	Ok(())
}

fn probe_user_range(
	build: NtOsBuild,
	addr: u64,
	length: usize,
	alignment: usize,
) -> Result<(), u32> {
	if length == 0 {
		return Ok(());
	}
	if alignment == 0 || !alignment.is_power_of_two() {
		return Err(STATUS_INVALID_PARAMETER);
	}
	if addr == 0 {
		return Err(STATUS_ACCESS_VIOLATION);
	}
	let align_mask = (alignment as u64) - 1;
	if (addr & align_mask) != 0 {
		return Err(STATUS_DATATYPE_MISALIGNMENT);
	}
	let end = match addr.checked_add(length as u64) {
		Some(e) => e,
		None => return Err(STATUS_ACCESS_VIOLATION),
	};
	let limit = build.user_mode_limit();
	if addr >= limit || end > limit {
		return Err(STATUS_ACCESS_VIOLATION);
	}
	Ok(())
}

/// Captured trap frame for an incoming NT system service invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyscallFrame {
	pub build: NtOsBuild,
	pub service_number: u32,
	pub args: [u64; MAX_SYSCALL_ARGS],
	pub arg_len: usize,
	pub previous_mode: PreviousMode,
	pub process_id: u32,
	pub thread_id: u32,
	pub timestamp_ns: u64,
}

impl SyscallFrame {
	/// Creates a user-mode `SyscallFrame` from a build, service number, and argument slice.
	pub fn new(build: NtOsBuild, service_number: u32, raw_args: &[u64]) -> Self {
		let mut args = [0u64; MAX_SYSCALL_ARGS];
		let count = raw_args.len().min(MAX_SYSCALL_ARGS);
		args[..count].copy_from_slice(&raw_args[..count]);
		Self {
			build,
			service_number,
			args,
			arg_len: count,
			previous_mode: PreviousMode::UserMode,
			process_id: 0,
			thread_id: 0,
			timestamp_ns: 0,
		}
	}

	/// Sets the caller's previous processor mode.
	pub fn with_mode(mut self, mode: PreviousMode) -> Self {
		self.previous_mode = mode;
		self
	}

	/// Sets the caller's process and thread identifiers.
	pub fn with_caller(mut self, process_id: u32, thread_id: u32) -> Self {
		self.process_id = process_id;
		self.thread_id = thread_id;
		self
	}

	/// Sets the monotonic entry timestamp in nanoseconds.
	pub fn with_timestamp(mut self, timestamp_ns: u64) -> Self {
		self.timestamp_ns = timestamp_ns;
		self
	}

	/// Returns the argument at `index` if it was supplied in the trap frame.
	pub fn arg(&self, index: usize) -> Option<u64> {
		if index < self.arg_len {
			Some(self.args[index])
		} else {
			None
		}
	}

	/// Returns the active argument slice.
	pub fn args_slice(&self) -> &[u64] {
		&self.args[..self.arg_len]
	}

	/// Convenience wrapper around `probe_for_read_mode` using this frame's build and mode.
	pub fn probe_read(&self, addr: u64, length: usize, alignment: usize) -> Result<(), u32> {
		probe_for_read_mode(self.build, self.previous_mode, addr, length, alignment)
	}

	/// Convenience wrapper around `probe_for_write_mode` using this frame's build and mode.
	pub fn probe_write(&self, addr: u64, length: usize, alignment: usize) -> Result<(), u32> {
		probe_for_write_mode(self.build, self.previous_mode, addr, length, alignment)
	}
}

/// Outcome of a dispatched NT system call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SyscallResult {
	pub status: u32,
	pub return_value: u64,
	pub elapsed_ns: u64,
}

impl SyscallResult {
	/// Constructs a `STATUS_SUCCESS` result with an optional return value.
	pub const fn ok(return_value: u64) -> Self {
		Self {
			status: STATUS_SUCCESS,
			return_value,
			elapsed_ns: 0,
		}
	}

	/// Constructs a result carrying an arbitrary `NTSTATUS` code.
	pub const fn status(status: u32) -> Self {
		Self {
			status,
			return_value: 0,
			elapsed_ns: 0,
		}
	}

	/// Attaches an execution duration in nanoseconds.
	pub const fn with_elapsed(mut self, elapsed_ns: u64) -> Self {
		self.elapsed_ns = elapsed_ns;
		self
	}

	/// Returns true when `NT_SUCCESS(status)` holds (sign bit clear, `< 0x8000_0000`).
	pub const fn is_success(self) -> bool {
		(self.status as i32) >= 0
	}
}

/// Logarithmic latency histogram for a single system service.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LatencyHistogram {
	pub buckets: [u64; LATENCY_BUCKET_COUNT],
	pub total_calls: u64,
	pub total_ns: u64,
	pub min_ns: u64,
	pub max_ns: u64,
}

impl LatencyHistogram {
	/// Creates an empty histogram.
	pub const fn new() -> Self {
		Self {
			buckets: [0; LATENCY_BUCKET_COUNT],
			total_calls: 0,
			total_ns: 0,
			min_ns: u64::MAX,
			max_ns: 0,
		}
	}

	/// Maps a latency sample in nanoseconds to its bucket index `0..LATENCY_BUCKET_COUNT`.
	pub const fn bucket_index(elapsed_ns: u64) -> usize {
		let mut i = 0;
		while i < LATENCY_BUCKET_BOUNDS_NS.len() {
			if elapsed_ns < LATENCY_BUCKET_BOUNDS_NS[i] {
				return i;
			}
			i += 1;
		}
		LATENCY_BUCKET_COUNT - 1
	}

	/// Records a single latency observation in nanoseconds.
	pub fn record(&mut self, elapsed_ns: u64) {
		let idx = Self::bucket_index(elapsed_ns);
		self.buckets[idx] = self.buckets[idx].saturating_add(1);
		self.total_calls = self.total_calls.saturating_add(1);
		self.total_ns = self.total_ns.saturating_add(elapsed_ns);
		if elapsed_ns < self.min_ns {
			self.min_ns = elapsed_ns;
		}
		if elapsed_ns > self.max_ns {
			self.max_ns = elapsed_ns;
		}
	}

	/// Returns the integer mean latency in nanoseconds, or 0 if no calls were recorded.
	pub const fn mean_ns(&self) -> u64 {
		if self.total_calls == 0 {
			0
		} else {
			self.total_ns / self.total_calls
		}
	}
}

impl Default for LatencyHistogram {
	fn default() -> Self {
		Self::new()
	}
}

/// Per-syscall counters and latency distribution.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SyscallStats {
	pub call_count: u64,
	pub error_count: u64,
	pub latency: LatencyHistogram,
}

impl SyscallStats {
	pub const fn new() -> Self {
		Self {
			call_count: 0,
			error_count: 0,
			latency: LatencyHistogram::new(),
		}
	}

	fn record(&mut self, result: SyscallResult) {
		self.call_count = self.call_count.saturating_add(1);
		if !result.is_success() {
			self.error_count = self.error_count.saturating_add(1);
		}
		self.latency.record(result.elapsed_ns);
	}
}

/// Audit log record emitted for every dispatched system service call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyscallAuditEntry {
	pub build: NtOsBuild,
	pub service_number: u32,
	pub syscall: Option<NtSyscall>,
	pub is_shadow: bool,
	pub name: &'static str,
	pub process_id: u32,
	pub thread_id: u32,
	pub status: u32,
	pub elapsed_ns: u64,
	pub timestamp_ns: u64,
}

type BoxedHandler = Box<dyn Fn(&SyscallFrame) -> SyscallResult + Send + Sync>;

struct ShadowEntry {
	name: &'static str,
	arg_count: u8,
	handler: BoxedHandler,
}

/// NT `KiSystemService` dispatcher owning both the primary SSDT (`ntoskrnl`)
/// and the Win32k Shadow SSDT (`0x1000..=0x1FFF`), plus telemetry and auditing.
pub struct SsdtTable {
	nt_handlers: BTreeMap<NtSyscall, BoxedHandler>,
	shadow_handlers: BTreeMap<u32, ShadowEntry>,
	nt_stats: BTreeMap<NtSyscall, SyscallStats>,
	shadow_stats: BTreeMap<u32, SyscallStats>,
	invalid_service_count: u64,
	audit_log: VecDeque<SyscallAuditEntry>,
	audit_capacity: usize,
}

impl fmt::Debug for SsdtTable {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		f.debug_struct("SsdtTable")
			.field("registered_nt", &self.nt_handlers.len())
			.field("registered_shadow", &self.shadow_handlers.len())
			.field("invalid_service_count", &self.invalid_service_count)
			.field("audit_len", &self.audit_log.len())
			.field("audit_capacity", &self.audit_capacity)
			.finish()
	}
}

impl Default for SsdtTable {
	fn default() -> Self {
		Self::new()
	}
}

impl SsdtTable {
	/// Creates an empty `SsdtTable` with default audit ring capacity (`256`).
	pub fn new() -> Self {
		Self {
			nt_handlers: BTreeMap::new(),
			shadow_handlers: BTreeMap::new(),
			nt_stats: BTreeMap::new(),
			shadow_stats: BTreeMap::new(),
			invalid_service_count: 0,
			audit_log: VecDeque::new(),
			audit_capacity: DEFAULT_AUDIT_CAPACITY,
		}
	}

	/// Registers or replaces a handler for a primary NT system call.
	pub fn register_handler<F>(&mut self, syscall: NtSyscall, handler: F)
	where
		F: Fn(&SyscallFrame) -> SyscallResult + Send + Sync + 'static,
	{
		self.nt_handlers.insert(syscall, Box::new(handler));
	}

	/// Removes a registered primary NT system call handler.
	pub fn unregister_handler(&mut self, syscall: NtSyscall) -> bool {
		self.nt_handlers.remove(&syscall).is_some()
	}

	/// Registers or replaces a Win32k Shadow SSDT handler.
	///
	/// Accepts either a full shadow service number (`0x1000..=0x1FFF`) or a
	/// table-local offset (`0x0000..=0x0FFF`, automatically biased by `0x1000`).
	/// Returns `Err(STATUS_INVALID_PARAMETER)` if `service_number` targets another table.
	pub fn register_shadow_handler<F>(
		&mut self,
		service_number: u32,
		name: &'static str,
		arg_count: u8,
		handler: F,
	) -> Result<u32, u32>
	where
		F: Fn(&SyscallFrame) -> SyscallResult + Send + Sync + 'static,
	{
		let normalized = if service_number < SHADOW_SSDT_BASE {
			SHADOW_SSDT_BASE | service_number
		} else if is_shadow_service(service_number) {
			service_number
		} else {
			return Err(STATUS_INVALID_PARAMETER);
		};

		self.shadow_handlers.insert(
			normalized,
			ShadowEntry {
				name,
				arg_count,
				handler: Box::new(handler),
			},
		);
		Ok(normalized)
	}

	/// Removes a registered Win32k Shadow SSDT handler.
	pub fn unregister_shadow_handler(&mut self, service_number: u32) -> bool {
		let normalized = if service_number < SHADOW_SSDT_BASE {
			SHADOW_SSDT_BASE | service_number
		} else {
			service_number
		};
		self.shadow_handlers.remove(&normalized).is_some()
	}

	/// Returns the registered metadata `(name, arg_count)` for a Shadow SSDT entry.
	pub fn shadow_info(&self, service_number: u32) -> Option<(&'static str, u8)> {
		self.shadow_handlers
			.get(&service_number)
			.map(|entry| (entry.name, entry.arg_count))
	}

	/// Dispatches a system call given `(build, service_number, args)`.
	pub fn dispatch(
		&mut self,
		build: NtOsBuild,
		service_number: u32,
		args: &[u64],
	) -> SyscallResult {
		let frame = SyscallFrame::new(build, service_number, args);
		self.dispatch_frame_timed(&frame, 0)
	}

	/// Dispatches a pre-populated `SyscallFrame`.
	pub fn dispatch_frame(&mut self, frame: &SyscallFrame) -> SyscallResult {
		self.dispatch_frame_timed(frame, 0)
	}

	/// Dispatches a `SyscallFrame` and records an explicit external latency in nanoseconds
	/// when the handler itself returns `elapsed_ns == 0`.
	pub fn dispatch_frame_timed(
		&mut self,
		frame: &SyscallFrame,
		external_elapsed_ns: u64,
	) -> SyscallResult {
		if frame.service_number >= SHADOW_SSDT_BASE {
			return self.dispatch_shadow(frame, external_elapsed_ns);
		}

		let syscall = match syscall_from_number(frame.build, frame.service_number) {
			Some(sc) => sc,
			None => {
				self.invalid_service_count = self.invalid_service_count.saturating_add(1);
				let result = SyscallResult::status(STATUS_INVALID_SYSTEM_SERVICE)
					.with_elapsed(external_elapsed_ns);
				self.push_audit(SyscallAuditEntry {
					build: frame.build,
					service_number: frame.service_number,
					syscall: None,
					is_shadow: false,
					name: "<invalid>",
					process_id: frame.process_id,
					thread_id: frame.thread_id,
					status: result.status,
					elapsed_ns: result.elapsed_ns,
					timestamp_ns: frame.timestamp_ns,
				});
				return result;
			}
		};

		let mut result = match self.nt_handlers.get(&syscall) {
			Some(handler) => handler(frame),
			None => SyscallResult::status(STATUS_NOT_IMPLEMENTED),
		};

		if result.elapsed_ns == 0 {
			result.elapsed_ns = external_elapsed_ns;
		}

		self.nt_stats.entry(syscall).or_default().record(result);
		self.push_audit(SyscallAuditEntry {
			build: frame.build,
			service_number: frame.service_number,
			syscall: Some(syscall),
			is_shadow: false,
			name: syscall.name(),
			process_id: frame.process_id,
			thread_id: frame.thread_id,
			status: result.status,
			elapsed_ns: result.elapsed_ns,
			timestamp_ns: frame.timestamp_ns,
		});
		result
	}

	fn dispatch_shadow(
		&mut self,
		frame: &SyscallFrame,
		external_elapsed_ns: u64,
	) -> SyscallResult {
		if !is_shadow_service(frame.service_number) {
			self.invalid_service_count = self.invalid_service_count.saturating_add(1);
			let result = SyscallResult::status(STATUS_INVALID_SYSTEM_SERVICE)
				.with_elapsed(external_elapsed_ns);
			self.push_audit(SyscallAuditEntry {
				build: frame.build,
				service_number: frame.service_number,
				syscall: None,
				is_shadow: false,
				name: "<invalid>",
				process_id: frame.process_id,
				thread_id: frame.thread_id,
				status: result.status,
				elapsed_ns: result.elapsed_ns,
				timestamp_ns: frame.timestamp_ns,
			});
			return result;
		}

		let (name, mut result) = match self.shadow_handlers.get(&frame.service_number) {
			Some(entry) => (entry.name, (entry.handler)(frame)),
			None => {
				self.invalid_service_count = self.invalid_service_count.saturating_add(1);
				let result = SyscallResult::status(STATUS_INVALID_SYSTEM_SERVICE)
					.with_elapsed(external_elapsed_ns);
				self.push_audit(SyscallAuditEntry {
					build: frame.build,
					service_number: frame.service_number,
					syscall: None,
					is_shadow: true,
					name: "<invalid_shadow>",
					process_id: frame.process_id,
					thread_id: frame.thread_id,
					status: result.status,
					elapsed_ns: result.elapsed_ns,
					timestamp_ns: frame.timestamp_ns,
				});
				return result;
			}
		};

		if result.elapsed_ns == 0 {
			result.elapsed_ns = external_elapsed_ns;
		}

		self.shadow_stats
			.entry(frame.service_number)
			.or_default()
			.record(result);
		self.push_audit(SyscallAuditEntry {
			build: frame.build,
			service_number: frame.service_number,
			syscall: None,
			is_shadow: true,
			name,
			process_id: frame.process_id,
			thread_id: frame.thread_id,
			status: result.status,
			elapsed_ns: result.elapsed_ns,
			timestamp_ns: frame.timestamp_ns,
		});
		result
	}

	fn push_audit(&mut self, entry: SyscallAuditEntry) {
		if self.audit_capacity == 0 {
			return;
		}
		while self.audit_log.len() >= self.audit_capacity {
			self.audit_log.pop_front();
		}
		self.audit_log.push_back(entry);
	}

	/// Returns accumulated statistics for a primary NT system call.
	pub fn nt_stats(&self, syscall: NtSyscall) -> Option<&SyscallStats> {
		self.nt_stats.get(&syscall)
	}

	/// Returns accumulated statistics for a Win32k Shadow SSDT service number.
	pub fn shadow_stats(&self, service_number: u32) -> Option<&SyscallStats> {
		self.shadow_stats.get(&service_number)
	}

	/// Total number of calls that failed with `STATUS_INVALID_SYSTEM_SERVICE`.
	pub const fn invalid_service_count(&self) -> u64 {
		self.invalid_service_count
	}

	/// Number of currently registered primary SSDT handlers.
	pub fn registered_nt_count(&self) -> usize {
		self.nt_handlers.len()
	}

	/// Number of currently registered Win32k Shadow SSDT handlers.
	pub fn registered_shadow_count(&self) -> usize {
		self.shadow_handlers.len()
	}

	/// Returns the bounded audit log in chronological order.
	pub fn audit_log(&self) -> &VecDeque<SyscallAuditEntry> {
		&self.audit_log
	}

	/// Clears all recorded audit entries.
	pub fn clear_audit_log(&mut self) {
		self.audit_log.clear();
	}

	/// Resizes the audit ring buffer capacity (0 disables audit recording).
	pub fn set_audit_capacity(&mut self, capacity: usize) {
		self.audit_capacity = capacity;
		while self.audit_log.len() > capacity {
			self.audit_log.pop_front();
		}
	}
}
