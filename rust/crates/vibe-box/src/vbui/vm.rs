//! The machines of native vibeBox: one guest thread per running VM, driven by the VM session of
//! the vibeBox UI (ui-js/shims/nativeSession.ts) through host calls. Each thread owns its engine
//! (the Rust engine, or the TypeScript engine in a V8 isolate of its own: an isolate cannot move
//! between threads), paces it to 60 frames a second, writes every frame into the VM's vibeNative
//! Surface (the runtime window's .vibebox-canvas shows it with no copy through JS) and posts
//! 'vm' messages with the screen size and the MIPS and FPS the perf overlay shows.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::json::{self, Json};
use crate::devtools::{self, Tools};
use crate::engine::Engine;
use crate::native::{AppHandle, Surface};
use crate::profile::{ProfileState, ProfileTracker};
use crate::EngineKind;

enum Cmd {
	Keys(Vec<u8>),
	Mouse(i32, i32, u8),
	Wheel(i32),
	Type(String),
	Pause(bool),
	Reset,
	Acpi,
	SwitchEngine(EngineKind),
	Save(Sender<Result<PathBuf, String>>),
	Screenshot(Sender<Option<(u32, u32, Vec<u32>)>>),
	Restore(Vec<u8>, Sender<Result<(), String>>),
	Resize(u32, u32),
	SplashHold(Option<String>),
	Seamless {
		enabled: bool,
		windows: Vec<vibe_dev::seamless_bridge::HostWindowEntry>,
		shortcuts: Vec<vibe_dev::seamless_bridge::HostShortcutEntry>,
	},
	Profiler {
		include_debugger: bool,
		mem_addr: Option<u64>,
		enabled: Option<bool>,
		recording: Option<bool>,
		reset: bool,
		reply: Sender<String>,
	},
	Stop,
}

struct Running {
	tx: Sender<Cmd>,
	stop_flag: Arc<AtomicBool>,
	thread: Option<std::thread::JoinHandle<()>>,
}

/// The running machines, by vibeBox VM id.
pub struct Machines {
	app: Arc<OnceLock<AppHandle>>,
	vms: Mutex<HashMap<String, Running>>,
}

impl Machines {
	pub fn new(app: Arc<OnceLock<AppHandle>>) -> Machines {
		Machines { app, vms: Mutex::new(HashMap::new()) }
	}

	fn send(&self, id: &str, c: Cmd) -> bool {
		self.vms.lock().unwrap().get(id).map(|r| r.tx.send(c).is_ok()).unwrap_or(false)
	}

	/// `vm.*` host calls: JSON in, JSON out.
	pub fn host(&self, name: &str, arg: &str) -> String {
		let a = json::parse(arg).unwrap_or(Json::Null);
		let id = a.get("vmId").and_then(Json::as_str).unwrap_or("").to_string();
		let ok = |b: bool| if b { "{\"ok\":true}".to_string() } else { format!("{{\"ok\":false,\"error\":{}}}", json::quote(&format!("no running machine {id}"))) };
		match name {
			"vm.start" => match self.start(&id, &a) {
				Ok(()) => "{\"ok\":true}".into(),
				Err(e) => format!("{{\"ok\":false,\"error\":{}}}", json::quote(&e)),
			},
			"vm.keys" => {
				let codes = a.get("codes").map(|c| c.arr().iter().filter_map(Json::as_f64).map(|v| v as u8).collect()).unwrap_or_default();
				ok(self.send(&id, Cmd::Keys(codes)))
			}
			"vm.mouse" => {
				let n = |k: &str| a.get(k).and_then(Json::as_f64).unwrap_or(0.0);
				ok(self.send(&id, Cmd::Mouse(n("x").round() as i32, n("y").round() as i32, (n("buttons") as u8) & 7)))
			}
			"vm.wheel" => {
				let n = |k: &str| a.get(k).and_then(Json::as_f64).unwrap_or(0.0);
				ok(self.send(&id, Cmd::Wheel(n("delta") as i32)))
			}
			"vm.type" => ok(self.send(&id, Cmd::Type(a.get("text").and_then(Json::as_str).unwrap_or("").to_string()))),
			"vm.pause" => ok(self.send(&id, Cmd::Pause(a.get("paused").and_then(Json::as_bool).unwrap_or(true)))),
			"vm.reset" => ok(self.send(&id, Cmd::Reset)),
			"vm.acpi" => ok(self.send(&id, Cmd::Acpi)),
			"vm.engine" => {
				let kind = match a.get("engine").and_then(Json::as_str) {
					Some("ts") => EngineKind::Legacy,
					Some("native") => EngineKind::Native,
					Some("kvm") => EngineKind::Kvm,
					_ => EngineKind::Rust,
				};
				ok(self.send(&id, Cmd::SwitchEngine(kind)))
			}
			"vm.save" => {
				let (tx, rx) = mpsc::channel();
				if !self.send(&id, Cmd::Save(tx)) {
					return ok(false);
				}
				match rx.recv_timeout(Duration::from_secs(30)) {
					Ok(Ok(p)) => format!("{{\"path\":{}}}", json::quote(&p.display().to_string())),
					Ok(Err(e)) => format!("{{\"error\":{}}}", json::quote(&e)),
					Err(_) => "{\"error\":\"the machine did not answer within 30 s\"}".into(),
				}
			}
			"vm.restore" => {
				let Some(bytes) = a.get("vds").and_then(Json::as_str).and_then(|s| super::b64::decode(s)) else {
					return "{\"ok\":false,\"error\":\"no state\"}".into();
				};
				let (tx, rx) = mpsc::channel();
				if !self.send(&id, Cmd::Restore(bytes, tx)) {
					return ok(false);
				}
				match rx.recv_timeout(Duration::from_secs(30)) {
					Ok(Ok(())) => "{\"ok\":true}".into(),
					Ok(Err(e)) => format!("{{\"ok\":false,\"error\":{}}}", json::quote(&e)),
					Err(_) => "{\"ok\":false,\"error\":\"the machine did not answer within 30 s\"}".into(),
				}
			}
			"vm.screenshot" => {
				let (tx, rx) = mpsc::channel();
				if !self.send(&id, Cmd::Screenshot(tx)) {
					return "{}".into();
				}
				match rx.recv_timeout(Duration::from_secs(5)) {
					Ok(Some((w, h, px))) => match super::png_bytes(w, h, &px) {
						Ok(png) => format!("{{\"png\":\"{}\"}}", super::b64::encode(&png)),
						Err(_) => "{}".into(),
					},
					_ => "{}".into(),
				}
			}
			"vm.stop" => {
				let r = self.vms.lock().unwrap().remove(&id);
				if let Some(mut r) = r {
					r.stop_flag.store(true, Ordering::Release);
					let _ = r.tx.send(Cmd::Stop);
					if let Some(t) = r.thread.take() {
						let _ = t.join();
					}
				}
				"{\"ok\":true}".into()
			}
			"vm.resize" => {
				let w = a.get("width").and_then(Json::as_f64).unwrap_or(0.0).round() as u32;
				let h = a.get("height").and_then(Json::as_f64).unwrap_or(0.0).round() as u32;
				if w == 0 || h == 0 {
					"{\"ok\":false,\"error\":\"invalid resize dimensions\"}".into()
				} else {
					ok(self.send(&id, Cmd::Resize(w, h)))
				}
			}
			"vm.seamless" => {
				let enabled = a.get("enabled").and_then(Json::as_bool).unwrap_or(false);
				let windows = a
					.get("windows")
					.map(Json::arr)
					.map(|arr| {
						arr.iter()
							.filter_map(|v| {
								let host_wid = v.get("hostWid").or_else(|| v.get("wid")).and_then(Json::as_f64)? as u64;
								let title = v.get("title").and_then(Json::as_str).unwrap_or("").to_string();
								let x = v.get("x").and_then(Json::as_f64).unwrap_or(0.0) as i32;
								let y = v.get("y").and_then(Json::as_f64).unwrap_or(0.0) as i32;
								let w = v.get("w").and_then(Json::as_f64).unwrap_or(0.0) as i32;
								let h = v.get("h").and_then(Json::as_f64).unwrap_or(0.0) as i32;
								let flags = v.get("flags").and_then(Json::as_f64).unwrap_or(0.0) as u32;
								Some(vibe_dev::seamless_bridge::HostWindowEntry {
									host_wid,
									title,
									x,
									y,
									w,
									h,
									flags,
								})
							})
							.collect()
					})
					.unwrap_or_default();
				let shortcuts = a
					.get("shortcuts")
					.map(Json::arr)
					.map(|arr| {
						arr.iter()
							.filter_map(|v| {
								let id = v.get("id").and_then(Json::as_str)?.to_string();
								let name = v.get("name").and_then(Json::as_str).unwrap_or(&id).to_string();
								let exec = v.get("exec").and_then(Json::as_str).unwrap_or("").to_string();
								let icon = v.get("icon").and_then(Json::as_str).unwrap_or("").to_string();
								Some(vibe_dev::seamless_bridge::HostShortcutEntry { id, name, exec, icon })
							})
							.collect()
					})
					.unwrap_or_default();
				ok(self.send(&id, Cmd::Seamless { enabled, windows, shortcuts }))
			}
			"vm.profiler" => {
				let include_debugger = a.get("includeDebugger").and_then(Json::as_bool).unwrap_or(false);
				let mem_addr = a.get("memAddr").and_then(Json::as_f64).filter(|v| v.is_finite() && *v >= 0.0).map(|v| v as u64);
				let enabled = a.get("enabled").and_then(Json::as_bool);
				let recording = a.get("recording").and_then(Json::as_bool);
				let reset = a.get("reset").and_then(Json::as_bool).unwrap_or(false);
				let (tx, rx) = mpsc::channel();
				if !self.send(&id, Cmd::Profiler { include_debugger, mem_addr, enabled, recording, reset, reply: tx }) {
					return "{}".into();
				}
				rx.recv_timeout(Duration::from_secs(2)).unwrap_or_else(|_| "{}".into())
			}
			"vm.splashHold" => {
				let kind = a
					.get("kind")
					.and_then(Json::as_str)
					.map(str::trim)
					.filter(|s| !s.is_empty())
					.map(str::to_string);
				ok(self.send(&id, Cmd::SplashHold(kind)))
			}
			// mute: no audio device in vibe-dev yet
			"vm.mute" => "{\"ok\":true}".into(),
			_ => format!("{{\"ok\":false,\"error\":{}}}", json::quote(&format!("unknown host call {name}"))),
		}
	}

	fn start(&self, id: &str, a: &Json) -> Result<(), String> {
		if id.is_empty() {
			return Err("vm.start needs a vmId".into());
		}
		if self.vms.lock().unwrap().contains_key(id) {
			return Err(format!("{id} is already running"));
		}
		let root = crate::repo_root();
		let public = root.join("public");
		let state = a.get("state").and_then(Json::as_str).map(str::trim).filter(|s| !s.is_empty());
		let engine = match a.get("engine").and_then(Json::as_str) {
			Some("ts") => "--engine=legacy",
			Some("native") => "--engine=native",
			Some("kvm") => "--engine=kvm",
			_ => {
				if std::env::var_os("VIBEBOX_NO_KVM").is_none() && crate::kvm_backend::probe_kvm().available {
					"--engine=kvm"
				} else {
					"--engine=rust"
				}
			}
		};
		let mut args: Vec<String> = vec![engine.into()];
		if let Some(n) = a.get("cpuCount").and_then(Json::as_f64) {
			args.push("--cpus".into());
			args.push((n.max(1.0) as u32).to_string());
		}
		if let Some(mb) = a.get("memoryMb").and_then(Json::as_f64) {
			args.push("--memory".into());
			args.push((mb.max(16.0) as u32).to_string());
		}
		if state.is_none() {
			args.push("--cold".into());
		}
		let slot_url = |k: &str| a.get(k).and_then(|s| s.get("url")).and_then(Json::as_str).map(str::to_string);
		match slot_url("hda") {
			Some(u) if u.contains(".vext") => {
				args.push("--vext".into());
				args.push(u);
			}
			Some(u) if u.starts_with('/') && public.join(u.trim_start_matches('/')).exists() => {
				args.push("--disk".into());
				args.push(format!("0x80={}", public.join(u.trim_start_matches('/')).display()));
				args.push("--vext".into());
				args.push("none".into());
			}
			_ => {
				// Leave --vext unset so main.rs keeps the preset's extent map (e.g. winxp.vext.br).
			}
		}
		if let Some(u) = slot_url("fda") {
			let p = public.join(u.trim_start_matches('/'));
			if u.starts_with('/') && p.exists() {
				args.push("--disk".into());
				args.push(format!("0={}", p.display()));
			}
		} else if let Some(img) = a.get("fda").and_then(|s| s.get("image")).and_then(Json::as_str) {
			let p = public.join("scripts/v86/images").join(img.trim_start_matches('/'));
			if p.exists() {
				args.push("--disk".into());
				args.push(format!("0={}", p.display()));
			}
		}
		// Keep http(s) state URLs intact so snapcache::resolve_snapshot checks local caches
		// (/tmp/vibedos-cache/states, ~/.cache/vibebox/states) before fetching remotely.
		let target_arg = match state {
			Some(s) if s.starts_with("http://") || s.starts_with("https://") => s.to_string(),
			Some(s) => {
				let p = public.join(s.trim_start_matches('/'));
				if p.is_file() { p.display().to_string() } else { s.to_string() }
			}
			None => {
				let raw = a.get("presetKey").and_then(Json::as_str).unwrap_or(id);
				raw.strip_prefix("vibedos-").unwrap_or(raw).to_string()
			}
		};
		args.push(target_arg);
		let mut o = crate::parse_run(&args)?;
		if state.is_none() {
			o.cold = true;
			o.snapshot.clear();
		}
		o.title = a.get("name").and_then(Json::as_str).unwrap_or(&o.title).to_string();
		let cursor_era = a
			.get("presetKey")
			.and_then(Json::as_str)
			.and_then(crate::win_cursors::cursor_era_for_preset)
			.or_else(|| a.get("osFamily").and_then(Json::as_str).and_then(crate::win_cursors::cursor_era_for_preset))
			.or_else(|| crate::win_cursors::cursor_era_for_preset(&o.title))
			.or_else(|| crate::win_cursors::cursor_era_for_preset(&o.snapshot));
		{
			let vm_title = o.title.clone();
			gtk4::glib::MainContext::default().invoke(move || {
				super::windows::set_vm_cursor_era(&vm_title, cursor_era);
			});
		}
		let surface_name = a.get("surface").and_then(Json::as_str).unwrap_or(id).to_string();
		let splash_hold = a
			.get("splashHold")
			.and_then(Json::as_str)
			.map(str::trim)
			.filter(|s| !s.is_empty())
			.map(str::to_string);
		let app = self.app.get().cloned().ok_or("the UI is not running")?;
		let surface = Surface::new(1, 1);
		app.bind_surface(&surface_name, surface.clone());
		let (tx, rx) = mpsc::channel();
		let stop_flag = Arc::new(AtomicBool::new(false));
		let thread_stop = Arc::clone(&stop_flag);
		let vm_id = id.to_string();
		let thread = std::thread::Builder::new()
			.name(format!("vm-{id}"))
			.stack_size(64 << 20)
			.spawn(move || guest_thread(vm_id, o, cursor_era, splash_hold, surface, app, rx, thread_stop))
			.map_err(|e| e.to_string())?;
		self.vms.lock().unwrap().insert(id.to_string(), Running { tx, stop_flag, thread: Some(thread) });
		Ok(())
	}

	/// Signals every running VM thread to stop immediately and joins them all in parallel.
	/// Must be called explicitly when the UI exits because `HostFn` closures also hold `Arc<Machines>`.
	pub fn stop_all(&self) {
		let mut running: Vec<Running> = self.vms.lock().unwrap().drain().map(|(_, r)| r).collect();
		for r in &running {
			r.stop_flag.store(true, Ordering::Release);
			let _ = r.tx.send(Cmd::Stop);
		}
		for r in &mut running {
			if let Some(t) = r.thread.take() {
				let _ = t.join();
			}
		}
	}
}

impl Drop for Machines {
	fn drop(&mut self) {
		self.stop_all();
	}
}

fn post(app: &AppHandle, vm: &str, kind: &str, fields: &str) {
	let sep = if fields.is_empty() { "" } else { "," };
	app.post("vm", &format!("{{\"vmId\":{},\"type\":\"{kind}\"{sep}{fields}}}", json::quote(vm)));
}

fn guest_thread(vm: String, mut o: crate::RunOpts, cursor_era: Option<&'static str>, mut splash_hold: Option<String>, surface: Surface, app: AppHandle, rx: Receiver<Cmd>, stop_flag: Arc<AtomicBool>) {
	let fail = |e: String| {
		eprintln!("vibebox: {vm}: {e}");
		post(&app, &vm, "error", &format!("\"message\":{}", json::quote(&e)));
		post(&app, &vm, "stopped", "");
	};
	let has_disk = !o.disks.is_empty() || o.vext.is_some();
	let (mut vds, mut ram): (Option<crate::snapcache::SnapBytes>, Option<PathBuf>) = if o.engine == EngineKind::Native {
		post(&app, &vm, "progress", "\"label\":\"Booting 100% Rust native Windows...\",\"fraction\":0.5");
		(None, None)
	} else if o.cold || o.snapshot.is_empty() {
		post(&app, &vm, "progress", "\"label\":\"Cold booting from disk...\",\"fraction\":0.5");
		(None, None)
	} else {
		post(&app, &vm, "progress", "\"label\":\"Restoring saved state...\",\"fraction\":0.5");
		match crate::snapcache::load_with_ram(&o.snapshot) {
			Ok((b, _, ram)) => (Some(b), ram),
			Err(e) if has_disk => {
				eprintln!("vibebox: {vm}: {e}; falling back to cold boot from disk");
				post(&app, &vm, "progress", "\"label\":\"Cold booting from disk...\",\"fraction\":0.5");
				o.cold = true;
				(None, None)
			}
			Err(e) => return fail(e),
		}
	};
	let mut e: Box<dyn Engine> = if stop_flag.load(Ordering::Acquire) {
		post(&app, &vm, "stopped", "");
		return;
	} else if o.engine == EngineKind::Native {
		match crate::open_engine_with_ram(EngineKind::Native, &o, &[], None) {
			Ok(e) => e,
			Err(err) => return fail(err),
		}
	} else {
		match &vds {
			Some(bytes) => match crate::open_engine_with_ram(o.engine, &o, bytes, ram.clone()) {
				Ok(e) => e,
				Err(err) if o.engine == EngineKind::Kvm => {
					eprintln!("vibebox: {vm}: kvm init failed ({err}); falling back to rust engine");
					o.engine = EngineKind::Rust;
					match crate::open_engine_with_ram(EngineKind::Rust, &o, bytes, ram.clone()) {
						Ok(e) => e,
						Err(err2) => return fail(err2),
					}
				}
				Err(err) => return fail(err),
			},
			None => {
				o.engine = EngineKind::Legacy;
				match crate::open_cold_engine(&o) {
					Ok(e) => e,
					Err(err) => return fail(err),
				}
			}
		}
	};
	if stop_flag.load(Ordering::Acquire) {
		drop(e);
		post(&app, &vm, "stopped", "");
		return;
	}
	e.set_host_cursor_active(true);
	let engine_tag = |k: EngineKind| match k {
		EngineKind::Native => "native",
		EngineKind::Kvm => "kvm",
		EngineKind::Legacy => "ts",
		EngineKind::Rust | EngineKind::Node => "rust",
	};
	post(&app, &vm, "engine", &format!("\"engine\":\"{}\"", engine_tag(o.engine)));
	post(&app, &vm, "ready", "");
	if let Some(era) = cursor_era {
		post(&app, &vm, "cursor", &format!("\"cursor\":\"default\",\"era\":{}", json::quote(era)));
		let vm_title = o.title.clone();
		gtk4::glib::MainContext::default().invoke(move || {
			super::windows::set_vm_cursor(&vm_title, Some(era), "arrow");
		});
	}
	let mut tools = Tools::new(&o);
	let target_fps: f64 = std::env::var("VIBEBOX_FPS")
		.ok()
		.and_then(|v| v.parse::<f64>().ok())
		.filter(|v| v.is_finite())
		.unwrap_or(120.0)
		.clamp(30.0, 240.0);
	let frame = Duration::from_secs_f64(1.0 / target_fps);
	let mut paused = false;
	let mut px: Vec<u32> = Vec::new();
	let mut prev_dims: (u32, u32) = (0, 0);
	let (mut last_w, mut last_h) = (0u32, 0u32);
	let mut last_sent_buttons: u8 = 0;
	let mut last_cursor: Option<&'static str> = None;
	let mut last_cursor_seq: u64 = 0;
	let mut have_cursor_bitmap = false;
	let mut last_cursor_suppressed: Option<bool> = None;
	let mut black_guard = ResizeBlackGuard::default();
	let mut splash_sampler = SplashHoldSampler::default();
	let mut resize_throttle = ResizeThrottle::default();
	let mut resize_deadline: Option<Instant> = None;
	let mut last_status = Instant::now();
	let started_at = Instant::now();
	let mut tracker = ProfileTracker::new();
	let mut prof = ProfileState { vm_title: o.title.clone(), engine_name: e.name().to_string(), cpus: o.cpus, ..Default::default() };
	let mut profiler_enabled = true;
	let mut profiler_recording = true;
	let mut profiler_timeline: VecDeque<ProfilerTimelineEntry> = VecDeque::with_capacity(90);
	let mut profiler_total_samples: u64 = 0;
	let mut profiler_pc_samples: std::collections::HashMap<u64, u64> = std::collections::HashMap::new();
	let (mut insns, mut frames, mut total_insns, mut total_frames, mut render_ms, mut run_ms) = (0u64, 0u64, 0u64, 0u64, 0.0f64, 0.0f64);
	loop {
		if stop_flag.load(Ordering::Acquire) {
			break;
		}
		let start = Instant::now();
		let mut pending_mouse: Option<(i32, i32, u8)> = None;
		let flush_mouse = |e: &mut dyn Engine, pending: &mut Option<(i32, i32, u8)>, lw: u32, lh: u32| {
			if let Some((x, y, b)) = pending.take() {
				let cx = if lw > 0 { x.clamp(0, lw as i32 - 1) } else { x.max(0) };
				let cy = if lh > 0 { y.clamp(0, lh as i32 - 1) } else { y.max(0) };
				e.mouse_abs(cx, cy, b & 7);
			}
		};
		for c in rx.try_iter() {
			match c {
				Cmd::Mouse(x, y, b) => {
					let b = b & 7;
					if b == last_sent_buttons {
						// Coalesce consecutive pure-motion updates with identical buttons.
						pending_mouse = Some((x, y, b));
					} else {
						// Flush any buffered motion, then deliver every button edge immediately so
						// fast clicks and double-clicks are never discarded in one frame drain.
						flush_mouse(e.as_mut(), &mut pending_mouse, last_w, last_h);
						let cx = if last_w > 0 { x.clamp(0, last_w as i32 - 1) } else { x.max(0) };
						let cy = if last_h > 0 { y.clamp(0, last_h as i32 - 1) } else { y.max(0) };
						e.mouse_abs(cx, cy, b);
						last_sent_buttons = b;
					}
				}
				other => {
					flush_mouse(e.as_mut(), &mut pending_mouse, last_w, last_h);
					match other {
						Cmd::Keys(k) => k.into_iter().for_each(|b| e.key(b)),
						Cmd::Mouse(..) => unreachable!(),
						Cmd::Wheel(delta) => e.mouse_wheel(delta),
						Cmd::Type(t) => crate::type_text(e.as_mut(), &t),
						Cmd::Pause(p) => paused = p,
						Cmd::Reset => {
							last_sent_buttons = 0;
							last_cursor = None;
							prev_dims = (0, 0);
							resize_throttle.reset();
							resize_deadline = None;
							if o.engine == EngineKind::Native {
								match crate::open_engine_with_ram(EngineKind::Native, &o, &[], None) {
									Ok(next) => {
										e = next;
										if stop_flag.load(Ordering::Acquire) {
		drop(e);
		post(&app, &vm, "stopped", "");
		return;
	}
	e.set_host_cursor_active(true);
									}
									Err(err) => post(&app, &vm, "error", &format!("\"message\":{}", json::quote(&format!("reset: {err}")))),
								}
							} else {
								match &vds {
									Some(bytes) => match e.load(bytes) {
										Ok(()) => e.set_host_cursor_active(true),
										Err(err) => post(&app, &vm, "error", &format!("\"message\":{}", json::quote(&format!("reset: {err}")))),
									},
									None => match crate::open_cold_engine(&o) {
										Ok(next) => {
											e = next;
											if stop_flag.load(Ordering::Acquire) {
		drop(e);
		post(&app, &vm, "stopped", "");
		return;
	}
	e.set_host_cursor_active(true);
										}
										Err(err) => post(&app, &vm, "error", &format!("\"message\":{}", json::quote(&format!("reset: {err}")))),
									},
								}
							}
						}
						// the ACPI power button is not wired in vibe-dev; Ctrl+Alt+Del is the closest a
						// guest gets to a shutdown request through the keyboard
						Cmd::Acpi => [0x1D, 0x38, 0xE0, 0x53, 0xE0, 0xD3, 0xB8, 0x9D].into_iter().for_each(|b| e.key(b)),
						Cmd::SwitchEngine(kind) if kind != o.engine => {
							last_sent_buttons = 0;
							last_cursor = None;
							prev_dims = (0, 0);
							resize_throttle.reset();
							resize_deadline = None;
							let t = Instant::now();
							let from = e.name();
							if kind == EngineKind::Native {
								match crate::open_engine_with_ram(EngineKind::Native, &o, &[], None) {
									Ok(next) => {
										e = next;
										if stop_flag.load(Ordering::Acquire) {
		drop(e);
		post(&app, &vm, "stopped", "");
		return;
	}
	e.set_host_cursor_active(true);
										o.engine = kind;
										println!(
											"[vibebox] {vm}: {from} -> {} in {:.0} ms (100% Rust native boot)",
											e.name(),
											t.elapsed().as_secs_f64() * 1e3
										);
										post(&app, &vm, "engine", &format!("\"engine\":\"{}\"", engine_tag(kind)));
									}
									Err(err) => post(&app, &vm, "error", &format!("\"message\":{}", json::quote(&format!("switching engines: {err}")))),
								}
								continue;
							}
							if vds.is_none() && !o.snapshot.is_empty() {
								if let Ok((b, _, loaded_ram)) = crate::snapcache::load_with_ram(&o.snapshot) {
									vds = Some(b);
									ram = loaded_ram;
								}
							}
							let (state, resumed) = match e.save() {
								Some(b) => (Some(b), true),
								None => (vds.as_ref().map(|b| b.to_vec()), false),
							};
							let Some(state) = state else {
								post(&app, &vm, "error", "\"message\":\"cannot switch engines without a snapshot\"");
								continue;
							};
							let ram_for = if resumed { None } else { ram.clone() };
							match crate::open_engine_with_ram(kind, &o, &state, ram_for) {
								Ok(next) => {
									e = next;
									if stop_flag.load(Ordering::Acquire) {
		drop(e);
		post(&app, &vm, "stopped", "");
		return;
	}
	e.set_host_cursor_active(true);
									o.engine = kind;
									println!(
										"[vibebox] {vm}: {from} -> {} in {:.0} ms ({})",
										e.name(),
										t.elapsed().as_secs_f64() * 1e3,
										if resumed { "live state handed over" } else { "restarted from the saved state" }
									);
									post(&app, &vm, "engine", &format!("\"engine\":\"{}\"", engine_tag(kind)));
								}
								Err(err) => post(&app, &vm, "error", &format!("\"message\":{}", json::quote(&format!("switching engines: {err}")))),
							}
						}
						Cmd::SwitchEngine(_) => {}
						Cmd::Save(reply) => {
							let r = match e.save() {
								Some(b) => {
									let dir = super::data_dir().join("saves");
									let path = dir.join(format!("{}.vds", vm.replace(['/', '\\'], "_")));
									std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&path, &b)).map(|_| path).map_err(|err| err.to_string())
								}
								None => Err(format!("the {} engine cannot save a running machine yet", e.name())),
							};
							let _ = reply.send(r);
						}
						Cmd::Screenshot(reply) => {
							let mut shot = Vec::new();
							let (w, h) = e.render(&mut shot);
							let _ = reply.send((w > 0).then_some((w, h, shot)));
						}
						Cmd::Restore(bytes, reply) => {
							let res = e.load(&bytes);
							if res.is_ok() {
								last_sent_buttons = 0;
								last_cursor = None;
								last_cursor_seq = 0;
								have_cursor_bitmap = false;
								prev_dims = (0, 0);
								resize_throttle.reset();
								resize_deadline = None;
								if stop_flag.load(Ordering::Acquire) {
		drop(e);
		post(&app, &vm, "stopped", "");
		return;
	}
	e.set_host_cursor_active(true);
							}
							let _ = reply.send(res);
						}
						Cmd::Resize(w, h) => {
							// Coalesce and debounce rapid drag-resize ticks so only the settled target
							// triggers a guest display mode switch.
							resize_throttle.request(w, h, Instant::now());
						}
						Cmd::SplashHold(kind) => {
							splash_hold = kind;
							splash_sampler.reset();
						}
						Cmd::Seamless { enabled, windows, shortcuts } => {
							e.update_seamless_state(enabled, windows, shortcuts);
						}
						Cmd::Profiler { include_debugger, mem_addr, enabled, recording, reset, reply } => {
							if let Some(en) = enabled {
								profiler_enabled = en;
							}
							if let Some(rec) = recording {
								profiler_recording = rec;
							}
							if reset {
								profiler_timeline.clear();
								profiler_total_samples = 0;
								profiler_pc_samples.clear();
							}
							let cpu = e.cpu_state();
							let probe = e.profile_probe();
							let profile_json = build_profiler_json(
								profiler_enabled,
								profiler_recording,
								paused,
								total_insns,
								total_frames,
								&cpu,
								&probe,
								&prof,
								&profiler_timeline,
								profiler_total_samples,
								&profiler_pc_samples,
							);
							let debugger_json = if include_debugger {
								Some(build_debugger_json(paused, total_insns, &cpu, &probe, &prof, mem_addr))
							} else {
								None
							};
							let dbg_field = match debugger_json {
								Some(d) => json::quote(&d),
								None => "null".to_string(),
							};
							let payload = format!(
								"{{\"profileJson\":{},\"debuggerJson\":{dbg_field},\"paused\":{paused}}}",
								json::quote(&profile_json)
							);
							let _ = reply.send(payload);
						}
						Cmd::Stop => {
							drop(e);
							post(&app, &vm, "stopped", "");
							return;
						}
					}
				}
			}
		}
		if stop_flag.load(Ordering::Acquire) {
			break;
		}
		flush_mouse(e.as_mut(), &mut pending_mouse, last_w, last_h);
		if let Some((rw, rh)) = resize_throttle.take_ready((last_w, last_h), Instant::now()) {
			if stop_flag.load(Ordering::Acquire) {
				break;
			}
			let (aw, ah) = e.request_display_resize(rw, rh);
			let now = Instant::now();
			resize_throttle.mark_done(now);
			if aw > 0 && ah > 0 && (aw, ah) != (last_w, last_h) {
				resize_deadline = Some(now + Duration::from_millis(250));
			} else {
				resize_deadline = None;
			}
		}
		if stop_flag.load(Ordering::Acquire) {
			break;
		}
		if !paused {
			let slice_deadline = match resize_deadline {
				Some(deadline) => {
					let now = Instant::now();
					if now >= deadline {
						resize_deadline = None;
						start + frame.saturating_sub(Duration::from_micros(600))
					} else {
						(start + Duration::from_millis(8)).min(deadline)
					}
				}
				None => start + frame.saturating_sub(Duration::from_micros(600)),
			};
			match tools.run_until(e.as_mut(), slice_deadline) {
				Ok(st) => {
					insns += st.instructions;
					run_ms += st.elapsed.as_secs_f64() * 1e3;
				}
				Err(err) => return fail(err),
			}
			// Always drain port 0x51C guest HWND sync queue.
			for ev in e.take_hwnd_syncs() {
				post(
					&app,
					&vm,
					"hwndSync",
					&format!(
						"\"event\":{{\"opcode\":{},\"flags\":{},\"hwnd\":{},\"clientX\":{},\"clientY\":{},\"clientW\":{},\"clientH\":{}}}",
						ev.opcode, ev.flags, ev.hwnd, ev.client_x, ev.client_y, ev.client_w, ev.client_h
					),
				);
			}
			// Drain Guest -> Host seamless window & shortcut commands (ports 0x051D/0x051E).
			for cmd in e.take_seamless_cmds() {
				let body = match cmd {
					vibe_dev::seamless_bridge::SeamlessGuestCmd::Focus(wid) => {
						format!("\"cmd\":{{\"op\":\"focus\",\"wid\":{wid}}}")
					}
					vibe_dev::seamless_bridge::SeamlessGuestCmd::Minimize(wid) => {
						format!("\"cmd\":{{\"op\":\"minimize\",\"wid\":{wid}}}")
					}
					vibe_dev::seamless_bridge::SeamlessGuestCmd::Maximize(wid) => {
						format!("\"cmd\":{{\"op\":\"maximize\",\"wid\":{wid}}}")
					}
					vibe_dev::seamless_bridge::SeamlessGuestCmd::Restore(wid) => {
						format!("\"cmd\":{{\"op\":\"restore\",\"wid\":{wid}}}")
					}
					vibe_dev::seamless_bridge::SeamlessGuestCmd::MoveResize { wid, x, y, w, h } => {
						format!("\"cmd\":{{\"op\":\"moveResize\",\"wid\":{wid},\"x\":{x},\"y\":{y},\"w\":{w},\"h\":{h}}}")
					}
					vibe_dev::seamless_bridge::SeamlessGuestCmd::Close(wid) => {
						format!("\"cmd\":{{\"op\":\"close\",\"wid\":{wid}}}")
					}
					vibe_dev::seamless_bridge::SeamlessGuestCmd::LaunchShortcut(id) => {
						format!("\"cmd\":{{\"op\":\"launchShortcut\",\"id\":{}}}", json::quote(&id))
					}
					vibe_dev::seamless_bridge::SeamlessGuestCmd::ToggleSeamless(en) => {
						format!("\"cmd\":{{\"op\":\"toggleSeamless\",\"enabled\":{en}}}")
					}
				};
				post(&app, &vm, "seamlessCmd", &body);
			}
		}
		if stop_flag.load(Ordering::Acquire) {
			break;
		}
		let r0 = Instant::now();
		let (w, h) = e.render(&mut px);
		render_ms += r0.elapsed().as_secs_f64() * 1e3;
		frames += 1;
		let cur_suppressed = e.is_guest_cursor_suppressed();
		if last_cursor_suppressed != Some(cur_suppressed) {
			last_cursor_suppressed = Some(cur_suppressed);
			let vm_title = o.title.clone();
			gtk4::glib::MainContext::default().invoke(move || {
				super::windows::set_vm_cursor_suppressed(&vm_title, cur_suppressed);
			});
		}
		if let Some(bmp) = e.cursor_bitmap() {
			if bmp.seq != last_cursor_seq {
				last_cursor_seq = bmp.seq;
				have_cursor_bitmap = true;
				let vm_title = o.title.clone();
				let rgba_for_gtk = bmp.rgba.clone();
				let (bw, bh, bhx, bhy) = (bmp.width, bmp.height, bmp.hot_x, bmp.hot_y);
				gtk4::glib::MainContext::default().invoke(move || {
					super::windows::set_vm_cursor_bitmap(&vm_title, bw, bh, bhx, bhy, rgba_for_gtk);
				});
				if let Some(data_url) = encode_cursor_png_data_url(bmp.width, bmp.height, &bmp.rgba) {
					post(
						&app,
						&vm,
						"cursorBitmap",
						&format!(
							"\"dataUrl\":{},\"hotX\":{},\"hotY\":{}",
							json::quote(&data_url),
							bmp.hot_x,
							bmp.hot_y
						),
					);
				}
			}
		} else {
			if have_cursor_bitmap {
				have_cursor_bitmap = false;
				last_cursor = None;
			}
			let cur = e.cursor_name().filter(|&c| !c.is_empty() && c != "none" && c != "auto");
			if cur != last_cursor {
				last_cursor = cur;
				let css = cur.unwrap_or("default");
				if let Some(era) = cursor_era {
					post(&app, &vm, "cursor", &format!("\"cursor\":{},\"era\":{}", json::quote(css), json::quote(era)));
					let vm_title = o.title.clone();
					let css_owned = css.to_string();
					gtk4::glib::MainContext::default().invoke(move || {
						super::windows::set_vm_cursor(&vm_title, Some(era), &css_owned);
					});
				} else {
					post(&app, &vm, "cursor", &format!("\"cursor\":{}", json::quote(css)));
				}
			}
		}
		let present_frame = |w: u32, h: u32, px: &[u32], last_w: &mut u32, last_h: &mut u32, prev_dims: &mut (u32, u32), resize_deadline: &mut Option<Instant>| {
			let resized = (w, h) != (*last_w, *last_h);
			if resized {
				(*last_w, *last_h) = (w, h);
				*resize_deadline = None;
				post(&app, &vm, "size", &format!("\"width\":{w},\"height\":{h},\"graphical\":{}", w != 720 || h != 400));
			}
			let expected_len = (w as usize).saturating_mul(h as usize);
			let frame_px = if px.len() >= expected_len { &px[..expected_len] } else { px };
			let force_write = resized || (w, h) != *prev_dims;
			// Atomic resize + single-pass diff + straight-alpha RGBA write directly into the
			// surface buffer, avoiding a transient zeroed seq bump and redundant 3.7 MB clone.
			surface.resize_and_write_if_changed(w, h, |dst, sw, sh, buf_resized| {
				let n = (sw as usize).saturating_mul(sh as usize).min(frame_px.len());
				copy_frame_if_changed(dst, &frame_px[..n], force_write || buf_resized)
			});
			*prev_dims = (w, h);
		};
		if let Some(kind) = splash_hold.as_deref() {
			let graphical = w != 720 || h != 400;
			if let Some(reason) = splash_sampler.sample(kind, &px, w, h, graphical, Instant::now()) {
				splash_hold = None;
				splash_sampler.reset();
				if w > 0 && h > 0 {
					let _ = black_guard.should_present(frame_is_all_black(&px, w, h), Instant::now());
					present_frame(w, h, &px, &mut last_w, &mut last_h, &mut prev_dims, &mut resize_deadline);
				}
				post(&app, &vm, "splashRelease", &format!("\"reason\":\"{reason}\""));
			}
		} else if w > 0 && h > 0 && black_guard.should_present(frame_is_all_black(&px, w, h), Instant::now()) {
			present_frame(w, h, &px, &mut last_w, &mut last_h, &mut prev_dims, &mut resize_deadline);
		}
		if last_status.elapsed() >= Duration::from_millis(500) {
			let secs = last_status.elapsed().as_secs_f64();
			total_insns += insns;
			total_frames += frames;
			let mips = insns as f64 / secs / 1e6;
			let fps = frames as f64 / secs;
			let avg_render_ms = render_ms / frames.max(1) as f64;
			let avg_guest_ms = run_ms / frames.max(1) as f64;
			let probe = e.profile_probe();
			prof.engine_name = e.name().to_string();
			prof.width = last_w;
			prof.height = last_h;
			prof.total_instructions = total_insns;
			tracker.update(&mut prof, mips, fps, avg_render_ms, avg_guest_ms, devtools::rss_mb(), paused, &probe, true);
			if profiler_enabled && profiler_recording {
				let s = prof.history.latest().copied().unwrap_or_default();
				let busy_pct = if paused { 0.0 } else { s.cpu_pct.clamp(0.0, 100.0) };
				let vga_pct = if paused { 0.0 } else { (avg_render_ms / (1000.0 / 60.0) * 100.0).clamp(0.0, 100.0) };
				let hlt_pct = (100.0 - busy_pct).max(0.0);
				let top_consumer = prof.consumers.consumers.first();
				let sample_pc = probe.rip;
				if !paused {
					*profiler_pc_samples.entry(sample_pc).or_insert(0) += 1;
				}
				let (fallback_mod, fallback_sym) = classify_real_mode_pc(sample_pc);
				let top_mod = top_consumer.map(|c| c.name.clone()).unwrap_or_else(|| fallback_mod.to_string());
				let top_sym = top_consumer.map(|c| c.pid_tid.clone()).unwrap_or(fallback_sym);
				if profiler_timeline.len() >= 90 {
					profiler_timeline.pop_front();
				}
				profiler_timeline.push_back(ProfilerTimelineEntry {
					t_ms: started_at.elapsed().as_secs_f64() * 1e3,
					instr: total_insns,
					delta_instr: insns,
					busy_pct,
					hlt_pct,
					vga_pct,
					irqs: u64::from(probe.disk_irq_pending),
					mips,
					top_pc: format!("0x{:08X}", sample_pc & 0xFFFF_FFFF),
					top_module: top_mod,
					top_symbol: top_sym,
					halted: paused,
				});
				profiler_total_samples = profiler_total_samples.saturating_add(1);
			}
			let extra_json = prof.to_json_fields();
			post(
				&app,
				&vm,
				"stats",
				&format!(
					"\"mips\":{mips:.2},\"fps\":{fps:.1},\"instructions\":{total_insns},\"frames\":{total_frames},{extra_json}"
				),
			);
			(insns, frames, render_ms, run_ms) = (0, 0, 0.0, 0.0);
			last_status = Instant::now();
		}
		let spent = start.elapsed();
		if spent < frame {
			std::thread::sleep(frame - spent);
		}
	}
	drop(e);
	post(&app, &vm, "stopped", "");
}

struct ProfilerTimelineEntry {
	t_ms: f64,
	instr: u64,
	delta_instr: u64,
	busy_pct: f64,
	hlt_pct: f64,
	vga_pct: f64,
	irqs: u64,
	mips: f64,
	top_pc: String,
	top_module: String,
	top_symbol: String,
	halted: bool,
}

fn cpu_mode_label(probe: &crate::engine::EngineProfileProbe) -> &'static str {
	if probe.is_64bit {
		"long-64"
	} else if probe.is_protected {
		"prot-32"
	} else {
		"real-16"
	}
}

fn classify_real_mode_pc(pc: u64) -> (&'static str, String) {
	if (0xF0000..=0xFFFFF).contains(&pc) {
		("BIOS_ROM", format!("bios:0x{:05X}", pc))
	} else if (0xC0000..0xF0000).contains(&pc) {
		("OPTION_ROM", format!("rom:0x{:05X}", pc))
	} else if (0xA0000..0xC0000).contains(&pc) {
		("VGA_VRAM", format!("vram:0x{:05X}", pc))
	} else if pc < 0x01000 {
		("DOS_IVT_BDA", format!("low:0x{:04X}", pc))
	} else if pc < 0xA0000 {
		("DOS_CONV", format!("dos:0x{:05X}", pc))
	} else {
		("GUEST", format!("0x{:08X}", pc))
	}
}

#[allow(clippy::too_many_arguments)]
fn build_profiler_json(
	enabled: bool,
	recording: bool,
	paused: bool,
	total_insns: u64,
	total_frames: u64,
	cpu: &crate::engine::CpuState,
	probe: &crate::engine::EngineProfileProbe,
	prof: &ProfileState,
	timeline: &VecDeque<ProfilerTimelineEntry>,
	total_samples: u64,
	pc_samples: &std::collections::HashMap<u64, u64>,
) -> String {
	let latest = prof.history.latest().copied().unwrap_or_default();
	let busy_pct = if paused { 0.0 } else { latest.cpu_pct.clamp(0.0, 100.0) };
	let hlt_pct = (100.0 - busy_pct).max(0.0);
	let pc = format!("0x{:08X}", cpu.ip & 0xFFFF_FFFF);
	let mode = cpu_mode_label(probe);
	let mut tl = String::from("[");
	for (i, s) in timeline.iter().enumerate() {
		if i > 0 {
			tl.push(',');
		}
		tl.push_str(&format!(
			"{{\"tMs\":{:.1},\"instr\":{},\"deltaInstr\":{},\"busyPct\":{:.1},\"hltPct\":{:.1},\"vgaPct\":{:.1},\"irqs\":{},\"mips\":{:.2},\"topPc\":{},\"topModule\":{},\"topSymbol\":{},\"halted\":{}}}",
			s.t_ms,
			s.instr,
			s.delta_instr,
			s.busy_pct,
			s.hlt_pct,
			s.vga_pct,
			s.irqs,
			s.mips,
			json::quote(&s.top_pc),
			json::quote(&s.top_module),
			json::quote(&s.top_symbol),
			s.halted
		));
	}
	tl.push(']');

	let mut funcs = String::from("[");
	let mut mods = String::from("[");
	let mods_count: usize;
	let unique_pcs: usize;
	if !prof.consumers.consumers.is_empty() {
		for (i, c) in prof.consumers.consumers.iter().enumerate() {
			if i > 0 {
				funcs.push(',');
				mods.push(',');
			}
			let est_samples = ((c.cpu_pct / 100.0) * total_samples.max(1) as f64).round() as u64;
			funcs.push_str(&format!(
				"{{\"module\":{},\"symbol\":{},\"addr\":{},\"samples\":{},\"pct\":{:.2}}}",
				json::quote(&c.name),
				json::quote(&c.pid_tid),
				json::quote(&pc),
				est_samples,
				c.cpu_pct
			));
			mods.push_str(&format!(
				"{{\"name\":{},\"samples\":{},\"pct\":{:.2}}}",
				json::quote(&c.name),
				est_samples,
				c.cpu_pct
			));
		}
		mods_count = prof.consumers.consumers.len();
		unique_pcs = mods_count;
	} else {
		// Real-mode / DOS fallback: surface sampled PCs and region buckets instead of empty lists.
		let mut pc_vec: Vec<(u64, u64)> = pc_samples.iter().map(|(&k, &v)| (k, v)).collect();
		if pc_vec.is_empty() {
			pc_vec.push((probe.rip, 1));
		}
		pc_vec.sort_by(|a, b| b.1.cmp(&a.1));
		let denom = pc_vec.iter().map(|&(_, v)| v).sum::<u64>().max(1) as f64;
		let mut mod_totals: std::collections::HashMap<&'static str, u64> = std::collections::HashMap::new();
		for (i, &(sp, count)) in pc_vec.iter().take(32).enumerate() {
			let (mname, sname) = classify_real_mode_pc(sp);
			*mod_totals.entry(mname).or_insert(0) += count;
			if i > 0 {
				funcs.push(',');
			}
			let pct = (count as f64 / denom) * 100.0;
			let addr = format!("0x{:08X}", sp & 0xFFFF_FFFF);
			funcs.push_str(&format!(
				"{{\"module\":{},\"symbol\":{},\"addr\":{},\"samples\":{},\"pct\":{:.2}}}",
				json::quote(mname),
				json::quote(&sname),
				json::quote(&addr),
				count,
				pct
			));
		}
		let mut mod_vec: Vec<(&'static str, u64)> = mod_totals.into_iter().collect();
		mod_vec.sort_by(|a, b| b.1.cmp(&a.1));
		for (i, (mname, count)) in mod_vec.iter().enumerate() {
			if i > 0 {
				mods.push(',');
			}
			let pct = (*count as f64 / denom) * 100.0;
			mods.push_str(&format!(
				"{{\"name\":{},\"samples\":{},\"pct\":{:.2}}}",
				json::quote(mname),
				count,
				pct
			));
		}
		mods_count = mod_vec.len();
		unique_pcs = pc_vec.len();
	}
	funcs.push(']');
	mods.push(']');

	let irq_total = timeline.iter().map(|s| s.irqs).sum::<u64>();
	format!(
		"{{\"enabled\":{enabled},\"recording\":{recording},\"paused\":{paused},\"totalInstructions\":{total_insns},\"pc\":{},\"mode\":{},\"summary\":{{\"totalSamples\":{total_samples},\"busyPct\":{busy_pct:.1},\"hltPct\":{hlt_pct:.1},\"irqTotal\":{irq_total},\"vgaPresents\":{total_frames},\"vgaAvgMs\":{:.2},\"modulesCount\":{mods_count},\"uniquePcs\":{unique_pcs}}},\"timeline\":{tl},\"functions\":{funcs},\"modulesHeat\":{mods},\"hle\":[]}}",
		json::quote(&pc),
		json::quote(mode),
		latest.render_ms
	)
}

fn build_debugger_json(
	paused: bool,
	total_insns: u64,
	cpu: &crate::engine::CpuState,
	probe: &crate::engine::EngineProfileProbe,
	prof: &ProfileState,
	mem_addr: Option<u64>,
) -> String {
	let mode = cpu_mode_label(probe);
	let lin_pc = format!("0x{:08X}", cpu.ip & 0xFFFF_FFFF);
	let module = prof.consumers.consumers.first().map(|c| c.name.as_str()).unwrap_or(&prof.engine_name);
	let symbol = prof.consumers.consumers.first().map(|c| c.pid_tid.as_str()).unwrap_or("live");
	let regs = format!(
		"{{\"eax\":\"0x{:08X}\",\"ecx\":\"0x{:08X}\",\"edx\":\"0x{:08X}\",\"ebx\":\"0x{:08X}\",\"esp\":\"0x{:08X}\",\"ebp\":\"0x{:08X}\",\"esi\":\"0x{:08X}\",\"edi\":\"0x{:08X}\",\"eip\":\"0x{:08X}\",\"cr3\":\"0x{:08X}\"}}",
		cpu.regs[0] & 0xFFFF_FFFF,
		cpu.regs[1] & 0xFFFF_FFFF,
		cpu.regs[2] & 0xFFFF_FFFF,
		cpu.regs[3] & 0xFFFF_FFFF,
		cpu.regs[4] & 0xFFFF_FFFF,
		cpu.regs[5] & 0xFFFF_FFFF,
		cpu.regs[6] & 0xFFFF_FFFF,
		cpu.regs[7] & 0xFFFF_FFFF,
		cpu.ip & 0xFFFF_FFFF,
		probe.cr3 & 0xFFFF_FFFF
	);
	let seg_names = ["es", "cs", "ss", "ds", "fs", "gs"];
	let mut segs = String::from("{");
	for (i, n) in seg_names.iter().enumerate() {
		if i > 0 {
			segs.push(',');
		}
		segs.push_str(&format!(
			"\"{n}\":{{\"selector\":\"0x{:04X}\",\"base\":\"0x00000000\",\"limit\":\"0xFFFFFFFF\"}}",
			cpu.sregs[i]
		));
	}
	segs.push('}');
	let mem_addr_str = format!("0x{:08X}", mem_addr.unwrap_or(cpu.ip) & 0xFFFF_FFFF);
	format!(
		"{{\"mode\":{},\"halted\":false,\"paused\":{paused},\"hitBreakpoint\":null,\"totalInstructions\":{total_insns},\"linPc\":{},\"module\":{},\"symbol\":{},\"regs\":{regs},\"segs\":{segs},\"flags\":{{}},\"disasm\":[],\"memAddr\":{},\"memBytes\":[],\"stack\":[],\"breakpoints\":[]}}",
		json::quote(mode),
		json::quote(&lin_pc),
		json::quote(module),
		json::quote(symbol),
		json::quote(&mem_addr_str)
	)
}

/// Returns true when every RGB pixel in the active w x h frame is zero.
/// Short-circuits on the first non-black pixel.
fn encode_cursor_png_data_url(w: u32, h: u32, rgba: &[u8]) -> Option<String> {
	if w == 0 || h == 0 || w > 256 || h > 256 {
		return None;
	}
	let expected = (w as usize).checked_mul(h as usize)?.checked_mul(4)?;
	if rgba.len() != expected {
		return None;
	}
	let mut buf = Vec::new();
	{
		let mut enc = png::Encoder::new(&mut buf, w, h);
		enc.set_color(png::ColorType::Rgba);
		enc.set_depth(png::BitDepth::Eight);
		let mut writer = enc.write_header().ok()?;
		writer.write_image_data(rgba).ok()?;
	}
	Some(format!("data:image/png;base64,{}", crate::daemon::base64_encode(&buf)))
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn copy_frame_if_changed_sse2(dst_u32: &mut [u32], src: &[u32]) -> bool {
	use std::arch::x86_64::*;
	let alpha = _mm_set1_epi32(0xFF00_0000u32 as i32);
	let zero = _mm_setzero_si128();
	let mut changed = false;
	let mut dc = dst_u32.chunks_exact_mut(16);
	let mut sc = src.chunks_exact(16);
	for (d, s) in (&mut dc).zip(&mut sc) {
		// SAFETY: SSE2 is baseline on x86_64; chunks_exact(16) guarantees 64 in-bounds bytes.
		unsafe {
			let sp = s.as_ptr() as *const __m128i;
			let dp = d.as_mut_ptr() as *mut __m128i;
			let s0 = _mm_or_si128(_mm_loadu_si128(sp), alpha);
			let s1 = _mm_or_si128(_mm_loadu_si128(sp.add(1)), alpha);
			let s2 = _mm_or_si128(_mm_loadu_si128(sp.add(2)), alpha);
			let s3 = _mm_or_si128(_mm_loadu_si128(sp.add(3)), alpha);
			let x0 = _mm_xor_si128(s0, _mm_loadu_si128(dp));
			let x1 = _mm_xor_si128(s1, _mm_loadu_si128(dp.add(1)));
			let x2 = _mm_xor_si128(s2, _mm_loadu_si128(dp.add(2)));
			let x3 = _mm_xor_si128(s3, _mm_loadu_si128(dp.add(3)));
			let any = _mm_or_si128(_mm_or_si128(x0, x1), _mm_or_si128(x2, x3));
			if _mm_movemask_epi8(_mm_cmpeq_epi32(any, zero)) != 0xFFFF {
				_mm_storeu_si128(dp, s0);
				_mm_storeu_si128(dp.add(1), s1);
				_mm_storeu_si128(dp.add(2), s2);
				_mm_storeu_si128(dp.add(3), s3);
				changed = true;
			}
		}
	}
	for (d, &s) in dc.into_remainder().iter_mut().zip(sc.remainder().iter()) {
		let sv = s | 0xFF00_0000;
		if *d != sv {
			*d = sv;
			changed = true;
		}
	}
	changed
}

/// Copies `src` (`0xXXBBGGRR` / `0xAABBGGRR` on little-endian) into straight-alpha RGBA `dst`
/// in a single pass. When `force` is false, unchanged pixels are left untouched and `false` is
/// returned if the whole frame matched, avoiding redundant surface bumps and GTK repaints.
fn copy_frame_if_changed(dst: &mut [u8], src: &[u32], force: bool) -> bool {
	let n = src.len().min(dst.len() / 4);
	if n == 0 {
		return false;
	}
	#[cfg(target_endian = "little")]
	{
		let (prefix, dst_u32, _suffix) = unsafe { dst[..n * 4].align_to_mut::<u32>() };
		if prefix.is_empty() && dst_u32.len() == n {
			let src_n = &src[..n];
			if force {
				let mut d_chunks = dst_u32.chunks_exact_mut(4);
				let mut s_chunks = src_n.chunks_exact(4);
				for (d, s) in (&mut d_chunks).zip(&mut s_chunks) {
					d[0] = s[0] | 0xFF00_0000;
					d[1] = s[1] | 0xFF00_0000;
					d[2] = s[2] | 0xFF00_0000;
					d[3] = s[3] | 0xFF00_0000;
				}
				for (d, &s) in d_chunks.into_remainder().iter_mut().zip(s_chunks.remainder().iter()) {
					*d = s | 0xFF00_0000;
				}
				return true;
			}
			#[cfg(target_arch = "x86_64")]
			{
				// SAFETY: SSE2 is guaranteed on all x86_64 targets.
				return unsafe { copy_frame_if_changed_sse2(dst_u32, src_n) };
			}
			#[cfg(not(target_arch = "x86_64"))]
			{
				let mut changed = false;
				let mut d_chunks = dst_u32.chunks_exact_mut(4);
				let mut s_chunks = src_n.chunks_exact(4);
				for (d, s) in (&mut d_chunks).zip(&mut s_chunks) {
					let s0 = s[0] | 0xFF00_0000;
					let s1 = s[1] | 0xFF00_0000;
					let s2 = s[2] | 0xFF00_0000;
					let s3 = s[3] | 0xFF00_0000;
					if d[0] != s0 || d[1] != s1 || d[2] != s2 || d[3] != s3 {
						d[0] = s0;
						d[1] = s1;
						d[2] = s2;
						d[3] = s3;
						changed = true;
					}
				}
				for (d, &s) in d_chunks.into_remainder().iter_mut().zip(s_chunks.remainder().iter()) {
					let sv = s | 0xFF00_0000;
					if *d != sv {
						*d = sv;
						changed = true;
					}
				}
				return changed;
			}
		}
	}
	let mut changed = force;
	for (d, &s) in dst[..n * 4].chunks_exact_mut(4).zip(src[..n].iter()) {
		let bytes = (s | 0xFF00_0000).to_le_bytes();
		if force || d != bytes {
			d.copy_from_slice(&bytes);
			changed = true;
		}
	}
	changed
}

/// Strided check for an all-black RGB frame. Checks every pixel for small buffers (<= 1024 px)
/// and samples ~1024 pixels with an odd stride across larger frames so transient-black guarding
/// stays O(1) at 1280x720x32 instead of scanning all 3.7 MB every frame.
fn frame_is_all_black(px: &[u32], w: u32, h: u32) -> bool {
	if w == 0 || h == 0 {
		return true;
	}
	let n = (w as usize).saturating_mul(h as usize).min(px.len());
	if n == 0 {
		return true;
	}
	let active = &px[..n];
	let is_dark = |p: u32| -> bool {
		let r = (p >> 16) & 0xFF;
		let g = (p >> 8) & 0xFF;
		let b = p & 0xFF;
		r <= 4 && g <= 4 && b <= 4
	};
	if n <= 1024 {
		return active.iter().all(|&p| (p & 0x00FF_FFFF) == 0);
	}
	let step = (n / 1024) | 1;
	let mut sampled = 0usize;
	let mut dark = 0usize;
	let mut i = 0usize;
	while i < n {
		sampled += 1;
		if is_dark(active[i]) {
			dark += 1;
		}
		i += step;
	}
	if !is_dark(active[n - 1]) {
		return false;
	}
	// Treat >= 98% near-black frames as transient resize blackouts so a stray cursor/border pixel cannot defeat the guard.
	dark * 100 >= sampled * 98
}

/// Frame classification matching src/dom/vibebox/osBootSplash.ts classifyBootFrame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BootFrameClass {
	BlankOrCursor,
	BootSplash,
	BsodOrError,
	DesktopOrUi,
	TextOutput,
}

fn pixel_rgb(p: u32) -> (u8, u8, u8) {
	// Engine framebuffers store straight R, G, B, unused bytes in little-endian u32 order.
	let [r, g, b, _] = p.to_le_bytes();
	(r, g, b)
}

fn count_bsod_body_text(px: &[u32], w: usize, h: usize) -> (usize, usize) {
	let x_start = ((w as f64) * 0.03).floor().max(0.0) as usize;
	let x_end = (((w as f64) * 0.97).ceil() as usize).min(w);
	let y_start = ((h as f64) * 0.22).floor().max(0.0) as usize;
	let y_end = (((h as f64) * 0.88).ceil() as usize).min(h);
	let body_h = y_end.saturating_sub(y_start);
	if body_h < 16 || x_end.saturating_sub(x_start) < 16 {
		return (0, 0);
	}
	let bands = 24usize;
	let step_x = ((x_end - x_start) / 160).max(1);
	let step_y = (body_h / 96).max(1);
	let mut body_text_bands = 0usize;
	let mut body_text_pixels = 0usize;
	for b in 0..bands {
		let by0 = y_start + (b * body_h) / bands;
		let by1 = (y_start + ((b + 1) * body_h) / bands).max(by0 + 1).min(h);
		let mut band_pixels = 0usize;
		let mut y = by0;
		while y < by1 {
			let row_off = y * w;
			let mut x = x_start;
			while x < x_end {
				let (rr, gg, bb) = pixel_rgb(px[row_off + x]);
				if rr >= 135 && gg >= 135 && bb >= 135 {
					band_pixels += 1;
				}
				x += step_x;
			}
			y += step_y;
		}
		if band_pixels >= 3 {
			body_text_bands += 1;
		}
		body_text_pixels += band_pixels;
	}
	(body_text_bands, body_text_pixels)
}

fn has_bottom_taskbar_ui(px: &[u32], w: usize, h: usize) -> bool {
	if w < 64 || h < 64 || px.len() < w.saturating_mul(h) {
		return false;
	}
	let bar_top = h.saturating_sub(48);
	let left_end = w.min(64);
	let right_start = w.saturating_sub(120).max(left_end);
	let mut left_lit = 0usize;
	let mut right_lit = 0usize;
	let mut y = bar_top;
	while y < h {
		let row_off = y * w;
		let mut x = 0usize;
		while x < left_end {
			let (r, g, b) = pixel_rgb(px[row_off + x]);
			if r > 40 || g > 40 || b > 40 {
				left_lit += 1;
			}
			x += 2;
		}
		let mut x = right_start;
		while x < w {
			let (r, g, b) = pixel_rgb(px[row_off + x]);
			if r > 40 || g > 40 || b > 40 {
				right_lit += 1;
			}
			x += 2;
		}
		y += 2;
	}
	left_lit >= 6 && right_lit >= 6
}

pub(crate) fn classify_boot_frame(
	px: &[u32],
	w: u32,
	h: u32,
	is_graphical: bool,
	kind: &str,
) -> BootFrameClass {
	let w = w as usize;
	let h = h as usize;
	if w < 16 || h < 16 || px.len() < w.saturating_mul(h) {
		return BootFrameClass::BlankOrCursor;
	}
	let cols = 24usize;
	let rows = 16usize;
	let total = (cols * rows) as f64;
	let mut non_black = 0usize;
	let mut non_black_outside_cursor = 0usize;
	let mut edge_total = 0usize;
	let mut edge_non_black = 0usize;
	let mut colorful = 0usize;
	let mut bsod_blue = 0usize;
	let mut rsod_red = 0usize;
	let mut bright_white = 0usize;
	let mut win2k_desktop_blue = 0usize;

	for r in 0..rows {
		let y = ((((r as f64) + 0.5) / (rows as f64)) * (h as f64)).floor() as usize;
		let y = y.min(h - 1);
		let is_edge_row = r == 0 || r == rows - 1;
		for c in 0..cols {
			let x = ((((c as f64) + 0.5) / (cols as f64)) * (w as f64)).floor() as usize;
			let x = x.min(w - 1);
			let is_edge = is_edge_row || c == 0 || c == cols - 1;
			if is_edge {
				edge_total += 1;
			}
			let (rr, gg, bb) = pixel_rgb(px[y * w + x]);
			if rr > 16 || gg > 16 || bb > 16 {
				non_black += 1;
				if is_edge {
					edge_non_black += 1;
				}
				if x >= 32 || y >= 32 {
					non_black_outside_cursor += 1;
				}
				let max_c = rr.max(gg).max(bb);
				let min_c = rr.min(gg).min(bb);
				if max_c - min_c >= 20 || (rr > 180 && gg > 180 && bb > 180) {
					colorful += 1;
				}
				if rr >= 230 && gg >= 230 && bb >= 230 {
					bright_white += 1;
				}
				if (40..=78).contains(&rr) && (90..=130).contains(&gg) && (140..=185).contains(&bb)
					|| (rr <= 25 && (110..=145).contains(&gg) && (110..=145).contains(&bb))
				{
					win2k_desktop_blue += 1;
				}
				if (rr <= 45 && gg <= 45 && bb >= 110)
					|| (rr <= 40
						&& (70..=168).contains(&gg)
						&& bb >= 155
						&& bb >= gg.saturating_add(35)
						&& bb >= rr.saturating_add(115))
				{
					bsod_blue += 1;
				} else if rr >= 130 && gg <= 45 && bb <= 45 {
					rsod_red += 1;
				}
			}
		}
	}

	let non_black_ratio = (non_black as f64) / total;
	let edge_non_black_ratio = if edge_total > 0 { (edge_non_black as f64) / (edge_total as f64) } else { 0.0 };
	let colorful_ratio = (colorful as f64) / total;

	if (rsod_red as f64) / total >= 0.45 {
		return BootFrameClass::BsodOrError;
	}
	if (bsod_blue as f64) / total >= 0.45 {
		let is_win16 = matches!(kind, "win1" | "win2" | "win30" | "win31");
		if !is_win16 {
			let (body_text_bands, body_text_pixels) = count_bsod_body_text(px, w, h);
			let is_classic_nt = matches!(kind, "winnt31" | "winnt35" | "winnt4");
			if is_classic_nt {
				if body_text_bands >= 5 && body_text_pixels >= 40 {
					return BootFrameClass::BsodOrError;
				}
				return BootFrameClass::BootSplash;
			}
			if body_text_bands >= 3 && body_text_pixels >= 20 {
				return BootFrameClass::BsodOrError;
			}
			if !is_graphical {
				return BootFrameClass::BootSplash;
			}
		}
	}

	let banner_y = (((h as f64) * 0.025).floor() as usize).max(2).min(h - 1);
	let banner_samples = 16usize;
	let mut banner_light = 0usize;
	for i in 0..banner_samples {
		let bx = ((w as f64) * (0.1 + (0.8 * (i as f64)) / ((banner_samples - 1) as f64))).floor() as usize;
		let bx = bx.min(w - 1);
		let (rr, gg, bb) = pixel_rgb(px[banner_y * w + bx]);
		if rr >= 140
			&& gg >= 140
			&& bb >= 140
			&& rr.abs_diff(gg) <= 24
			&& gg.abs_diff(bb) <= 24
		{
			banner_light += 1;
		}
	}
	if banner_light >= 12 && non_black_ratio < 0.35 {
		return BootFrameClass::BsodOrError;
	}

	if non_black == 0 || (non_black_outside_cursor == 0 && non_black <= 3) {
		return BootFrameClass::BlankOrCursor;
	}
	if !is_graphical {
		if non_black <= 2 {
			return BootFrameClass::BlankOrCursor;
		}
		return BootFrameClass::TextOutput;
	}
	if matches!(kind, "win95" | "win98" | "winme") && w <= 320 {
		return BootFrameClass::BootSplash;
	}
	if kind == "win2k"
		&& w == 640
		&& h == 480
		&& (bright_white as f64) / total >= 0.32
		&& (win2k_desktop_blue as f64) / total < 0.15
	{
		return BootFrameClass::BootSplash;
	}
	if w >= 640 && h >= 480 && has_bottom_taskbar_ui(px, w, h) {
		return BootFrameClass::DesktopOrUi;
	}
	if edge_non_black_ratio < 0.15 && non_black_ratio < 0.25 {
		return BootFrameClass::BootSplash;
	}
	if (non_black_ratio >= 0.35 && edge_non_black_ratio >= 0.2)
		|| (non_black_ratio >= 0.3 && colorful_ratio >= 0.2)
	{
		return BootFrameClass::DesktopOrUi;
	}
	BootFrameClass::BootSplash
}

/// Tracks boot splash hold duration and desktop confirmation frames, matching vibeRustWorker.ts.
pub(crate) struct SplashHoldSampler {
	since: Option<Instant>,
	desktop_samples: u32,
	max_hold: Duration,
}

impl Default for SplashHoldSampler {
	fn default() -> Self {
		Self {
			since: None,
			desktop_samples: 0,
			max_hold: Duration::from_secs(300),
		}
	}
}

impl SplashHoldSampler {
	pub(crate) fn reset(&mut self) {
		self.since = None;
		self.desktop_samples = 0;
	}

	pub(crate) fn sample(
		&mut self,
		kind: &str,
		px: &[u32],
		w: u32,
		h: u32,
		is_graphical: bool,
		now: Instant,
	) -> Option<&'static str> {
		let started = *self.since.get_or_insert(now);
		if now.saturating_duration_since(started) >= self.max_hold {
			return Some("timeout");
		}
		if w == 0 || h == 0 {
			self.desktop_samples = 0;
			return None;
		}
		match classify_boot_frame(px, w, h, is_graphical, kind) {
			BootFrameClass::BsodOrError => Some("error"),
			BootFrameClass::DesktopOrUi => {
				self.desktop_samples += 1;
				if self.desktop_samples >= 1 {
					Some("desktop")
				} else {
					None
				}
			}
			_ => {
				self.desktop_samples = 0;
				None
			}
		}
	}
}

/// Holds the last painted frame across transient all-black frames emitted during
/// guest display mode switches (BGA off/on + cleared VRAM) so the UI does not
/// flash black or report a resized frame before the guest repaints.
pub(crate) struct ResizeBlackGuard {
	have_nonblack: bool,
	black_since: Option<Instant>,
	grace: Duration,
}

impl Default for ResizeBlackGuard {
	fn default() -> Self {
		Self {
			have_nonblack: false,
			black_since: None,
			grace: Duration::from_millis(1200),
		}
	}
}

impl ResizeBlackGuard {
	pub(crate) fn should_present(&mut self, all_black: bool, now: Instant) -> bool {
		if !all_black {
			self.have_nonblack = true;
			self.black_since = None;
			return true;
		}
		if !self.have_nonblack {
			return true;
		}
		let since = *self.black_since.get_or_insert(now);
		now.saturating_duration_since(since) >= self.grace
	}
}

/// Coalesces rapid `Cmd::Resize` requests during native window drags with a settle
/// debounce and a post-resize cooldown so the guest OS is not flooded with back-to-back
/// `ChangeDisplaySettings` mode switches.
pub(crate) struct ResizeThrottle {
	pending: Option<(u32, u32)>,
	last_req_at: Option<Instant>,
	last_done_at: Option<Instant>,
	debounce: Duration,
	cooldown: Duration,
}

impl Default for ResizeThrottle {
	fn default() -> Self {
		Self {
			pending: None,
			last_req_at: None,
			last_done_at: None,
			debounce: Duration::from_millis(180),
			cooldown: Duration::from_millis(350),
		}
	}
}

impl ResizeThrottle {
	pub(crate) fn request(&mut self, w: u32, h: u32, now: Instant) {
		self.pending = Some((w, h));
		self.last_req_at = Some(now);
	}

	pub(crate) fn take_ready(&mut self, current: (u32, u32), now: Instant) -> Option<(u32, u32)> {
		let (rw, rh) = self.pending?;
		if (rw, rh) == current {
			self.pending = None;
			self.last_req_at = None;
			return None;
		}
		let debounced = self.last_req_at.map_or(true, |t| now.saturating_duration_since(t) >= self.debounce);
		let cooled = self.last_done_at.map_or(true, |t| now.saturating_duration_since(t) >= self.cooldown);
		if debounced && cooled {
			self.pending = None;
			self.last_req_at = None;
			Some((rw, rh))
		} else {
			None
		}
	}

	pub(crate) fn mark_done(&mut self, now: Instant) {
		self.last_done_at = Some(now);
	}

	pub(crate) fn reset(&mut self) {
		self.pending = None;
		self.last_req_at = None;
		self.last_done_at = None;
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn resize_throttle_coalesces_and_debounces() {
		let t0 = Instant::now();
		let mut th = ResizeThrottle::default();

		// Rapid drag ticks reset the 180 ms settle timer and keep only the latest target.
		th.request(1000, 700, t0);
		th.request(1100, 720, t0 + Duration::from_millis(16));
		th.request(1280, 720, t0 + Duration::from_millis(100));
		assert_eq!(th.take_ready((800, 600), t0 + Duration::from_millis(200)), None);
		assert_eq!(th.take_ready((800, 600), t0 + Duration::from_millis(279)), None);
		assert_eq!(th.take_ready((800, 600), t0 + Duration::from_millis(280)), Some((1280, 720)));
		// Once consumed, nothing else is pending.
		assert_eq!(th.take_ready((800, 600), t0 + Duration::from_millis(500)), None);
	}

	#[test]
	fn resize_throttle_enforces_post_resize_cooldown_and_reset() {
		let t0 = Instant::now();
		let mut th = ResizeThrottle::default();

		th.request(1024, 768, t0);
		let done_at = t0 + Duration::from_millis(180);
		assert_eq!(th.take_ready((800, 600), done_at), Some((1024, 768)));
		th.mark_done(done_at);

		// A new request settles after 180 ms, but must still wait for the 350 ms cooldown.
		let req2 = done_at + Duration::from_millis(20);
		th.request(1280, 720, req2);
		assert_eq!(th.take_ready((1024, 768), req2 + Duration::from_millis(180)), None);
		assert_eq!(th.take_ready((1024, 768), done_at + Duration::from_millis(349)), None);
		assert_eq!(th.take_ready((1024, 768), done_at + Duration::from_millis(350)), Some((1280, 720)));

		// Matching current dimensions drops pending cleanly.
		th.request(1280, 720, done_at + Duration::from_millis(400));
		assert_eq!(th.take_ready((1280, 720), done_at + Duration::from_millis(600)), None);

		// Reset clears pending, debounce, and cooldown state.
		th.mark_done(done_at + Duration::from_millis(600));
		th.request(1440, 900, done_at + Duration::from_millis(610));
		th.reset();
		assert_eq!(th.take_ready((1280, 720), done_at + Duration::from_millis(1000)), None);
	}

	#[test]
	fn frame_is_all_black_checks_rgb_and_bounds() {
		assert!(frame_is_all_black(&[], 0, 0));
		assert!(frame_is_all_black(&[], 4, 4));
		assert!(frame_is_all_black(&[0x0000_0000, 0xFF00_0000], 2, 1));
		assert!(!frame_is_all_black(&[0xFF00_0000, 0x0000_0001], 2, 1));
		assert!(frame_is_all_black(&[0x0000_0000, 0x00FF_FFFF], 1, 1));
		// Large 1280x720 frame: all black, non-black last pixel, and non-black interior pane.
		let mut big = vec![0xFF00_0000u32; 1280 * 720];
		assert!(frame_is_all_black(&big, 1280, 720));
		big[1280 * 720 - 1] = 0xFF10_2030;
		assert!(!frame_is_all_black(&big, 1280, 720));
		big[1280 * 720 - 1] = 0xFF00_0000;
		for y in 200..440 {
			for x in 400..720 {
				big[y * 1280 + x] = 0xFF11_2233;
			}
		}
		assert!(!frame_is_all_black(&big, 1280, 720));
	}

	#[test]
	fn copy_frame_if_changed_handles_force_unchanged_and_partial_updates() {
		let w = 64usize;
		let h = 48usize;
		let mut src = vec![0x0011_2233u32; w * h];
		let mut dst = vec![0u8; w * h * 4];
		// Forced first write populates dst and forces alpha = 0xFF.
		assert!(copy_frame_if_changed(&mut dst, &src, true));
		assert_eq!(&dst[0..4], &0xFF11_2233u32.to_le_bytes());
		// Identical frame with differing unused alpha byte reports unchanged.
		src[0] = 0xAA11_2233;
		assert!(!copy_frame_if_changed(&mut dst, &src, false));
		// Partial Movie Maker monitor-pane update (single pixel) is detected and written.
		let idx = 20 * w + 30;
		src[idx] = 0x0044_5566;
		assert!(copy_frame_if_changed(&mut dst, &src, false));
		assert_eq!(&dst[idx * 4..idx * 4 + 4], &0xFF44_5566u32.to_le_bytes());
		// Subsequent identical frame reports unchanged again.
		assert!(!copy_frame_if_changed(&mut dst, &src, false));
	}

	#[test]
	fn resize_black_guard_holds_transient_black_then_releases() {
		let t0 = Instant::now();
		let mut guard = ResizeBlackGuard::default();

		// Before any painted frame arrives, black boot frames pass through.
		assert!(guard.should_present(true, t0));

		// First painted frame arms the guard.
		let t1 = t0 + Duration::from_millis(100);
		assert!(guard.should_present(false, t1));

		// Transient black frames during mode switch are suppressed within grace.
		let t2 = t1 + Duration::from_millis(50);
		assert!(!guard.should_present(true, t2));
		assert!(!guard.should_present(true, t2 + Duration::from_millis(1199)));

		// After grace expires (e.g. genuine power-off), black is presented.
		assert!(guard.should_present(true, t2 + Duration::from_millis(1200)));

		// A painted frame resets the timer immediately.
		let t3 = t2 + Duration::from_millis(1500);
		assert!(guard.should_present(false, t3));
		assert!(!guard.should_present(true, t3 + Duration::from_millis(10)));
		assert!(guard.should_present(false, t3 + Duration::from_millis(20)));
	}

	#[test]
	fn machines_stop_all_signals_joins_and_clears_all_vms() {
		let app = Arc::new(OnceLock::new());
		let machines = Arc::new(Machines::new(app));
		let stopped = Arc::new(AtomicBool::new(false));
		let flag_thread = Arc::clone(&stopped);
		let (tx, rx) = mpsc::channel::<Cmd>();
		let handle = std::thread::spawn(move || {
			while !flag_thread.load(Ordering::Acquire) {
				if matches!(rx.recv_timeout(Duration::from_millis(10)), Ok(Cmd::Stop)) {
					break;
				}
			}
		});
		machines.vms.lock().unwrap().insert(
			"test-vm".into(),
			Running { tx, stop_flag: stopped.clone(), thread: Some(handle) },
		);
		let _held_clone = Arc::clone(&machines);
		machines.stop_all();
		assert!(stopped.load(Ordering::Acquire), "stop_flag must be set by stop_all");
		assert!(machines.vms.lock().unwrap().is_empty(), "vms map must be drained by stop_all");
	}

	fn rgb(r: u8, g: u8, b: u8) -> u32 {
		u32::from_le_bytes([r, g, b, 0xFF])
	}

	#[test]
	fn splash_classifier_holds_boot_and_releases_desktop_bsod_and_timeout() {
		let (w, h) = (640usize, 480usize);
		let black = vec![rgb(0, 0, 0); w * h];
		assert_eq!(classify_boot_frame(&black, w as u32, h as u32, true, "winxp"), BootFrameClass::BlankOrCursor);

		// Black screen with a small centered XP logo stays held as BootSplash.
		let mut logo = black.clone();
		for y in 180..300 {
			for x in 240..400 {
				logo[y * w + x] = rgb(80, 140, 220);
			}
		}
		assert_eq!(classify_boot_frame(&logo, w as u32, h as u32, true, "winxp"), BootFrameClass::BootSplash);

		// Bright teal desktop releases immediately.
		let desktop = vec![rgb(58, 110, 165); w * h];
		assert_eq!(classify_boot_frame(&desktop, w as u32, h as u32, true, "winxp"), BootFrameClass::DesktopOrUi);

		// Dark Tiny 10 desktop with Start + clock taskbar pixels releases immediately.
		let mut dark_desktop = black.clone();
		for y in (h - 24)..h {
			for x in 8..32 {
				dark_desktop[y * w + x] = rgb(200, 200, 200);
			}
			for x in (w - 60)..(w - 16) {
				dark_desktop[y * w + x] = rgb(200, 200, 200);
			}
		}
		assert_eq!(classify_boot_frame(&dark_desktop, w as u32, h as u32, true, "win10"), BootFrameClass::DesktopOrUi);

		// Classic Win9x 320x200 LOGO.SYS stays held.
		let logo9x = vec![rgb(120, 180, 240); 320 * 200];
		assert_eq!(classify_boot_frame(&logo9x, 320, 200, true, "win98"), BootFrameClass::BootSplash);

		// Blue BSOD with white text rows across the body releases as BsodOrError.
		let mut bsod = vec![rgb(0, 0, 170); w * h];
		for row in (120..380).step_by(36) {
			for x in 40..500 {
				bsod[row * w + x] = rgb(230, 230, 230);
			}
		}
		assert_eq!(classify_boot_frame(&bsod, w as u32, h as u32, true, "winxp"), BootFrameClass::BsodOrError);

		// Win3.1 blue startup screen is not misclassified as BSOD.
		assert_ne!(classify_boot_frame(&bsod, w as u32, h as u32, true, "win31"), BootFrameClass::BsodOrError);

		// NT4 sparse blue init screen stays held.
		let nt_init = vec![rgb(0, 0, 170); w * h];
		assert_eq!(classify_boot_frame(&nt_init, w as u32, h as u32, false, "winnt4"), BootFrameClass::BootSplash);

		// Win2k white boot screen stays held until desktop blue arrives.
		let win2k_boot = vec![rgb(255, 255, 255); w * h];
		assert_eq!(classify_boot_frame(&win2k_boot, w as u32, h as u32, true, "win2k"), BootFrameClass::BootSplash);

		// Sampler holds logo, releases desktop, releases error, and times out after 300s.
		let t0 = Instant::now();
		let mut sampler = SplashHoldSampler::default();
		assert_eq!(sampler.sample("winxp", &logo, w as u32, h as u32, true, t0), None);
		assert_eq!(sampler.sample("winxp", &desktop, w as u32, h as u32, true, t0 + Duration::from_secs(1)), Some("desktop"));
		sampler.reset();
		assert_eq!(sampler.sample("winxp", &bsod, w as u32, h as u32, true, t0), Some("error"));
		sampler.reset();
		assert_eq!(sampler.sample("winxp", &logo, w as u32, h as u32, true, t0), None);
		assert_eq!(sampler.sample("winxp", &logo, w as u32, h as u32, true, t0 + Duration::from_secs(300)), Some("timeout"));
	}
}
