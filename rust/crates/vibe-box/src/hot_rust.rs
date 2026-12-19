//! Live Rust engine hot reload (`--hot` with `--engine=rust`) and CLI dev/test subcommands
//! (`vibebox hmr`, `vibebox test`, `vibebox watch`).
//!
//! When `--hot` is active on the Rust engine, `RustHotWatch` polls the Rust crate source trees
//! every 300 ms. On any edit, `hot_reload_live` saves the live running `Machine` to a temporary
//! VDS1 snapshot under `~/.cache/vibebox/hot/live-<pid>.vds`, rebuilds `vibe-box` via cargo,
//! and atomically swaps the process via `CommandExt::exec()` with `--restore-hot <path>` plus
//! the original arguments. If compilation fails, the error is printed cleanly, the temporary
//! snapshot is removed, and the running VM stays alive.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::devtools::Tools;
use crate::engine::Engine;
use crate::{EngineKind, RunOpts};

/// Polling interval matching the legacy V8 hot watcher in `devtools.rs`.
pub const POLL_INTERVAL: Duration = Duration::from_millis(300);

/// Rust crates watched for live Rust engine hot reload.
pub const WATCHED_CRATES: &[&str] = &[
	"vibe-dev",
	"vibe-cpu",
	"vibe-jit",
	"vibe-win",
	"vibe-kernel",
	"vibe-hot",
	"vibe-io",
	"vibe-gl",
	"vibe-pe",
	"vibe-box",
];

/// Snapshot of a set of source directories: file count, newest mtime, and a deterministic hash
/// of `(path, mtime, len)` so edits, additions, deletions, and same-second writes are detected.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TreeFingerprint {
	pub file_count: usize,
	pub newest_mtime: Option<SystemTime>,
	pub digest: u64,
}

/// Computes a fingerprint over every `.rs` file recursively under `dirs`.
pub fn scan_rust_sources(dirs: &[PathBuf]) -> TreeFingerprint {
	let mut entries: Vec<(PathBuf, Option<SystemTime>, u64)> = Vec::new();
	for dir in dirs {
		collect_rs_files(dir, &mut entries);
	}
	entries.sort_by(|a, b| a.0.cmp(&b.0));

	let mut newest: Option<SystemTime> = None;
	let mut hasher = DefaultHasher::new();
	for (path, mtime, len) in &entries {
		path.hash(&mut hasher);
		len.hash(&mut hasher);
		if let Some(t) = mtime {
			if let Ok(d) = t.duration_since(UNIX_EPOCH) {
				d.as_secs().hash(&mut hasher);
				d.subsec_nanos().hash(&mut hasher);
			}
			newest = Some(match newest {
				Some(cur) => cur.max(*t),
				None => *t,
			});
		}
	}
	TreeFingerprint {
		file_count: entries.len(),
		newest_mtime: newest,
		digest: hasher.finish(),
	}
}

fn collect_rs_files(dir: &Path, out: &mut Vec<(PathBuf, Option<SystemTime>, u64)>) {
	let Ok(rd) = std::fs::read_dir(dir) else { return };
	for entry in rd.flatten() {
		let path = entry.path();
		let Ok(ft) = entry.file_type() else { continue };
		if ft.is_dir() {
			collect_rs_files(&path, out);
		} else if ft.is_file() && path.extension().and_then(|e| e.to_str()) == Some("rs") {
			let meta = entry.metadata().ok();
			let mtime = meta.as_ref().and_then(|m| m.modified().ok());
			let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
			out.push((path, mtime, len));
		}
	}
}

/// Source-tree mtime watcher for the Rust engine crates.
pub struct RustHotWatch {
	watch_dirs: Vec<PathBuf>,
	poll_interval: Duration,
	last_poll: Instant,
	fingerprint: TreeFingerprint,
}

impl RustHotWatch {
	/// Watches `rust/crates/{vibe-dev,vibe-cpu,vibe-jit,vibe-win,vibe-kernel,vibe-hot,vibe-box}/src`.
	pub fn new(repo_root: &Path) -> Self {
		let dirs: Vec<PathBuf> = WATCHED_CRATES
			.iter()
			.map(|c| repo_root.join("rust/crates").join(c).join("src"))
			.collect();
		Self::for_dirs(dirs, POLL_INTERVAL)
	}

	/// Watches an explicit list of directories with a custom polling interval.
	pub fn for_dirs(watch_dirs: Vec<PathBuf>, poll_interval: Duration) -> Self {
		let fingerprint = scan_rust_sources(&watch_dirs);
		Self {
			watch_dirs,
			poll_interval,
			last_poll: Instant::now(),
			fingerprint,
		}
	}

	pub fn file_count(&self) -> usize {
		self.fingerprint.file_count
	}

	/// Polls at most once per `poll_interval`; returns true if any `.rs` file changed.
	pub fn changed(&mut self) -> bool {
		if self.last_poll.elapsed() < self.poll_interval {
			return false;
		}
		self.changed_now()
	}

	/// Immediately scans the watched directories and updates the stored fingerprint.
	pub fn changed_now(&mut self) -> bool {
		self.last_poll = Instant::now();
		let next = scan_rust_sources(&self.watch_dirs);
		if next != self.fingerprint {
			self.fingerprint = next;
			return true;
		}
		false
	}
}

/// Default cargo target directory shared across devbox builds.
pub fn cargo_target_dir() -> PathBuf {
	std::env::var_os("CARGO_TARGET_DIR")
		.map(PathBuf::from)
		.unwrap_or_else(|| {
			crate::snapcache::cache_dir()
				.parent()
				.map(|p| p.join("vibeos-cargo-target"))
				.unwrap_or_else(|| PathBuf::from("/tmp/vibeos-cargo-target"))
		})
}

/// Path to the temporary live VDS1 snapshot written before re-exec.
pub fn hot_snapshot_path() -> PathBuf {
	crate::snapcache::cache_dir()
		.join("hot")
		.join(format!("live-{}.vds", std::process::id()))
}

/// Path to the freshly built `vibebox` binary inside `target_dir`.
pub fn built_binary_path(target_dir: &Path, release: bool) -> PathBuf {
	target_dir
		.join(if release { "release" } else { "debug" })
		.join("vibebox")
}

/// Reconstructs CLI arguments for re-exec after a successful Rust hot build.
///
/// Strips any prior `--restore-hot <path>` or `--restore-hot=<path>` argument, normalizes
/// `hmr` to `run` (adding `--hot` if absent), and inserts `--restore-hot <snapshot_path>`
/// right after `run` while preserving all remaining flags and the preset/target.
pub fn reconstruct_restore_args(orig_args: &[String], snapshot_path: &Path) -> Vec<String> {
	let mut filtered: Vec<String> = Vec::with_capacity(orig_args.len() + 3);
	let mut was_hmr = false;
	let mut has_hot = false;
	let mut i = 0;

	if let Some(first) = orig_args.first().map(String::as_str) {
		if first == "run" {
			i = 1;
		} else if first == "hmr" {
			was_hmr = true;
			i = 1;
		}
	}

	while i < orig_args.len() {
		let a = orig_args[i].as_str();
		if a == "--restore-hot" {
			i += 2;
			continue;
		}
		if a.starts_with("--restore-hot=") {
			i += 1;
			continue;
		}
		if was_hmr && a == "--wasm" {
			i += 1;
			continue;
		}
		if a == "--hot" {
			has_hot = true;
		}
		filtered.push(orig_args[i].clone());
		i += 1;
	}

	let mut out = Vec::with_capacity(filtered.len() + 4);
	out.push("run".to_string());
	out.push("--restore-hot".to_string());
	out.push(snapshot_path.display().to_string());
	if was_hmr && !has_hot {
		out.push("--hot".to_string());
	}
	out.extend(filtered);
	out
}

/// Runs `cargo build --manifest-path rust/Cargo.toml -p vibe-box` with `CARGO_TARGET_DIR`.
pub fn run_cargo_build(repo_root: &Path, target_dir: &Path, release: bool) -> Result<Duration, String> {
	let t0 = Instant::now();
	let manifest = repo_root.join("rust/Cargo.toml");
	let mut cmd = Command::new("cargo");
	cmd.arg("build")
		.arg("--manifest-path")
		.arg(&manifest)
		.arg("-p")
		.arg("vibe-box")
		.env("CARGO_TARGET_DIR", target_dir);
	if release {
		cmd.arg("--release");
	}
	let out = cmd
		.output()
		.map_err(|e| format!("failed to run cargo build: {e}"))?;
	let elapsed = t0.elapsed();
	if out.status.success() {
		Ok(elapsed)
	} else {
		let stderr = String::from_utf8_lossy(&out.stderr);
		let tail: Vec<&str> = stderr.lines().rev().take(30).collect();
		let snippet = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
		Err(format!(
			"cargo build failed in {:.2} s (exit {}):\n{}",
			elapsed.as_secs_f64(),
			out.status,
			snippet.trim_end()
		))
	}
}

/// Saves the live VM to `snapshot_path`, invokes `build_fn`, and prepares the re-exec args.
/// If `build_fn` fails, `snapshot_path` is removed and the caller's live VM remains intact.
pub fn prepare_hot_reload_with<F>(
	engine: &mut dyn Engine,
	orig_args: &[String],
	snapshot_path: &Path,
	build_fn: F,
) -> Result<(Vec<String>, Duration, Duration), String>
where
	F: FnOnce() -> Result<Duration, String>,
{
	let t_save = Instant::now();
	let state = engine
		.save()
		.ok_or_else(|| format!("the {} engine cannot save live state", engine.name()))?;
	if let Some(parent) = snapshot_path.parent() {
		std::fs::create_dir_all(parent)
			.map_err(|e| format!("create {}: {e}", parent.display()))?;
	}
	std::fs::write(snapshot_path, &state)
		.map_err(|e| format!("write {}: {e}", snapshot_path.display()))?;
	let save_elapsed = t_save.elapsed();

	let build_elapsed = match build_fn() {
		Ok(d) => d,
		Err(err) => {
			let _ = std::fs::remove_file(snapshot_path);
			return Err(err);
		}
	};

	let new_args = reconstruct_restore_args(orig_args, snapshot_path);
	Ok((new_args, save_elapsed, build_elapsed))
}

/// Saves the live Rust `Machine`, rebuilds `vibe-box`, and atomically swaps via `exec()`.
/// Only returns on failure (in which case the old running VM stays alive).
pub fn hot_reload_live(
	engine: &mut dyn Engine,
	orig_args: &[String],
	repo_root: &Path,
) -> Result<(), String> {
	let target_dir = cargo_target_dir();
	let release = std::env::var_os("VIBEBOX_HOT_RELEASE").is_some();
	let snapshot_path = hot_snapshot_path();

	println!("[hot-rust] change detected, saving live state and rebuilding vibe-box...");
	let (new_args, save_elapsed, build_elapsed) =
		prepare_hot_reload_with(engine, orig_args, &snapshot_path, || {
			run_cargo_build(repo_root, &target_dir, release)
		})?;

	let bin = built_binary_path(&target_dir, release);
	if !bin.exists() {
		let _ = std::fs::remove_file(&snapshot_path);
		return Err(format!("built binary missing at {}", bin.display()));
	}

	println!(
		"[hot-rust] saved live state in {:.0} ms, built vibe-box in {:.2} s; exec'ing {}",
		save_elapsed.as_secs_f64() * 1e3,
		build_elapsed.as_secs_f64(),
		bin.display()
	);

	let err = Command::new(&bin).args(&new_args).exec();
	let _ = std::fs::remove_file(&snapshot_path);
	Err(format!("exec {} failed: {err}", bin.display()))
}

/// Headless `--hot` loop for `--engine=rust`: runs the machine in 100 ms slices and
/// hot-rebuilds + re-execs on any Rust crate edit. Build failures keep the VM alive.
pub fn hot_loop(mut e: Box<dyn Engine>, o: &RunOpts, tools: &mut Tools) -> Result<(), String> {
	let root = crate::repo_root();
	let mut watch = RustHotWatch::new(&root);
	println!(
		"[hot-rust] watching {} Rust files across {} crates; edit rust/crates/ to reload, Ctrl-C to stop",
		watch.file_count(),
		WATCHED_CRATES.len()
	);
	loop {
		tools.run_until(e.as_mut(), Instant::now() + Duration::from_millis(100))?;
		if watch.changed() {
			if let Err(err) = hot_reload_live(e.as_mut(), &o.raw_args, &root) {
				eprintln!("[hot-rust] {err}\n[hot-rust] keeping the running VM alive");
			}
		}
	}
}

/// Touches the web HMR reload trigger so Vite/Astro picks up freshly built WASM artifacts.
pub fn touch_wasm_reload_trigger(repo_root: &Path, label: &str) {
	let ts = SystemTime::now()
		.duration_since(UNIX_EPOCH)
		.map(|d| d.as_millis())
		.unwrap_or(0);
	let payload = format!("{label}:{ts}\n");
	let cache_stamp = crate::snapcache::cache_dir().join("hot/wasm-reload.stamp");
	if let Some(p) = cache_stamp.parent() {
		let _ = std::fs::create_dir_all(p);
	}
	let _ = std::fs::write(&cache_stamp, &payload);

	let public_dir = repo_root.join("public/vibedos-wasm");
	if public_dir.is_dir() {
		let trigger = public_dir.join(".hmr-reload");
		let _ = std::fs::write(&trigger, &payload);
	}
}

fn run_wasm_script(repo_root: &Path, script_rel: &str, args: &[&str], label: &str) -> bool {
	let script = repo_root.join(script_rel);
	let t0 = Instant::now();
	println!("[watch] building {label} via {script_rel}...");
	let status = Command::new("bash")
		.arg(&script)
		.args(args)
		.env("CARGO_TARGET_DIR", cargo_target_dir())
		.status();
	match status {
		Ok(s) if s.success() => {
			touch_wasm_reload_trigger(repo_root, label);
			println!(
				"[watch] rebuilt {label} in {:.2} s (HMR trigger touched)",
				t0.elapsed().as_secs_f64()
			);
			true
		}
		Ok(s) => {
			eprintln!(
				"[watch] {label} build failed ({s}) in {:.2} s; waiting for next save",
				t0.elapsed().as_secs_f64()
			);
			false
		}
		Err(e) => {
			eprintln!("[watch] cannot run {script_rel}: {e}");
			false
		}
	}
}

/// `vibebox watch [--wasm] [--hot] [--core] [--once]`: watches `rust/crates/` and rebuilds
/// `vibe-hot.wasm` and/or `vibe-core.wasm` on save, touching the HMR reload trigger.
pub fn cmd_watch(args: &[String]) -> ExitCode {
	let mut watch_hot = false;
	let mut watch_core = false;
	let mut once = false;

	for a in args {
		match a.as_str() {
			"--wasm" => {
				watch_hot = true;
				watch_core = true;
			}
			"--hot" => watch_hot = true,
			"--core" => watch_core = true,
			"--once" => once = true,
			"-h" | "--help" => {
				println!(
					"usage: vibebox watch [--wasm] [--hot] [--core] [--once]\n\
					 watches rust/crates/ and rebuilds vibe-hot.wasm and/or vibe-core.wasm on save"
				);
				return ExitCode::SUCCESS;
			}
			other => {
				eprintln!("vibebox watch: unknown option {other}");
				return ExitCode::from(2);
			}
		}
	}
	if !watch_hot && !watch_core {
		watch_hot = true;
		watch_core = true;
	}

	let root = crate::repo_root();
	if once {
		let mut ok = true;
		if watch_hot {
			ok &= run_wasm_script(&root, "tooling/build-vibe-hot-wasm.sh", &[], "vibe-hot.wasm");
		}
		if watch_core {
			ok &= run_wasm_script(
				&root,
				"tooling/build-vibe-core-wasm.sh",
				&["st"],
				"vibe-core.wasm",
			);
		}
		return if ok { ExitCode::SUCCESS } else { ExitCode::FAILURE };
	}

	let mut hot_watch = watch_hot.then(|| {
		RustHotWatch::for_dirs(
			vec![root.join("rust/crates/vibe-hot/src")],
			POLL_INTERVAL,
		)
	});
	let mut core_watch = watch_core.then(|| {
		RustHotWatch::for_dirs(
			vec![
				root.join("rust/crates/vibe-wasm/src"),
				root.join("rust/crates/vibe-dev/src"),
				root.join("rust/crates/vibe-cpu/src"),
			],
			POLL_INTERVAL,
		)
	});

	let total_files = hot_watch.as_ref().map(|w| w.file_count()).unwrap_or(0)
		+ core_watch.as_ref().map(|w| w.file_count()).unwrap_or(0);
	println!(
		"[watch] watching {total_files} Rust files (vibe-hot.wasm={watch_hot}, vibe-core.wasm={watch_core}); Ctrl-C to stop"
	);

	loop {
		if let Some(w) = &mut hot_watch {
			if w.changed() {
				run_wasm_script(&root, "tooling/build-vibe-hot-wasm.sh", &[], "vibe-hot.wasm");
			}
		}
		if let Some(w) = &mut core_watch {
			if w.changed() {
				run_wasm_script(
					&root,
					"tooling/build-vibe-core-wasm.sh",
					&["st"],
					"vibe-core.wasm",
				);
			}
		}
		std::thread::sleep(Duration::from_millis(100));
	}
}

/// `vibebox hmr <preset> [--window] [--engine=rust|legacy] [--wasm] [...]`:
/// ergonomic shorthand for `vibebox run --hot ...` plus optional live WASM rebuild watcher.
pub fn cmd_hmr(args: &[String]) -> ExitCode {
	if args.is_empty() || args.iter().any(|a| a == "-h" || a == "--help") {
		println!(
			"usage: vibebox hmr <preset> [--window] [--engine=rust|legacy] [--wasm] [run options]\n\
			 starts a VM with live hot reload (--hot) and optional WASM watcher (--wasm)"
		);
		return if args.is_empty() { ExitCode::from(2) } else { ExitCode::SUCCESS };
	}

	let mut enable_wasm = false;
	let mut run_args: Vec<String> = Vec::with_capacity(args.len() + 1);
	let mut has_hot = false;
	for a in args {
		if a == "--wasm" {
			enable_wasm = true;
			continue;
		}
		if a == "--hot" {
			has_hot = true;
		}
		run_args.push(a.clone());
	}
	if !has_hot {
		run_args.insert(0, "--hot".to_string());
	}

	let mut o = match crate::parse_run(&run_args) {
		Ok(o) => o,
		Err(e) => {
			eprintln!("{e}");
			return ExitCode::from(2);
		}
	};
	o.hot = true;
	let mut raw = Vec::with_capacity(run_args.len() + 1);
	raw.push("run".to_string());
	raw.extend(run_args);
	o.raw_args = raw;

	if o.engine == EngineKind::Node {
		eprintln!("vibebox hmr: --engine=node does not support hot reload; use rust or legacy");
		return ExitCode::from(2);
	}

	if enable_wasm {
		let root = crate::repo_root();
		std::thread::Builder::new()
			.name("vibebox-hmr-wasm".into())
			.spawn(move || {
				let mut hot_w = RustHotWatch::for_dirs(
					vec![root.join("rust/crates/vibe-hot/src")],
					POLL_INTERVAL,
				);
				let mut core_w = RustHotWatch::for_dirs(
					vec![root.join("rust/crates/vibe-wasm/src")],
					POLL_INTERVAL,
				);
				println!(
					"[hmr] WASM watcher active ({} files in vibe-hot/vibe-wasm)",
					hot_w.file_count() + core_w.file_count()
				);
				loop {
					if hot_w.changed() {
						run_wasm_script(&root, "tooling/build-vibe-hot-wasm.sh", &[], "vibe-hot.wasm");
					}
					if core_w.changed() {
						run_wasm_script(
							&root,
							"tooling/build-vibe-core-wasm.sh",
							&["st"],
							"vibe-core.wasm",
						);
					}
					std::thread::sleep(Duration::from_millis(150));
				}
			})
			.ok();
	}

	let t0 = Instant::now();
	let res = crate::run(o);
	println!(
		"[vibebox] wall {:.1} ms, peak RSS {:.0} MB",
		t0.elapsed().as_secs_f64() * 1e3,
		crate::devtools::peak_rss_mb()
	);
	match res {
		Ok(()) => ExitCode::SUCCESS,
		Err(e) => {
			eprintln!("vibebox hmr: {e}");
			ExitCode::FAILURE
		}
	}
}

/// Resolved test suite target for `vibebox test`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TestTarget {
	Rust,
	Win,
	Kernel,
	Jit,
	Dev,
	Hot,
	Ts,
	Ui,
}

impl TestTarget {
	pub fn name(self) -> &'static str {
		match self {
			TestTarget::Rust => "rust",
			TestTarget::Win => "win",
			TestTarget::Kernel => "kernel",
			TestTarget::Jit => "jit",
			TestTarget::Dev => "dev",
			TestTarget::Hot => "hot",
			TestTarget::Ts => "ts",
			TestTarget::Ui => "ui",
		}
	}
}

/// Parses `vibebox test [target...]` arguments into an ordered list of test targets.
pub fn resolve_test_targets(args: &[String]) -> Result<Vec<TestTarget>, String> {
	if args.is_empty() {
		return Ok(vec![TestTarget::Rust, TestTarget::Kernel, TestTarget::Ts]);
	}
	let mut out = Vec::new();
	for a in args {
		match a.as_str() {
			"all" => {
				for t in [TestTarget::Rust, TestTarget::Kernel, TestTarget::Ts, TestTarget::Ui] {
					if !out.contains(&t) {
						out.push(t);
					}
				}
			}
			"rust" => out.push(TestTarget::Rust),
			"win" => out.push(TestTarget::Win),
			"kernel" => out.push(TestTarget::Kernel),
			"jit" => out.push(TestTarget::Jit),
			"dev" => out.push(TestTarget::Dev),
			"hot" => out.push(TestTarget::Hot),
			"ts" => out.push(TestTarget::Ts),
			"ui" => out.push(TestTarget::Ui),
			other => {
				return Err(format!(
					"unknown test target '{other}'; expected one of: all, rust, win, kernel, jit, dev, hot, ts, ui"
				));
			}
		}
	}
	Ok(out)
}

fn run_test_target(target: TestTarget, repo_root: &Path) -> Result<Duration, (Duration, String)> {
	let t0 = Instant::now();
	let target_dir = cargo_target_dir();
	let manifest = repo_root.join("rust/Cargo.toml");

	let run_cmd = |mut cmd: Command| -> Result<(), String> {
		let status = cmd
			.current_dir(repo_root)
			.status()
			.map_err(|e| format!("spawn failed: {e}"))?;
		if status.success() {
			Ok(())
		} else {
			Err(format!("exited with {status}"))
		}
	};

	let res = match target {
		TestTarget::Rust => {
			let mut c = Command::new("cargo");
			c.args(["test", "--manifest-path"])
				.arg(&manifest)
				.arg("--workspace")
				.env("CARGO_TARGET_DIR", &target_dir);
			run_cmd(c)
		}
		TestTarget::Win => {
			let mut c = Command::new("cargo");
			c.args(["test", "--manifest-path"])
				.arg(&manifest)
				.args(["-p", "vibe-win"])
				.env("CARGO_TARGET_DIR", &target_dir);
			run_cmd(c)
		}
		TestTarget::Kernel => {
			let mut c = Command::new("cargo");
			c.args(["test", "--manifest-path"])
				.arg(repo_root.join("rust/crates/vibe-kernel/Cargo.toml"))
				.arg("--lib")
				.env("CARGO_TARGET_DIR", &target_dir);
			run_cmd(c)
		}
		TestTarget::Jit => {
			let mut c = Command::new("cargo");
			c.args(["test", "--manifest-path"])
				.arg(&manifest)
				.args(["-p", "vibe-jit"])
				.env("CARGO_TARGET_DIR", &target_dir);
			run_cmd(c)
		}
		TestTarget::Dev => {
			let mut c = Command::new("cargo");
			c.args(["test", "--manifest-path"])
				.arg(&manifest)
				.args(["-p", "vibe-dev"])
				.env("CARGO_TARGET_DIR", &target_dir);
			run_cmd(c)
		}
		TestTarget::Hot => {
			let mut c1 = Command::new("cargo");
			c1.args(["test", "--manifest-path"])
				.arg(&manifest)
				.args(["-p", "vibe-hot"])
				.env("CARGO_TARGET_DIR", &target_dir);
			run_cmd(c1).and_then(|()| {
				let mut c2 = Command::new("cargo");
				c2.args(["test", "--manifest-path"])
					.arg(&manifest)
					.args(["-p", "vibe-box", "hot_rust"])
					.env("CARGO_TARGET_DIR", &target_dir);
				run_cmd(c2)
			})
		}
		TestTarget::Ts => {
			let mut c = Command::new("npm");
			c.args(["run", "build:desktop"]);
			run_cmd(c)
		}
		TestTarget::Ui => {
			let exe = std::env::current_exe().map_err(|e| (t0.elapsed(), e.to_string()))?;
			let mut c = Command::new(exe);
			c.args(["ui", "all", "--diff"]);
			run_cmd(c)
		}
	};

	let elapsed = t0.elapsed();
	match res {
		Ok(()) => Ok(elapsed),
		Err(msg) => Err((elapsed, msg)),
	}
}

/// `vibebox test [target...]`: runs repo test suites directly from the CLI with pass/fail summary.
pub fn cmd_test(args: &[String]) -> ExitCode {
	if args.iter().any(|a| a == "-h" || a == "--help") {
		println!(
			"usage: vibebox test [target...]\n\
			 targets: all, rust, win, kernel, jit, dev, hot, ts, ui\n\
			 default (no args): rust kernel ts"
		);
		return ExitCode::SUCCESS;
	}

	let targets = match resolve_test_targets(args) {
		Ok(t) => t,
		Err(e) => {
			eprintln!("vibebox test: {e}");
			return ExitCode::from(2);
		}
	};

	let root = crate::repo_root();
	let mut results: Vec<(&'static str, bool, Duration, Option<String>)> = Vec::new();
	let total_t0 = Instant::now();

	for t in targets {
		println!("[test] running '{}'...", t.name());
		match run_test_target(t, &root) {
			Ok(d) => {
				println!("[test] PASS {} ({:.2} s)", t.name(), d.as_secs_f64());
				results.push((t.name(), true, d, None));
			}
			Err((d, msg)) => {
				eprintln!("[test] FAIL {} ({:.2} s): {msg}", t.name(), d.as_secs_f64());
				results.push((t.name(), false, d, Some(msg)));
			}
		}
	}

	let passed = results.iter().filter(|r| r.1).count();
	let total = results.len();
	println!("\n[test] summary ({:.2} s total):", total_t0.elapsed().as_secs_f64());
	for (name, ok, d, err) in &results {
		let tag = if *ok { "PASS" } else { "FAIL" };
		match err {
			Some(e) => println!("  {tag:<4}  {name:<8} ({:.2} s)  {e}", d.as_secs_f64()),
			None => println!("  {tag:<4}  {name:<8} ({:.2} s)", d.as_secs_f64()),
		}
	}
	println!("[test] {passed}/{total} passed");

	if passed == total {
		ExitCode::SUCCESS
	} else {
		ExitCode::FAILURE
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::engine::{CpuState, RunStats};

	struct MockEngine {
		pub instructions_run: u64,
		pub saved_payload: Vec<u8>,
	}

	impl Engine for MockEngine {
		fn name(&self) -> &'static str {
			"rust"
		}
		fn run(&mut self, n: u64) -> RunStats {
			self.instructions_run += n;
			RunStats {
				instructions: n,
				elapsed: Duration::from_millis(1),
				halted: false,
			}
		}
		fn run_until(&mut self, _deadline: Instant) -> RunStats {
			self.run(100)
		}
		fn key(&mut self, _scancode: u8) {}
		fn mouse_rel(&mut self, _dx: i32, _dy: i32, _buttons: u8) {}
		fn mouse_abs(&mut self, _x: i32, _y: i32, _buttons: u8) {}
		fn render(&mut self, _out: &mut Vec<u32>) -> (u32, u32) {
			(640, 480)
		}
		fn cpu_state(&mut self) -> CpuState {
			CpuState::default()
		}
		fn text_screen(&mut self) -> String {
			String::new()
		}
		fn save(&mut self) -> Option<Vec<u8>> {
			Some(self.saved_payload.clone())
		}
		fn load(&mut self, _vds: &[u8]) -> Result<(), String> {
			Ok(())
		}
	}

	fn temp_test_dir(tag: &str) -> PathBuf {
		let nanos = SystemTime::now()
			.duration_since(UNIX_EPOCH)
			.unwrap()
			.as_nanos();
		let dir = std::env::temp_dir().join(format!(
			"vibebox-hot-rust-{tag}-{}-{nanos}",
			std::process::id()
		));
		std::fs::create_dir_all(&dir).unwrap();
		dir
	}

	#[test]
	fn watch_detects_edit_and_new_file() {
		let dir = temp_test_dir("watch");
		let sub = dir.join("nested");
		std::fs::create_dir_all(&sub).unwrap();
		let file_a = dir.join("lib.rs");
		std::fs::write(&file_a, "pub fn a() -> u32 { 1 }\n").unwrap();

		let mut watch = RustHotWatch::for_dirs(vec![dir.clone()], Duration::from_millis(0));
		assert_eq!(watch.file_count(), 1);
		assert!(!watch.changed_now(), "untouched tree should not report change");

		// Modify content (different length guarantees fingerprint change even within same ms)
		std::fs::write(&file_a, "pub fn a() -> u32 { 42 }\n").unwrap();
		assert!(watch.changed_now(), "editing an .rs file must trigger change");
		assert!(!watch.changed_now(), "subsequent poll without edits should be clean");

		// Add a new .rs file in a subdirectory
		let file_b = sub.join("mod.rs");
		std::fs::write(&file_b, "pub fn b() {}\n").unwrap();
		assert!(watch.changed_now(), "adding a new .rs file must trigger change");
		assert_eq!(watch.file_count(), 2);

		// Non-.rs files are ignored
		std::fs::write(dir.join("notes.txt"), "ignored").unwrap();
		assert!(!watch.changed_now(), "non-.rs files should not trigger change");

		let _ = std::fs::remove_dir_all(&dir);
	}

	#[test]
	fn build_error_preserves_vm_and_cleans_snapshot() {
		let dir = temp_test_dir("build-err");
		let snap_path = dir.join("live-test.vds");
		let mut eng = MockEngine {
			instructions_run: 500,
			saved_payload: b"VDS1-mock-live-state".to_vec(),
		};
		let orig_args: Vec<String> = ["run", "--hot", "msdos"]
			.iter()
			.map(|s| s.to_string())
			.collect();

		let res = prepare_hot_reload_with(&mut eng, &orig_args, &snap_path, || {
			// Verify the live snapshot was actually written before build started
			assert!(snap_path.exists(), "snapshot must exist during cargo build");
			assert_eq!(std::fs::read(&snap_path).unwrap(), b"VDS1-mock-live-state");
			Err("error[E0425]: cannot find value `broken`".to_string())
		});

		assert!(res.is_err(), "build error must propagate as Err");
		assert!(
			res.unwrap_err().contains("E0425"),
			"build error message should be preserved"
		);
		assert!(
			!snap_path.exists(),
			"temporary snapshot must be removed when build fails"
		);

		// Verify the live VM is still completely intact and runnable
		assert_eq!(eng.instructions_run, 500);
		let st = eng.run(250);
		assert_eq!(st.instructions, 250);
		assert_eq!(eng.instructions_run, 750);

		let _ = std::fs::remove_dir_all(&dir);
	}

	#[test]
	fn reconstruct_restore_args_preserves_flags_and_replaces_old_restore() {
		let snap = Path::new("/tmp/live-123.vds");

		let a1: Vec<String> = ["run", "--hot", "--window", "--cpus", "4", "winxp"]
			.iter()
			.map(|s| s.to_string())
			.collect();
		assert_eq!(
			reconstruct_restore_args(&a1, snap),
			vec!["run", "--restore-hot", "/tmp/live-123.vds", "--hot", "--window", "--cpus", "4", "winxp"]
		);

		let a2: Vec<String> = ["run", "--restore-hot", "/tmp/old.vds", "--hot", "msdos"]
			.iter()
			.map(|s| s.to_string())
			.collect();
		assert_eq!(
			reconstruct_restore_args(&a2, snap),
			vec!["run", "--restore-hot", "/tmp/live-123.vds", "--hot", "msdos"]
		);

		let a3: Vec<String> = ["run", "--restore-hot=/tmp/old.vds", "--hot", "msdos"]
			.iter()
			.map(|s| s.to_string())
			.collect();
		assert_eq!(
			reconstruct_restore_args(&a3, snap),
			vec!["run", "--restore-hot", "/tmp/live-123.vds", "--hot", "msdos"]
		);

		let a4: Vec<String> = ["hmr", "winxp", "--window", "--wasm"]
			.iter()
			.map(|s| s.to_string())
			.collect();
		assert_eq!(
			reconstruct_restore_args(&a4, snap),
			vec!["run", "--restore-hot", "/tmp/live-123.vds", "--hot", "winxp", "--window"]
		);
	}

	#[test]
	fn test_targets_resolution() {
		assert_eq!(
			resolve_test_targets(&[]).unwrap(),
			vec![TestTarget::Rust, TestTarget::Kernel, TestTarget::Ts]
		);
		assert_eq!(
			resolve_test_targets(&["all".into()]).unwrap(),
			vec![TestTarget::Rust, TestTarget::Kernel, TestTarget::Ts, TestTarget::Ui]
		);
		assert_eq!(
			resolve_test_targets(&["hot".into(), "win".into(), "jit".into(), "dev".into()]).unwrap(),
			vec![TestTarget::Hot, TestTarget::Win, TestTarget::Jit, TestTarget::Dev]
		);
		assert!(resolve_test_targets(&["bogus".into()]).is_err());
	}
}
