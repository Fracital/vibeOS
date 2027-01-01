//! Headless-by-default multi-VM daemon (`vibebox daemon [--socket PATH]`).
//!
//! Architecture:
//! - Listens on a local IPC socket/pipe (`ipc.rs`).
//! - Each VM runs on its own dedicated OS thread receiving commands over `std::sync::mpsc`,
//!   keeping V8 (`!Send`) isolated and Rust JIT execution lock-free.
//! - Ephemeral snapshots and screenshots live strictly under
//!   `~/.cache/vibebox/snapshots/ephemeral/<daemon-pid>/<session>/<vm>/` (never `/tmp`).
//! - Startup orphan sweeper cleans dead daemon PIDs, a reaper enforces sliding idle TTL
//!   (default 900s), and client disconnects clean up ephemeral VMs owned by that session.

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitCode, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::engine::{CpuState, Engine};
use crate::ipc::{self, IpcClient, IpcListener, IpcStream, RpcRequest, RpcResponse};
use crate::{EngineKind, PRESETS, RunOpts, devtools, resnap, snapcache};

/// Default sliding idle TTL for ephemeral VMs (15 minutes).
pub const DEFAULT_IDLE_TTL_SECS: u64 = 900;

/// ROI rectangle for screenshots and screen-change diffs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Roi {
	pub x: u32,
	pub y: u32,
	pub w: u32,
	pub h: u32,
}

/// Structured CPU registers returned by `dbg_regs` and embedded in `BugcheckReport`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RegsSnapshot {
	pub ip: String,
	pub eax: String,
	pub ecx: String,
	pub edx: String,
	pub ebx: String,
	pub esp: String,
	pub ebp: String,
	pub esi: String,
	pub edi: String,
	pub es: String,
	pub cs: String,
	pub ss: String,
	pub ds: String,
	pub fs: String,
	pub gs: String,
	pub formatted: String,
}

impl From<CpuState> for RegsSnapshot {
	fn from(c: CpuState) -> Self {
		Self {
			ip: format!("0x{:08X}", c.ip),
			eax: format!("0x{:08X}", c.regs[0]),
			ecx: format!("0x{:08X}", c.regs[1]),
			edx: format!("0x{:08X}", c.regs[2]),
			ebx: format!("0x{:08X}", c.regs[3]),
			esp: format!("0x{:08X}", c.regs[4]),
			ebp: format!("0x{:08X}", c.regs[5]),
			esi: format!("0x{:08X}", c.regs[6]),
			edi: format!("0x{:08X}", c.regs[7]),
			es: format!("0x{:04X}", c.sregs[0]),
			cs: format!("0x{:04X}", c.sregs[1]),
			ss: format!("0x{:04X}", c.sregs[2]),
			ds: format!("0x{:04X}", c.sregs[3]),
			fs: format!("0x{:04X}", c.sregs[4]),
			gs: format!("0x{:04X}", c.sregs[5]),
			formatted: c.to_string(),
		}
	}
}

/// Structured crash / BSOD report captured automatically on `vm_run`/`vm_step` or engine panic.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BugcheckReport {
	pub kind: String,
	pub message: String,
	pub rip: String,
	pub regs: Option<RegsSnapshot>,
	pub text_screen: String,
	pub auto_png_path: Option<String>,
}

/// Structured Cargo compiler diagnostic returned by `instance_spawn` and `instance_hot_rebuild`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CargoDiagnostic {
	pub level: String,
	pub code: Option<String>,
	pub message: String,
	pub file: Option<String>,
	pub line: Option<u32>,
	pub col: Option<u32>,
	pub rendered: Option<String>,
}

/// Handoff manifest saved before hot-rebuilding a private daemon instance.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct HandoffManifest {
	vms: Vec<HandoffVmEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct HandoffVmEntry {
	vm_id: String,
	session_id: String,
	preset: String,
	engine: String,
	cpus: u32,
	ram_mb: u32,
	vext: Option<String>,
	disks: Vec<(u8, String)>,
	ttl_secs: u64,
	keep_snapshot: bool,
	snapshot_path: String,
}

struct VmHandle {
	vm_id: String,
	session_id: String,
	preset: String,
	engine_name: String,
	cpus: u32,
	ram_mb: u32,
	vext: Option<String>,
	disks: Vec<(u8, String)>,
	ttl_secs: u64,
	keep_snapshot: bool,
	ephemeral_dir: PathBuf,
	last_active: Instant,
	tx: mpsc::Sender<VmCommand>,
	join: Option<JoinHandle<()>>,
}

struct ManagedInstance {
	id: String,
	tree_path: Option<PathBuf>,
	target_dir: PathBuf,
	release: bool,
	socket_path: PathBuf,
	binary_path: PathBuf,
	generation: u32,
	pid: u32,
	child: Option<Child>,
	stage_dir: PathBuf,
}

struct DaemonState {
	vms: HashMap<String, VmHandle>,
	instances: HashMap<String, ManagedInstance>,
	next_vm_seq: u64,
	next_inst_seq: u64,
	started_at: Instant,
}

impl DaemonState {
	fn new() -> Self {
		Self {
			vms: HashMap::new(),
			instances: HashMap::new(),
			next_vm_seq: 1,
			next_inst_seq: 1,
			started_at: Instant::now(),
		}
	}
}

enum VmCommand {
	Call {
		method: String,
		params: Value,
		reply: mpsc::Sender<Result<Value, String>>,
	},
	SaveHandoff {
		path: PathBuf,
		reply: mpsc::Sender<Result<(), String>>,
	},
	Shutdown,
}

/// Runtime state owned exclusively by one VM OS thread.
struct VmWorker {
	vm_id: String,
	preset: String,
	opts: RunOpts,
	ephemeral_dir: PathBuf,
	engine: Option<Box<dyn Engine>>,
	paused: bool,
	total_instructions: u64,
	last_mips: f64,
	last_fps: f64,
	last_halted: bool,
	halt_streak: u32,
	last_halt_ip: u64,
	width: u32,
	height: u32,
	frame_serial: u64,
	render_buf: Vec<u32>,
	last_frame: Vec<u32>,
	last_shot_frame: Vec<u32>,
	last_shot_dims: (u32, u32),
	bugcheck: Option<BugcheckReport>,
}

/// CLI entrypoint for `vibebox daemon [--socket PATH] [--restore-handoff PATH]`.
pub fn cmd_daemon(args: &[String]) -> ExitCode {
	let mut socket_path: Option<PathBuf> = None;
	let mut restore_handoff: Option<PathBuf> = None;
	let mut i = 0;
	while i < args.len() {
		match args[i].as_str() {
			"-h" | "--help" => {
				println!(
					"usage: vibebox daemon [--socket PATH] [--restore-handoff PATH]\n\
					  Start the headless multi-VM vibeBox daemon listening on local IPC."
				);
				return ExitCode::SUCCESS;
			}
			"--socket" => {
				i += 1;
				let Some(p) = args.get(i) else {
					eprintln!("vibebox daemon: --socket requires a path");
					return ExitCode::from(2);
				};
				socket_path = Some(PathBuf::from(p));
			}
			"--restore-handoff" => {
				i += 1;
				let Some(p) = args.get(i) else {
					eprintln!("vibebox daemon: --restore-handoff requires a path");
					return ExitCode::from(2);
				};
				restore_handoff = Some(PathBuf::from(p));
			}
			other => {
				if let Some(p) = other.strip_prefix("--socket=") {
					socket_path = Some(PathBuf::from(p));
				} else if let Some(p) = other.strip_prefix("--restore-handoff=") {
					restore_handoff = Some(PathBuf::from(p));
				} else {
					eprintln!("vibebox daemon: unknown option {other}");
					return ExitCode::from(2);
				}
			}
		}
		i += 1;
	}

	let sock = socket_path.unwrap_or_else(ipc::default_socket_path);
	match run_daemon(&sock, restore_handoff.as_deref()) {
		Ok(()) => ExitCode::SUCCESS,
		Err(e) => {
			eprintln!("vibebox daemon: {e}");
			ExitCode::FAILURE
		}
	}
}

/// Returns the root directory for ephemeral snapshots and screenshots (never `/tmp`).
pub fn ephemeral_root() -> PathBuf {
	snapcache::cache_dir().join("snapshots").join("ephemeral")
}

/// Returns the root directory for persistent user-saved snapshots.
pub fn saved_snapshots_root() -> PathBuf {
	snapcache::cache_dir().join("snapshots").join("saved")
}

/// Returns the root directory for staged agent-owned daemon instances.
pub fn instances_root() -> PathBuf {
	snapcache::cache_dir().join("instances")
}

/// Sweeps orphaned ephemeral directories left behind by dead daemon PIDs.
pub fn sweep_orphaned_ephemeral_dirs(root: &Path, current_pid: u32) -> usize {
	let Ok(rd) = std::fs::read_dir(root) else {
		return 0;
	};
	let mut removed = 0usize;
	for entry in rd.flatten() {
		let path = entry.path();
		if !path.is_dir() {
			continue;
		}
		let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
			continue;
		};
		let Ok(pid) = name.parse::<u32>() else {
			continue;
		};
		if pid == current_pid {
			continue;
		}
		if !is_pid_alive(pid) && std::fs::remove_dir_all(&path).is_ok() {
			removed += 1;
		}
	}
	removed
}

fn is_pid_alive(pid: u32) -> bool {
	if pid == 0 {
		return false;
	}
	#[cfg(target_os = "linux")]
	{
		Path::new("/proc").join(pid.to_string()).exists()
	}
	#[cfg(all(unix, not(target_os = "linux")))]
	{
		Command::new("kill")
			.args(["-0", &pid.to_string()])
			.stdin(Stdio::null())
			.stdout(Stdio::null())
			.stderr(Stdio::null())
			.status()
			.map(|s| s.success())
			.unwrap_or(false)
	}
	#[cfg(not(unix))]
	{
		let _ = pid;
		true
	}
}

/// Runs the daemon event loop until `daemon_shutdown` is received.
pub fn run_daemon(socket_path: &Path, restore_handoff: Option<&Path>) -> Result<(), String> {
	let pid = std::process::id();
	let eph_root = ephemeral_root();
	let _ = std::fs::create_dir_all(&eph_root);
	let swept = sweep_orphaned_ephemeral_dirs(&eph_root, pid);
	if swept > 0 {
		eprintln!("[vibeboxd] swept {swept} orphaned ephemeral snapshot dir(s)");
	}

	let listener = IpcListener::bind(socket_path)
		.map_err(|e| format!("bind {}: {e}", socket_path.display()))?;
	listener
		.set_nonblocking(true)
		.map_err(|e| format!("set_nonblocking: {e}"))?;

	let state = Arc::new(Mutex::new(DaemonState::new()));
	let shutdown = Arc::new(AtomicBool::new(false));
	let conn_counter = Arc::new(AtomicU64::new(1));

	if let Some(manifest_path) = restore_handoff {
		if let Err(e) = restore_handoff_manifest(&state, manifest_path) {
			eprintln!("[vibeboxd] handoff restore warning: {e}");
		}
	}

	// Background TTL reaper thread.
	let reaper_state = Arc::clone(&state);
	let reaper_shutdown = Arc::clone(&shutdown);
	let reaper = std::thread::spawn(move || {
		while !reaper_shutdown.load(Ordering::Relaxed) {
			for _ in 0..20 {
				if reaper_shutdown.load(Ordering::Relaxed) {
					return;
				}
				std::thread::sleep(Duration::from_millis(500));
			}
			reap_expired_vms(&reaper_state);
		}
	});

	eprintln!("[vibeboxd] listening on {} (pid {pid})", listener.path().display());

	while !shutdown.load(Ordering::Relaxed) {
		match listener.accept() {
			Ok(stream) => {
				let st = Arc::clone(&state);
				let sd = Arc::clone(&shutdown);
				let conn_id = conn_counter.fetch_add(1, Ordering::Relaxed);
				std::thread::spawn(move || {
					handle_client(stream, st, sd, format!("conn-{conn_id}"));
				});
			}
			Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
				std::thread::sleep(Duration::from_millis(10));
			}
			Err(e) => {
				eprintln!("[vibeboxd] accept error: {e}");
				std::thread::sleep(Duration::from_millis(50));
			}
		}
	}

	// Cleanly shut down all VMs and managed instances.
	shutdown_all(&state);
	let _ = reaper.join();
	let my_eph = ephemeral_root().join(pid.to_string());
	let _ = std::fs::remove_dir_all(&my_eph);
	Ok(())
}

fn handle_client(
	mut stream: IpcStream,
	state: Arc<Mutex<DaemonState>>,
	shutdown: Arc<AtomicBool>,
	default_session: String,
) {
	let mut owned_sessions: Vec<String> = Vec::new();
	loop {
		let req: RpcRequest = match ipc::read_json_frame(&mut stream) {
			Ok(Some((r, _bin))) => r,
			Ok(None) => break,
			Err(e) => {
				eprintln!("[vibeboxd] client read error: {e}");
				break;
			}
		};
		let session_id = req.session_id.clone().unwrap_or_else(|| default_session.clone());
		if !owned_sessions.contains(&session_id) {
			owned_sessions.push(session_id.clone());
		}

		let resp = match dispatch_request(&state, &shutdown, &session_id, &req.method, req.params) {
			Ok(val) => RpcResponse::ok(req.id, val),
			Err(err) => RpcResponse::err(req.id, err),
		};

		if let Err(e) = ipc::write_json_frame(&mut stream, &resp, None) {
			eprintln!("[vibeboxd] client write error: {e}");
			break;
		}
		if shutdown.load(Ordering::Relaxed) {
			break;
		}
	}

	// Session disconnect cleanup: destroy ephemeral VMs owned by this client connection
	// unless keep_snapshot is true or the daemon is shutting down for handoff.
	if !shutdown.load(Ordering::Relaxed) {
		cleanup_session_vms(&state, &owned_sessions);
	}
}

fn cleanup_session_vms(state: &Arc<Mutex<DaemonState>>, sessions: &[String]) {
	let to_remove: Vec<String> = {
		let st = state.lock().unwrap();
		st.vms
			.values()
			.filter(|v| sessions.contains(&v.session_id) && !v.keep_snapshot)
			.map(|v| v.vm_id.clone())
			.collect()
	};
	for vm_id in to_remove {
		let _ = destroy_vm(state, &vm_id, true);
	}
}

fn reap_expired_vms(state: &Arc<Mutex<DaemonState>>) {
	let expired: Vec<String> = {
		let st = state.lock().unwrap();
		st.vms
			.values()
			.filter(|v| v.ttl_secs > 0 && v.last_active.elapsed() > Duration::from_secs(v.ttl_secs))
			.map(|v| v.vm_id.clone())
			.collect()
	};
	for vm_id in expired {
		eprintln!("[vibeboxd] reaping idle VM {vm_id}");
		let _ = destroy_vm(state, &vm_id, true);
	}
}

fn shutdown_all(state: &Arc<Mutex<DaemonState>>) {
	let vms: Vec<VmHandle> = {
		let mut st = state.lock().unwrap();
		st.vms.drain().map(|(_, v)| v).collect()
	};
	for mut vm in vms {
		let _ = vm.tx.send(VmCommand::Shutdown);
		if let Some(j) = vm.join.take() {
			let _ = j.join();
		}
		if !vm.keep_snapshot {
			let _ = std::fs::remove_dir_all(&vm.ephemeral_dir);
		}
	}
	let insts: Vec<ManagedInstance> = {
		let mut st = state.lock().unwrap();
		st.instances.drain().map(|(_, i)| i).collect()
	};
	for mut inst in insts {
		if let Ok(mut c) = IpcClient::connect(&inst.socket_path) {
			let _ = c.call("daemon_shutdown", json!({}));
		}
		if let Some(mut ch) = inst.child.take() {
			let _ = ch.kill();
			let _ = ch.wait();
		}
		let _ = std::fs::remove_file(&inst.socket_path);
	}
}

fn dispatch_request(
	state: &Arc<Mutex<DaemonState>>,
	shutdown: &Arc<AtomicBool>,
	session_id: &str,
	method: &str,
	params: Value,
) -> Result<Value, String> {
	match method {
		"ping" => {
			let st = state.lock().unwrap();
			Ok(json!({
				"pong": true,
				"pid": std::process::id(),
				"uptime_secs": st.started_at.elapsed().as_secs(),
				"vm_count": st.vms.len(),
				"instance_count": st.instances.len(),
			}))
		}
		"daemon_shutdown" => {
			shutdown.store(true, Ordering::Relaxed);
			Ok(json!({ "shutting_down": true }))
		}
		"daemon_prepare_handoff" => {
			let dir = params
				.get("handoff_dir")
				.and_then(Value::as_str)
				.map(PathBuf::from)
				.ok_or("daemon_prepare_handoff requires handoff_dir")?;
			let manifest_path = prepare_handoff(state, &dir)?;
			shutdown.store(true, Ordering::Relaxed);
			Ok(json!({ "manifest_path": manifest_path.display().to_string() }))
		}
		"vm_list_presets" => Ok(list_presets_json()),
		"vm_create" => create_vm(state, session_id, params),
		"vm_list" => list_vms(state),
		"vm_destroy" => {
			let vm_id = req_str(&params, "vm_id")?;
			let delete_snapshots = params.get("delete_snapshots").and_then(Value::as_bool).unwrap_or(true);
			destroy_vm(state, vm_id, delete_snapshots)
		}
		"vm_snapshot_list" => list_snapshots(state, params.get("vm_id").and_then(Value::as_str)),
		"vm_snapshot_delete" => delete_snapshot(state, &params),
		"instance_spawn" => instance_spawn(state, &params),
		"instance_hot_rebuild" => instance_hot_rebuild(state, &params),
		"instance_dispose" => instance_dispose(state, &params),
		"instance_list" => instance_list(state),
		// All VM-scoped commands route to the VM's dedicated thread.
		"vm_status"
		| "vm_run"
		| "vm_step"
		| "vm_pause"
		| "vm_resume"
		| "vm_reset"
		| "vm_wait_idle"
		| "vm_wait_screen_change"
		| "vm_screenshot"
		| "vm_text_screen"
		| "vm_mouse_click"
		| "vm_mouse_move"
		| "vm_mouse_drag"
		| "vm_mouse_wheel"
		| "vm_type_text"
		| "vm_key_chord"
		| "vm_launch_app"
		| "vm_resize"
		| "vm_snapshot_save"
		| "vm_snapshot_restore"
		| "dbg_bugcheck_status"
		| "dbg_regs"
		| "dbg_mem_read"
		| "dbg_mem_search"
		| "dbg_extract_file"
		| "dbg_trace_dll" => forward_to_vm(state, method, params),
		other => Err(format!("unknown daemon method: {other}")),
	}
}

fn list_presets_json() -> Value {
	let items: Vec<Value> = PRESETS
		.iter()
		.map(|p| {
			let local = if p.state.is_empty() {
				None
			} else {
				snapcache::find_local_snapshot(p.state)
			};
			let size_bytes = local
				.as_ref()
				.and_then(|path| std::fs::metadata(path).ok())
				.map(|m| m.len());
			json!({
				"name": p.name,
				"label": p.label,
				"state": p.state,
				"cpus": p.cpus,
				"memory_mb": p.memory_mb,
				"vext": p.vext,
				"cached_locally": local.is_some(),
				"size_bytes": size_bytes,
			})
		})
		.collect();
	json!({ "presets": items, "count": items.len() })
}

fn create_vm(
	state: &Arc<Mutex<DaemonState>>,
	session_id: &str,
	params: Value,
) -> Result<Value, String> {
	let preset_or_snap = params
		.get("preset")
		.or_else(|| params.get("snapshot"))
		.and_then(Value::as_str)
		.ok_or("vm_create requires 'preset' or 'snapshot'")?
		.to_string();

	let engine_str = params.get("engine").and_then(Value::as_str).unwrap_or("rust");
	let window = params.get("window").and_then(Value::as_bool).unwrap_or(false);
	if window {
		return Err("vibebox daemon is headless-by-default; window=true is not supported inside daemon (use `vibebox run --window` for interactive GTK4 windows)".into());
	}

	let mut cli_args: Vec<String> = vec![format!("--engine={engine_str}")];
	if let Some(cpus) = params.get("cpus").and_then(Value::as_u64) {
		cli_args.push("--cpus".into());
		cli_args.push(cpus.to_string());
	}
	if let Some(ram_mb) = params.get("ram_mb").and_then(Value::as_u64) {
		cli_args.push("--ram".into());
		cli_args.push(ram_mb.to_string());
	}
	if let Some(vext) = params.get("vext").and_then(Value::as_str) {
		cli_args.push("--vext".into());
		cli_args.push(vext.to_string());
	}
	if let Some(disks) = params.get("disks").and_then(Value::as_array) {
		for d in disks {
			if let Some(spec) = d.as_str() {
				cli_args.push("--disk".into());
				cli_args.push(spec.to_string());
			}
		}
	}
	if params.get("jit").and_then(Value::as_bool) == Some(false) {
		cli_args.push("--no-jit".into());
	}
	if params.get("cold").and_then(Value::as_bool) == Some(true) {
		cli_args.push("--cold".into());
	}
	cli_args.push(preset_or_snap.clone());

	let opts = crate::parse_run(&cli_args)?;
	if opts.engine == EngineKind::Node {
		return Err("engine='node' is not supported in daemon; use 'rust', 'legacy', or 'native'".into());
	}

	let ttl_secs = params
		.get("ttl_secs")
		.and_then(Value::as_u64)
		.unwrap_or(DEFAULT_IDLE_TTL_SECS);
	let keep_snapshot = params
		.get("keep_snapshot")
		.and_then(Value::as_bool)
		.unwrap_or(false);

	let vm_id = {
		let mut st = state.lock().unwrap();
		if let Some(custom) = params.get("name").or_else(|| params.get("vm_id")).and_then(Value::as_str) {
			if st.vms.contains_key(custom) {
				return Err(format!("VM '{custom}' already exists"));
			}
			custom.to_string()
		} else {
			let seq = st.next_vm_seq;
			st.next_vm_seq += 1;
			format!("vm-{seq}")
		}
	};

	let safe_sess: String = session_id
		.chars()
		.map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') { c } else { '_' })
		.collect();
	let eph_dir = ephemeral_root()
		.join(std::process::id().to_string())
		.join(&safe_sess)
		.join(&vm_id);
	std::fs::create_dir_all(&eph_dir)
		.map_err(|e| format!("create ephemeral dir {}: {e}", eph_dir.display()))?;

	let (tx, rx) = mpsc::channel::<VmCommand>();
	let (init_tx, init_rx) = mpsc::channel::<Result<Value, String>>();

	let vm_id_c = vm_id.clone();
	let preset_c = preset_or_snap.clone();
	let opts_c = opts.clone();
	let eph_c = eph_dir.clone();

	let join = std::thread::Builder::new()
		.name(format!("vm-{vm_id}"))
		.spawn(move || {
			vm_thread_main(vm_id_c, preset_c, opts_c, eph_c, rx, init_tx);
		})
		.map_err(|e| format!("spawn VM thread: {e}"))?;

	let init_res = init_rx
		.recv()
		.map_err(|_| "VM thread exited during initialization".to_string())?;
	let mut info = match init_res {
		Ok(v) => v,
		Err(e) => {
			let _ = join.join();
			let _ = std::fs::remove_dir_all(&eph_dir);
			return Err(e);
		}
	};

	if let Some(obj) = info.as_object_mut() {
		obj.insert("ttl_secs".into(), json!(ttl_secs));
		obj.insert("keep_snapshot".into(), json!(keep_snapshot));
		obj.insert("ephemeral_dir".into(), json!(eph_dir.display().to_string()));
	}

	let handle = VmHandle {
		vm_id: vm_id.clone(),
		session_id: session_id.to_string(),
		preset: preset_or_snap,
		engine_name: engine_str.to_string(),
		cpus: opts.cpus,
		ram_mb: opts.memory_mb,
		vext: opts.vext.clone(),
		disks: opts.disks.clone(),
		ttl_secs,
		keep_snapshot,
		ephemeral_dir: eph_dir,
		last_active: Instant::now(),
		tx,
		join: Some(join),
	};
	state.lock().unwrap().vms.insert(vm_id, handle);
	Ok(info)
}

fn list_vms(state: &Arc<Mutex<DaemonState>>) -> Result<Value, String> {
	let metas: Vec<(String, String, String, u64, u64, mpsc::Sender<VmCommand>)> = {
		let st = state.lock().unwrap();
		st.vms
			.values()
			.map(|v| {
				(
					v.vm_id.clone(),
					v.preset.clone(),
					v.engine_name.clone(),
					v.last_active.elapsed().as_secs(),
					v.ttl_secs,
					v.tx.clone(),
				)
			})
			.collect()
	};

	let mut out = Vec::with_capacity(metas.len());
	for (vm_id, preset, engine, idle_secs, ttl_secs, tx) in metas {
		let (rtx, rrx) = mpsc::channel();
		let status = if tx
			.send(VmCommand::Call {
				method: "vm_status".into(),
				params: json!({ "vm_id": vm_id }),
				reply: rtx,
			})
			.is_ok()
		{
			rrx.recv_timeout(Duration::from_secs(5)).ok().and_then(Result::ok)
		} else {
			None
		};
		if let Some(mut s) = status {
			if let Some(obj) = s.as_object_mut() {
				obj.insert("idle_secs".into(), json!(idle_secs));
				obj.insert("ttl_secs".into(), json!(ttl_secs));
			}
			out.push(s);
		} else {
			out.push(json!({
				"vm_id": vm_id,
				"preset": preset,
				"engine": engine,
				"state": "unresponsive",
				"idle_secs": idle_secs,
				"ttl_secs": ttl_secs,
			}));
		}
	}
	Ok(json!({ "vms": out, "count": out.len() }))
}

fn destroy_vm(
	state: &Arc<Mutex<DaemonState>>,
	vm_id: &str,
	delete_snapshots: bool,
) -> Result<Value, String> {
	let mut handle = {
		let mut st = state.lock().unwrap();
		st.vms
			.remove(vm_id)
			.ok_or_else(|| format!("VM '{vm_id}' not found"))?
	};
	let _ = handle.tx.send(VmCommand::Shutdown);
	if let Some(j) = handle.join.take() {
		let _ = j.join();
	}
	let deleted_dir = if delete_snapshots && !handle.keep_snapshot {
		let _ = std::fs::remove_dir_all(&handle.ephemeral_dir);
		true
	} else {
		false
	};
	Ok(json!({
		"vm_id": vm_id,
		"destroyed": true,
		"snapshots_deleted": deleted_dir,
	}))
}

fn forward_to_vm(
	state: &Arc<Mutex<DaemonState>>,
	method: &str,
	params: Value,
) -> Result<Value, String> {
	let vm_id = req_str(&params, "vm_id")?.to_string();
	let tx = {
		let mut st = state.lock().unwrap();
		let vm = st
			.vms
			.get_mut(&vm_id)
			.ok_or_else(|| format!("VM '{vm_id}' not found"))?;
		vm.last_active = Instant::now();
		vm.tx.clone()
	};
	let (rtx, rrx) = mpsc::channel();
	tx.send(VmCommand::Call {
		method: method.to_string(),
		params,
		reply: rtx,
	})
	.map_err(|_| format!("VM '{vm_id}' thread is not running"))?;
	rrx.recv()
		.map_err(|_| format!("VM '{vm_id}' thread closed without replying"))?
}

fn list_snapshots(state: &Arc<Mutex<DaemonState>>, vm_id: Option<&str>) -> Result<Value, String> {
	let mut items = Vec::new();
	let dirs_to_scan: Vec<(PathBuf, bool, Option<String>)> = {
		let mut d = vec![(saved_snapshots_root(), false, None)];
		let st = state.lock().unwrap();
		for vm in st.vms.values() {
			if vm_id.is_none() || vm_id == Some(vm.vm_id.as_str()) {
				d.push((vm.ephemeral_dir.join("snaps"), true, Some(vm.vm_id.clone())));
			}
		}
		d
	};

	for (dir, ephemeral, owner_vm) in dirs_to_scan {
		let Ok(rd) = std::fs::read_dir(&dir) else { continue };
		for entry in rd.flatten() {
			let path = entry.path();
			if !path.is_file() {
				continue;
			}
			let name = path
				.file_name()
				.and_then(|s| s.to_str())
				.unwrap_or_default()
				.to_string();
			let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
			items.push(json!({
				"name": name,
				"path": path.display().to_string(),
				"size_bytes": size_bytes,
				"ephemeral": ephemeral,
				"vm_id": owner_vm,
			}));
		}
	}
	Ok(json!({ "snapshots": items, "count": items.len() }))
}

fn delete_snapshot(state: &Arc<Mutex<DaemonState>>, params: &Value) -> Result<Value, String> {
	if let Some(p) = params.get("path").and_then(Value::as_str) {
		std::fs::remove_file(p).map_err(|e| format!("delete {p}: {e}"))?;
		return Ok(json!({ "deleted": true, "path": p }));
	}
	let name = req_str(params, "name")?;
	let vm_id = params.get("vm_id").and_then(Value::as_str);
	let mut candidates = Vec::new();
	if let Some(vid) = vm_id {
		let st = state.lock().unwrap();
		if let Some(vm) = st.vms.get(vid) {
			let d = vm.ephemeral_dir.join("snaps");
			candidates.push(d.join(name));
			candidates.push(d.join(format!("{name}.vds")));
			candidates.push(d.join(format!("{name}.vds.br")));
		}
	}
	let saved = saved_snapshots_root();
	candidates.push(saved.join(name));
	candidates.push(saved.join(format!("{name}.vds")));
	candidates.push(saved.join(format!("{name}.vds.br")));

	for c in candidates {
		if c.is_file() {
			std::fs::remove_file(&c).map_err(|e| format!("delete {}: {e}", c.display()))?;
			return Ok(json!({ "deleted": true, "path": c.display().to_string() }));
		}
	}
	Err(format!("snapshot '{name}' not found"))
}

// ---------------------------------------------------------------------------
// Dedicated VM thread implementation
// ---------------------------------------------------------------------------

fn open_vm_engine(opts: &RunOpts) -> Result<Box<dyn Engine>, String> {
	if opts.engine == EngineKind::Native {
		return crate::open_engine_with_ram(EngineKind::Native, opts, &[], None);
	}
	if opts.cold || opts.snapshot.is_empty() {
		return crate::open_cold_engine(opts);
	}
	let (bytes, _origin, ram) = snapcache::load_with_ram(&opts.snapshot)?;
	crate::open_engine_with_ram(opts.engine, opts, &bytes, ram)
}

fn vm_thread_main(
	vm_id: String,
	preset: String,
	opts: RunOpts,
	ephemeral_dir: PathBuf,
	rx: mpsc::Receiver<VmCommand>,
	init_tx: mpsc::Sender<Result<Value, String>>,
) {
	let init_res = catch_unwind(AssertUnwindSafe(|| open_vm_engine(&opts)));
	let mut engine = match init_res {
		Ok(Ok(mut e)) => {
			e.set_host_cursor_active(true);
			e
		}
		Ok(Err(err)) => {
			let _ = init_tx.send(Err(err));
			return;
		}
		Err(payload) => {
			let msg = panic_message(payload.as_ref());
			let _ = init_tx.send(Err(format!("engine panic during vm_create: {msg}")));
			return;
		}
	};

	let mut render_buf = Vec::new();
	let (w, h) = engine.render(&mut render_buf);
	let last_frame = render_buf.clone();

	let mut worker = VmWorker {
		vm_id: vm_id.clone(),
		preset: preset.clone(),
		opts,
		ephemeral_dir,
		engine: Some(engine),
		paused: false,
		total_instructions: 0,
		last_mips: 0.0,
		last_fps: 0.0,
		last_halted: false,
		halt_streak: 0,
		last_halt_ip: 0,
		width: w,
		height: h,
		frame_serial: 1,
		render_buf,
		last_frame,
		last_shot_frame: Vec::new(),
		last_shot_dims: (0, 0),
		bugcheck: None,
	};

	let _ = init_tx.send(Ok(json!({
		"vm_id": worker.vm_id,
		"preset": worker.preset,
		"engine": worker.engine.as_ref().map(|e| e.name()).unwrap_or("crashed"),
		"width": worker.width,
		"height": worker.height,
		"frame_serial": worker.frame_serial,
	})));

	while let Ok(cmd) = rx.recv() {
		match cmd {
			VmCommand::Shutdown => break,
			VmCommand::SaveHandoff { path, reply } => {
				let res = worker.save_handoff(&path);
				let _ = reply.send(res);
			}
			VmCommand::Call { method, params, reply } => {
				let res = worker.handle_call(&method, &params);
				let _ = reply.send(res);
			}
		}
	}
}

impl VmWorker {
	fn save_handoff(&mut self, path: &Path) -> Result<(), String> {
		let Some(eng) = self.engine.as_mut() else {
			return Err("VM engine is in a crashed state".into());
		};
		let bytes = eng
			.save()
			.ok_or_else(|| format!("engine '{}' does not support snapshot save", eng.name()))?;
		if let Some(parent) = path.parent() {
			std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
		}
		std::fs::write(path, &bytes).map_err(|e| format!("{}: {e}", path.display()))
	}

	fn handle_call(&mut self, method: &str, params: &Value) -> Result<Value, String> {
		// Allow status/bugcheck/reset even if the engine previously panicked.
		match method {
			"vm_status" => return Ok(self.status_json()),
			"dbg_bugcheck_status" => {
				return Ok(json!({
					"vm_id": self.vm_id,
					"bugcheck": self.bugcheck,
				}));
			}
			"vm_pause" => {
				self.paused = true;
				return Ok(json!({ "vm_id": self.vm_id, "state": "paused" }));
			}
			"vm_resume" => {
				self.paused = false;
				return Ok(json!({ "vm_id": self.vm_id, "state": "running" }));
			}
			"vm_reset" => return self.reset_vm(),
			_ => {}
		}

		if self.engine.is_none() {
			return Err(format!(
				"VM '{}' crashed earlier ({}); call vm_reset or vm_destroy",
				self.vm_id,
				self.bugcheck
					.as_ref()
					.map(|b| b.message.as_str())
					.unwrap_or("unknown panic")
			));
		}

		// Wrap every engine operation in catch_unwind so a guest-triggered Rust panic is
		// captured cleanly as a BugcheckReport instead of bringing down the daemon.
		let res = catch_unwind(AssertUnwindSafe(|| self.dispatch_engine_call(method, params)));
		match res {
			Ok(r) => r,
			Err(payload) => {
				let msg = panic_message(payload.as_ref());
				self.engine = None;
				let report = BugcheckReport {
					kind: "rust_panic".into(),
					message: msg.clone(),
					rip: "0x00000000".into(),
					regs: None,
					text_screen: String::new(),
					auto_png_path: None,
				};
				self.bugcheck = Some(report.clone());
				Ok(json!({
					"vm_id": self.vm_id,
					"error": msg,
					"bugcheck": report,
				}))
			}
		}
	}

	fn dispatch_engine_call(&mut self, method: &str, params: &Value) -> Result<Value, String> {
		match method {
			"vm_run" | "vm_step" => self.cmd_run(params),
			"vm_wait_idle" => self.cmd_wait_idle(params),
			"vm_wait_screen_change" => self.cmd_wait_screen_change(params),
			"vm_screenshot" => self.cmd_screenshot(params),
			"vm_text_screen" => {
				let text = self.engine.as_mut().unwrap().text_screen();
				Ok(json!({ "vm_id": self.vm_id, "text": text }))
			}
			"vm_mouse_click" => self.cmd_mouse_click(params),
			"vm_mouse_move" => self.cmd_mouse_move(params),
			"vm_mouse_drag" => self.cmd_mouse_drag(params),
			"vm_mouse_wheel" => self.cmd_mouse_wheel(params),
			"vm_type_text" => self.cmd_type_text(params),
			"vm_key_chord" => self.cmd_key_chord(params),
			"vm_launch_app" => self.cmd_launch_app(params),
			"vm_resize" => self.cmd_resize(params),
			"vm_snapshot_save" => self.cmd_snapshot_save(params),
			"vm_snapshot_restore" => self.cmd_snapshot_restore(params),
			"dbg_regs" => {
				let c = self.engine.as_mut().unwrap().cpu_state();
				Ok(json!({ "vm_id": self.vm_id, "regs": RegsSnapshot::from(c) }))
			}
			"dbg_mem_read" => self.cmd_dbg_mem_read(params),
			"dbg_mem_search" => self.cmd_dbg_mem_search(params),
			"dbg_extract_file" => self.cmd_dbg_extract_file(params),
			"dbg_trace_dll" => self.cmd_dbg_trace_dll(params),
			other => Err(format!("unsupported VM method: {other}")),
		}
	}

	fn status_json(&mut self) -> Value {
		let (ip_str, eng_name, cursor_suppressed, cursor_name, probe) = if let Some(eng) = self.engine.as_mut() {
			let c = eng.cpu_state();
			(format!("0x{:08X}", c.ip), eng.name(), eng.is_guest_cursor_suppressed(), eng.cursor_name(), eng.profile_probe())
		} else {
			("0x00000000".into(), "crashed", false, None, crate::engine::EngineProfileProbe::default())
		};
		let state = if self.engine.is_none() {
			"crashed"
		} else if self.paused {
			"paused"
		} else {
			"running"
		};
		json!({
			"vm_id": self.vm_id,
			"preset": self.preset,
			"engine": eng_name,
			"state": state,
			"width": self.width,
			"height": self.height,
			"ip": ip_str,
			"instructions": self.total_instructions,
			"mips": (self.last_mips * 100.0).round() / 100.0,
			"fps": (self.last_fps * 100.0).round() / 100.0,
			"halted": self.last_halted,
			"cursor_suppressed": cursor_suppressed,
			"cursor_name": cursor_name,
			"jit_enabled": probe.jit_enabled,
			"svga_enabled": probe.svga_enabled,
			"cpl": probe.cpl,
			"cr3": format!("0x{:08X}", probe.cr3),
			"disk_ops": probe.disk_ops,
			"disk_irq_pending": probe.disk_irq_pending,
			"frame_serial": self.frame_serial,
			"rss_mb": (devtools::peak_rss_mb() * 10.0).round() / 10.0,
			"bugcheck": self.bugcheck,
		})
	}

	fn reset_vm(&mut self) -> Result<Value, String> {
		let mut eng = open_vm_engine(&self.opts)?;
		let (w, h) = eng.render(&mut self.render_buf);
		self.engine = Some(eng);
		self.paused = false;
		self.total_instructions = 0;
		self.last_halted = false;
		self.halt_streak = 0;
		self.width = w;
		self.height = h;
		self.frame_serial += 1;
		self.last_frame.clone_from(&self.render_buf);
		self.bugcheck = None;
		Ok(self.status_json())
	}

	fn refresh_frame_and_check_bugcheck(&mut self) {
		let Some(eng) = self.engine.as_mut() else { return };
		let (w, h) = eng.render(&mut self.render_buf);
		if w != self.width || h != self.height || self.render_buf != self.last_frame {
			self.width = w;
			self.height = h;
			self.last_frame.clone_from(&self.render_buf);
			self.frame_serial += 1;
		}
		self.check_bugcheck_after_step();
	}

	fn check_bugcheck_after_step(&mut self) {
		let Some(eng) = self.engine.as_mut() else { return };
		let mut detected: Option<(String, String)> = None;

		// 1. Visual BSOD check (reuses resnap::validate_frame heuristic).
		if let Some((kind, msg)) = detect_bsod_frame(self.width, self.height, &self.last_frame) {
			detected = Some((kind, msg));
		}

		// 2. Text-mode BSOD / STOP code check.
		let text = eng.text_screen();
		if detected.is_none() && !text.is_empty() {
			let upper = text.to_ascii_uppercase();
			if upper.contains("*** STOP:")
				|| upper.contains("BUGCHECK")
				|| upper.contains("IRQL_NOT_LESS_OR_EQUAL")
				|| upper.contains("KERNEL_DATA_INPAGE_ERROR")
				|| upper.contains("PAGE_FAULT_IN_NONPAGED_AREA")
			{
				detected = Some(("bsod_text".into(), "Windows STOP/BUGCHECK detected in VGA text screen".into()));
			}
		}

		// 3. Triple-fault / tight halt loop at IP == 0.
		let cpu = eng.cpu_state();
		if self.last_halted && cpu.ip == 0 {
			if self.last_halt_ip == 0 {
				self.halt_streak = self.halt_streak.saturating_add(1);
			} else {
				self.halt_streak = 1;
			}
			self.last_halt_ip = cpu.ip;
			if detected.is_none() && self.halt_streak >= 3 {
				detected = Some(("halt_loop".into(), "CPU halted at IP=0x00000000 across consecutive slices".into()));
			}
		} else {
			self.halt_streak = 0;
			self.last_halt_ip = cpu.ip;
		}

		if let Some((kind, message)) = detected {
			let already_same = self
				.bugcheck
				.as_ref()
				.is_some_and(|b| b.kind == kind && b.auto_png_path.is_some());
			if !already_same {
				let png_path = self.ephemeral_dir.join(format!("bugcheck-{}.png", self.frame_serial));
				let saved_path = if self.width > 0
					&& self.height > 0
					&& crate::write_png(&png_path.display().to_string(), self.width, self.height, &self.last_frame).is_ok()
				{
					Some(png_path.display().to_string())
				} else {
					None
				};
				self.bugcheck = Some(BugcheckReport {
					kind,
					message,
					rip: format!("0x{:08X}", cpu.ip),
					regs: Some(RegsSnapshot::from(cpu)),
					text_screen: text,
					auto_png_path: saved_path,
				});
			}
		}
	}

	fn cmd_run(&mut self, params: &Value) -> Result<Value, String> {
		let eng = self.engine.as_mut().unwrap();
		let t0 = Instant::now();
		let mut instr = 0u64;
		let mut halted = false;
		let mut hwnd_events: Vec<vibe_dev::machine::GuestHwndSyncEvent> = Vec::new();
		let target_fps = std::env::var("VIBEBOX_FPS")
			.ok()
			.and_then(|v| v.parse::<u64>().ok())
			.unwrap_or(120)
			.clamp(30, 240);
		let frame_slice = Duration::from_micros((1_000_000u64 / target_fps).max(1));

		let mut frame_times_ms: Vec<f64> = Vec::new();
		if let Some(n) = params.get("instructions").and_then(Value::as_u64) {
			let st = eng.run(n);
			hwnd_events.extend(eng.take_hwnd_syncs());
			instr += st.instructions;
			halted = st.halted;
		} else if let Some(frames) = params.get("frames").and_then(Value::as_u64) {
			let mut px = Vec::new();
			frame_times_ms.reserve(frames as usize);
			let mut next_deadline = Instant::now() + frame_slice;
			for _ in 0..frames {
				let ft0 = Instant::now();
				let st = eng.run_until(next_deadline);
				hwnd_events.extend(eng.take_hwnd_syncs());
				instr += st.instructions;
				halted = st.halted;
				let (w, h) = eng.render(&mut px);
				self.width = w;
				self.height = h;
				let now = Instant::now();
				frame_times_ms.push(ft0.elapsed().as_secs_f64() * 1e3);
				next_deadline = (next_deadline + frame_slice).max(now);
			}
			let secs = t0.elapsed().as_secs_f64().max(1e-6);
			self.last_fps = frames as f64 / secs;
		} else {
			let ms = params.get("ms").and_then(Value::as_u64).unwrap_or(100);
			let st = eng.run_until(Instant::now() + Duration::from_millis(ms));
			hwnd_events.extend(eng.take_hwnd_syncs());
			instr += st.instructions;
			halted = st.halted;
		}

		let (frame_p99_ms, frame_max_ms) = if !frame_times_ms.is_empty() {
			frame_times_ms.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
			let n = frame_times_ms.len();
			let p99_idx = ((n * 99 + 99) / 100).saturating_sub(1).min(n - 1);
			(
				(frame_times_ms[p99_idx] * 100.0).round() / 100.0,
				(frame_times_ms[n - 1] * 100.0).round() / 100.0,
			)
		} else {
			(0.0, 0.0)
		};

		let elapsed = t0.elapsed();
		self.total_instructions += instr;
		self.last_halted = halted;
		self.last_mips = instr as f64 / elapsed.as_secs_f64().max(1e-9) / 1e6;
		self.refresh_frame_and_check_bugcheck();

		let hwnd_events_json: Vec<Value> = hwnd_events
			.into_iter()
			.map(|ev| {
				json!({
					"opcode": ev.opcode,
					"flags": ev.flags,
					"hwnd": ev.hwnd,
					"client_x": ev.client_x,
					"client_y": ev.client_y,
					"client_w": ev.client_w,
					"client_h": ev.client_h,
				})
			})
			.collect();

		Ok(json!({
			"vm_id": self.vm_id,
			"instructions": instr,
			"total_instructions": self.total_instructions,
			"elapsed_ms": (elapsed.as_secs_f64() * 1e3 * 100.0).round() / 100.0,
			"mips": (self.last_mips * 100.0).round() / 100.0,
			"halted": self.last_halted,
			"width": self.width,
			"height": self.height,
			"frame_serial": self.frame_serial,
			"frame_p99_ms": frame_p99_ms,
			"frame_max_ms": frame_max_ms,
			"bugcheck": self.bugcheck,
			"hwnd_events": hwnd_events_json,
		}))
	}

	fn cmd_wait_idle(&mut self, params: &Value) -> Result<Value, String> {
		let max_ms = params.get("max_ms").and_then(Value::as_u64).unwrap_or(5000);
		let quiet_slices = params.get("quiet_slices").and_then(Value::as_u64).unwrap_or(10) as u32;
		let deadline = Instant::now() + Duration::from_millis(max_ms);
		let t0 = Instant::now();
		let mut idle = 0u32;
		let mut busy_instr = 0u64;
		let mut total = 0u64;
		let mut halted = false;

		let eng = self.engine.as_mut().unwrap();
		while Instant::now() < deadline && idle < quiet_slices {
			let st = eng.run(100_000);
			total += st.instructions;
			halted = st.halted;
			if st.halted {
				idle += 1;
			} else {
				idle = 0;
				busy_instr += st.instructions;
			}
		}
		self.total_instructions += total;
		self.last_halted = halted;
		self.refresh_frame_and_check_bugcheck();

		Ok(json!({
			"vm_id": self.vm_id,
			"settled": idle >= quiet_slices,
			"busy_instructions": busy_instr,
			"elapsed_ms": (t0.elapsed().as_secs_f64() * 1e3 * 100.0).round() / 100.0,
			"halted": halted,
			"frame_serial": self.frame_serial,
			"bugcheck": self.bugcheck,
		}))
	}

	fn cmd_wait_screen_change(&mut self, params: &Value) -> Result<Value, String> {
		let timeout_ms = params.get("timeout_ms").and_then(Value::as_u64).unwrap_or(5000);
		let min_diff_pct = params.get("min_diff_pct").and_then(Value::as_f64).unwrap_or(0.5);
		let stable_ms = params.get("stable_ms").and_then(Value::as_u64).unwrap_or(0);
		let roi = parse_roi(params.get("roi"))?;

		let eng = self.engine.as_mut().unwrap();
		let (bw, bh) = eng.render(&mut self.render_buf);
		let baseline = self.render_buf.clone();

		let t0 = Instant::now();
		let deadline = t0 + Duration::from_millis(timeout_ms);
		let mut changed = false;
		let mut last_diff = 0.0f64;
		let mut stable_since: Option<Instant> = None;
		let mut prev_cur: Vec<u32> = Vec::new();
		let mut prev_dims = (bw, bh);

		while Instant::now() < deadline {
			let slice_end = (Instant::now() + Duration::from_millis(50)).min(deadline);
			let st = eng.run_until(slice_end);
			self.total_instructions += st.instructions;
			self.last_halted = st.halted;

			let (cw, ch) = eng.render(&mut self.render_buf);
			let diff = pixel_diff_pct(&baseline, (bw, bh), &self.render_buf, (cw, ch), roi);
			last_diff = diff;

			if diff >= min_diff_pct {
				changed = true;
				if stable_ms == 0 {
					self.width = cw;
					self.height = ch;
					self.last_frame.clone_from(&self.render_buf);
					self.frame_serial += 1;
					break;
				}
				let step_diff = if prev_cur.is_empty() {
					100.0
				} else {
					pixel_diff_pct(&prev_cur, prev_dims, &self.render_buf, (cw, ch), roi)
				};
				if step_diff < 0.05 {
					let since = stable_since.get_or_insert_with(Instant::now);
					if since.elapsed() >= Duration::from_millis(stable_ms) {
						self.width = cw;
						self.height = ch;
						self.last_frame.clone_from(&self.render_buf);
						self.frame_serial += 1;
						break;
					}
				} else {
					stable_since = None;
				}
				prev_cur.clone_from(&self.render_buf);
				prev_dims = (cw, ch);
			}
		}

		self.check_bugcheck_after_step();

		Ok(json!({
			"vm_id": self.vm_id,
			"changed": changed,
			"diff_pct": (last_diff * 1000.0).round() / 1000.0,
			"elapsed_ms": (t0.elapsed().as_secs_f64() * 1e3 * 100.0).round() / 100.0,
			"width": self.width,
			"height": self.height,
			"frame_serial": self.frame_serial,
			"bugcheck": self.bugcheck,
		}))
	}

	fn cmd_screenshot(&mut self, params: &Value) -> Result<Value, String> {
		let format = params.get("format").and_then(Value::as_str).unwrap_or("path");
		let roi = parse_roi(params.get("roi"))?;
		let out_path = params.get("out_path").and_then(Value::as_str);
		let compare_prev = params.get("compare_prev").and_then(Value::as_bool).unwrap_or(false);
		let show_guest_cursor = params
			.get("show_guest_cursor")
			.and_then(Value::as_bool)
			.unwrap_or(false);

		let eng = self.engine.as_mut().unwrap();
		eng.set_host_cursor_active(!show_guest_cursor);

		let t0 = Instant::now();
		let (w, h) = eng.render(&mut self.render_buf);
		let render_ms = t0.elapsed().as_secs_f64() * 1e3;

		if show_guest_cursor {
			eng.set_host_cursor_active(true);
		}

		let diff_prev_pct = if compare_prev && !self.last_shot_frame.is_empty() {
			Some(
				(pixel_diff_pct(&self.last_shot_frame, self.last_shot_dims, &self.render_buf, (w, h), roi) * 1000.0)
					.round()
					/ 1000.0,
			)
		} else {
			None
		};

		if w != self.width || h != self.height || self.render_buf != self.last_frame {
			self.width = w;
			self.height = h;
			self.last_frame.clone_from(&self.render_buf);
			self.frame_serial += 1;
		}
		self.last_shot_frame.clone_from(&self.render_buf);
		self.last_shot_dims = (w, h);

		let (out_w, out_h, png_bytes) = match roi {
			Some(r) => {
				let (cw, ch, cropped) = crop_rgba(&self.render_buf, w, h, r);
				(cw, ch, encode_png_bytes(cw, ch, &cropped)?)
			}
			None => (w, h, encode_png_bytes(w, h, &self.render_buf)?),
		};
		let target_path = match out_path {
			Some(p) => PathBuf::from(p),
			None => self.ephemeral_dir.join(format!("shot-{}.png", self.frame_serial)),
		};
		if let Some(parent) = target_path.parent() {
			let _ = std::fs::create_dir_all(parent);
		}
		std::fs::write(&target_path, &png_bytes)
			.map_err(|e| format!("write screenshot {}: {e}", target_path.display()))?;

		let mut resp = json!({
			"vm_id": self.vm_id,
			"width": out_w,
			"height": out_h,
			"frame_serial": self.frame_serial,
			"render_ms": (render_ms * 100.0).round() / 100.0,
			"png_path": target_path.display().to_string(),
			"diff_prev_pct": diff_prev_pct,
		});
		if format == "base64" {
			resp["base64"] = json!(base64_encode(&png_bytes));
		}
		Ok(resp)
	}

	fn cmd_mouse_click(&mut self, params: &Value) -> Result<Value, String> {
		let x = params.get("x").and_then(Value::as_i64).ok_or("vm_mouse_click requires x")? as i32;
		let y = params.get("y").and_then(Value::as_i64).ok_or("vm_mouse_click requires y")? as i32;
		let btn = parse_mouse_button(params.get("button"));
		let clicks = params.get("clicks").and_then(Value::as_u64).unwrap_or(1).clamp(1, 5);
		let hold_ms = params.get("hold_ms").and_then(Value::as_u64).unwrap_or(40);

		let eng = self.engine.as_mut().unwrap();
		eng.mouse_abs(x, y, 0);
		let st = eng.run_until(Instant::now() + Duration::from_millis(25));
		self.total_instructions += st.instructions;
		for _ in 0..clicks {
			eng.mouse_abs(x, y, btn);
			let s1 = eng.run_until(Instant::now() + Duration::from_millis(hold_ms));
			eng.mouse_abs(x, y, 0);
			let s2 = eng.run_until(Instant::now() + Duration::from_millis(40));
			self.total_instructions += s1.instructions + s2.instructions;
		}
		self.refresh_frame_and_check_bugcheck();
		Ok(json!({
			"vm_id": self.vm_id,
			"x": x,
			"y": y,
			"button": btn,
			"clicks": clicks,
			"frame_serial": self.frame_serial,
		}))
	}

	fn cmd_mouse_move(&mut self, params: &Value) -> Result<Value, String> {
		let x = params.get("x").and_then(Value::as_i64).ok_or("vm_mouse_move requires x")? as i32;
		let y = params.get("y").and_then(Value::as_i64).ok_or("vm_mouse_move requires y")? as i32;
		let buttons = params.get("buttons").and_then(Value::as_u64).unwrap_or(0) as u8;
		let relative = params.get("relative").and_then(Value::as_bool).unwrap_or(false);

		let eng = self.engine.as_mut().unwrap();
		if relative {
			eng.mouse_rel(x, y, buttons);
		} else {
			eng.mouse_abs(x, y, buttons);
		}
		let st = eng.run_until(Instant::now() + Duration::from_millis(20));
		self.total_instructions += st.instructions;
		self.refresh_frame_and_check_bugcheck();
		Ok(json!({ "vm_id": self.vm_id, "x": x, "y": y, "relative": relative, "frame_serial": self.frame_serial }))
	}

	fn cmd_mouse_drag(&mut self, params: &Value) -> Result<Value, String> {
		let fx = params.get("from_x").and_then(Value::as_i64).ok_or("vm_mouse_drag requires from_x")? as i32;
		let fy = params.get("from_y").and_then(Value::as_i64).ok_or("vm_mouse_drag requires from_y")? as i32;
		let tx = params.get("to_x").and_then(Value::as_i64).ok_or("vm_mouse_drag requires to_x")? as i32;
		let ty = params.get("to_y").and_then(Value::as_i64).ok_or("vm_mouse_drag requires to_y")? as i32;
		let btn = parse_mouse_button(params.get("button"));
		let steps = params.get("steps").and_then(Value::as_u64).unwrap_or(10).clamp(1, 200);
		let duration_ms = params.get("duration_ms").and_then(Value::as_u64).unwrap_or(200);
		let step_ms = (duration_ms / steps).max(10);

		let eng = self.engine.as_mut().unwrap();
		eng.mouse_abs(fx, fy, 0);
		let s0 = eng.run_until(Instant::now() + Duration::from_millis(25));
		self.total_instructions += s0.instructions;
		eng.mouse_abs(fx, fy, btn);
		let s1 = eng.run_until(Instant::now() + Duration::from_millis(30));
		self.total_instructions += s1.instructions;

		for i in 1..=steps {
			let t = i as f64 / steps as f64;
			let cx = fx + ((tx - fx) as f64 * t).round() as i32;
			let cy = fy + ((ty - fy) as f64 * t).round() as i32;
			eng.mouse_abs(cx, cy, btn);
			let s = eng.run_until(Instant::now() + Duration::from_millis(step_ms));
			self.total_instructions += s.instructions;
		}
		eng.mouse_abs(tx, ty, 0);
		let s2 = eng.run_until(Instant::now() + Duration::from_millis(40));
		self.total_instructions += s2.instructions;
		self.refresh_frame_and_check_bugcheck();
		Ok(json!({ "vm_id": self.vm_id, "from": [fx, fy], "to": [tx, ty], "frame_serial": self.frame_serial }))
	}

	fn cmd_mouse_wheel(&mut self, params: &Value) -> Result<Value, String> {
		let notches = params.get("notches").and_then(Value::as_i64).ok_or("vm_mouse_wheel requires notches")? as i32;
		let eng = self.engine.as_mut().unwrap();
		eng.mouse_wheel(notches);
		let st = eng.run_until(Instant::now() + Duration::from_millis(30));
		self.total_instructions += st.instructions;
		self.refresh_frame_and_check_bugcheck();
		Ok(json!({ "vm_id": self.vm_id, "notches": notches, "frame_serial": self.frame_serial }))
	}

	fn cmd_type_text(&mut self, params: &Value) -> Result<Value, String> {
		let raw = req_str(params, "text")?;
		let pace_ms = params.get("pace_ms").and_then(Value::as_u64).unwrap_or(20);
		let normalized = raw.replace("\r\n", "\r").replace('\n', "\r");

		let eng = self.engine.as_mut().unwrap();
		let mut typed = 0usize;
		for c in normalized.chars() {
			let Some((sc, shift)) = crate::scancode(c) else { continue };
			if shift {
				eng.key(0x2A);
				self.total_instructions += eng.run_until(Instant::now() + Duration::from_millis(pace_ms)).instructions;
			}
			eng.key(sc);
			self.total_instructions += eng.run_until(Instant::now() + Duration::from_millis(pace_ms)).instructions;
			eng.key(sc | 0x80);
			self.total_instructions += eng.run_until(Instant::now() + Duration::from_millis(pace_ms)).instructions;
			if shift {
				eng.key(0xAA);
				self.total_instructions += eng.run_until(Instant::now() + Duration::from_millis(pace_ms)).instructions;
			}
			typed += 1;
		}
		self.refresh_frame_and_check_bugcheck();
		Ok(json!({ "vm_id": self.vm_id, "chars_typed": typed, "frame_serial": self.frame_serial }))
	}

	fn cmd_key_chord(&mut self, params: &Value) -> Result<Value, String> {
		let chord = req_str(params, "chord")?;
		let eng = self.engine.as_mut().unwrap();
		crate::send_key_chord(eng.as_mut(), chord)?;
		self.refresh_frame_and_check_bugcheck();
		Ok(json!({ "vm_id": self.vm_id, "chord": chord, "frame_serial": self.frame_serial }))
	}

	fn cmd_launch_app(&mut self, params: &Value) -> Result<Value, String> {
		let command = req_str(params, "command")?;
		let wait_ms = params.get("wait_ms").and_then(Value::as_u64).unwrap_or(600);
		let strategy = launch_strategy_for_preset(&self.preset);
		let eng = self.engine.as_mut().unwrap();
		let method = match strategy {
			LaunchStrategy::DirectType => "direct_type",
			LaunchStrategy::ProgramManager => {
				crate::send_key_chord(eng.as_mut(), "Alt+f")?;
				self.total_instructions += eng.run_until(Instant::now() + Duration::from_millis(150)).instructions;
				crate::type_text(eng.as_mut(), "r");
				self.total_instructions += eng.run_until(Instant::now() + Duration::from_millis(250)).instructions;
				"alt_f_r"
			}
			LaunchStrategy::RunDialog => {
				crate::send_key_chord(eng.as_mut(), "Win+R")?;
				self.total_instructions += eng.run_until(Instant::now() + Duration::from_millis(250)).instructions;
				"win_r"
			}
		};
		crate::type_text(eng.as_mut(), &format!("{command}\r"));
		self.total_instructions += eng.run_until(Instant::now() + Duration::from_millis(wait_ms)).instructions;
		self.refresh_frame_and_check_bugcheck();
		Ok(json!({
			"vm_id": self.vm_id,
			"command": command,
			"method": method,
			"frame_serial": self.frame_serial,
			"bugcheck": self.bugcheck,
		}))
	}

	fn cmd_resize(&mut self, params: &Value) -> Result<Value, String> {
		let width = params.get("width").and_then(Value::as_u64).ok_or("vm_resize requires width")? as u32;
		let height = params.get("height").and_then(Value::as_u64).ok_or("vm_resize requires height")? as u32;
		let wait_change_ms = params.get("wait_change_ms").and_then(Value::as_u64).unwrap_or(500);

		if width == self.width && height == self.height {
			return Ok(json!({
				"vm_id": self.vm_id,
				"requested": [width, height],
				"aligned": [self.width, self.height],
				"actual": [self.width, self.height],
				"frame_serial": self.frame_serial,
			}));
		}

		let eng = self.engine.as_mut().unwrap();
		let (aw, ah) = eng.request_display_resize(width, height);
		if aw == self.width && ah == self.height {
			return Ok(json!({
				"vm_id": self.vm_id,
				"requested": [width, height],
				"aligned": [aw, ah],
				"actual": [self.width, self.height],
				"frame_serial": self.frame_serial,
			}));
		}

		let deadline = Instant::now() + Duration::from_millis(wait_change_ms);
		let mut last_dims = (self.width, self.height);
		let mut rendered = false;
		while Instant::now() < deadline {
			let st = eng.run_until(Instant::now() + Duration::from_millis(50));
			self.total_instructions += st.instructions;
			let (cw, ch) = eng.render(&mut self.render_buf);
			last_dims = (cw, ch);
			rendered = true;
			if cw == aw && ch == ah {
				break;
			}
		}
		if !rendered {
			last_dims = eng.render(&mut self.render_buf);
		}
		if last_dims.0 != self.width || last_dims.1 != self.height || self.render_buf != self.last_frame {
			self.width = last_dims.0;
			self.height = last_dims.1;
			self.last_frame.clone_from(&self.render_buf);
			self.frame_serial += 1;
		}
		self.check_bugcheck_after_step();
		Ok(json!({
			"vm_id": self.vm_id,
			"requested": [width, height],
			"aligned": [aw, ah],
			"actual": [self.width, self.height],
			"frame_serial": self.frame_serial,
		}))
	}

	fn cmd_snapshot_save(&mut self, params: &Value) -> Result<Value, String> {
		let ephemeral = params.get("ephemeral").and_then(Value::as_bool).unwrap_or(true);
		let compress = params.get("compress").and_then(Value::as_bool).unwrap_or(false);
		let name = params
			.get("name")
			.and_then(Value::as_str)
			.map(String::from)
			.unwrap_or_else(|| format!("snap-{}", self.frame_serial));

		let eng = self.engine.as_mut().unwrap();
		let raw = eng
			.save()
			.ok_or_else(|| format!("engine '{}' does not support snapshot save", eng.name()))?;
		let (bytes, ext) = if compress {
			(resnap::compress_brotli(&raw, 6)?, "vds.br")
		} else {
			(raw, "vds")
		};

		let dir = if ephemeral {
			self.ephemeral_dir.join("snaps")
		} else {
			saved_snapshots_root()
		};
		std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
		let filename = if name.ends_with(".vds") || name.ends_with(".vds.br") {
			name
		} else {
			format!("{name}.{ext}")
		};
		let path = dir.join(&filename);
		std::fs::write(&path, &bytes).map_err(|e| format!("write {}: {e}", path.display()))?;
		Ok(json!({
			"vm_id": self.vm_id,
			"name": filename,
			"path": path.display().to_string(),
			"size_bytes": bytes.len(),
			"ephemeral": ephemeral,
			"compressed": compress,
		}))
	}

	fn cmd_snapshot_restore(&mut self, params: &Value) -> Result<Value, String> {
		let path = if let Some(p) = params.get("path").and_then(Value::as_str) {
			PathBuf::from(p)
		} else {
			let name = req_str(params, "name")?;
			let eph = self.ephemeral_dir.join("snaps");
			let saved = saved_snapshots_root();
			let candidates = [
				eph.join(name),
				eph.join(format!("{name}.vds")),
				eph.join(format!("{name}.vds.br")),
				saved.join(name),
				saved.join(format!("{name}.vds")),
				saved.join(format!("{name}.vds.br")),
			];
			candidates
				.into_iter()
				.find(|p| p.is_file())
				.ok_or_else(|| format!("snapshot '{name}' not found"))?
		};

		let raw = std::fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
		let bytes = if path.extension().and_then(|s| s.to_str()) == Some("br") {
			resnap::decompress_brotli(&raw)?
		} else {
			raw
		};
		self.engine.as_mut().unwrap().load(&bytes)?;
		self.bugcheck = None;
		self.refresh_frame_and_check_bugcheck();
		Ok(json!({
			"vm_id": self.vm_id,
			"restored": true,
			"path": path.display().to_string(),
			"width": self.width,
			"height": self.height,
			"frame_serial": self.frame_serial,
		}))
	}
}

// ---------------------------------------------------------------------------
// Agent-owned worktree instances & hot-patching
// ---------------------------------------------------------------------------

fn default_target_dir() -> PathBuf {
	if let Some(d) = std::env::var_os("CARGO_TARGET_DIR") {
		if !d.is_empty() {
			return PathBuf::from(d);
		}
	}
	crate::snapcache::cache_dir()
		.parent()
		.map(|p| p.join("vibeos-cargo-target"))
		.unwrap_or_else(|| PathBuf::from("/tmp/vibeos-cargo-target"))
}

/// Compiles `vibe-box` from `tree_path` with `--message-format=json` and returns
/// `(ok, binary_path, build_ms, diagnostics)`.
pub fn cargo_build_vibebox(
	tree_path: &Path,
	target_dir: &Path,
	release: bool,
) -> Result<(bool, PathBuf, f64, Vec<CargoDiagnostic>), String> {
	let manifest = tree_path.join("rust/Cargo.toml");
	if !manifest.is_file() {
		return Err(format!("Cargo.toml not found at {}", manifest.display()));
	}
	let t0 = Instant::now();
	let mut cmd = Command::new("cargo");
	cmd.arg("build")
		.arg("--manifest-path")
		.arg(&manifest)
		.arg("-p")
		.arg("vibe-box")
		.arg("--message-format=json")
		.env("CARGO_TARGET_DIR", target_dir)
		.stdout(Stdio::piped())
		.stderr(Stdio::piped());
	if release {
		cmd.arg("--release");
	}
	let out = cmd.output().map_err(|e| format!("failed to run cargo build: {e}"))?;
	let build_ms = t0.elapsed().as_secs_f64() * 1e3;
	let stdout = String::from_utf8_lossy(&out.stdout);
	let diagnostics = parse_cargo_diagnostics(&stdout);
	let profile_dir = if release { "release" } else { "debug" };
	let bin_name = if cfg!(windows) { "vibebox.exe" } else { "vibebox" };
	let bin_path = target_dir.join(profile_dir).join(bin_name);
	Ok((out.status.success() && bin_path.is_file(), bin_path, build_ms, diagnostics))
}

/// Parses `cargo --message-format=json` stdout lines into structured diagnostics.
pub fn parse_cargo_diagnostics(stdout: &str) -> Vec<CargoDiagnostic> {
	let mut out = Vec::new();
	for line in stdout.lines() {
		let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
		if v.get("reason").and_then(Value::as_str) != Some("compiler-message") {
			continue;
		}
		let Some(msg) = v.get("message") else { continue };
		let level = msg
			.get("level")
			.and_then(Value::as_str)
			.unwrap_or("unknown")
			.to_string();
		if level != "error" && level != "warning" {
			continue;
		}
		let code = msg
			.get("code")
			.and_then(|c| c.get("code"))
			.and_then(Value::as_str)
			.map(String::from);
		let text = msg
			.get("message")
			.and_then(Value::as_str)
			.unwrap_or("")
			.to_string();
		let rendered = msg.get("rendered").and_then(Value::as_str).map(String::from);
		let primary_span = msg
			.get("spans")
			.and_then(Value::as_array)
			.and_then(|arr| {
				arr.iter()
					.find(|s| s.get("is_primary").and_then(Value::as_bool) == Some(true))
					.or_else(|| arr.first())
			});
		let file = primary_span
			.and_then(|s| s.get("file_name"))
			.and_then(Value::as_str)
			.map(String::from);
		let line_no = primary_span
			.and_then(|s| s.get("line_start"))
			.and_then(Value::as_u64)
			.map(|n| n as u32);
		let col = primary_span
			.and_then(|s| s.get("column_start"))
			.and_then(Value::as_u64)
			.map(|n| n as u32);
		out.push(CargoDiagnostic {
			level,
			code,
			message: text,
			file,
			line: line_no,
			col,
			rendered,
		});
	}
	out
}

fn instance_spawn(state: &Arc<Mutex<DaemonState>>, params: &Value) -> Result<Value, String> {
	let tree_path = params
		.get("tree_path")
		.and_then(Value::as_str)
		.map(PathBuf::from);
	let release = params
		.get("profile")
		.and_then(Value::as_str)
		.map(|p| p != "debug")
		.unwrap_or(true);
	let target_dir = params
		.get("target_dir")
		.and_then(Value::as_str)
		.map(PathBuf::from)
		.unwrap_or_else(default_target_dir);

	let (src_bin, build_ms, diagnostics) = if let Some(ref tree) = tree_path {
		let (ok, bin, ms, diags) = cargo_build_vibebox(tree, &target_dir, release)?;
		if !ok {
			return Ok(json!({
				"ok": false,
				"build_ms": (ms * 100.0).round() / 100.0,
				"diagnostics": diags,
			}));
		}
		(bin, ms, diags)
	} else {
		let cur = std::env::current_exe().map_err(|e| format!("current_exe: {e}"))?;
		(cur, 0.0, Vec::new())
	};

	let id = {
		let mut st = state.lock().unwrap();
		let seq = st.next_inst_seq;
		st.next_inst_seq += 1;
		format!("inst-{seq}")
	};

	let stage_dir = instances_root().join(&id);
	std::fs::create_dir_all(&stage_dir)
		.map_err(|e| format!("create {}: {e}", stage_dir.display()))?;
	let staged_bin = stage_dir.join("vibebox-1");
	std::fs::copy(&src_bin, &staged_bin)
		.map_err(|e| format!("stage binary {} -> {}: {e}", src_bin.display(), staged_bin.display()))?;

	let socket_path = ipc::instance_socket_path(&id);
	let child = spawn_daemon_child(&staged_bin, &socket_path, None)?;
	let pid = child.id();
	wait_for_daemon_ready(&socket_path, Duration::from_secs(5))?;

	let inst = ManagedInstance {
		id: id.clone(),
		tree_path,
		target_dir,
		release,
		socket_path: socket_path.clone(),
		binary_path: staged_bin.clone(),
		generation: 1,
		pid,
		child: Some(child),
		stage_dir,
	};
	state.lock().unwrap().instances.insert(id.clone(), inst);

	Ok(json!({
		"ok": true,
		"instance_id": id,
		"pid": pid,
		"socket": socket_path.display().to_string(),
		"binary_path": staged_bin.display().to_string(),
		"generation": 1,
		"build_ms": (build_ms * 100.0).round() / 100.0,
		"diagnostics": diagnostics,
	}))
}

fn instance_hot_rebuild(state: &Arc<Mutex<DaemonState>>, params: &Value) -> Result<Value, String> {
	let id = req_str(params, "instance_id")?;
	let (tree_path, target_dir, release, socket_path, stage_dir, next_gen) = {
		let st = state.lock().unwrap();
		let inst = st
			.instances
			.get(id)
			.ok_or_else(|| format!("instance '{id}' not found"))?;
		let tree = inst
			.tree_path
			.clone()
			.unwrap_or_else(crate::repo_root);
		let rel = params.get("release").and_then(Value::as_bool).unwrap_or(inst.release);
		(
			tree,
			inst.target_dir.clone(),
			rel,
			inst.socket_path.clone(),
			inst.stage_dir.clone(),
			inst.generation + 1,
		)
	};

	// Build-first: guest VMs keep running uninterrupted while cargo compiles.
	let (ok, built_bin, build_ms, diagnostics) = cargo_build_vibebox(&tree_path, &target_dir, release)?;
	if !ok {
		return Ok(json!({
			"ok": false,
			"instance_id": id,
			"build_ms": (build_ms * 100.0).round() / 100.0,
			"swap_ms": 0.0,
			"diagnostics": diagnostics,
		}));
	}

	let t_swap = Instant::now();
	let staged_bin = stage_dir.join(format!("vibebox-{next_gen}"));
	std::fs::copy(&built_bin, &staged_bin)
		.map_err(|e| format!("stage binary: {e}"))?;

	let handoff_dir = stage_dir.join(format!("handoff-{next_gen}"));
	let manifest_path = if let Ok(mut client) = IpcClient::connect(&socket_path) {
		let res = client.call(
			"daemon_prepare_handoff",
			json!({ "handoff_dir": handoff_dir.display().to_string() }),
		)?;
		res.get("manifest_path").and_then(Value::as_str).map(PathBuf::from)
	} else {
		None
	};

	// Wait for old child to exit and free the socket.
	{
		let mut st = state.lock().unwrap();
		if let Some(inst) = st.instances.get_mut(id) {
			if let Some(mut old_child) = inst.child.take() {
				let wait_until = Instant::now() + Duration::from_secs(3);
				while Instant::now() < wait_until {
					if let Ok(Some(_)) = old_child.try_wait() {
						break;
					}
					std::thread::sleep(Duration::from_millis(20));
				}
				let _ = old_child.kill();
				let _ = old_child.wait();
			}
		}
	}
	let _ = std::fs::remove_file(&socket_path);

	let new_child = spawn_daemon_child(&staged_bin, &socket_path, manifest_path.as_deref())?;
	let new_pid = new_child.id();
	wait_for_daemon_ready(&socket_path, Duration::from_secs(10))?;
	let swap_ms = t_swap.elapsed().as_secs_f64() * 1e3;

	{
		let mut st = state.lock().unwrap();
		if let Some(inst) = st.instances.get_mut(id) {
			inst.binary_path = staged_bin.clone();
			inst.generation = next_gen;
			inst.pid = new_pid;
			inst.child = Some(new_child);
			inst.release = release;
		}
	}

	Ok(json!({
		"ok": true,
		"instance_id": id,
		"pid": new_pid,
		"socket": socket_path.display().to_string(),
		"binary_path": staged_bin.display().to_string(),
		"generation": next_gen,
		"build_ms": (build_ms * 100.0).round() / 100.0,
		"swap_ms": (swap_ms * 100.0).round() / 100.0,
		"diagnostics": diagnostics,
	}))
}

fn instance_dispose(state: &Arc<Mutex<DaemonState>>, params: &Value) -> Result<Value, String> {
	let id = req_str(params, "instance_id")?;
	let clean_snapshots = params
		.get("clean_snapshots")
		.and_then(Value::as_bool)
		.unwrap_or(true);

	let mut inst = {
		let mut st = state.lock().unwrap();
		st.instances
			.remove(id)
			.ok_or_else(|| format!("instance '{id}' not found"))?
	};

	if let Ok(mut client) = IpcClient::connect(&inst.socket_path) {
		let _ = client.call("daemon_shutdown", json!({}));
	}
	if let Some(mut child) = inst.child.take() {
		let deadline = Instant::now() + Duration::from_secs(2);
		while Instant::now() < deadline {
			if let Ok(Some(_)) = child.try_wait() {
				break;
			}
			std::thread::sleep(Duration::from_millis(20));
		}
		let _ = child.kill();
		let _ = child.wait();
	}
	let _ = std::fs::remove_file(&inst.socket_path);
	let _ = std::fs::remove_dir_all(&inst.stage_dir);
	if clean_snapshots {
		let eph = ephemeral_root().join(inst.pid.to_string());
		let _ = std::fs::remove_dir_all(&eph);
	}
	Ok(json!({
		"instance_id": id,
		"disposed": true,
		"cleaned_snapshots": clean_snapshots,
	}))
}

fn instance_list(state: &Arc<Mutex<DaemonState>>) -> Result<Value, String> {
	let st = state.lock().unwrap();
	let items: Vec<Value> = st
		.instances
		.values()
		.map(|i| {
			json!({
				"instance_id": i.id,
				"pid": i.pid,
				"socket": i.socket_path.display().to_string(),
				"binary_path": i.binary_path.display().to_string(),
				"generation": i.generation,
				"tree_path": i.tree_path.as_ref().map(|p| p.display().to_string()),
				"release": i.release,
			})
		})
		.collect();
	Ok(json!({ "instances": items, "count": items.len() }))
}

fn spawn_daemon_child(
	bin: &Path,
	socket: &Path,
	restore_handoff: Option<&Path>,
) -> Result<Child, String> {
	let mut cmd = Command::new(bin);
	cmd.arg("daemon").arg("--socket").arg(socket);
	if let Some(h) = restore_handoff {
		cmd.arg("--restore-handoff").arg(h);
	}
	cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
	cmd.spawn()
		.map_err(|e| format!("spawn daemon {}: {e}", bin.display()))
}

fn wait_for_daemon_ready(socket: &Path, timeout: Duration) -> Result<(), String> {
	let deadline = Instant::now() + timeout;
	let mut last_err = String::from("timed out");
	while Instant::now() < deadline {
		match IpcClient::connect(socket) {
			Ok(mut c) => match c.ping() {
				Ok(_) => return Ok(()),
				Err(e) => last_err = e,
			},
			Err(e) => last_err = e,
		}
		std::thread::sleep(Duration::from_millis(25));
	}
	Err(format!("daemon at {} did not come up: {last_err}", socket.display()))
}

fn prepare_handoff(state: &Arc<Mutex<DaemonState>>, handoff_dir: &Path) -> Result<PathBuf, String> {
	std::fs::create_dir_all(handoff_dir)
		.map_err(|e| format!("create handoff dir {}: {e}", handoff_dir.display()))?;
	let entries_meta: Vec<(HandoffVmEntry, mpsc::Sender<VmCommand>)> = {
		let st = state.lock().unwrap();
		st.vms
			.values()
			.map(|v| {
				let snap_path = handoff_dir.join(format!("{}.vds", v.vm_id));
				(
					HandoffVmEntry {
						vm_id: v.vm_id.clone(),
						session_id: v.session_id.clone(),
						preset: v.preset.clone(),
						engine: v.engine_name.clone(),
						cpus: v.cpus,
						ram_mb: v.ram_mb,
						vext: v.vext.clone(),
						disks: v.disks.clone(),
						ttl_secs: v.ttl_secs,
						keep_snapshot: v.keep_snapshot,
						snapshot_path: snap_path.display().to_string(),
					},
					v.tx.clone(),
				)
			})
			.collect()
	};

	let mut saved = Vec::new();
	for (entry, tx) in entries_meta {
		let (rtx, rrx) = mpsc::channel();
		if tx
			.send(VmCommand::SaveHandoff {
				path: PathBuf::from(&entry.snapshot_path),
				reply: rtx,
			})
			.is_ok()
		{
			if let Ok(Ok(())) = rrx.recv_timeout(Duration::from_secs(30)) {
				saved.push(entry);
			}
		}
	}

	let manifest = HandoffManifest { vms: saved };
	let manifest_path = handoff_dir.join("manifest.json");
	let bytes = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
	std::fs::write(&manifest_path, bytes)
		.map_err(|e| format!("write {}: {e}", manifest_path.display()))?;
	Ok(manifest_path)
}

fn restore_handoff_manifest(
	state: &Arc<Mutex<DaemonState>>,
	manifest_path: &Path,
) -> Result<(), String> {
	let raw = std::fs::read(manifest_path)
		.map_err(|e| format!("read handoff {}: {e}", manifest_path.display()))?;
	let manifest: HandoffManifest =
		serde_json::from_slice(&raw).map_err(|e| format!("parse handoff: {e}"))?;
	for vm in manifest.vms {
		let disks: Vec<Value> = vm
			.disks
			.iter()
			.map(|(d, p)| json!(format!("{d}={p}")))
			.collect();
		let mut params = json!({
			"vm_id": vm.vm_id,
			"snapshot": vm.snapshot_path,
			"engine": vm.engine,
			"cpus": vm.cpus,
			"ram_mb": vm.ram_mb,
			"disks": disks,
			"ttl_secs": vm.ttl_secs,
			"keep_snapshot": vm.keep_snapshot,
		});
		if let Some(vext) = vm.vext {
			params["vext"] = json!(vext);
		}
		if let Err(e) = create_vm(state, &vm.session_id, params) {
			eprintln!("[vibeboxd] handoff failed to restore {}: {e}", vm.vm_id);
		}
		let _ = std::fs::remove_file(&vm.snapshot_path);
	}
	let _ = std::fs::remove_file(manifest_path);
	Ok(())
}

// ---------------------------------------------------------------------------
// Pixel diffing, BSOD heuristic, PNG encoding, Base64, helpers
// ---------------------------------------------------------------------------

/// Fast in-memory zero-decode pixel diff percentage (`0.0..=100.0`) over two RGBA `u32` buffers,
/// optionally restricted to an `Roi`.
pub fn pixel_diff_pct(
	a: &[u32],
	(aw, ah): (u32, u32),
	b: &[u32],
	(bw, bh): (u32, u32),
	roi: Option<Roi>,
) -> f64 {
	if aw != bw || ah != bh || aw == 0 || ah == 0 {
		return 100.0;
	}
	let (x0, y0, x1, y1) = match roi {
		Some(r) => {
			let x0 = r.x.min(aw);
			let y0 = r.y.min(ah);
			let x1 = r.x.saturating_add(r.w).min(aw);
			let y1 = r.y.saturating_add(r.h).min(ah);
			(x0, y0, x1, y1)
		}
		None => (0, 0, aw, ah),
	};
	let mut total = 0u64;
	let mut diff = 0u64;
	let stride = aw as usize;
	for y in y0..y1 {
		let row = y as usize * stride;
		for x in x0..x1 {
			let idx = row + x as usize;
			if idx >= a.len() || idx >= b.len() {
				continue;
			}
			total += 1;
			if (a[idx] & 0x00FF_FFFF) != (b[idx] & 0x00FF_FFFF) {
				diff += 1;
			}
		}
	}
	if total == 0 {
		return 0.0;
	}
	(diff as f64 / total as f64) * 100.0
}

/// Detects classic (`#0000AA`) and modern (`#0078D7`/`#1070AA`) Windows BSOD screens using
/// the same color-fraction heuristic as `resnap::validate_frame`.
pub fn detect_bsod_frame(w: u32, h: u32, px: &[u32]) -> Option<(String, String)> {
	let Err(msg) = resnap::validate_frame(w, h, px) else {
		return None;
	};
	if msg.contains("modern BSOD") {
		Some(("bsod_modern".into(), msg))
	} else if msg.contains("BSOD") {
		Some(("bsod_classic".into(), msg))
	} else {
		None
	}
}

fn crop_rgba(px: &[u32], w: u32, h: u32, r: Roi) -> (u32, u32, Vec<u32>) {
	let x0 = r.x.min(w);
	let y0 = r.y.min(h);
	let x1 = r.x.saturating_add(r.w).min(w);
	let y1 = r.y.saturating_add(r.h).min(h);
	let cw = x1.saturating_sub(x0).max(1);
	let ch = y1.saturating_sub(y0).max(1);
	let mut out = vec![0u32; (cw as usize) * (ch as usize)];
	for y in 0..ch {
		let sy = y0 + y;
		if sy >= h {
			break;
		}
		for x in 0..cw {
			let sx = x0 + x;
			if sx >= w {
				break;
			}
			let src_idx = sy as usize * w as usize + sx as usize;
			if let Some(&val) = px.get(src_idx) {
				out[y as usize * cw as usize + x as usize] = val;
			}
		}
	}
	(cw, ch, out)
}

fn encode_png_bytes(w: u32, h: u32, px: &[u32]) -> Result<Vec<u8>, String> {
	let mut buf = Vec::new();
	{
		let mut enc = png::Encoder::new(&mut buf, w.max(1), h.max(1));
		enc.set_color(png::ColorType::Rgba);
		enc.set_depth(png::BitDepth::Eight);
		let mut wr = enc.write_header().map_err(|e| e.to_string())?;
		let bytes: Vec<u8> = px
			.iter()
			.flat_map(|p| (p | 0xFF00_0000).to_le_bytes())
			.collect();
		wr.write_image_data(&bytes).map_err(|e| e.to_string())?;
	}
	Ok(buf)
}

/// Standard RFC 4648 base64 encoder (no external crate needed).
pub fn base64_encode(input: &[u8]) -> String {
	const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
	for chunk in input.chunks(3) {
		let b0 = chunk[0] as u32;
		let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
		let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
		let n = (b0 << 16) | (b1 << 8) | b2;
		out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
		out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
		out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 0x3F) as usize] as char } else { '=' });
		out.push(if chunk.len() > 2 { TABLE[(n & 0x3F) as usize] as char } else { '=' });
	}
	out
}

fn parse_roi(v: Option<&Value>) -> Result<Option<Roi>, String> {
	let Some(val) = v else { return Ok(None) };
	if val.is_null() {
		return Ok(None);
	}
	let r: Roi = serde_json::from_value(val.clone())
		.map_err(|e| format!("invalid roi (expected {{x,y,w,h}}): {e}"))?;
	Ok(Some(r))
}

fn parse_mouse_button(v: Option<&Value>) -> u8 {
	match v {
		Some(Value::Number(n)) => n.as_u64().unwrap_or(1) as u8,
		Some(Value::String(s)) => match s.to_ascii_lowercase().as_str() {
			"left" | "l" => 1,
			"right" | "r" => 2,
			"middle" | "m" => 4,
			_ => 1,
		},
		_ => 1,
	}
}

fn req_str<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
	params
		.get(key)
		.and_then(Value::as_str)
		.filter(|s| !s.is_empty())
		.ok_or_else(|| format!("missing required string parameter '{key}'"))
}

fn panic_message(p: &(dyn std::any::Any + Send)) -> String {
	if let Some(s) = p.downcast_ref::<&str>() {
		(*s).to_string()
	} else if let Some(s) = p.downcast_ref::<String>() {
		s.clone()
	} else {
		"unknown panic payload".to_string()
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LaunchStrategy {
	DirectType,
	ProgramManager,
	RunDialog,
}

fn launch_strategy_for_preset(preset: &str) -> LaunchStrategy {
	let base = Path::new(preset)
		.file_name()
		.and_then(|s| s.to_str())
		.unwrap_or(preset)
		.to_ascii_lowercase();
	let stem = base
		.strip_suffix(".vds.br")
		.or_else(|| base.strip_suffix(".vds"))
		.unwrap_or(&base);
	match stem {
		"msdos" | "msdos622" | "freedos" | "freegem" | "drdos" | "drdos9" | "psychdos"
		| "cpm386" | "elks" | "openbsd" => LaunchStrategy::DirectType,
		"win30" | "win31" | "winnt31" | "winnt35" | "winnt351" => LaunchStrategy::ProgramManager,
		_ => {
			if stem.starts_with("msdos") || stem.starts_with("freedos") || stem.starts_with("drdos") {
				LaunchStrategy::DirectType
			} else if stem.starts_with("win3") || stem.starts_with("winnt3") {
				LaunchStrategy::ProgramManager
			} else {
				LaunchStrategy::RunDialog
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn pixel_diff_full_and_roi() {
		let a = vec![0xFF11_2233u32; 16];
		let mut b = a.clone();
		assert_eq!(pixel_diff_pct(&a, (4, 4), &b, (4, 4), None), 0.0);

		// Change 4 pixels in bottom-right 2x2 quadrant.
		for y in 2..4 {
			for x in 2..4 {
				b[y * 4 + x] = 0xFFAA_BBCC;
			}
		}
		assert!((pixel_diff_pct(&a, (4, 4), &b, (4, 4), None) - 25.0).abs() < 1e-6);
		// Top-left 2x2 ROI is unchanged.
		assert_eq!(
			pixel_diff_pct(&a, (4, 4), &b, (4, 4), Some(Roi { x: 0, y: 0, w: 2, h: 2 })),
			0.0
		);
		// Bottom-right 2x2 ROI is 100% changed.
		assert!((pixel_diff_pct(&a, (4, 4), &b, (4, 4), Some(Roi { x: 2, y: 2, w: 2, h: 2 })) - 100.0).abs() < 1e-6);
		// Mismatched dimensions report 100%.
		assert_eq!(pixel_diff_pct(&a, (4, 4), &b, (8, 2), None), 100.0);
	}

	#[test]
	fn bsod_detection_classic_modern_and_normal() {
		// RGBA little-endian: r = byte 0, g = byte 1, b = byte 2, a = byte 3.
		let classic_blue = u32::from_le_bytes([0x00, 0x00, 0xAA, 0xFF]);
		let white = u32::from_le_bytes([0xFF, 0xFF, 0xFF, 0xFF]);
		let mut classic_frame = vec![classic_blue; 100 * 100];
		for p in &mut classic_frame[..500] {
			*p = white;
		}
		let det = detect_bsod_frame(100, 100, &classic_frame).unwrap();
		assert_eq!(det.0, "bsod_classic");

		let modern_blue = u32::from_le_bytes([0x00, 0x78, 0xD7, 0xFF]);
		let modern_frame = vec![modern_blue; 100 * 100];
		let det_m = detect_bsod_frame(100, 100, &modern_frame).unwrap();
		assert_eq!(det_m.0, "bsod_modern");

		let desktop = vec![u32::from_le_bytes([0x3A, 0x6E, 0xA5, 0xFF]); 100 * 100];
		assert!(detect_bsod_frame(100, 100, &desktop).is_none());
	}

	#[test]
	fn parse_cargo_diagnostics_extracts_errors() {
		let sample = r#"{"reason":"compiler-artifact","package_id":"vibe-box"}
{"reason":"compiler-message","message":{"rendered":"error[E0425]: cannot find value `x`\n","message":"cannot find value `x`","code":{"code":"E0425"},"level":"error","spans":[{"file_name":"src/daemon.rs","line_start":42,"column_start":9,"is_primary":true}]}}"#;
		let diags = parse_cargo_diagnostics(sample);
		assert_eq!(diags.len(), 1);
		assert_eq!(diags[0].level, "error");
		assert_eq!(diags[0].code.as_deref(), Some("E0425"));
		assert_eq!(diags[0].file.as_deref(), Some("src/daemon.rs"));
		assert_eq!(diags[0].line, Some(42));
		assert_eq!(diags[0].col, Some(9));
	}

	#[test]
	fn oracle_trace_v1_record_serializes_and_validates() {
		let delta = OracleMemDelta::from_bytes(0x0040_2000, &[0xde, 0xad, 0xbe, 0xef]);
		assert_eq!(delta.addr, "0x402000");
		assert_eq!(delta.hex, "deadbeef");

		let hash = oracle_cpu_post_hash(0x0040_1000, 0x0001_0000, 3, 42);
		let record = OracleTraceV1Record::new(
			0x0040_1000,
			"kernel32.dll!GetModuleHandleW",
			[0, 1, 2, 3, 4, 5],
			0x0040_0000,
			vec![delta],
			hash,
		);
		let v = serde_json::to_value(&record).unwrap();
		assert_eq!(v["pc"], "0x401000");
		assert_eq!(v["thunk"], "kernel32.dll!GetModuleHandleW");
		assert_eq!(v["args"].as_array().unwrap().len(), 6);
		assert_eq!(v["ret"], 0x0040_0000);
		assert_eq!(v["out_mem_deltas"][0]["addr"], "0x402000");
		assert_eq!(v["out_mem_deltas"][0]["hex"], "deadbeef");
		let hash_str = v["cpu_post_hash"].as_str().unwrap();
		assert_eq!(hash_str.len(), 16);
		assert!(hash_str.chars().all(|c| c.is_ascii_hexdigit()));

		// Round-trip validation through verify-port.mjs --diff-oracle when available.
		let verify_script = Path::new(env!("CARGO_MANIFEST_DIR"))
			.join("../../../tooling/port-pipeline/verify-port.mjs");
		if verify_script.exists() {
			let tmp_path = std::env::temp_dir()
				.join(format!("vibebox-oracle-trace-v1-test-{}.json", std::process::id()));
			let payload = serde_json::to_string_pretty(&json!({ "entries": [record] })).unwrap();
			std::fs::write(&tmp_path, payload).unwrap();
			let output = Command::new("node")
				.arg(&verify_script)
				.arg("--diff-oracle")
				.arg(&tmp_path)
				.output();
			let _ = std::fs::remove_file(&tmp_path);
			let out = output.expect("failed to execute node verify-port.mjs");
			assert!(
				out.status.success(),
				"verify-port.mjs --diff-oracle failed:\nstdout: {}\nstderr: {}",
				String::from_utf8_lossy(&out.stdout),
				String::from_utf8_lossy(&out.stderr)
			);
			assert!(
				String::from_utf8_lossy(&out.stdout).contains("[PASS] Oracle Trace Schema v1 valid"),
				"unexpected stdout: {}",
				String::from_utf8_lossy(&out.stdout)
			);
		}
	}

	#[test]
	fn base64_vectors() {
		assert_eq!(base64_encode(b""), "");
		assert_eq!(base64_encode(b"f"), "Zg==");
		assert_eq!(base64_encode(b"fo"), "Zm8=");
		assert_eq!(base64_encode(b"foo"), "Zm9v");
		assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
	}

	#[test]
	fn launch_strategy_dispatches_by_guest_era() {
		assert_eq!(launch_strategy_for_preset("msdos"), LaunchStrategy::DirectType);
		assert_eq!(launch_strategy_for_preset("msdos622"), LaunchStrategy::DirectType);
		assert_eq!(launch_strategy_for_preset("freedos"), LaunchStrategy::DirectType);
		assert_eq!(launch_strategy_for_preset("drdos9"), LaunchStrategy::DirectType);
		assert_eq!(launch_strategy_for_preset("public/vibedos-states/msdos.vds.br"), LaunchStrategy::DirectType);
		assert_eq!(launch_strategy_for_preset("win30"), LaunchStrategy::ProgramManager);
		assert_eq!(launch_strategy_for_preset("win31"), LaunchStrategy::ProgramManager);
		assert_eq!(launch_strategy_for_preset("winnt35"), LaunchStrategy::ProgramManager);
		assert_eq!(launch_strategy_for_preset("winnt351"), LaunchStrategy::ProgramManager);
		assert_eq!(launch_strategy_for_preset("public/vibedos-states/win31.vds.br"), LaunchStrategy::ProgramManager);
		assert_eq!(launch_strategy_for_preset("win95"), LaunchStrategy::RunDialog);
		assert_eq!(launch_strategy_for_preset("winxp"), LaunchStrategy::RunDialog);
		assert_eq!(launch_strategy_for_preset("tiny11"), LaunchStrategy::RunDialog);
	}

	#[test]
	fn orphan_sweeper_removes_dead_pid_dir() {
		let root = ephemeral_root().join(format!("test-sweep-{}", std::process::id()));
		let dead_dir = root.join("99999999");
		let live_dir = root.join(std::process::id().to_string());
		std::fs::create_dir_all(&dead_dir).unwrap();
		std::fs::create_dir_all(&live_dir).unwrap();
		let removed = sweep_orphaned_ephemeral_dirs(&root, std::process::id());
		assert_eq!(removed, 1);
		assert!(!dead_dir.exists());
		assert!(live_dir.exists());
		let _ = std::fs::remove_dir_all(&root);
	}

	#[test]
	fn dbg_parse_addr_and_search_needle() {
		assert_eq!(parse_addr_u64("0x7c00").unwrap(), 0x7c00);
		assert_eq!(parse_addr_u64("1024").unwrap(), 1024);
		assert_eq!(parse_search_needle("MZ", false).unwrap(), b"MZ".to_vec());
		assert_eq!(parse_search_needle("4D 5A 90", true).unwrap(), vec![0x4D, 0x5A, 0x90]);
		assert!(parse_search_needle("ZZ", true).is_err());
	}

	#[test]
	fn dbg_extract_fat_file_reads_synthetic_fat12() {
		let img = vibe_dev::virtual_fat::synthesize_fat_disk(
			&[vibe_dev::virtual_fat::VirtualFatFile {
				path: "BOOTLOG.TXT".to_string(),
				data: b"LoadSuccess=SYSTEM.DRV\r\n".to_vec(),
				attributes: 0x20,
			}],
			&vibe_dev::virtual_fat::VirtualFatOptions::default(),
		)
		.unwrap();
		let got = extract_fat_file_bytes(&img, "C:\\BOOTLOG.TXT").unwrap();
		assert_eq!(got, b"LoadSuccess=SYSTEM.DRV\r\n");
	}
}

fn parse_addr_u64(raw: &str) -> Result<u64, String> {
	let s = raw.trim();
	if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
		u64::from_str_radix(hex, 16).map_err(|_| format!("invalid hex address: {raw}"))
	} else {
		s.parse::<u64>().map_err(|_| format!("invalid address: {raw}"))
	}
}

fn parse_search_needle(pattern: &str, is_hex: bool) -> Result<Vec<u8>, String> {
	if !is_hex {
		if pattern.is_empty() {
			return Err("pattern must not be empty".into());
		}
		return Ok(pattern.as_bytes().to_vec());
	}
	let cleaned: String = pattern.chars().filter(|c| !c.is_whitespace()).collect();
	if cleaned.is_empty() || cleaned.len() % 2 != 0 {
		return Err("hex pattern must contain an even number of hex digits".into());
	}
	let mut out = Vec::with_capacity(cleaned.len() / 2);
	let bytes = cleaned.as_bytes();
	for chunk in bytes.chunks_exact(2) {
		let pair = std::str::from_utf8(chunk).map_err(|_| "invalid hex")?;
		let b = u8::from_str_radix(pair, 16).map_err(|_| format!("invalid hex byte: {pair}"))?;
		out.push(b);
	}
	Ok(out)
}

fn read_le_u16(b: &[u8], off: usize) -> u16 {
	u16::from_le_bytes([b[off], b[off + 1]])
}

fn read_le_u32(b: &[u8], off: usize) -> u32 {
	u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn format_hex_dump(base: u64, data: &[u8]) -> String {
	let mut lines = Vec::new();
	for (row, chunk) in data.chunks(16).enumerate() {
		let addr = base.wrapping_add((row * 16) as u64);
		let mut hex = String::with_capacity(48);
		for i in 0..16 {
			if i < chunk.len() {
				hex.push_str(&format!("{:02x} ", chunk[i]));
			} else {
				hex.push_str("   ");
			}
		}
		let ascii: String = chunk
			.iter()
			.map(|&b| if (0x20..=0x7E).contains(&b) { b as char } else { '.' })
			.collect();
		lines.push(format!("{addr:08x}  {hex} {ascii}"));
	}
	lines.join("\n")
}

/// Extract a file from a FAT12/FAT16/FAT32 disk image (MBR partitioned or superfloppy).
fn extract_fat_file_bytes(img: &[u8], guest_path: &str) -> Result<Vec<u8>, String> {
	if img.len() < 512 {
		return Err("disk image smaller than 512 bytes".into());
	}
	// Strip drive prefix like "C:\" and split path components.
	let normalized = guest_path.trim().replace('/', "\\");
	let stripped = if normalized.len() >= 2 && normalized.as_bytes()[1] == b':' {
		&normalized[2..]
	} else {
		&normalized
	};
	let parts: Vec<String> = stripped
		.split('\\')
		.filter(|s| !s.is_empty())
		.map(|s| s.to_ascii_uppercase())
		.collect();
	if parts.is_empty() {
		return Err("empty guest file path".into());
	}

	// Detect MBR partition offset if sector 0 isn't already a FAT BPB.
	let mut part_off = 0usize;
	let bps0 = read_le_u16(img, 11);
	let looks_bpb = matches!(bps0, 512 | 1024 | 2048 | 4096) && img[13] > 0 && img[16] > 0;
	if !looks_bpb && img[510] == 0x55 && img[511] == 0xAA {
		for p in 0..4 {
			let e = 446 + p * 16;
			let ptype = img[e + 4];
			let lba = read_le_u32(img, e + 8) as usize;
			if ptype != 0 && lba > 0 && lba * 512 + 512 <= img.len() {
				part_off = lba * 512;
				break;
			}
		}
	}
	let vol = &img[part_off..];
	if vol.len() < 512 {
		return Err("partition out of bounds".into());
	}
	let bps = read_le_u16(vol, 11) as usize;
	let spc = vol[13] as usize;
	let reserved = read_le_u16(vol, 14) as usize;
	let num_fats = vol[16] as usize;
	let root_entries = read_le_u16(vol, 17) as usize;
	let total_16 = read_le_u16(vol, 19) as usize;
	let fatsz_16 = read_le_u16(vol, 22) as usize;
	let total_32 = read_le_u32(vol, 32) as usize;
	if bps == 0 || spc == 0 || num_fats == 0 {
		return Err("invalid FAT BPB geometry".into());
	}
	let fatsz = if fatsz_16 != 0 { fatsz_16 } else { read_le_u32(vol, 36) as usize };
	let total_sectors = if total_16 != 0 { total_16 } else { total_32 };
	let root_dir_sectors = (root_entries * 32).div_ceil(bps);
	let first_data_sector = reserved + num_fats * fatsz + root_dir_sectors;
	let data_sectors = total_sectors.saturating_sub(first_data_sector);
	let total_clusters = data_sectors / spc;
	let fat_type = if fatsz_16 == 0 && total_clusters >= 65525 {
		32
	} else if total_clusters < 4085 {
		12
	} else {
		16
	};
	let fat_off = reserved * bps;
	let cluster_size = spc * bps;

	let next_cluster = |clus: u32| -> Option<u32> {
		match fat_type {
			12 => {
				let off = fat_off + (clus as usize * 3) / 2;
				if off + 2 > vol.len() {
					return None;
				}
				let v = read_le_u16(vol, off);
				let next = if clus & 1 == 0 { v & 0x0FFF } else { v >> 4 } as u32;
				if next >= 0xFF8 || next < 2 { None } else { Some(next) }
			}
			16 => {
				let off = fat_off + clus as usize * 2;
				if off + 2 > vol.len() {
					return None;
				}
				let next = read_le_u16(vol, off) as u32;
				if next >= 0xFFF8 || next < 2 { None } else { Some(next) }
			}
			_ => {
				let off = fat_off + clus as usize * 4;
				if off + 4 > vol.len() {
					return None;
				}
				let next = read_le_u32(vol, off) & 0x0FFF_FFFF;
				if next >= 0x0FFF_FFF8 || next < 2 { None } else { Some(next) }
			}
		}
	};

	let read_chain = |start_clus: u32, max_bytes: usize| -> Vec<u8> {
		let mut out = Vec::new();
		let mut c = start_clus;
		let mut guard = 0usize;
		while c >= 2 && guard < 131072 {
			guard += 1;
			let sec = first_data_sector + (c as usize - 2) * spc;
			let off = sec * bps;
			if off >= vol.len() {
				break;
			}
			let end = (off + cluster_size).min(vol.len());
			out.extend_from_slice(&vol[off..end]);
			if out.len() >= max_bytes {
				out.truncate(max_bytes);
				break;
			}
			match next_cluster(c) {
				Some(n) => c = n,
				None => break,
			}
		}
		out
	};

	let format_83 = |ent: &[u8]| -> String {
		let name = String::from_utf8_lossy(&ent[0..8]).trim_end().to_ascii_uppercase();
		let ext = String::from_utf8_lossy(&ent[8..11]).trim_end().to_ascii_uppercase();
		if ext.is_empty() { name } else { format!("{name}.{ext}") }
	};

	let mut dir_bytes = if fat_type == 32 {
		let root_clus = read_le_u32(vol, 44);
		read_chain(root_clus, 1024 * 1024)
	} else {
		let off = (reserved + num_fats * fatsz) * bps;
		let end = (off + root_dir_sectors * bps).min(vol.len());
		vol[off..end].to_vec()
	};

	for (idx, component) in parts.iter().enumerate() {
		let is_last = idx + 1 == parts.len();
		let mut matched: Option<(u32, usize, u8)> = None;
		for ent in dir_bytes.chunks_exact(32) {
			if ent[0] == 0x00 {
				break;
			}
			if ent[0] == 0xE5 || ent[11] == 0x0F || (ent[11] & 0x08) != 0 {
				continue;
			}
			if format_83(ent) == *component {
				let hi = if fat_type == 32 { read_le_u16(ent, 20) as u32 } else { 0 };
				let lo = read_le_u16(ent, 26) as u32;
				let size = read_le_u32(ent, 28) as usize;
				matched = Some(((hi << 16) | lo, size, ent[11]));
				break;
			}
		}
		let (clus, size, attr) = matched.ok_or_else(|| format!("file not found: {guest_path}"))?;
		if is_last {
			if (attr & 0x10) != 0 {
				return Err(format!("path is a directory: {guest_path}"));
			}
			if size == 0 || clus < 2 {
				return Ok(Vec::new());
			}
			return Ok(read_chain(clus, size));
		}
		if (attr & 0x10) == 0 {
			return Err(format!("not a directory: {component}"));
		}
		dir_bytes = read_chain(clus, 1024 * 1024);
	}
	Err(format!("file not found: {guest_path}"))
}

impl VmWorker {
	fn cmd_dbg_mem_read(&mut self, params: &Value) -> Result<Value, String> {
		let addr_str = params
			.get("addr")
			.and_then(|v| v.as_str())
			.ok_or("dbg_mem_read requires 'addr' (hex or decimal string)")?;
		let addr = parse_addr_u64(addr_str)?;
		let len = params.get("len").and_then(|v| v.as_u64()).unwrap_or(256).clamp(1, 4096) as usize;
		let eng = self.engine.as_mut().ok_or("VM engine unavailable")?;
		let vds = eng.save().ok_or("engine does not support snapshot memory read")?;
		let snap = vibe_dev::snapshot::parse(&vds)?;
		let mut out = vec![0u8; len];
		for (page_idx, page) in &snap.ram {
			let p_start = (*page_idx as u64) * 4096;
			let p_end = p_start + 4096;
			let r_end = addr.saturating_add(len as u64);
			if p_end <= addr || p_start >= r_end {
				continue;
			}
			let copy_start = p_start.max(addr);
			let copy_end = p_end.min(r_end);
			let src_off = (copy_start - p_start) as usize;
			let dst_off = (copy_start - addr) as usize;
			let n = (copy_end - copy_start) as usize;
			out[dst_off..dst_off + n].copy_from_slice(&page[src_off..src_off + n]);
		}
		Ok(json!({
			"vm_id": self.vm_id,
			"addr": format!("0x{addr:08x}"),
			"len": len,
			"hexdump": format_hex_dump(addr, &out),
			"bytes": out,
		}))
	}

	fn cmd_dbg_mem_search(&mut self, params: &Value) -> Result<Value, String> {
		let pattern = params
			.get("pattern")
			.and_then(|v| v.as_str())
			.ok_or("dbg_mem_search requires 'pattern'")?;
		let is_hex = params.get("is_hex").and_then(|v| v.as_bool()).unwrap_or(false);
		let max_hits = params.get("max_hits").and_then(|v| v.as_u64()).unwrap_or(16).clamp(1, 128) as usize;
		let needle = parse_search_needle(pattern, is_hex)?;
		let eng = self.engine.as_mut().ok_or("VM engine unavailable")?;
		let vds = eng.save().ok_or("engine does not support snapshot memory search")?;
		let snap = vibe_dev::snapshot::parse(&vds)?;
		let mut hits = Vec::new();
		for (page_idx, page) in &snap.ram {
			if hits.len() >= max_hits {
				break;
			}
			let base = (*page_idx as u64) * 4096;
			if needle.len() > page.len() {
				continue;
			}
			for off in 0..=(page.len() - needle.len()) {
				if &page[off..off + needle.len()] == needle.as_slice() {
					hits.push(format!("0x{:08x}", base + off as u64));
					if hits.len() >= max_hits {
						break;
					}
				}
			}
		}
		Ok(json!({
			"vm_id": self.vm_id,
			"pattern": pattern,
			"is_hex": is_hex,
			"hits": hits,
			"count": hits.len(),
		}))
	}

	fn cmd_dbg_extract_file(&mut self, params: &Value) -> Result<Value, String> {
		let path = params
			.get("path")
			.and_then(|v| v.as_str())
			.ok_or("dbg_extract_file requires 'path' (e.g. BOOTLOG.TXT)")?;
		let drive_filter = params.get("drive").and_then(|v| v.as_u64()).map(|v| v as u8);
		let mut last_err = "no local disk images attached to VM".to_string();
		for (drive, disk_path) in &self.opts.disks {
			if let Some(want) = drive_filter {
				if *drive != want {
					continue;
				}
			}
			match std::fs::read(disk_path) {
				Ok(img) => match extract_fat_file_bytes(&img, path) {
					Ok(data) => {
						let text = String::from_utf8_lossy(&data).into_owned();
						return Ok(json!({
							"vm_id": self.vm_id,
							"drive": *drive,
							"disk": disk_path,
							"path": path,
							"size": data.len(),
							"content": text,
						}));
					}
					Err(e) => last_err = e,
				},
				Err(e) => last_err = format!("failed to read disk {disk_path}: {e}"),
			}
		}
		Err(last_err)
	}

	fn cmd_dbg_trace_dll(&mut self, params: &Value) -> Result<Value, String> {
		let filter = params
			.get("filter")
			.and_then(|v| v.as_str())
			.unwrap_or("")
			.to_ascii_lowercase();
		let schema_v1 = params
			.get("schema_v1")
			.and_then(|v| v.as_bool())
			.unwrap_or(false);
		let eng = self.engine.as_mut().ok_or("VM engine unavailable")?;
		let stats = eng.extra_stats();
		let probe = eng.profile_probe();
		let lines: Vec<String> = stats
			.lines()
			.filter(|l| filter.is_empty() || l.to_ascii_lowercase().contains(&filter))
			.map(|s| s.to_string())
			.collect();
		let mut resp = json!({
			"vm_id": self.vm_id,
			"filter": filter,
			"lines": lines,
			"raw_stats": stats,
			"mips": (self.last_mips * 100.0).round() / 100.0,
			"rip": format!("0x{:x}", probe.rip),
			"cr3": format!("0x{:x}", probe.cr3),
			"cpl": probe.cpl,
			"instructions": self.total_instructions,
		});
		if schema_v1 {
			let cpu_hash = oracle_cpu_post_hash(probe.rip, probe.cr3, probe.cpl, self.total_instructions);
			let records: Vec<OracleTraceV1Record> = if lines.is_empty() {
				let label = if filter.is_empty() {
					"dbg_trace_dll"
				} else {
					filter.as_str()
				};
				vec![OracleTraceV1Record::new(
					probe.rip,
					label,
					[0; 6],
					0,
					Vec::new(),
					cpu_hash,
				)]
			} else {
				lines
					.iter()
					.filter_map(|line| {
						let thunk = line.trim();
						if thunk.is_empty() {
							None
						} else {
							Some(OracleTraceV1Record::new(
								probe.rip,
								thunk,
								[0; 6],
								0,
								Vec::new(),
								cpu_hash,
							))
						}
					})
					.collect()
			};
			let records = if records.is_empty() {
				vec![OracleTraceV1Record::new(
					probe.rip,
					"dbg_trace_dll",
					[0; 6],
					0,
					Vec::new(),
					cpu_hash,
				)]
			} else {
				records
			};
			if let Some(obj) = resp.as_object_mut() {
				obj.insert("schema_version".to_string(), json!(1));
				obj.insert(
					"oracle_trace_v1".to_string(),
					serde_json::to_value(&records)
						.map_err(|e| format!("failed to serialize oracle_trace_v1: {e}"))?,
				);
			}
		}
		Ok(resp)
	}
}

/// Memory delta entry for Oracle Trace Schema v1 (`out_mem_deltas[]`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OracleMemDelta {
	pub addr: String,
	pub hex: String,
}

impl OracleMemDelta {
	#[allow(dead_code)]
	pub fn from_bytes(addr: u64, bytes: &[u8]) -> Self {
		let mut hex = String::with_capacity(bytes.len() * 2);
		for b in bytes {
			hex.push_str(&format!("{b:02x}"));
		}
		Self {
			addr: format!("0x{addr:x}"),
			hex,
		}
	}
}

/// Oracle Trace Schema v1 record compatible with `tooling/port-pipeline/verify-port.mjs --diff-oracle`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OracleTraceV1Record {
	pub pc: String,
	pub thunk: String,
	pub args: [u64; 6],
	pub ret: u64,
	pub out_mem_deltas: Vec<OracleMemDelta>,
	pub cpu_post_hash: String,
}

impl OracleTraceV1Record {
	pub fn new(
		pc: u64,
		thunk: impl Into<String>,
		args: [u64; 6],
		ret: u64,
		out_mem_deltas: Vec<OracleMemDelta>,
		cpu_post_hash: u64,
	) -> Self {
		Self {
			pc: format!("0x{pc:x}"),
			thunk: thunk.into(),
			args,
			ret,
			out_mem_deltas,
			cpu_post_hash: format!("{cpu_post_hash:016x}"),
		}
	}
}

/// Compute a deterministic 64-bit FNV-1a post-call CPU state hash for Oracle Trace Schema v1.
pub fn oracle_cpu_post_hash(rip: u64, cr3: u64, cpl: u8, instructions: u64) -> u64 {
	let mut h: u64 = 0xcbf2_9ce4_8422_2325;
	let mut mix = |bytes: &[u8]| {
		for &b in bytes {
			h ^= b as u64;
			h = h.wrapping_mul(0x0000_0100_0000_01b3);
		}
	};
	mix(&rip.to_le_bytes());
	mix(&cr3.to_le_bytes());
	mix(&[cpl]);
	mix(&instructions.to_le_bytes());
	h
}
