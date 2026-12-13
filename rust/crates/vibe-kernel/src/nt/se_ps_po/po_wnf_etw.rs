//! Power Manager (`Po*`), Windows Notification Facility (`WnfBroker`),
//! and Kernel Event Tracing for Windows (`EtwLogger`).

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER, STATUS_NO_SUCH_DEVICE,
	STATUS_OBJECT_NAME_COLLISION, STATUS_OBJECT_NAME_NOT_FOUND, STATUS_UNSUCCESSFUL,
};

pub const STATUS_POWER_STATE_INVALID: u32 = 0xC000_02D3;
pub const STATUS_DEVICE_BUSY: u32 = 0x8000_0011;

/// Execution state flags for `PoRegisterSystemState` / `PoSetSystemState`.
pub const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
pub const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;
pub const ES_USER_PRESENT: u32 = 0x0000_0004;
pub const ES_AWAYMODE_REQUIRED: u32 = 0x0000_0040;
pub const ES_CONTINUOUS: u32 = 0x8000_0000;

/// Unified power state argument/return value for `PoSetPowerState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PowerStateType {
	System(SystemPowerState),
	Device(DevicePowerState),
}

// ======================================================================================
// Power Manager (Po*)
// ======================================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum SystemPowerState {
	S0 = 0, // Working
	S1 = 1, // Sleep (CPU stop)
	S2 = 2, // Sleep (CPU off)
	S3 = 3, // Suspend to RAM
	S4 = 4, // Hibernate
	S5 = 5, // Soft Off
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum DevicePowerState {
	D0 = 0,     // Full On
	D1 = 1,     // Light Sleep
	D2 = 2,     // Deep Sleep
	D3Hot = 3,  // Off (aux power)
	D3Cold = 4, // Off (no power)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum PowerRequestType {
	PowerRequestDisplayRequired,
	PowerRequestSystemRequired,
	PowerRequestAwayModeRequired,
	PowerRequestExecutionRequired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PowerAction {
	None,
	Sleep,
	Hibernate,
	Shutdown,
	ShutdownReset,
	ShutdownOff,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PowerTransitionEvent {
	pub from: SystemPowerState,
	pub to: SystemPowerState,
	pub action: PowerAction,
	pub forced: bool,
}

#[derive(Debug, Clone)]
struct PowerRequestObject {
	#[allow(dead_code)]
	reason: String,
	counts: [u32; 4],
}

impl PowerRequestType {
	const fn index(self) -> usize {
		match self {
			Self::PowerRequestDisplayRequired => 0,
			Self::PowerRequestSystemRequired => 1,
			Self::PowerRequestAwayModeRequired => 2,
			Self::PowerRequestExecutionRequired => 3,
		}
	}
}

pub struct PowerManager {
	system_state: SystemPowerState,
	devices: BTreeMap<String, DevicePowerState>,
	requests: BTreeMap<u64, PowerRequestObject>,
	total_counts: [u32; 4],
	next_request_id: u64,
	system_state_regs: BTreeMap<u64, u32>,
	next_state_reg_id: u64,
	history: Vec<PowerTransitionEvent>,
}

impl Default for PowerManager {
	fn default() -> Self {
		Self::new()
	}
}

impl PowerManager {
	pub fn new() -> Self {
		Self {
			system_state: SystemPowerState::S0,
			devices: BTreeMap::new(),
			requests: BTreeMap::new(),
			total_counts: [0; 4],
			next_request_id: 1,
			system_state_regs: BTreeMap::new(),
			next_state_reg_id: 1,
			history: Vec::new(),
		}
	}

	pub fn system_power_state(&self) -> SystemPowerState {
		self.system_state
	}

	pub fn transition_history(&self) -> &[PowerTransitionEvent] {
		&self.history
	}

	pub fn register_device(&mut self, name: &str, initial_state: DevicePowerState) {
		self.devices.insert(name.to_string(), initial_state);
	}

	pub fn device_power_state(&self, name: &str) -> Option<DevicePowerState> {
		self.devices.get(name).copied()
	}

	/// Sets a device's D-state (`PoSetPowerState` for device power).
	pub fn po_set_device_power_state(
		&mut self,
		name: &str,
		state: DevicePowerState,
	) -> Result<(), u32> {
		let entry = self.devices.get_mut(name).ok_or(STATUS_NO_SUCH_DEVICE)?;
		*entry = state;
		Ok(())
	}

	/// Creates a power request object (`PoCreatePowerRequest`).
	pub fn po_create_power_request(&mut self, reason: &str) -> u64 {
		let id = self.next_request_id;
		self.next_request_id += 1;
		self.requests.insert(
			id,
			PowerRequestObject {
				reason: reason.to_string(),
				counts: [0; 4],
			},
		);
		id
	}

	/// Increments the refcount for `req_type` on `request_id` (`PoSetPowerRequest`).
	pub fn po_set_power_request(
		&mut self,
		request_id: u64,
		req_type: PowerRequestType,
	) -> Result<u32, u32> {
		let req = self
			.requests
			.get_mut(&request_id)
			.ok_or(STATUS_INVALID_HANDLE)?;
		let idx = req_type.index();
		req.counts[idx] = req.counts[idx].saturating_add(1);
		self.total_counts[idx] = self.total_counts[idx].saturating_add(1);
		Ok(self.total_counts[idx])
	}

	/// Decrements the refcount for `req_type` on `request_id` (`PoClearPowerRequest`).
	pub fn po_clear_power_request(
		&mut self,
		request_id: u64,
		req_type: PowerRequestType,
	) -> Result<u32, u32> {
		let req = self
			.requests
			.get_mut(&request_id)
			.ok_or(STATUS_INVALID_HANDLE)?;
		let idx = req_type.index();
		if req.counts[idx] == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		req.counts[idx] -= 1;
		self.total_counts[idx] = self.total_counts[idx].saturating_sub(1);
		Ok(self.total_counts[idx])
	}

	/// Closes a power request object and releases any remaining refcounts held by it.
	pub fn po_close_power_request(&mut self, request_id: u64) -> Result<(), u32> {
		let req = self
			.requests
			.remove(&request_id)
			.ok_or(STATUS_INVALID_HANDLE)?;
		for idx in 0..4 {
			self.total_counts[idx] = self.total_counts[idx].saturating_sub(req.counts[idx]);
		}
		Ok(())
	}

	pub fn active_request_count(&self, req_type: PowerRequestType) -> u32 {
		self.total_counts[req_type.index()]
	}

	pub fn is_display_required(&self) -> bool {
		self.active_request_count(PowerRequestType::PowerRequestDisplayRequired) > 0
	}

	pub fn is_system_required(&self) -> bool {
		self.active_request_count(PowerRequestType::PowerRequestSystemRequired) > 0
	}

	/// Transitions ACPI system power state (`PoSetSystemPowerState` / `NtSetSystemPowerState`).
	///
	/// Non-forced transitions into sleep states (`S1`..=`S4`) are vetoed with
	/// `STATUS_DEVICE_BUSY` while any `PowerRequestSystemRequired` or
	/// `PowerRequestExecutionRequired` refcount is active. Devices automatically transition
	/// to `D3Hot`/`D3Cold` on sleep/off and back to `D0` on resume to `S0`.
	pub fn po_set_system_power_state(
		&mut self,
		target: SystemPowerState,
		action: PowerAction,
		forced: bool,
	) -> Result<(), u32> {
		let from = self.system_state;
		if from == SystemPowerState::S5 && target != SystemPowerState::S0 {
			return Err(STATUS_POWER_STATE_INVALID);
		}

		let is_sleep = matches!(
			target,
			SystemPowerState::S1
				| SystemPowerState::S2
				| SystemPowerState::S3
				| SystemPowerState::S4
		);
		if is_sleep
			&& !forced
			&& (self.active_request_count(PowerRequestType::PowerRequestSystemRequired) > 0
				|| self.active_request_count(PowerRequestType::PowerRequestExecutionRequired) > 0)
		{
			return Err(STATUS_DEVICE_BUSY);
		}

		self.system_state = target;

		// Cascade device D-state transitions.
		match target {
			SystemPowerState::S0 => {
				for d_state in self.devices.values_mut() {
					*d_state = DevicePowerState::D0;
				}
			}
			SystemPowerState::S1 | SystemPowerState::S2 | SystemPowerState::S3 => {
				for d_state in self.devices.values_mut() {
					if *d_state < DevicePowerState::D3Hot {
						*d_state = DevicePowerState::D3Hot;
					}
				}
			}
			SystemPowerState::S4 | SystemPowerState::S5 => {
				for d_state in self.devices.values_mut() {
					*d_state = DevicePowerState::D3Cold;
				}
			}
		}

		self.history.push(PowerTransitionEvent {
			from,
			to: target,
			action,
			forced,
		});
		Ok(())
	}

	/// Unified NT `PoSetPowerState`: sets either system (`S0`-`S5`) or device (`D0`-`D3`)
	/// power state and returns the previous state.
	pub fn po_set_power_state(
		&mut self,
		device_name: Option<&str>,
		state: PowerStateType,
	) -> Result<PowerStateType, u32> {
		match state {
			PowerStateType::System(target) => {
				let prev = self.system_state;
				let action = match target {
					SystemPowerState::S0 => PowerAction::None,
					SystemPowerState::S1 | SystemPowerState::S2 | SystemPowerState::S3 => {
						PowerAction::Sleep
					}
					SystemPowerState::S4 => PowerAction::Hibernate,
					SystemPowerState::S5 => PowerAction::ShutdownOff,
				};
				self.po_set_system_power_state(target, action, false)?;
				Ok(PowerStateType::System(prev))
			}
			PowerStateType::Device(target) => {
				let name = device_name.ok_or(STATUS_INVALID_PARAMETER)?;
				let prev = self
					.device_power_state(name)
					.ok_or(STATUS_NO_SUCH_DEVICE)?;
				self.po_set_device_power_state(name, target)?;
				Ok(PowerStateType::Device(prev))
			}
		}
	}

	fn apply_es_flags_delta(&mut self, flags: u32, delta: i32) {
		let mut adjust = |req: PowerRequestType| {
			let idx = req.index();
			if delta > 0 {
				self.total_counts[idx] = self.total_counts[idx].saturating_add(1);
			} else {
				self.total_counts[idx] = self.total_counts[idx].saturating_sub(1);
			}
		};
		if (flags & ES_SYSTEM_REQUIRED) != 0 {
			adjust(PowerRequestType::PowerRequestSystemRequired);
		}
		if (flags & ES_DISPLAY_REQUIRED) != 0 {
			adjust(PowerRequestType::PowerRequestDisplayRequired);
		}
		if (flags & ES_AWAYMODE_REQUIRED) != 0 {
			adjust(PowerRequestType::PowerRequestAwayModeRequired);
		}
	}

	/// Registers or updates a kernel driver system-activity assertion (`PoRegisterSystemState`).
	///
	/// When `ES_CONTINUOUS` is set, the requested `ES_*` assertions persist (vetoing non-forced
	/// idle sleep) until updated with a new mask or released via `po_unregister_system_state`.
	pub fn po_register_system_state(
		&mut self,
		state_handle: Option<u64>,
		flags: u32,
	) -> Result<u64, u32> {
		let continuous_mask = if (flags & ES_CONTINUOUS) != 0 {
			flags & (ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED | ES_AWAYMODE_REQUIRED)
		} else {
			0
		};

		if let Some(handle) = state_handle {
			let old_mask = *self
				.system_state_regs
				.get(&handle)
				.ok_or(STATUS_INVALID_HANDLE)?;
			self.apply_es_flags_delta(old_mask, -1);
			self.apply_es_flags_delta(continuous_mask, 1);
			self.system_state_regs.insert(handle, continuous_mask);
			Ok(handle)
		} else {
			let handle = self.next_state_reg_id;
			self.next_state_reg_id += 1;
			self.apply_es_flags_delta(continuous_mask, 1);
			self.system_state_regs.insert(handle, continuous_mask);
			Ok(handle)
		}
	}

	/// Releases a handle created by `po_register_system_state` (`PoUnregisterSystemState`).
	pub fn po_unregister_system_state(&mut self, state_handle: u64) -> Result<(), u32> {
		let old_mask = self
			.system_state_regs
			.remove(&state_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		self.apply_es_flags_delta(old_mask, -1);
		Ok(())
	}
}

// ======================================================================================
// Windows Notification Facility (WnfBroker)
// ======================================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WnfStateName(pub u64);

impl WnfStateName {
	pub const fn from_raw(raw: u64) -> Self {
		Self(raw)
	}

	pub const fn raw(self) -> u64 {
		self.0
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WnfStateEntry {
	pub change_stamp: u32,
	pub payload: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct WnfSubscription {
	pub subscription_id: u64,
	pub state_name: WnfStateName,
	pub subscriber_pid: u64,
	pub last_delivered_stamp: u32,
	pub pending_stamps: Vec<u32>,
}

pub struct WnfBroker {
	states: BTreeMap<WnfStateName, WnfStateEntry>,
	subscriptions: BTreeMap<u64, WnfSubscription>,
	next_sub_id: u64,
}

impl Default for WnfBroker {
	fn default() -> Self {
		Self::new()
	}
}

impl WnfBroker {
	pub fn new() -> Self {
		Self {
			states: BTreeMap::new(),
			subscriptions: BTreeMap::new(),
			next_sub_id: 1,
		}
	}

	/// Publishes new state data for `state_name` (`NtUpdateWnfStateData`).
	///
	/// If `matching_change_stamp` is `Some(expected)`, the update only succeeds when the
	/// current stamp equals `expected` (optimistic concurrency). Increments the monotonic
	/// change stamp and enqueues notifications for all subscribers.
	pub fn nt_update_wnf_state_data(
		&mut self,
		state_name: WnfStateName,
		data: &[u8],
		matching_change_stamp: Option<u32>,
	) -> Result<u32, u32> {
		let cur_stamp = self
			.states
			.get(&state_name)
			.map(|e| e.change_stamp)
			.unwrap_or(0);

		if let Some(expected) = matching_change_stamp {
			if cur_stamp != expected {
				return Err(STATUS_UNSUCCESSFUL);
			}
		}

		let next_stamp = cur_stamp.wrapping_add(1).max(1);
		self.states.insert(
			state_name,
			WnfStateEntry {
				change_stamp: next_stamp,
				payload: data.to_vec(),
			},
		);

		for sub in self.subscriptions.values_mut() {
			if sub.state_name == state_name {
				sub.pending_stamps.push(next_stamp);
			}
		}
		Ok(next_stamp)
	}

	/// Queries current `(change_stamp, payload)` for `state_name` (`NtQueryWnfStateData`).
	/// Returns `(0, &[])` when the state name has never been published.
	pub fn nt_query_wnf_state_data(&self, state_name: WnfStateName) -> (u32, &[u8]) {
		match self.states.get(&state_name) {
			Some(entry) => (entry.change_stamp, &entry.payload),
			None => (0, &[]),
		}
	}

	/// Subscribes `subscriber_pid` to state changes on `state_name`
	/// (`NtSubscribeWnfStateChange`). Returns a unique `subscription_id`.
	pub fn nt_subscribe_wnf_state_change(
		&mut self,
		state_name: WnfStateName,
		subscriber_pid: u64,
	) -> u64 {
		let id = self.next_sub_id;
		self.next_sub_id += 1;
		let current_stamp = self
			.states
			.get(&state_name)
			.map(|e| e.change_stamp)
			.unwrap_or(0);
		self.subscriptions.insert(
			id,
			WnfSubscription {
				subscription_id: id,
				state_name,
				subscriber_pid,
				last_delivered_stamp: current_stamp,
				pending_stamps: Vec::new(),
			},
		);
		id
	}

	/// Removes an active WNF subscription (`NtUnsubscribeWnfStateChange`).
	pub fn nt_unsubscribe_wnf_state_change(&mut self, subscription_id: u64) -> Result<(), u32> {
		self.subscriptions
			.remove(&subscription_id)
			.map(|_| ())
			.ok_or(STATUS_INVALID_HANDLE)
	}

	/// Drains pending change stamps for `subscription_id`.
	pub fn poll_notifications(&mut self, subscription_id: u64) -> Result<Vec<u32>, u32> {
		let sub = self
			.subscriptions
			.get_mut(&subscription_id)
			.ok_or(STATUS_INVALID_HANDLE)?;
		let stamps = core::mem::take(&mut sub.pending_stamps);
		if let Some(&last) = stamps.last() {
			sub.last_delivered_stamp = last;
		}
		Ok(stamps)
	}
}

// ======================================================================================
// Kernel ETW Trace Bus (EtwLogger)
// ======================================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Guid(pub [u8; 16]);

impl Guid {
	pub const fn from_bytes(bytes: [u8; 16]) -> Self {
		Self(bytes)
	}

	pub const fn from_parts(d1: u32, d2: u16, d3: u16, d4: [u8; 8]) -> Self {
		let b1 = d1.to_le_bytes();
		let b2 = d2.to_le_bytes();
		let b3 = d3.to_le_bytes();
		Self([
			b1[0], b1[1], b1[2], b1[3], b2[0], b2[1], b3[0], b3[1], d4[0], d4[1], d4[2], d4[3],
			d4[4], d4[5], d4[6], d4[7],
		])
	}
}

pub const TRACE_LEVEL_NONE: u8 = 0;
pub const TRACE_LEVEL_CRITICAL: u8 = 1;
pub const TRACE_LEVEL_ERROR: u8 = 2;
pub const TRACE_LEVEL_WARNING: u8 = 3;
pub const TRACE_LEVEL_INFORMATION: u8 = 4;
pub const TRACE_LEVEL_VERBOSE: u8 = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EtwEvent {
	pub sequence: u64,
	pub timestamp_100ns: u64,
	pub provider: Guid,
	pub event_id: u16,
	pub version: u8,
	pub level: u8,
	pub opcode: u8,
	pub task: u16,
	pub keyword: u64,
	pub pid: u64,
	pub tid: u64,
	pub payload: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EtwProviderFilter {
	pub enabled: bool,
	pub level: u8,
	pub match_any_keyword: u64,
	pub match_all_keyword: u64,
}

impl EtwProviderFilter {
	pub fn matches(&self, level: u8, keyword: u64) -> bool {
		if !self.enabled {
			return false;
		}
		if level > self.level && self.level != 0 {
			return false;
		}
		if self.match_any_keyword != 0 && (keyword & self.match_any_keyword) == 0 {
			return false;
		}
		if (keyword & self.match_all_keyword) != self.match_all_keyword {
			return false;
		}
		true
	}
}

#[derive(Debug, Clone)]
pub struct EtwTraceSession {
	pub session_id: u64,
	pub name: String,
	pub capacity: usize,
	pub providers: BTreeMap<Guid, EtwProviderFilter>,
	pub ring: VecDeque<EtwEvent>,
	pub events_written: u64,
	pub events_dropped: u64,
	pub active: bool,
}

/// Opaque ETW provider registration handle returned by `EtwRegister`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct EtwRegHandle(pub u64);

pub struct EtwLogger {
	sessions: BTreeMap<u64, EtwTraceSession>,
	registrations: BTreeMap<u64, Guid>,
	next_session_id: u64,
	next_reg_handle: u64,
	next_sequence: u64,
}

impl Default for EtwLogger {
	fn default() -> Self {
		Self::new()
	}
}

impl EtwLogger {
	pub fn new() -> Self {
		Self {
			sessions: BTreeMap::new(),
			registrations: BTreeMap::new(),
			next_session_id: 1,
			next_reg_handle: 1,
			next_sequence: 1,
		}
	}

	/// Registers a kernel ETW event provider (`EtwRegister`) and returns its `EtwRegHandle`.
	pub fn etw_register(&mut self, provider_id: Guid) -> Result<EtwRegHandle, u32> {
		let handle = self.next_reg_handle;
		self.next_reg_handle += 1;
		self.registrations.insert(handle, provider_id);
		Ok(EtwRegHandle(handle))
	}

	/// Unregisters a previously registered ETW provider (`EtwUnregister`).
	pub fn etw_unregister(&mut self, reg_handle: EtwRegHandle) -> Result<(), u32> {
		self.registrations
			.remove(&reg_handle.0)
			.ok_or(STATUS_INVALID_HANDLE)?;
		Ok(())
	}

	/// Returns `true` if any active trace session currently enables the provider behind
	/// `reg_handle` for `(level, keyword)` (`EtwProviderEnabled`).
	pub fn etw_provider_enabled(&self, reg_handle: EtwRegHandle, level: u8, keyword: u64) -> bool {
		let Some(&provider) = self.registrations.get(&reg_handle.0) else {
			return false;
		};
		self.sessions.values().any(|s| {
			s.active
				&& s.providers
					.get(&provider)
					.is_some_and(|f| f.matches(level, keyword))
		})
	}

	/// Emits an ETW event using a provider handle returned by `etw_register` (`EtwWrite`).
	#[allow(clippy::too_many_arguments)]
	pub fn etw_write_registered(
		&mut self,
		reg_handle: EtwRegHandle,
		event_id: u16,
		version: u8,
		level: u8,
		opcode: u8,
		task: u16,
		keyword: u64,
		pid: u64,
		tid: u64,
		timestamp_100ns: u64,
		payload: Vec<u8>,
	) -> Result<usize, u32> {
		let provider = *self
			.registrations
			.get(&reg_handle.0)
			.ok_or(STATUS_INVALID_HANDLE)?;
		Ok(self.etw_write(
			provider,
			event_id,
			version,
			level,
			opcode,
			task,
			keyword,
			pid,
			tid,
			timestamp_100ns,
			payload,
		))
	}

	/// Starts a new kernel ETW trace session with a bounded ring buffer (`StartTrace`).
	pub fn start_trace(&mut self, name: &str, ring_capacity: usize) -> Result<u64, u32> {
		if name.is_empty() || ring_capacity == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let dup = self
			.sessions
			.values()
			.any(|s| s.active && s.name.eq_ignore_ascii_case(name));
		if dup {
			return Err(STATUS_OBJECT_NAME_COLLISION);
		}
		let session_id = self.next_session_id;
		self.next_session_id += 1;
		self.sessions.insert(
			session_id,
			EtwTraceSession {
				session_id,
				name: name.to_string(),
				capacity: ring_capacity,
				providers: BTreeMap::new(),
				ring: VecDeque::with_capacity(ring_capacity.min(1024)),
				events_written: 0,
				events_dropped: 0,
				active: true,
			},
		);
		Ok(session_id)
	}

	/// Stops an active trace session (`ControlTrace` with `EVENT_TRACE_CONTROL_STOP`).
	pub fn stop_trace(&mut self, session_id: u64) -> Result<(), u32> {
		let session = self
			.sessions
			.get_mut(&session_id)
			.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		session.active = false;
		Ok(())
	}

	/// Enables or disables a provider GUID on a trace session (`EnableTraceEx2`).
	pub fn enable_trace_ex2(
		&mut self,
		session_id: u64,
		provider: Guid,
		enable: bool,
		level: u8,
		match_any_keyword: u64,
		match_all_keyword: u64,
	) -> Result<(), u32> {
		let session = self
			.sessions
			.get_mut(&session_id)
			.ok_or(STATUS_INVALID_HANDLE)?;
		if !session.active {
			return Err(STATUS_INVALID_HANDLE);
		}
		session.providers.insert(
			provider,
			EtwProviderFilter {
				enabled: enable,
				level,
				match_any_keyword,
				match_all_keyword,
			},
		);
		Ok(())
	}

	/// Emits a structured kernel ETW event (`EtwWrite`) to all active sessions whose provider
	/// filter matches `(provider, level, keyword)`. Bounded ring buffers drop the oldest event
	/// when full and increment `events_dropped`. Returns the number of sessions that captured
	/// the event.
	#[allow(clippy::too_many_arguments)]
	pub fn etw_write(
		&mut self,
		provider: Guid,
		event_id: u16,
		version: u8,
		level: u8,
		opcode: u8,
		task: u16,
		keyword: u64,
		pid: u64,
		tid: u64,
		timestamp_100ns: u64,
		payload: Vec<u8>,
	) -> usize {
		let seq = self.next_sequence;
		self.next_sequence += 1;

		let event = EtwEvent {
			sequence: seq,
			timestamp_100ns,
			provider,
			event_id,
			version,
			level,
			opcode,
			task,
			keyword,
			pid,
			tid,
			payload,
		};

		let mut matched = 0usize;
		for session in self.sessions.values_mut() {
			if !session.active {
				continue;
			}
			let Some(filter) = session.providers.get(&provider) else {
				continue;
			};
			if !filter.matches(level, keyword) {
				continue;
			}
			if session.ring.len() >= session.capacity {
				session.ring.pop_front();
				session.events_dropped += 1;
			}
			session.ring.push_back(event.clone());
			session.events_written += 1;
			matched += 1;
		}
		matched
	}

	pub fn session(&self, session_id: u64) -> Option<&EtwTraceSession> {
		self.sessions.get(&session_id)
	}

	pub fn drain_session_events(&mut self, session_id: u64) -> Result<Vec<EtwEvent>, u32> {
		let session = self
			.sessions
			.get_mut(&session_id)
			.ok_or(STATUS_INVALID_HANDLE)?;
		Ok(session.ring.drain(..).collect())
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn power_manager_requests_veto_sleep_and_cascade_d_states() {
		let mut po = PowerManager::new();
		po.register_device("\\Device\\Display0", DevicePowerState::D0);
		po.register_device("\\Device\\Nvme0", DevicePowerState::D0);

		let req = po.po_create_power_request("video playback");
		po.po_set_power_request(req, PowerRequestType::PowerRequestDisplayRequired)
			.unwrap();
		po.po_set_power_request(req, PowerRequestType::PowerRequestSystemRequired)
			.unwrap();
		assert!(po.is_display_required());
		assert!(po.is_system_required());

		// Non-forced S3 sleep is vetoed while SystemRequired is held.
		let err = po
			.po_set_system_power_state(SystemPowerState::S3, PowerAction::Sleep, false)
			.unwrap_err();
		assert_eq!(err, STATUS_DEVICE_BUSY);
		assert_eq!(po.system_power_state(), SystemPowerState::S0);

		// Clearing power request allows S3 sleep and transitions devices to D3Hot.
		po.po_close_power_request(req).unwrap();
		assert!(!po.is_system_required());
		po.po_set_system_power_state(SystemPowerState::S3, PowerAction::Sleep, false)
			.unwrap();
		assert_eq!(po.system_power_state(), SystemPowerState::S3);
		assert_eq!(
			po.device_power_state("\\Device\\Nvme0"),
			Some(DevicePowerState::D3Hot)
		);

		// Resume to S0 restores devices to D0.
		po.po_set_system_power_state(SystemPowerState::S0, PowerAction::None, false)
			.unwrap();
		assert_eq!(
			po.device_power_state("\\Device\\Nvme0"),
			Some(DevicePowerState::D0)
		);
	}

	#[test]
	fn wnf_broker_pubsub_and_optimistic_stamp_check() {
		let mut wnf = WnfBroker::new();
		let state = WnfStateName::from_raw(0x41C6_4E6D_A3BC_0074);

		assert_eq!(wnf.nt_query_wnf_state_data(state), (0, &[][..]));
		let sub = wnf.nt_subscribe_wnf_state_change(state, 100);

		let s1 = wnf
			.nt_update_wnf_state_data(state, b"online", Some(0))
			.unwrap();
		assert_eq!(s1, 1);

		// Stale change stamp is rejected.
		let stale = wnf.nt_update_wnf_state_data(state, b"bad", Some(0));
		assert_eq!(stale, Err(STATUS_UNSUCCESSFUL));

		let s2 = wnf
			.nt_update_wnf_state_data(state, b"ready", Some(1))
			.unwrap();
		assert_eq!(s2, 2);

		assert_eq!(wnf.nt_query_wnf_state_data(state), (2, &b"ready"[..]));
		assert_eq!(wnf.poll_notifications(sub).unwrap(), alloc::vec![1, 2]);
		assert!(wnf.poll_notifications(sub).unwrap().is_empty());
	}

	#[test]
	fn etw_logger_filtering_and_bounded_ring_overflow() {
		let mut etw = EtwLogger::new();
		let provider = Guid::from_parts(0x22FB2CD6, 0x0E7B, 0x422B, [0xA0, 0xC7, 0x2F, 0xAD, 0x1F, 0xD0, 0xE7, 0x16]);
		let session = etw.start_trace("NT Kernel Logger", 2).unwrap();
		etw.enable_trace_ex2(session, provider, true, TRACE_LEVEL_INFORMATION, 0x01, 0)
			.unwrap();

		// Verbose event filtered out (level 5 > 4).
		assert_eq!(
			etw.etw_write(provider, 1, 0, TRACE_LEVEL_VERBOSE, 1, 0, 0x01, 4, 8, 10, alloc::vec![]),
			0
		);
		// Wrong keyword filtered out.
		assert_eq!(
			etw.etw_write(provider, 2, 0, TRACE_LEVEL_ERROR, 1, 0, 0x02, 4, 8, 20, alloc::vec![]),
			0
		);
		// Three matching events overflow capacity=2 ring buffer, dropping the oldest.
		for id in 10..13u16 {
			assert_eq!(
				etw.etw_write(
					provider,
					id,
					0,
					TRACE_LEVEL_INFORMATION,
					1,
					0,
					0x01,
					4,
					8,
					id as u64 * 100,
					alloc::vec![id as u8],
				),
				1
			);
		}

		let s = etw.session(session).unwrap();
		assert_eq!(s.events_written, 3);
		assert_eq!(s.events_dropped, 1);

		let events = etw.drain_session_events(session).unwrap();
		assert_eq!(events.len(), 2);
		assert_eq!(events[0].event_id, 11);
		assert_eq!(events[1].event_id, 12);
	}
}
