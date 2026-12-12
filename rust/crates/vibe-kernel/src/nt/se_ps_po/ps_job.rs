//! NT Process, Thread, and Job Object Manager (`Ps*` and `Nt*JobObject`).
//!
//! Tracks `EProcess` and `EThread` blocks, parent process inheritance (token, session,
//! and job membership), memory and CPU accounting, and `JobObject` quota enforcement
//! including `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` cascading termination.

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_ACCESS_DENIED, STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER,
	STATUS_OBJECT_NAME_COLLISION, STATUS_OBJECT_NAME_NOT_FOUND,
};

use super::security::{AccessToken, TokenType};

pub const STATUS_QUOTA_EXCEEDED: u32 = 0xC000_0044;
pub const STATUS_PROCESS_IS_TERMINATING: u32 = 0xC000_010A;

// ---- Job Object Limit Flags ----------------------------------------------------------

pub const JOB_OBJECT_LIMIT_WORKINGSET: u32 = 0x0000_0001;
pub const JOB_OBJECT_LIMIT_PROCESS_TIME: u32 = 0x0000_0002;
pub const JOB_OBJECT_LIMIT_JOB_TIME: u32 = 0x0000_0004;
pub const JOB_OBJECT_LIMIT_ACTIVE_PROCESS: u32 = 0x0000_0008;
pub const JOB_OBJECT_LIMIT_PRIORITY_CLASS: u32 = 0x0000_0020;
pub const JOB_OBJECT_LIMIT_PROCESS_MEMORY: u32 = 0x0000_0100;
pub const JOB_OBJECT_LIMIT_JOB_MEMORY: u32 = 0x0000_0200;
pub const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;
pub const JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK: u32 = 0x0000_1000;
pub const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

pub const PROCESS_PRIORITY_CLASS_NORMAL: u32 = 2;

// ---- Process & Thread structures -----------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessState {
	Running,
	Suspended,
	Terminated(u32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThreadState {
	Ready,
	Running,
	Waiting,
	Suspended,
	Terminated(u32),
}

#[derive(Debug, Clone)]
pub struct EThread {
	pub tid: u64,
	pub pid: u64,
	pub start_address: u64,
	pub teb_base: u64,
	pub priority: i8,
	pub state: ThreadState,
	pub cpu_time_100ns: u64,
	pub impersonation_token: Option<AccessToken>,
}

#[derive(Debug, Clone)]
pub struct EProcess {
	pub pid: u64,
	pub parent_pid: u64,
	pub image_name: String,
	pub session_id: u32,
	pub peb_base: u64,
	pub handle_table_id: u64,
	pub token: AccessToken,
	pub job_id: Option<u64>,
	pub state: ProcessState,
	pub exit_code: Option<u32>,
	pub commit_bytes: u64,
	pub peak_commit_bytes: u64,
	pub cpu_time_100ns: u64,
	pub threads: Vec<u64>,
	pub priority_class: u32,
}

impl EProcess {
	pub fn is_alive(&self) -> bool {
		!matches!(self.state, ProcessState::Terminated(_))
	}
}

// ---- Job Object structures -----------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct JobLimits {
	pub limit_flags: u32,
	pub active_process_limit: Option<u32>,
	pub per_process_user_time_limit_100ns: Option<u64>,
	pub per_job_user_time_limit_100ns: Option<u64>,
	pub process_memory_limit_bytes: Option<u64>,
	pub job_memory_limit_bytes: Option<u64>,
	pub priority_class: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct JobObject {
	pub job_id: u64,
	pub name: Option<String>,
	pub limits: JobLimits,
	pub member_pids: Vec<u64>,
	pub total_processes: u64,
	pub total_terminated_processes: u64,
	pub total_user_time_100ns: u64,
	pub peak_job_memory_bytes: u64,
	pub open_handles: u32,
	pub closed: bool,
}

impl JobObject {
	pub fn has_flag(&self, flag: u32) -> bool {
		(self.limits.limit_flags & flag) != 0
	}
}

// ---- PsManager -----------------------------------------------------------------------

pub struct PsManager {
	processes: BTreeMap<u64, EProcess>,
	threads: BTreeMap<u64, EThread>,
	jobs: BTreeMap<u64, JobObject>,
	next_pid: u64,
	next_tid: u64,
	next_job_id: u64,
	next_token_id: u64,
	next_handle_table_id: u64,
	next_peb_base: u64,
	next_teb_base: u64,
}

impl Default for PsManager {
	fn default() -> Self {
		Self::new()
	}
}

impl PsManager {
	pub fn new() -> Self {
		let mut mgr = Self {
			processes: BTreeMap::new(),
			threads: BTreeMap::new(),
			jobs: BTreeMap::new(),
			next_pid: 4,
			next_tid: 4,
			next_job_id: 1,
			next_token_id: 100,
			next_handle_table_id: 1,
			next_peb_base: 0x0000_0000_7FF0_0000,
			next_teb_base: 0x0000_0000_7FE0_0000,
		};
		// Seed PID 4 ("System") as the initial NT System process.
		let _ = mgr.ps_create_process(None, "System", Some(AccessToken::system()), Some(0));
		mgr
	}

	fn alloc_pid(&mut self) -> u64 {
		let pid = self.next_pid;
		self.next_pid += 4;
		pid
	}

	fn alloc_tid(&mut self) -> u64 {
		let tid = self.next_tid;
		self.next_tid += 4;
		tid
	}

	fn alloc_token_id(&mut self) -> u64 {
		let id = self.next_token_id;
		self.next_token_id += 1;
		id
	}

	/// Creates a new `EProcess` and its initial thread.
	///
	/// Inherits `session_id`, a duplicated primary `AccessToken`, and `job_id` from `parent_pid`
	/// when present (unless overridden or the parent's job has `SILENT_BREAKAWAY_OK`).
	pub fn ps_create_process(
		&mut self,
		parent_pid: Option<u64>,
		image_name: &str,
		token: Option<AccessToken>,
		session_id: Option<u32>,
	) -> Result<u64, u32> {
		let (inherited_session, inherited_token, inherited_job, resolved_parent) =
			if let Some(ppid) = parent_pid {
				let parent = self
					.processes
					.get(&ppid)
					.ok_or(STATUS_INVALID_PARAMETER)?;
				if !parent.is_alive() {
					return Err(STATUS_PROCESS_IS_TERMINATING);
				}
				let job = match parent.job_id {
					Some(jid) => {
						let silent = self
							.jobs
							.get(&jid)
							.is_some_and(|j| j.has_flag(JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK));
						if silent { None } else { Some(jid) }
					}
					None => None,
				};
				(parent.session_id, Some(parent.token.clone()), job, ppid)
			} else {
				(0, None, None, 0)
			};

		// Enforce job active process limit before creating the child process.
		if let Some(jid) = inherited_job {
			self.check_job_admit_process(jid, 0)?;
		}

		let final_token = match token {
			Some(t) => t,
			None => match inherited_token {
				Some(pt) => {
					let tid = self.alloc_token_id();
					pt.duplicate(TokenType::Primary, tid)?
				}
				None => AccessToken::system(),
			},
		};

		let pid = self.alloc_pid();
		let peb_base = self.next_peb_base;
		self.next_peb_base += 0x1000;
		let handle_table_id = self.next_handle_table_id;
		self.next_handle_table_id += 1;

		let priority_class = inherited_job
			.and_then(|jid| self.jobs.get(&jid))
			.filter(|j| j.has_flag(JOB_OBJECT_LIMIT_PRIORITY_CLASS))
			.and_then(|j| j.limits.priority_class)
			.unwrap_or(PROCESS_PRIORITY_CLASS_NORMAL);

		let proc_entry = EProcess {
			pid,
			parent_pid: resolved_parent,
			image_name: image_name.to_string(),
			session_id: session_id.unwrap_or(inherited_session),
			peb_base,
			handle_table_id,
			token: final_token,
			job_id: inherited_job,
			state: ProcessState::Running,
			exit_code: None,
			commit_bytes: 0,
			peak_commit_bytes: 0,
			cpu_time_100ns: 0,
			threads: Vec::new(),
			priority_class,
		};
		self.processes.insert(pid, proc_entry);

		if let Some(jid) = inherited_job {
			if let Some(job) = self.jobs.get_mut(&jid) {
				job.member_pids.push(pid);
				job.total_processes += 1;
			}
		}

		// Create the initial main thread for the process.
		let _ = self.ps_create_thread(pid, 0)?;
		Ok(pid)
	}

	/// Creates a thread in an existing active process.
	pub fn ps_create_thread(&mut self, pid: u64, start_address: u64) -> Result<u64, u32> {
		let proc_alive = self
			.processes
			.get(&pid)
			.ok_or(STATUS_INVALID_PARAMETER)?
			.is_alive();
		if !proc_alive {
			return Err(STATUS_PROCESS_IS_TERMINATING);
		}
		let tid = self.alloc_tid();
		let teb_base = self.next_teb_base;
		self.next_teb_base += 0x1000;
		self.threads.insert(
			tid,
			EThread {
				tid,
				pid,
				start_address,
				teb_base,
				priority: 8,
				state: ThreadState::Ready,
				cpu_time_100ns: 0,
				impersonation_token: None,
			},
		);
		if let Some(proc_entry) = self.processes.get_mut(&pid) {
			proc_entry.threads.push(tid);
		}
		Ok(tid)
	}

	/// Looks up a process by PID (`PsLookupProcessByProcessId`).
	pub fn ps_lookup_process_by_pid(&self, pid: u64) -> Option<&EProcess> {
		self.processes.get(&pid)
	}

	pub fn ps_lookup_process_by_pid_mut(&mut self, pid: u64) -> Option<&mut EProcess> {
		self.processes.get_mut(&pid)
	}

	pub fn ps_lookup_thread_by_tid(&self, tid: u64) -> Option<&EThread> {
		self.threads.get(&tid)
	}

	/// Terminates a process and all of its threads, recording `exit_code`.
	pub fn ps_terminate_process(&mut self, pid: u64, exit_code: u32) -> Result<(), u32> {
		let (thread_ids, job_id) = {
			let proc_entry = self
				.processes
				.get_mut(&pid)
				.ok_or(STATUS_INVALID_PARAMETER)?;
			if !proc_entry.is_alive() {
				return Ok(());
			}
			proc_entry.state = ProcessState::Terminated(exit_code);
			proc_entry.exit_code = Some(exit_code);
			proc_entry.commit_bytes = 0;
			(proc_entry.threads.clone(), proc_entry.job_id)
		};

		for tid in thread_ids {
			if let Some(th) = self.threads.get_mut(&tid) {
				th.state = ThreadState::Terminated(exit_code);
			}
		}

		if let Some(jid) = job_id {
			if let Some(job) = self.jobs.get_mut(&jid) {
				job.total_terminated_processes += 1;
			}
		}
		Ok(())
	}

	/// Charges or releases committed virtual memory for `pid`, enforcing per-process and
	/// per-job memory limits.
	pub fn ps_charge_memory(&mut self, pid: u64, delta_bytes: i64) -> Result<(), u32> {
		let (current_commit, job_id) = {
			let p = self
				.processes
				.get(&pid)
				.ok_or(STATUS_INVALID_PARAMETER)?;
			if !p.is_alive() {
				return Err(STATUS_PROCESS_IS_TERMINATING);
			}
			(p.commit_bytes, p.job_id)
		};

		let new_commit = if delta_bytes >= 0 {
			current_commit.saturating_add(delta_bytes as u64)
		} else {
			current_commit.saturating_sub(delta_bytes.unsigned_abs())
		};

		if delta_bytes > 0 {
			if let Some(jid) = job_id {
				let job = self.jobs.get(&jid).ok_or(STATUS_INVALID_HANDLE)?;
				if job.has_flag(JOB_OBJECT_LIMIT_PROCESS_MEMORY) {
					if let Some(limit) = job.limits.process_memory_limit_bytes {
						if new_commit > limit {
							return Err(STATUS_QUOTA_EXCEEDED);
						}
					}
				}
				if job.has_flag(JOB_OBJECT_LIMIT_JOB_MEMORY) {
					if let Some(limit) = job.limits.job_memory_limit_bytes {
						let current_job_mem = self.job_active_memory_bytes(jid);
						let projected = current_job_mem
							.saturating_sub(current_commit)
							.saturating_add(new_commit);
						if projected > limit {
							return Err(STATUS_QUOTA_EXCEEDED);
						}
					}
				}
			}
		}

		if let Some(p) = self.processes.get_mut(&pid) {
			p.commit_bytes = new_commit;
			if new_commit > p.peak_commit_bytes {
				p.peak_commit_bytes = new_commit;
			}
		}

		if let Some(jid) = job_id {
			let total_mem = self.job_active_memory_bytes(jid);
			if let Some(job) = self.jobs.get_mut(&jid) {
				if total_mem > job.peak_job_memory_bytes {
					job.peak_job_memory_bytes = total_mem;
				}
			}
		}

		Ok(())
	}

	/// Accounts CPU time (in 100ns units) to `pid`, enforcing per-process and per-job CPU limits.
	/// If a limit is breached, the offending process (or entire job) is terminated with
	/// `STATUS_QUOTA_EXCEEDED`.
	pub fn ps_account_cpu_time(&mut self, pid: u64, delta_100ns: u64) -> Result<(), u32> {
		let (new_proc_time, job_id) = {
			let p = self
				.processes
				.get_mut(&pid)
				.ok_or(STATUS_INVALID_PARAMETER)?;
			if !p.is_alive() {
				return Err(STATUS_PROCESS_IS_TERMINATING);
			}
			p.cpu_time_100ns = p.cpu_time_100ns.saturating_add(delta_100ns);
			(p.cpu_time_100ns, p.job_id)
		};

		if let Some(jid) = job_id {
			let (proc_exceeded, job_exceeded) = {
				let job = self.jobs.get_mut(&jid).ok_or(STATUS_INVALID_HANDLE)?;
				job.total_user_time_100ns = job.total_user_time_100ns.saturating_add(delta_100ns);
				let p_over = job.has_flag(JOB_OBJECT_LIMIT_PROCESS_TIME)
					&& job
						.limits
						.per_process_user_time_limit_100ns
						.is_some_and(|lim| new_proc_time > lim);
				let j_over = job.has_flag(JOB_OBJECT_LIMIT_JOB_TIME)
					&& job
						.limits
						.per_job_user_time_limit_100ns
						.is_some_and(|lim| job.total_user_time_100ns > lim);
				(p_over, j_over)
			};

			if job_exceeded {
				let _ = self.nt_terminate_job_object(jid, STATUS_QUOTA_EXCEEDED);
				return Err(STATUS_QUOTA_EXCEEDED);
			}
			if proc_exceeded {
				let _ = self.ps_terminate_process(pid, STATUS_QUOTA_EXCEEDED);
				return Err(STATUS_QUOTA_EXCEEDED);
			}
		}

		Ok(())
	}

	// ---- Job Object NT APIs ----------------------------------------------------------

	/// Creates a new `JobObject` (`NtCreateJobObject`).
	pub fn nt_create_job_object(&mut self, name: Option<&str>) -> Result<u64, u32> {
		if let Some(n) = name {
			let exists = self
				.jobs
				.values()
				.any(|j| !j.closed && j.name.as_deref().is_some_and(|jn| jn.eq_ignore_ascii_case(n)));
			if exists {
				return Err(STATUS_OBJECT_NAME_COLLISION);
			}
		}
		let job_id = self.next_job_id;
		self.next_job_id += 1;
		self.jobs.insert(
			job_id,
			JobObject {
				job_id,
				name: name.map(|s| s.to_string()),
				limits: JobLimits::default(),
				member_pids: Vec::new(),
				total_processes: 0,
				total_terminated_processes: 0,
				total_user_time_100ns: 0,
				peak_job_memory_bytes: 0,
				open_handles: 1,
				closed: false,
			},
		);
		Ok(job_id)
	}

	/// Opens an additional handle to an existing `JobObject`.
	pub fn nt_open_job_object(&mut self, job_id: u64) -> Result<u64, u32> {
		let job = self.jobs.get_mut(&job_id).ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		if job.closed {
			return Err(STATUS_INVALID_HANDLE);
		}
		job.open_handles += 1;
		Ok(job_id)
	}

	/// Looks up a `JobObject` by ID.
	pub fn lookup_job(&self, job_id: u64) -> Option<&JobObject> {
		self.jobs.get(&job_id)
	}

	/// Configures limits on a `JobObject` (`NtSetInformationJobObject`).
	pub fn nt_set_information_job_object(
		&mut self,
		job_id: u64,
		limits: JobLimits,
	) -> Result<(), u32> {
		let member_pids = {
			let job = self.jobs.get_mut(&job_id).ok_or(STATUS_INVALID_HANDLE)?;
			if job.closed {
				return Err(STATUS_INVALID_HANDLE);
			}
			job.limits = limits.clone();
			job.member_pids.clone()
		};

		if (limits.limit_flags & JOB_OBJECT_LIMIT_PRIORITY_CLASS) != 0 {
			if let Some(prio) = limits.priority_class {
				for pid in member_pids {
					if let Some(p) = self.processes.get_mut(&pid) {
						if p.is_alive() {
							p.priority_class = prio;
						}
					}
				}
			}
		}
		Ok(())
	}

	/// Assigns an active process to a `JobObject` (`NtAssignProcessToJobObject`).
	pub fn nt_assign_process_to_job_object(&mut self, job_id: u64, pid: u64) -> Result<(), u32> {
		let (existing_job, proc_commit) = {
			let p = self
				.processes
				.get(&pid)
				.ok_or(STATUS_INVALID_PARAMETER)?;
			if !p.is_alive() {
				return Err(STATUS_PROCESS_IS_TERMINATING);
			}
			(p.job_id, p.commit_bytes)
		};

		if existing_job.is_some() {
			return Err(STATUS_ACCESS_DENIED);
		}

		self.check_job_admit_process(job_id, proc_commit)?;

		let job_prio = self
			.jobs
			.get(&job_id)
			.filter(|j| j.has_flag(JOB_OBJECT_LIMIT_PRIORITY_CLASS))
			.and_then(|j| j.limits.priority_class);

		if let Some(p) = self.processes.get_mut(&pid) {
			p.job_id = Some(job_id);
			if let Some(prio) = job_prio {
				p.priority_class = prio;
			}
		}

		if let Some(job) = self.jobs.get_mut(&job_id) {
			job.member_pids.push(pid);
			job.total_processes += 1;
		}
		Ok(())
	}

	/// Terminates every active process currently associated with `job_id` (`NtTerminateJobObject`).
	/// Returns the number of processes terminated.
	pub fn nt_terminate_job_object(&mut self, job_id: u64, exit_code: u32) -> Result<usize, u32> {
		let pids = {
			let job = self.jobs.get(&job_id).ok_or(STATUS_INVALID_HANDLE)?;
			job.member_pids.clone()
		};
		let mut terminated = 0usize;
		for pid in pids {
			let alive = self.processes.get(&pid).is_some_and(|p| p.is_alive());
			if alive {
				self.ps_terminate_process(pid, exit_code)?;
				terminated += 1;
			}
		}
		Ok(terminated)
	}

	/// Closes a handle to `job_id`. When the last handle closes and
	/// `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` is active, terminates all processes in the job.
	pub fn nt_close_job_object(&mut self, job_id: u64) -> Result<usize, u32> {
		let (should_kill, now_closed) = {
			let job = self.jobs.get_mut(&job_id).ok_or(STATUS_INVALID_HANDLE)?;
			if job.closed || job.open_handles == 0 {
				return Err(STATUS_INVALID_HANDLE);
			}
			job.open_handles -= 1;
			if job.open_handles == 0 {
				job.closed = true;
				(job.has_flag(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE), true)
			} else {
				(false, false)
			}
		};

		if now_closed && should_kill {
			self.nt_terminate_job_object(job_id, STATUS_PROCESS_IS_TERMINATING)
		} else {
			Ok(0)
		}
	}

	/// Counts currently alive processes in `job_id`.
	pub fn job_active_process_count(&self, job_id: u64) -> u32 {
		let Some(job) = self.jobs.get(&job_id) else {
			return 0;
		};
		job.member_pids
			.iter()
			.filter(|pid| self.processes.get(pid).is_some_and(|p| p.is_alive()))
			.count() as u32
	}

	/// Sums currently committed bytes across alive processes in `job_id`.
	pub fn job_active_memory_bytes(&self, job_id: u64) -> u64 {
		let Some(job) = self.jobs.get(&job_id) else {
			return 0;
		};
		job.member_pids
			.iter()
			.filter_map(|pid| self.processes.get(pid))
			.filter(|p| p.is_alive())
			.map(|p| p.commit_bytes)
			.fold(0u64, |acc, b| acc.saturating_add(b))
	}

	fn check_job_admit_process(&self, job_id: u64, incoming_commit: u64) -> Result<(), u32> {
		let job = self.jobs.get(&job_id).ok_or(STATUS_INVALID_HANDLE)?;
		if job.closed {
			return Err(STATUS_INVALID_HANDLE);
		}
		if job.has_flag(JOB_OBJECT_LIMIT_ACTIVE_PROCESS) {
			if let Some(limit) = job.limits.active_process_limit {
				if self.job_active_process_count(job_id) >= limit {
					return Err(STATUS_QUOTA_EXCEEDED);
				}
			}
		}
		if job.has_flag(JOB_OBJECT_LIMIT_PROCESS_MEMORY) {
			if let Some(limit) = job.limits.process_memory_limit_bytes {
				if incoming_commit > limit {
					return Err(STATUS_QUOTA_EXCEEDED);
				}
			}
		}
		if job.has_flag(JOB_OBJECT_LIMIT_JOB_MEMORY) {
			if let Some(limit) = job.limits.job_memory_limit_bytes {
				let current = self.job_active_memory_bytes(job_id);
				if current.saturating_add(incoming_commit) > limit {
					return Err(STATUS_QUOTA_EXCEEDED);
				}
			}
		}
		Ok(())
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::se_ps_po::security::Sid;

	#[test]
	fn process_inheritance_and_lookup() {
		let mut ps = PsManager::new();
		let user_tok = AccessToken::standard_user(Sid::from_sddl("S-1-5-21-1-2-3-1001").unwrap());
		let parent = ps
			.ps_create_process(Some(4), "explorer.exe", Some(user_tok), Some(1))
			.unwrap();
		let child = ps
			.ps_create_process(Some(parent), "notepad.exe", None, None)
			.unwrap();

		let child_proc = ps.ps_lookup_process_by_pid(child).unwrap();
		assert_eq!(child_proc.parent_pid, parent);
		assert_eq!(child_proc.session_id, 1);
		assert_eq!(child_proc.threads.len(), 1);
		assert_eq!(
			child_proc.token.user,
			ps.ps_lookup_process_by_pid(parent).unwrap().token.user
		);

		ps.ps_terminate_process(child, 42).unwrap();
		let dead = ps.ps_lookup_process_by_pid(child).unwrap();
		assert!(!dead.is_alive());
		assert_eq!(dead.exit_code, Some(42));
	}

	#[test]
	fn job_object_active_process_memory_and_cpu_limits() {
		let mut ps = PsManager::new();
		let job = ps.nt_create_job_object(Some("SandboxJob")).unwrap();
		ps.nt_set_information_job_object(
			job,
			JobLimits {
				limit_flags: JOB_OBJECT_LIMIT_ACTIVE_PROCESS
					| JOB_OBJECT_LIMIT_JOB_MEMORY
					| JOB_OBJECT_LIMIT_PROCESS_TIME,
				active_process_limit: Some(2),
				per_process_user_time_limit_100ns: Some(1_000_000),
				job_memory_limit_bytes: Some(4 * 1024 * 1024),
				..JobLimits::default()
			},
		)
		.unwrap();

		let p1 = ps.ps_create_process(Some(4), "worker1.exe", None, None).unwrap();
		ps.nt_assign_process_to_job_object(job, p1).unwrap();

		// Child inherits job membership (2nd active process).
		let p2 = ps.ps_create_process(Some(p1), "worker2.exe", None, None).unwrap();
		assert_eq!(ps.ps_lookup_process_by_pid(p2).unwrap().job_id, Some(job));

		// 3rd process is rejected by active_process_limit = 2.
		let err = ps.ps_create_process(Some(p1), "worker3.exe", None, None).unwrap_err();
		assert_eq!(err, STATUS_QUOTA_EXCEEDED);

		// Memory commit enforcement across the job.
		ps.ps_charge_memory(p1, 3 * 1024 * 1024).unwrap();
		let mem_err = ps.ps_charge_memory(p2, 2 * 1024 * 1024).unwrap_err();
		assert_eq!(mem_err, STATUS_QUOTA_EXCEEDED);

		// CPU time limit terminates offending process.
		ps.ps_account_cpu_time(p1, 600_000).unwrap();
		let cpu_err = ps.ps_account_cpu_time(p1, 500_000).unwrap_err();
		assert_eq!(cpu_err, STATUS_QUOTA_EXCEEDED);
		assert!(!ps.ps_lookup_process_by_pid(p1).unwrap().is_alive());
		assert!(ps.ps_lookup_process_by_pid(p2).unwrap().is_alive());
	}

	#[test]
	fn job_object_kill_on_close_cascades_to_all_children() {
		let mut ps = PsManager::new();
		let job = ps.nt_create_job_object(None).unwrap();
		ps.nt_set_information_job_object(
			job,
			JobLimits {
				limit_flags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
				..JobLimits::default()
			},
		)
		.unwrap();

		let p1 = ps.ps_create_process(Some(4), "parent.exe", None, None).unwrap();
		ps.nt_assign_process_to_job_object(job, p1).unwrap();
		let p2 = ps.ps_create_process(Some(p1), "child.exe", None, None).unwrap();

		// Duplicate job handle; closing first handle must NOT kill yet.
		ps.nt_open_job_object(job).unwrap();
		assert_eq!(ps.nt_close_job_object(job).unwrap(), 0);
		assert!(ps.ps_lookup_process_by_pid(p1).unwrap().is_alive());
		assert!(ps.ps_lookup_process_by_pid(p2).unwrap().is_alive());

		// Closing final handle cascades termination to both processes.
		assert_eq!(ps.nt_close_job_object(job).unwrap(), 2);
		assert!(!ps.ps_lookup_process_by_pid(p1).unwrap().is_alive());
		assert!(!ps.ps_lookup_process_by_pid(p2).unwrap().is_alive());
	}
}
