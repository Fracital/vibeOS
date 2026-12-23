//! The vibeOS session service.
//!
//! One service that owns the vibeOS sessions on this box: a remote caller
//! (the chatgpt.com plugin, the Antigravity MCP, the holyWisp edge) drives
//! the real vibeOS runtime over HTTP instead of reaching into the box.
//!
//! What it fronts, all of it real:
//!
//! - The vibeBox daemon (`vibebox daemon`), which owns the guests: the
//!   vibeDOS machines from a preset or a snapshot, their snapshots, their
//!   screenshots, their registers and their memory.
//! - The vibeOS desktop (`vibebox desktop`), the native runtime in
//!   rust/crates/vibe-box/native/desktop/entry.ts.
//! - The MCP tool catalogue of `vibebox mcp`, read live so it never drifts.
//!
//! What it adds: a bearer token, a per-session lease, and a job queue for
//! the compile and test runs that happen on this box.
//!
//! Run it:
//!
//! ```sh
//! VIBE_SESS_TOKEN=$(cat ~/.config/vibe-sess/token) \
//!   /home/dev/.cache/vibeos-cargo-target/release/vibe-sess
//! ```
//!
//! The token is never logged or printed.

use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::Arc;

use vibe_sess::auth::{Auth, Leases};
use vibe_sess::daemon;
use vibe_sess::http;
use vibe_sess::jobs::JobQueue;
use vibe_sess::routes::{Service, handle};
use vibe_sess::session::SessionStore;

const USAGE: &str = "usage: vibe-sess [options]\n  \
the vibeOS session service: HTTP front end for the vibeBox daemon\n\
options:\n  \
--host ADDR        address to bind (default 127.0.0.1, loopback only)\n  \
--port N           port to bind (default 8798, 0 picks a free one)\n  \
--token TOKEN      bearer token (prefer the VIBE_SESS_TOKEN env var)\n  \
--token-file PATH  read the bearer token from a file\n  \
--socket PATH      the vibebox daemon socket (default $XDG_RUNTIME_DIR/vibebox/vibebox.sock)\n  \
--jobs-dir PATH    where job logs live (default $VIBEBOX_CACHE/vibe-sess/jobs)\n  \
--max-jobs N       how many job records to keep (default 64)\n  \
--print-token      print the token to stdout and exit (for setup)\n  \
-h, --help         this text\n";

fn main() -> std::process::ExitCode {
	let args: Vec<String> = std::env::args().skip(1).collect();
	if args.iter().any(|a| a == "-h" || a == "--help") {
		println!("{USAGE}");
		return std::process::ExitCode::SUCCESS;
	}

	let mut host: IpAddr = http::loopback_addr();
	let mut port: u16 = 8798;
	let mut token: Option<String> = std::env::var("VIBE_SESS_TOKEN").ok();
	let mut token_file: Option<PathBuf> = None;
	let mut socket: Option<PathBuf> = None;
	let mut jobs_dir: Option<PathBuf> = None;
	let mut max_jobs: usize = 64;

	let mut i = 0;
	while i < args.len() {
		let arg = args[i].as_str();
		let mut next = || -> Option<String> {
			i += 1;
			args.get(i).cloned()
		};
		match arg {
			"--host" => {
				let Some(v) = next() else {
					eprintln!("vibe-sess: --host needs a value");
					return std::process::ExitCode::from(2);
				};
				match v.parse::<IpAddr>() {
					Ok(addr) => host = addr,
					Err(e) => {
						eprintln!("vibe-sess: bad --host '{v}': {e}");
						return std::process::ExitCode::from(2);
					}
				}
			}
			"--port" => {
				let Some(v) = next() else {
					eprintln!("vibe-sess: --port needs a value");
					return std::process::ExitCode::from(2);
				};
				match v.parse::<u16>() {
					Ok(p) => port = p,
					Err(e) => {
						eprintln!("vibe-sess: bad --port '{v}': {e}");
						return std::process::ExitCode::from(2);
					}
				}
			}
			"--token" => token = next(),
			"--token-file" => {
				let Some(v) = next() else {
					eprintln!("vibe-sess: --token-file needs a value");
					return std::process::ExitCode::from(2);
				};
				token_file = Some(PathBuf::from(v));
			}
			"--socket" => {
				let Some(v) = next() else {
					eprintln!("vibe-sess: --socket needs a value");
					return std::process::ExitCode::from(2);
				};
				socket = Some(PathBuf::from(v));
			}
			"--jobs-dir" => {
				let Some(v) = next() else {
					eprintln!("vibe-sess: --jobs-dir needs a value");
					return std::process::ExitCode::from(2);
				};
				jobs_dir = Some(PathBuf::from(v));
			}
			"--max-jobs" => {
				let Some(v) = next() else {
					eprintln!("vibe-sess: --max-jobs needs a value");
					return std::process::ExitCode::from(2);
				};
				match v.parse::<usize>() {
					Ok(n) => max_jobs = n,
					Err(e) => {
						eprintln!("vibe-sess: bad --max-jobs '{v}': {e}");
						return std::process::ExitCode::from(2);
					}
				}
			}
			"--print-token" => {
				match resolve_token(&token, &token_file) {
					Ok(t) => {
						println!("{t}");
						return std::process::ExitCode::SUCCESS;
					}
					Err(e) => {
						eprintln!("vibe-sess: {e}");
						return std::process::ExitCode::FAILURE;
					}
				}
			}
			other => {
				eprintln!("vibe-sess: unknown option '{other}'\n{USAGE}");
				return std::process::ExitCode::from(2);
			}
		}
		i += 1;
	}

	let token = match resolve_token(&token, &token_file) {
		Ok(t) => t,
		Err(e) => {
			eprintln!("vibe-sess: {e}");
			eprintln!("vibe-sess: set VIBE_SESS_TOKEN or pass --token-file");
			return std::process::ExitCode::FAILURE;
		}
	};

	let socket = socket.unwrap_or_else(daemon::default_socket_path);
	let cache = daemon::cache_dir();
	let jobs_dir = jobs_dir.unwrap_or_else(|| cache.join("vibe-sess").join("jobs"));
	let desktop_dir = cache.join("vibe-sess").join("desktop");
	if let Err(e) = std::fs::create_dir_all(&jobs_dir) {
		eprintln!("vibe-sess: cannot create {}: {e}", jobs_dir.display());
		return std::process::ExitCode::FAILURE;
	}
	if let Err(e) = std::fs::create_dir_all(&desktop_dir) {
		eprintln!("vibe-sess: cannot create {}: {e}", desktop_dir.display());
		return std::process::ExitCode::FAILURE;
	}

	let queue = Arc::new(JobQueue::new(jobs_dir.clone(), max_jobs));
	let sessions = Arc::new(SessionStore::new(
		socket.clone(),
		Arc::clone(&queue),
		desktop_dir,
	));

	let service = Arc::new(Service {
		auth: Auth::new(&token),
		leases: Leases::new(),
		sessions,
		queue,
		socket: socket.clone(),
		started_at: std::time::Instant::now(),
		version: env!("CARGO_PKG_VERSION").to_string(),
	});

	let listener = match http::bind(host, port) {
		Ok(l) => l,
		Err(e) => {
			eprintln!("vibe-sess: cannot bind {host}:{port}: {e}");
			return std::process::ExitCode::FAILURE;
		}
	};
	let bound = listener.local_addr().ok();
	eprintln!(
		"vibe-sess: listening on http://{host}:{} (daemon socket {})",
		bound.map(|a| a.port()).unwrap_or(port),
		socket.display()
	);

	let handler_service = Arc::clone(&service);
	http::serve(
		listener,
		Arc::new(move |request: http::Request| {
			handle(&handler_service, &request)
		}),
	);
	std::process::ExitCode::SUCCESS
}

/// Resolves the bearer token from the flag, the file or the environment.
fn resolve_token(token: &Option<String>, token_file: &Option<PathBuf>) -> Result<String, String> {
	if let Some(t) = token {
		let t = t.trim();
		if !t.is_empty() {
			return Ok(t.to_string());
		}
	}
	if let Some(path) = token_file {
		let raw = std::fs::read_to_string(path)
			.map_err(|e| format!("read token file {}: {e}", path.display()))?;
		let t = raw.trim();
		if t.is_empty() {
			return Err(format!("token file {} is empty", path.display()));
		}
		return Ok(t.to_string());
	}
	Err("no bearer token".to_string())
}
