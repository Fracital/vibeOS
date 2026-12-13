//! Kernel Debugging Subsystem (LiberNT `ntos/dbgk`).
//!
//! Manages debug objects (`DebugObject`), process debug port attachment,
//! queued debug events (`CreateProcess`, `CreateThread`, `ExitProcess`,
//! `ExitThread`, `LoadDll`, `UnloadDll`, `Exception`), debugger wait/continue
//! handshakes, and first/second-chance exception forwarding.

use alloc::collections::{BTreeMap, BTreeSet, VecDeque};
use alloc::string::String;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_ACCESS_DENIED, STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER,
	STATUS_OBJECT_NAME_NOT_FOUND, STATUS_PORT_DISCONNECTED, STATUS_SUCCESS,
};

/// Kill all debugged processes when the debug object handle is closed.
pub const DEBUG_KILL_ON_CLOSE: u32 = 0x0000_0001;

/// Debugger continue status codes.
pub const DBG_EXCEPTION_HANDLED: u32 = 0x0001_0001;
pub const DBG_CONTINUE: u32 = 0x0001_0002;
pub const DBG_REPLY_LATER: u32 = 0x4001_0001;
pub const DBG_EXCEPTION_NOT_HANDLED: u32 = 0x8001_0001;

/// NTSTATUS values specific to Dbgk.
pub const STATUS_PORT_ALREADY_SET: u32 = 0xC000_0353;
pub const STATUS_DEBUGGER_INACTIVE: u32 = 0xC000_0354;

/// A debug event delivered through a `DebugObject`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DebugEvent {
	CreateProcess {
		process_id: u32,
		thread_id: u32,
		image_base: u64,
		start_address: u64,
		debug_info_offset: u32,
		debug_info_size: u32,
	},
	CreateThread {
		process_id: u32,
		thread_id: u32,
		start_address: u64,
	},
	ExitProcess {
		process_id: u32,
		thread_id: u32,
		exit_status: u32,
	},
	ExitThread {
		process_id: u32,
		thread_id: u32,
		exit_status: u32,
	},
	LoadDll {
		process_id: u32,
		thread_id: u32,
		base_of_dll: u64,
		name: String,
		debug_info_offset: u32,
		debug_info_size: u32,
	},
	UnloadDll {
		process_id: u32,
		thread_id: u32,
		base_of_dll: u64,
	},
	Exception {
		process_id: u32,
		thread_id: u32,
		exception_code: u32,
		exception_address: u64,
		first_chance: bool,
		parameters: Vec<u64>,
	},
}

impl DebugEvent {
	pub fn client_id(&self) -> (u32, u32) {
		match *self {
			Self::CreateProcess {
				process_id,
				thread_id,
				..
			}
			| Self::CreateThread {
				process_id,
				thread_id,
				..
			}
			| Self::ExitProcess {
				process_id,
				thread_id,
				..
			}
			| Self::ExitThread {
				process_id,
				thread_id,
				..
			}
			| Self::LoadDll {
				process_id,
				thread_id,
				..
			}
			| Self::UnloadDll {
				process_id,
				thread_id,
				..
			}
			| Self::Exception {
				process_id,
				thread_id,
				..
			} => (process_id, thread_id),
		}
	}
}

/// Queued debug event envelope returned by `nt_wait_for_debug_event`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DebugEventRecord {
	pub event_id: u64,
	pub process_id: u32,
	pub thread_id: u32,
	pub event: DebugEvent,
}

/// Resolution recorded when the debugger calls `nt_debug_continue`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DebugContinueResolution {
	pub event_id: u64,
	pub process_id: u32,
	pub thread_id: u32,
	pub continue_status: u32,
}

/// Kernel `DEBUG_OBJECT` storing pending events and attached processes.
#[derive(Debug, Clone)]
pub struct DebugObject {
	pub handle: u64,
	pub flags: u32,
	pub inactive: bool,
	pub attached_processes: BTreeSet<u32>,
	pub event_queue: VecDeque<DebugEventRecord>,
	/// Threads currently stopped waiting for `nt_debug_continue`: `(pid, tid) -> event_id`.
	pub pending_continues: BTreeMap<(u32, u32), u64>,
	/// Completed continue resolutions for inspection by the scheduler or caller.
	pub continue_history: Vec<DebugContinueResolution>,
}

impl DebugObject {
	pub fn new(handle: u64, flags: u32) -> Self {
		Self {
			handle,
			flags,
			inactive: false,
			attached_processes: BTreeSet::new(),
			event_queue: VecDeque::new(),
			pending_continues: BTreeMap::new(),
			continue_history: Vec::new(),
		}
	}

	pub fn kill_on_close(&self) -> bool {
		(self.flags & DEBUG_KILL_ON_CLOSE) != 0
	}

	pub fn pending_event_count(&self) -> usize {
		self.event_queue.len()
	}
}

/// Metadata tracked per debuggable process so attach can synthesize initial events.
#[derive(Debug, Clone)]
pub struct DebuggableProcess {
	pub process_id: u32,
	pub main_thread_id: u32,
	pub image_base: u64,
	pub start_address: u64,
	pub extra_threads: Vec<(u32, u64)>,
	pub loaded_dlls: Vec<(u64, String)>,
	pub debug_port: Option<u64>,
	pub terminated: bool,
}

/// Top-level Dbgk kernel debugging manager.
#[derive(Debug, Default)]
pub struct DbgkManager {
	next_handle: u64,
	next_event_id: u64,
	debug_objects: BTreeMap<u64, DebugObject>,
	processes: BTreeMap<u32, DebuggableProcess>,
}

impl DbgkManager {
	pub fn new() -> Self {
		Self {
			next_handle: 0x1000,
			next_event_id: 1,
			debug_objects: BTreeMap::new(),
			processes: BTreeMap::new(),
		}
	}

	/// Registers a process in the Dbgk process table so debuggers can attach to it.
	pub fn register_process(
		&mut self,
		process_id: u32,
		main_thread_id: u32,
		image_base: u64,
		start_address: u64,
	) {
		self.processes.insert(
			process_id,
			DebuggableProcess {
				process_id,
				main_thread_id,
				image_base,
				start_address,
				extra_threads: Vec::new(),
				loaded_dlls: Vec::new(),
				debug_port: None,
				terminated: false,
			},
		);
	}

	/// Adds a secondary thread to a registered process, emitting `CreateThread` if debugged.
	pub fn register_thread(&mut self, process_id: u32, thread_id: u32, start_address: u64) {
		let debug_port = if let Some(proc) = self.processes.get_mut(&process_id) {
			proc.extra_threads.push((thread_id, start_address));
			proc.debug_port
		} else {
			None
		};
		if let Some(handle) = debug_port {
			self.enqueue_event(
				handle,
				DebugEvent::CreateThread {
					process_id,
					thread_id,
					start_address,
				},
			);
		}
	}

	/// Records a DLL load on a process, emitting `LoadDll` if a debugger is attached.
	pub fn notify_load_dll(
		&mut self,
		process_id: u32,
		thread_id: u32,
		base_of_dll: u64,
		name: impl Into<String>,
	) {
		let name_str = name.into();
		let debug_port = if let Some(proc) = self.processes.get_mut(&process_id) {
			proc.loaded_dlls.push((base_of_dll, name_str.clone()));
			proc.debug_port
		} else {
			None
		};
		if let Some(handle) = debug_port {
			self.enqueue_event(
				handle,
				DebugEvent::LoadDll {
					process_id,
					thread_id,
					base_of_dll,
					name: name_str,
					debug_info_offset: 0,
					debug_info_size: 0,
				},
			);
		}
	}

	/// Records a DLL unload on a process, emitting `UnloadDll` if a debugger is attached.
	pub fn notify_unload_dll(&mut self, process_id: u32, thread_id: u32, base_of_dll: u64) {
		let debug_port = if let Some(proc) = self.processes.get_mut(&process_id) {
			proc.loaded_dlls.retain(|(base, _)| *base != base_of_dll);
			proc.debug_port
		} else {
			None
		};
		if let Some(handle) = debug_port {
			self.enqueue_event(
				handle,
				DebugEvent::UnloadDll {
					process_id,
					thread_id,
					base_of_dll,
				},
			);
		}
	}

	/// Emits an `ExitThread` event if the process is being debugged.
	pub fn notify_exit_thread(&mut self, process_id: u32, thread_id: u32, exit_status: u32) {
		let debug_port = self
			.processes
			.get_mut(&process_id)
			.and_then(|proc| {
				proc.extra_threads.retain(|(tid, _)| *tid != thread_id);
				proc.debug_port
			});
		if let Some(handle) = debug_port {
			self.enqueue_event(
				handle,
				DebugEvent::ExitThread {
					process_id,
					thread_id,
					exit_status,
				},
			);
		}
	}

	/// Emits an `ExitProcess` event if the process is being debugged.
	pub fn notify_exit_process(&mut self, process_id: u32, thread_id: u32, exit_status: u32) {
		let debug_port = self
			.processes
			.get_mut(&process_id)
			.and_then(|proc| {
				proc.terminated = true;
				proc.debug_port
			});
		if let Some(handle) = debug_port {
			self.enqueue_event(
				handle,
				DebugEvent::ExitProcess {
					process_id,
					thread_id,
					exit_status,
				},
			);
		}
	}

	/// `NtCreateDebugObject`: creates a new kernel `DebugObject` and returns its handle.
	pub fn nt_create_debug_object(&mut self, flags: u32) -> Result<u64, u32> {
		if (flags & !DEBUG_KILL_ON_CLOSE) != 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let handle = self.next_handle;
		self.next_handle += 4;
		self.debug_objects
			.insert(handle, DebugObject::new(handle, flags));
		Ok(handle)
	}

	/// `NtDebugActiveProcess`: attaches a debug object to an active process and synthesizes
	/// initial `CreateProcess`, `CreateThread`, and `LoadDll` events.
	pub fn nt_debug_active_process(
		&mut self,
		process_id: u32,
		debug_object_handle: u64,
	) -> Result<(), u32> {
		let dbg = self
			.debug_objects
			.get(&debug_object_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		if dbg.inactive {
			return Err(STATUS_DEBUGGER_INACTIVE);
		}

		let proc = self
			.processes
			.get_mut(&process_id)
			.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		if proc.terminated {
			return Err(STATUS_ACCESS_DENIED);
		}
		if proc.debug_port.is_some() {
			return Err(STATUS_PORT_ALREADY_SET);
		}

		proc.debug_port = Some(debug_object_handle);
		let main_tid = proc.main_thread_id;
		let image_base = proc.image_base;
		let start_address = proc.start_address;
		let extra_threads = proc.extra_threads.clone();
		let loaded_dlls = proc.loaded_dlls.clone();

		if let Some(dbg_mut) = self.debug_objects.get_mut(&debug_object_handle) {
			dbg_mut.attached_processes.insert(process_id);
		}

		// Synthesize initial attach events matching DbgkpPostFakeProcessCreateMessages.
		self.enqueue_event(
			debug_object_handle,
			DebugEvent::CreateProcess {
				process_id,
				thread_id: main_tid,
				image_base,
				start_address,
				debug_info_offset: 0,
				debug_info_size: 0,
			},
		);
		for (tid, addr) in extra_threads {
			self.enqueue_event(
				debug_object_handle,
				DebugEvent::CreateThread {
					process_id,
					thread_id: tid,
					start_address: addr,
				},
			);
		}
		for (base, name) in loaded_dlls {
			self.enqueue_event(
				debug_object_handle,
				DebugEvent::LoadDll {
					process_id,
					thread_id: main_tid,
					base_of_dll: base,
					name,
					debug_info_offset: 0,
					debug_info_size: 0,
				},
			);
		}

		Ok(())
	}

	/// `NtRemoveProcessDebug`: detaches a process from its debug object.
	pub fn nt_remove_process_debug(
		&mut self,
		process_id: u32,
		debug_object_handle: u64,
	) -> Result<(), u32> {
		let dbg = self
			.debug_objects
			.get_mut(&debug_object_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		let proc = self
			.processes
			.get_mut(&process_id)
			.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		if proc.debug_port != Some(debug_object_handle) {
			return Err(STATUS_PORT_DISCONNECTED);
		}
		proc.debug_port = None;
		dbg.attached_processes.remove(&process_id);
		dbg.event_queue.retain(|ev| ev.process_id != process_id);
		dbg.pending_continues.retain(|&(pid, _), _| pid != process_id);
		Ok(())
	}

	/// `NtWaitForDebugEvent`: dequeues the next pending debug event from `debug_object_handle`
	/// and records its `(process_id, thread_id)` as awaiting `nt_debug_continue`.
	pub fn nt_wait_for_debug_event(
		&mut self,
		debug_object_handle: u64,
		_alertable: bool,
	) -> Result<Option<DebugEventRecord>, u32> {
		let dbg = self
			.debug_objects
			.get_mut(&debug_object_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		if dbg.inactive {
			return Err(STATUS_DEBUGGER_INACTIVE);
		}
		let Some(record) = dbg.event_queue.pop_front() else {
			return Ok(None);
		};
		dbg.pending_continues
			.insert((record.process_id, record.thread_id), record.event_id);
		Ok(Some(record))
	}

	/// `NtDebugContinue`: resumes a thread stopped on a debug event with a valid DBG_* status.
	pub fn nt_debug_continue(
		&mut self,
		debug_object_handle: u64,
		process_id: u32,
		thread_id: u32,
		continue_status: u32,
	) -> Result<u32, u32> {
		let valid = matches!(
			continue_status,
			DBG_CONTINUE | DBG_EXCEPTION_HANDLED | DBG_EXCEPTION_NOT_HANDLED | DBG_REPLY_LATER
		);
		if !valid {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let dbg = self
			.debug_objects
			.get_mut(&debug_object_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		let event_id = dbg
			.pending_continues
			.remove(&(process_id, thread_id))
			.ok_or(STATUS_INVALID_PARAMETER)?;
		dbg.continue_history.push(DebugContinueResolution {
			event_id,
			process_id,
			thread_id,
			continue_status,
		});
		Ok(STATUS_SUCCESS)
	}

	/// `DbgkForwardException`: forwards a user-mode or second-chance exception to the
	/// process's attached debug object. Returns `true` if a debugger received the event.
	pub fn dbgk_forward_exception(
		&mut self,
		process_id: u32,
		thread_id: u32,
		exception_code: u32,
		exception_address: u64,
		first_chance: bool,
		parameters: Vec<u64>,
	) -> bool {
		let Some(handle) = self
			.processes
			.get(&process_id)
			.and_then(|proc| proc.debug_port)
		else {
			return false;
		};
		let active = self
			.debug_objects
			.get(&handle)
			.map(|d| !d.inactive)
			.unwrap_or(false);
		if !active {
			return false;
		}
		self.enqueue_event(
			handle,
			DebugEvent::Exception {
				process_id,
				thread_id,
				exception_code,
				exception_address,
				first_chance,
				parameters,
			},
		);
		true
	}

	/// Closes a debug object, detaching all processes and terminating them if
	/// `DEBUG_KILL_ON_CLOSE` was set.
	pub fn close_debug_object(&mut self, debug_object_handle: u64) -> Result<Vec<u32>, u32> {
		let mut dbg = self
			.debug_objects
			.remove(&debug_object_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		dbg.inactive = true;
		let kill = dbg.kill_on_close();
		let mut killed_pids = Vec::new();
		for pid in dbg.attached_processes {
			if let Some(proc) = self.processes.get_mut(&pid) {
				proc.debug_port = None;
				if kill && !proc.terminated {
					proc.terminated = true;
					killed_pids.push(pid);
				}
			}
		}
		Ok(killed_pids)
	}

	pub fn debug_object(&self, handle: u64) -> Option<&DebugObject> {
		self.debug_objects.get(&handle)
	}

	pub fn process(&self, pid: u32) -> Option<&DebuggableProcess> {
		self.processes.get(&pid)
	}

	fn enqueue_event(&mut self, debug_object_handle: u64, event: DebugEvent) {
		let (process_id, thread_id) = event.client_id();
		let event_id = self.next_event_id;
		self.next_event_id += 1;
		if let Some(dbg) = self.debug_objects.get_mut(&debug_object_handle) {
			if !dbg.inactive {
				dbg.event_queue.push_back(DebugEventRecord {
					event_id,
					process_id,
					thread_id,
					event,
				});
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn dbgk_attach_synthesizes_initial_events_and_wait_continue_roundtrip() {
		let mut dbgk = DbgkManager::new();
		dbgk.register_process(100, 104, 0x0040_0000, 0x0040_1000);
		dbgk.register_thread(100, 108, 0x0040_2000);
		dbgk.notify_load_dll(100, 104, 0x7FF0_0000, "ntdll.dll");

		let h_dbg = dbgk.nt_create_debug_object(DEBUG_KILL_ON_CLOSE).unwrap();
		dbgk.nt_debug_active_process(100, h_dbg).unwrap();

		// Double attach must fail with STATUS_PORT_ALREADY_SET.
		assert_eq!(
			dbgk.nt_debug_active_process(100, h_dbg),
			Err(STATUS_PORT_ALREADY_SET)
		);

		// 1. CreateProcess
		let ev1 = dbgk.nt_wait_for_debug_event(h_dbg, false).unwrap().unwrap();
		assert!(matches!(
			ev1.event,
			DebugEvent::CreateProcess {
				process_id: 100,
				thread_id: 104,
				image_base: 0x0040_0000,
				..
			}
		));
		assert_eq!(
			dbgk.nt_debug_continue(h_dbg, 100, 104, DBG_CONTINUE).unwrap(),
			STATUS_SUCCESS
		);

		// 2. CreateThread
		let ev2 = dbgk.nt_wait_for_debug_event(h_dbg, false).unwrap().unwrap();
		assert!(matches!(
			ev2.event,
			DebugEvent::CreateThread {
				process_id: 100,
				thread_id: 108,
				..
			}
		));
		dbgk.nt_debug_continue(h_dbg, 100, 108, DBG_CONTINUE)
			.unwrap();

		// 3. LoadDll
		let ev3 = dbgk.nt_wait_for_debug_event(h_dbg, false).unwrap().unwrap();
		assert!(matches!(
			ev3.event,
			DebugEvent::LoadDll {
				base_of_dll: 0x7FF0_0000,
				..
			}
		));
		dbgk.nt_debug_continue(h_dbg, 100, 104, DBG_CONTINUE)
			.unwrap();

		// Queue is now empty.
		assert!(dbgk.nt_wait_for_debug_event(h_dbg, false).unwrap().is_none());
	}

	#[test]
	fn dbgk_forward_exception_unload_exit_and_kill_on_close() {
		let mut dbgk = DbgkManager::new();
		dbgk.register_process(200, 204, 0x1000_0000, 0x1000_1234);

		// Unattached process does not forward exceptions.
		assert!(!dbgk.dbgk_forward_exception(200, 204, 0x8000_0003, 0x1000_1234, true, vec![]));

		let h_dbg = dbgk.nt_create_debug_object(DEBUG_KILL_ON_CLOSE).unwrap();
		dbgk.nt_debug_active_process(200, h_dbg).unwrap();
		let _ = dbgk.nt_wait_for_debug_event(h_dbg, false).unwrap();
		dbgk.nt_debug_continue(h_dbg, 200, 204, DBG_CONTINUE)
			.unwrap();

		// Forward first-chance breakpoint exception.
		assert!(dbgk.dbgk_forward_exception(
			200,
			204,
			0x8000_0003,
			0x1000_1234,
			true,
			vec![0xDEAD]
		));
		let ex = dbgk.nt_wait_for_debug_event(h_dbg, false).unwrap().unwrap();
		assert!(matches!(
			ex.event,
			DebugEvent::Exception {
				exception_code: 0x8000_0003,
				first_chance: true,
				..
			}
		));
		// Invalid continue status is rejected.
		assert_eq!(
			dbgk.nt_debug_continue(h_dbg, 200, 204, 0x1234_5678),
			Err(STATUS_INVALID_PARAMETER)
		);
		dbgk.nt_debug_continue(h_dbg, 200, 204, DBG_EXCEPTION_NOT_HANDLED)
			.unwrap();

		// UnloadDll + ExitThread + ExitProcess notifications.
		dbgk.notify_unload_dll(200, 204, 0x7FF0_0000);
		dbgk.notify_exit_thread(200, 208, 0);
		assert!(matches!(
			dbgk.nt_wait_for_debug_event(h_dbg, false).unwrap().unwrap().event,
			DebugEvent::UnloadDll { .. }
		));
		assert!(matches!(
			dbgk.nt_wait_for_debug_event(h_dbg, false).unwrap().unwrap().event,
			DebugEvent::ExitThread { .. }
		));

		// Closing with DEBUG_KILL_ON_CLOSE terminates attached process.
		let killed = dbgk.close_debug_object(h_dbg).unwrap();
		assert_eq!(killed, vec![200]);
		assert!(dbgk.process(200).unwrap().terminated);
	}
}
