//! Runs case lines through src/dos/cpuDiffHarness.ts in a pool of node processes.
//!
//! Lines go out in batches followed by "flush"; a batch that does not answer within the
//! timeout (an engine stuck in a loop) or a process that dies costs one case: the first
//! unanswered line is recorded as a harness failure, the process is restarted and the rest
//! of the batch is sent again.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::case::{parse_harness, HarnessResult};

pub struct Job {
	pub id: u64,
	pub line: String,
}

pub enum Outcome {
	Done(HarnessResult),
	Failed(String),
}

/// The engines cpuDiffHarness.ts runs: (name, harness engine, jit flag, modes).
pub const HARNESS_ENGINES: &[(&str, &str, bool, &[u8])] = &[
	("cpu16", "c16", false, &[16, 32]),
	("cpu16-jit", "c16", true, &[16, 32]),
	("x64", "x64", false, &[64]),
	("x64-jit", "x64", true, &[64]),
];

pub fn repo_root() -> PathBuf {
	Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..").canonicalize().unwrap_or_else(|_| PathBuf::from("."))
}

struct Proc {
	child: Child,
	stdin: std::process::ChildStdin,
	rx: mpsc::Receiver<Option<String>>,
}

fn spawn(repo: &Path) -> std::io::Result<Proc> {
	let mut child = Command::new("node")
		.arg("--experimental-transform-types")
		.arg("--no-warnings")
		.arg("--max-old-space-size=2048")
		.arg("src/dos/cpuDiffHarness.ts")
		.current_dir(repo)
		.stdin(Stdio::piped())
		.stdout(Stdio::piped())
		.stderr(Stdio::null())
		.spawn()?;
	let stdin = child.stdin.take().unwrap();
	let stdout = child.stdout.take().unwrap();
	let (tx, rx) = mpsc::channel();
	std::thread::spawn(move || {
		let r = BufReader::new(stdout);
		for line in r.lines() {
			match line {
				Ok(l) => {
					if tx.send(Some(l)).is_err() {
						return;
					}
				}
				Err(_) => break,
			}
		}
		let _ = tx.send(None);
	});
	Ok(Proc { child, stdin, rx })
}

impl Drop for Proc {
	fn drop(&mut self) {
		let _ = self.child.kill();
		let _ = self.child.wait();
	}
}

pub fn run_jobs(repo: &Path, jobs: Vec<Job>, workers: usize, batch: usize, timeout: Duration) -> HashMap<u64, Outcome> {
	let queue = Arc::new(Mutex::new(jobs.into_iter().collect::<VecDeque<Job>>()));
	let results = Arc::new(Mutex::new(HashMap::new()));
	let total = queue.lock().unwrap().len();
	let mut handles = Vec::new();
	for _ in 0..workers.max(1) {
		let queue = queue.clone();
		let results = results.clone();
		let repo = repo.to_path_buf();
		handles.push(std::thread::spawn(move || {
			let mut proc: Option<Proc> = None;
			loop {
				let mut batch_jobs: Vec<Job> = {
					let mut q = queue.lock().unwrap();
					let n = batch.min(q.len());
					q.drain(..n).collect()
				};
				if batch_jobs.is_empty() {
					return;
				}
				while !batch_jobs.is_empty() {
					if proc.is_none() {
						match spawn(&repo) {
							Ok(p) => proc = Some(p),
							Err(e) => {
								let mut r = results.lock().unwrap();
								for j in batch_jobs.drain(..) {
									r.insert(j.id, Outcome::Failed(format!("spawn node: {e}")));
								}
								break;
							}
						}
					}
					let p = proc.as_mut().unwrap();
					let mut buf = String::new();
					for j in &batch_jobs {
						buf.push_str(&j.line);
						buf.push('\n');
					}
					buf.push_str("flush\n");
					let write_ok = p.stdin.write_all(buf.as_bytes()).and_then(|_| p.stdin.flush()).is_ok();
					let mut pending: HashMap<u64, usize> = batch_jobs.iter().enumerate().map(|(i, j)| (j.id, i)).collect();
					let mut broken = !write_ok;
					while !pending.is_empty() && !broken {
						match p.rx.recv_timeout(timeout) {
							Ok(Some(line)) => {
								if let Some(res) = parse_harness(&line) {
									if pending.remove(&res.id).is_some() {
										results.lock().unwrap().insert(res.id, Outcome::Done(res));
									}
								}
							}
							Ok(None) | Err(_) => broken = true,
						}
					}
					if !broken {
						batch_jobs.clear();
						break;
					}
					// first unanswered case in send order takes the blame; the rest go again
					let mut left: Vec<(usize, Job)> = batch_jobs.drain(..).enumerate().filter(|(_, j)| pending.contains_key(&j.id)).collect();
					left.sort_by_key(|(i, _)| *i);
					let mut it = left.into_iter().map(|(_, j)| j);
					if let Some(bad) = it.next() {
						results.lock().unwrap().insert(bad.id, Outcome::Failed("harness timed out or exited on this case".into()));
					}
					batch_jobs = it.collect();
					proc = None;
				}
			}
		}));
	}
	for h in handles {
		let _ = h.join();
	}
	let r = Arc::try_unwrap(results).ok().unwrap().into_inner().unwrap();
	debug_assert!(r.len() <= total);
	r
}
