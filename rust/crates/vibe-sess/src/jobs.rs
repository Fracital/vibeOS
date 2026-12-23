//! The devbox job queue: compile and test jobs that run on this box.
//!
//! The queue reuses the vibeBox worker model rather than inventing one: a
//! job is a shell command run by a worker thread, the same shape the daemon
//! uses for its VM threads and its managed instances. Logs go to a file under
//! the cache directory, so a caller can stream them over HTTP without the
//! service holding the output in memory.
//!
//! Compile and test jobs go through the real vibebox daemon: `instance_spawn`
//! builds a staged daemon from a worktree, `instance_hot_rebuild` recompiles
//! it and swaps the binary while the guest keeps running. Those are tool
//! calls, so a caller reaches them through `POST /v1/tools/{name}` like every
//! other tool.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

/// Default path to the holywisp CLI used for env-scoped jobs and capacity queries.
const DEFAULT_HOLYWISP_BIN: &str = "/home/dev/.local/bin/holywisp";

/// Resolves the holywisp CLI path (`HOLYWISP_BIN` overrides the default).
pub fn holywisp_bin() -> PathBuf {
	if let Some(p) = std::env::var_os("HOLYWISP_BIN")
		&& !p.is_empty()
	{
		return PathBuf::from(p);
	}
	PathBuf::from(DEFAULT_HOLYWISP_BIN)
}

/// Validates an environment identifier (or capacity kind): `^[a-zA-Z0-9._-]+$`.
pub fn is_valid_env_id(value: &str) -> bool {
	!value.is_empty()
		&& value.len() <= 128
		&& value
			.bytes()
			.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Queries `holywisp env capacity --kind <kind> --json` and returns the parsed JSON.
pub fn query_capacity(kind: &str) -> Result<Value, String> {
	if !is_valid_env_id(kind) {
		return Err(format!("invalid capacity kind '{kind}'"));
	}
	let bin = holywisp_bin();
	let output = Command::new(&bin)
		.args(["env", "capacity", "--kind", kind, "--json"])
		.stdin(Stdio::null())
		.output()
		.map_err(|e| format!("run {} env capacity: {e}", bin.display()))?;
	if !output.status.success() {
		let stderr = String::from_utf8_lossy(&output.stderr);
		let stderr = stderr.trim();
		return Err(if stderr.is_empty() {
			format!("{} env capacity exited with {}", bin.display(), output.status)
		} else {
			format!("{} env capacity failed: {stderr}", bin.display())
		});
	}
	let stdout = String::from_utf8_lossy(&output.stdout);
	serde_json::from_str::<Value>(stdout.trim())
		.map_err(|e| format!("parse {} env capacity JSON: {e}", bin.display()))
}

/// Whether a job prefers local execution or capacity-aware offloading.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum OffloadMode {
	#[default]
	Local,
	Auto,
}

impl OffloadMode {
	pub fn as_str(self) -> &'static str {
		match self {
			OffloadMode::Local => "local",
			OffloadMode::Auto => "auto",
		}
	}

	pub fn parse(value: &str) -> Option<Self> {
		match value {
			"local" => Some(OffloadMode::Local),
			"auto" => Some(OffloadMode::Auto),
			_ => None,
		}
	}
}

/// The state a job moves through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JobState {
	Queued,
	Running,
	Done,
	Failed,
	Cancelled,
}

impl JobState {
	pub fn as_str(self) -> &'static str {
		match self {
			JobState::Queued => "queued",
			JobState::Running => "running",
			JobState::Done => "done",
			JobState::Failed => "failed",
			JobState::Cancelled => "cancelled",
		}
	}

	pub fn is_terminal(self) -> bool {
		matches!(self, JobState::Done | JobState::Failed | JobState::Cancelled)
	}
}

/// One queued job.
#[derive(Clone, Debug)]
pub struct Job {
	pub id: String,
	pub command: String,
	pub cwd: PathBuf,
	pub env_id: Option<String>,
	pub offload: OffloadMode,
	pub log_path: PathBuf,
	pub state: JobState,
	pub exit_code: Option<i32>,
	pub created_at: SystemTime,
	pub started_at: Option<Instant>,
	pub finished_at: Option<Instant>,
	pub owner: String,
}

/// The public view of a job, as the HTTP layer returns it.
pub fn job_json(job: &Job) -> Value {
	json!({
		"job_id": job.id,
		"command": job.command,
		"cwd": job.cwd.display().to_string(),
		"env_id": job.env_id,
		"offload": job.offload.as_str(),
		"state": job.state.as_str(),
		"exit_code": job.exit_code,
		"log_path": job.log_path.display().to_string(),
		"created_at_unix": job.created_at.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
		"elapsed_ms": job.started_at.map(|s| s.elapsed().as_millis() as u64),
		"owner": job.owner,
	})
}

/// The shared tables the workers and the HTTP layer both touch.
#[derive(Default)]
struct QueueState {
	jobs: BTreeMap<String, Job>,
	children: BTreeMap<String, Arc<Mutex<Option<Child>>>>,
}

/// The queue of jobs and their worker threads.
pub struct JobQueue {
	state: Arc<Mutex<QueueState>>,
	root: PathBuf,
	max_jobs: usize,
}

impl JobQueue {
	/// Creates the queue. `root` is where the log directories live.
	pub fn new(root: PathBuf, max_jobs: usize) -> Self {
		Self {
			state: Arc::new(Mutex::new(QueueState::default())),
			root,
			max_jobs,
		}
	}

	/// The directory the job logs live under.
	pub fn root(&self) -> &Path {
		&self.root
	}

	/// Queues a local command and returns the job.
	pub fn enqueue(&self, command: &str, cwd: &Path, owner: &str) -> Result<Job, String> {
		self.enqueue_with_options(command, cwd, owner, None, OffloadMode::Local)
	}

	/// Queues a command with optional `env_id` and `offload` mode.
	pub fn enqueue_with_options(
		&self,
		command: &str,
		cwd: &Path,
		owner: &str,
		env_id: Option<String>,
		offload: OffloadMode,
	) -> Result<Job, String> {
		if command.trim().is_empty() {
			return Err("command must not be empty".to_string());
		}
		if let Some(ref eid) = env_id
			&& !is_valid_env_id(eid)
		{
			return Err(format!(
				"invalid env_id '{eid}': must match ^[a-zA-Z0-9._-]+$"
			));
		}
		let id = format!(
			"job-{}-{}",
			std::process::id(),
			SystemTime::now()
				.duration_since(UNIX_EPOCH)
				.map(|d| d.as_nanos())
				.unwrap_or(0)
		);
		let dir = self.root.join(&id);
		std::fs::create_dir_all(&dir)
			.map_err(|e| format!("create job dir {}: {e}", dir.display()))?;
		let log_path = dir.join("output.log");

		let job = Job {
			id: id.clone(),
			command: command.to_string(),
			cwd: cwd.to_path_buf(),
			env_id: env_id.clone(),
			offload,
			log_path: log_path.clone(),
			state: JobState::Queued,
			exit_code: None,
			created_at: SystemTime::now(),
			started_at: None,
			finished_at: None,
			owner: owner.to_string(),
		};

		let child_slot = Arc::new(Mutex::new(None));
		{
			let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
			// Drop the oldest finished jobs so the queue does not grow without
			// bound on a long lived service.
			if state.jobs.len() >= self.max_jobs {
				let finished: Vec<String> = state
					.jobs
					.values()
					.filter(|j| j.state.is_terminal())
					.map(|j| j.id.clone())
					.collect();
				let to_drop = state.jobs.len() - self.max_jobs + 1;
				for old in finished.into_iter().take(to_drop) {
					state.jobs.remove(&old);
					let _ = std::fs::remove_dir_all(self.root.join(&old));
				}
			}
			state.jobs.insert(id.clone(), job.clone());
			state.children.insert(id.clone(), Arc::clone(&child_slot));
		}

		let state = Arc::clone(&self.state);
		let id_for_thread = id.clone();
		let command = command.to_string();
		let cwd = cwd.to_path_buf();
		std::thread::Builder::new()
			.name(format!("vibe-sess-job-{id}"))
			.spawn(move || {
				run_job(state, id_for_thread, command, cwd, env_id, log_path, child_slot);
			})
			.map_err(|e| format!("spawn job worker: {e}"))?;

		Ok(job)
	}

	/// Number of non-terminal (queued or running) jobs.
	pub fn active_count(&self) -> usize {
		self.state
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.jobs
			.values()
			.filter(|j| !j.state.is_terminal())
			.count()
	}

	/// Lists every job, oldest first.
	pub fn list(&self) -> Vec<Job> {
		self.state
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.jobs
			.values()
			.cloned()
			.collect()
	}

	/// One job by id.
	pub fn get(&self, id: &str) -> Option<Job> {
		self.state
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.jobs
			.get(id)
			.cloned()
	}

	/// Cancels a running job. Returns false when the job is already done or
	/// unknown.
	pub fn cancel(&self, id: &str) -> bool {
		let child = self
			.state
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.children
			.get(id)
			.cloned();
		let Some(child) = child else {
			return false;
		};
		let mut slot = child.lock().unwrap_or_else(|e| e.into_inner());
		let Some(child) = slot.as_mut() else {
			return false;
		};
		// The child runs in its own process group, so the whole tree dies.
		kill_process_group(child);
		let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
		if let Some(job) = state.jobs.get_mut(id) {
			if job.state.is_terminal() {
				return false;
			}
			job.state = JobState::Cancelled;
			job.finished_at = Some(Instant::now());
		}
		true
	}
}

/// The worker body of one job.
fn run_job(
	state: Arc<Mutex<QueueState>>,
	id: String,
	command: String,
	cwd: PathBuf,
	env_id: Option<String>,
	log_path: PathBuf,
	child_slot: Arc<Mutex<Option<Child>>>,
) {
	{
		let mut state = state.lock().unwrap_or_else(|e| e.into_inner());
		if let Some(job) = state.jobs.get_mut(&id) {
			job.state = JobState::Running;
			job.started_at = Some(Instant::now());
		}
	}

	let mut cmd = if let Some(ref eid) = env_id {
		let mut c = Command::new(holywisp_bin());
		c.args(["env", "exec", eid, "--", "/bin/sh", "-c", &command]);
		c
	} else {
		let mut c = Command::new("/bin/sh");
		c.arg("-c").arg(&command);
		c
	};
	cmd.current_dir(&cwd);
	cmd.stdin(Stdio::null());
	cmd.stdout(Stdio::piped());
	cmd.stderr(Stdio::piped());
	// Its own process group, so a cancel takes the whole tree down.
	#[cfg(unix)]
	{
		use std::os::unix::process::CommandExt;
		cmd.process_group(0);
	}

	let mut child = match cmd.spawn() {
		Ok(c) => c,
		Err(e) => {
			let _ = std::fs::write(&log_path, format!("vibe-sess: spawn failed: {e}\n"));
			finish_job(&state, &id, None, JobState::Failed);
			return;
		}
	};
	let stdout = child.stdout.take();
	let stderr = child.stderr.take();
	{
		let mut slot = child_slot.lock().unwrap_or_else(|e| e.into_inner());
		*slot = Some(child);
	}

	// Both streams land in the same log file, tagged so the reader can
	// tell them apart.
	let log_file = match std::fs::OpenOptions::new()
		.create(true)
		.append(true)
		.open(&log_path)
	{
		Ok(f) => f,
		Err(e) => {
			eprintln!("vibe-sess: cannot open job log {}: {e}", log_path.display());
			return;
		}
	};
	let log_file = Arc::new(log_file);
	let mut handles = Vec::new();
	if let Some(out) = stdout {
		handles.push(pump(out, Arc::clone(&log_file), "out"));
	}
	if let Some(err) = stderr {
		handles.push(pump(err, Arc::clone(&log_file), "err"));
	}

	let status = {
		let mut slot = child_slot.lock().unwrap_or_else(|e| e.into_inner());
		match slot.as_mut() {
			Some(child) => child.wait(),
			None => Ok(std::process::ExitStatus::default()),
		}
	};
	for handle in handles {
		let _ = handle.join();
	}

	let exit_code = status.ok().and_then(|s| s.code());
	let state_label = match exit_code {
		Some(0) => JobState::Done,
		_ => JobState::Failed,
	};
	if let Some(code) = exit_code {
		let _ = writeln_log(&log_file, &format!("vibe-sess: exit {code}"));
	}
	finish_job(&state, &id, exit_code, state_label);
}

/// Records the end of a job.
fn finish_job(state: &Arc<Mutex<QueueState>>, id: &str, exit_code: Option<i32>, label: JobState) {
	let mut state = state.lock().unwrap_or_else(|e| e.into_inner());
	if let Some(job) = state.jobs.get_mut(id) {
		// A cancel that landed first wins: the job stays cancelled.
		if job.state == JobState::Cancelled {
			return;
		}
		job.state = label;
		job.exit_code = exit_code;
		job.finished_at = Some(Instant::now());
	}
}

/// Copies one stream into the log file, tagging each line.
fn pump<R: Read + Send + 'static>(
	stream: R,
	log: Arc<std::fs::File>,
	tag: &'static str,
) -> std::thread::JoinHandle<()> {
	std::thread::spawn(move || {
		let mut reader = BufReader::new(stream);
		let mut line = String::new();
		loop {
			line.clear();
			match reader.read_line(&mut line) {
				Ok(0) | Err(_) => break,
				Ok(_) => {
					let trimmed = line.trim_end_matches('\n');
					if trimmed.is_empty() {
						continue;
					}
					let _ = writeln_log(&log, &format!("[{tag}] {trimmed}"));
				}
			}
		}
	})
}

/// Appends one line to the log file.
fn writeln_log(log: &std::fs::File, line: &str) -> std::io::Result<()> {
	let mut file = log;
	writeln!(file, "{line}")?;
	file.flush()
}

/// Kills the child's whole process group.
#[cfg(unix)]
fn kill_process_group(child: &mut Child) {
	let pid = child.id() as i32;
	unsafe {
		// The child was started with its own process group, so the negative
		// pid reaches every process it spawned.
		killpg(pid, 15);
	}
}

#[cfg(unix)]
unsafe extern "C" {
	#[link_name = "killpg"]
	fn killpg(pgrp: i32, sig: i32) -> i32;
}

#[cfg(not(unix))]
fn kill_process_group(child: &mut Child) {
	let _ = child.kill();
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::time::Duration;

	#[test]
	fn runs_a_command_and_records_the_exit_code() {
		let dir = std::env::temp_dir().join(format!("vibe-sess-test-{}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		let queue = JobQueue::new(dir.clone(), 16);
		let job = queue.enqueue("exit 3", &dir, "tester").unwrap();
		for _ in 0..100 {
			std::thread::sleep(Duration::from_millis(50));
			let done = match queue.get(&job.id) {
				Some(d) if d.state.is_terminal() => d,
				_ => continue,
			};
			assert_eq!(done.exit_code, Some(3));
			assert_eq!(done.state, JobState::Failed);
			let log = std::fs::read_to_string(&done.log_path).unwrap();
			assert!(log.contains("exit 3"), "log was: {log}");
			let _ = std::fs::remove_dir_all(&dir);
			return;
		}
		panic!("job did not finish");
	}

	#[test]
	fn env_id_validation() {
		assert!(is_valid_env_id("dev-1"));
		assert!(is_valid_env_id("vibe.env_01"));
		assert!(!is_valid_env_id(""));
		assert!(!is_valid_env_id("bad id"));
		assert!(!is_valid_env_id("bad/id"));
		assert!(!is_valid_env_id("bad;rm"));
	}

	#[test]
	fn offload_mode_parsing() {
		assert_eq!(OffloadMode::parse("local"), Some(OffloadMode::Local));
		assert_eq!(OffloadMode::parse("auto"), Some(OffloadMode::Auto));
		assert_eq!(OffloadMode::parse("remote"), None);
	}

	#[test]
	fn enqueue_rejects_bad_env_id() {
		let dir = std::env::temp_dir().join(format!("vibe-sess-env-test-{}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		let queue = JobQueue::new(dir.clone(), 16);
		let err = queue
			.enqueue_with_options(
				"echo hi",
				&dir,
				"tester",
				Some("bad;id".to_string()),
				OffloadMode::Auto,
			)
			.unwrap_err();
		assert!(err.contains("invalid env_id"), "err was: {err}");
		let _ = std::fs::remove_dir_all(&dir);
	}
}
