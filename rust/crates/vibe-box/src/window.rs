//! `--window`: the vibeBox Native display window (GTK4). The guest runs on its own thread so
//! the window, its menus and the perf overlay stay at the display refresh rate whatever the
//! guest does; the engine (Rust or legacy V8) is created on that thread, since a V8 isolate
//! cannot move between threads. Frames come back through a shared buffer, input goes out
//! through a channel, and both engines see the same keyboard and mouse path.

use std::collections::HashSet;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use gtk4 as gtk;
use gtk::prelude::*;
use gtk::subclass::prelude::*;
use gtk::{gdk, gio, glib, gsk};

/// Wraps a `gdk::Texture` so `gtk::Picture` always scales it with `gsk::ScalingFilter::Nearest`
/// for razor-sharp guest pixels at every viewport size.
mod nearest_paintable {
	use super::*;
	use std::cell::RefCell;

	#[derive(Default)]
	pub struct NearestPaintableInner {
		pub tex: RefCell<Option<gdk::Texture>>,
	}

	#[glib::object_subclass]
	impl ObjectSubclass for NearestPaintableInner {
		const NAME: &'static str = "VibeBoxNearestPaintable";
		type Type = NearestPaintable;
		type Interfaces = (gdk::Paintable,);
	}

	impl ObjectImpl for NearestPaintableInner {}

	impl PaintableImpl for NearestPaintableInner {
		fn snapshot(&self, snapshot: &gdk::Snapshot, width: f64, height: f64) {
			if let Some(tex) = self.tex.borrow().as_ref() {
				let bounds = gtk::graphene::Rect::new(0.0, 0.0, width as f32, height as f32);
				snapshot.append_scaled_texture(tex, gsk::ScalingFilter::Nearest, &bounds);
			}
		}

		fn intrinsic_width(&self) -> i32 {
			self.tex.borrow().as_ref().map(|t| t.width()).unwrap_or(0)
		}

		fn intrinsic_height(&self) -> i32 {
			self.tex.borrow().as_ref().map(|t| t.height()).unwrap_or(0)
		}
	}

	glib::wrapper! {
		pub struct NearestPaintable(ObjectSubclass<NearestPaintableInner>)
			@implements gdk::Paintable;
	}

	impl NearestPaintable {
		pub fn new() -> Self {
			glib::Object::new()
		}

		pub fn set_texture(&self, tex: gdk::MemoryTexture) {
			let old_size = (self.intrinsic_width(), self.intrinsic_height());
			let new_size = (tex.width(), tex.height());
			*self.imp().tex.borrow_mut() = Some(tex.upcast());
			if old_size != new_size {
				self.invalidate_size();
			}
			self.invalidate_contents();
		}
	}
}

use nearest_paintable::NearestPaintable;

use crate::devtools::{self, HotWatch, Tools};
use crate::engine::{Engine, EngineProfileProbe};
use crate::profile::{self, OverlayMode, ProfileState, ProfileTracker};
use crate::{EngineKind, RunOpts};

enum Input {
	Key(u8),
	Mouse(i32, i32, u8),
	Wheel(i32),
	Pause(bool),
	Screenshot(String),
	SaveState(String),
	CtrlAltDel,
	Resize(u32, u32),
	/// Hand the running guest to the other engine: the current engine saves its state and the
	/// new one restores it, so the guest keeps going where it was.
	SwitchEngine(EngineKind),
	Quit,
}

#[derive(Default)]
struct Shared {
	frame: Vec<u32>,
	w: u32,
	h: u32,
	serial: u64,
	cursor_name: Option<&'static str>,
	guest_cursor_suppressed: bool,
	status: String,
	profile: ProfileState,
	profile_serial: u64,
	error: Option<String>,
	first_frame_ms: Option<f64>,
	last_aligned_resize: (u32, u32),
}

/// Linux evdev key codes (GDK hardware keycode minus 8 on X11 and Wayland) to PC set 1
/// scancodes. Codes 1 to 88 are the set 1 make codes themselves; the rest need an 0xE0 prefix.
fn evdev_to_set1(code: u32) -> Option<(bool, u8)> {
	match code {
		1..=88 => Some((false, code as u8)),
		96 => Some((true, 0x1C)),  // keypad Enter
		97 => Some((true, 0x1D)),  // right Ctrl
		98 => Some((true, 0x35)),  // keypad /
		100 => Some((true, 0x38)), // right Alt
		102 => Some((true, 0x47)), // Home
		103 => Some((true, 0x48)), // Up
		104 => Some((true, 0x49)), // Page Up
		105 => Some((true, 0x4B)), // Left
		106 => Some((true, 0x4D)), // Right
		107 => Some((true, 0x4F)), // End
		108 => Some((true, 0x50)), // Down
		109 => Some((true, 0x51)), // Page Down
		110 => Some((true, 0x52)), // Insert
		111 => Some((true, 0x53)), // Delete
		125 => Some((true, 0x5B)), // left Windows
		126 => Some((true, 0x5C)), // right Windows
		127 => Some((true, 0x5D)), // Menu
		_ => None,
	}
}

const EVDEV_LCTRL: u32 = 29;
const EVDEV_RCTRL: u32 = 97;
const EVDEV_LSHIFT: u32 = 42;
const EVDEV_RSHIFT: u32 = 54;
const EVDEV_LALT: u32 = 56;
const EVDEV_RALT: u32 = 100;

fn is_modifier_evdev(evdev: u32) -> bool {
	matches!(evdev, EVDEV_LCTRL | EVDEV_RCTRL | EVDEV_LSHIFT | EVDEV_RSHIFT | EVDEV_LALT | EVDEV_RALT)
}

fn push_evdev_scancode(out: &mut Vec<u8>, evdev: u32, release: bool, strip_xt_nav_ext: bool) {
	let Some((ext, sc)) = evdev_to_set1(evdev) else { return };
	let is_xt_nav = matches!(sc, 0x47 | 0x48 | 0x49 | 0x4B | 0x4D | 0x4F | 0x50 | 0x51 | 0x52 | 0x53);
	if ext && !(strip_xt_nav_ext && is_xt_nav) {
		out.push(0xE0);
	}
	out.push(if release { sc | 0x80 } else { sc });
}

/// Tracks held evdev keys and modifier state for the GTK4 VM window so modifier combos
/// (Ctrl+A/C/V/X/Z/S/F, Alt+F4, Shift+Arrows) always emit synchronized PS/2 Set-1 make/break
/// sequences and never leave modifiers stuck after focus loss.
#[derive(Default)]
pub(crate) struct WindowKeyboardState {
	held_modifiers: HashSet<u32>,
	synthetic_modifiers: HashSet<u32>,
	held_keys: HashSet<u32>,
	pub(crate) strip_xt_nav_ext: bool,
}

impl WindowKeyboardState {
	pub(crate) fn with_strip_xt_nav_ext(strip_xt_nav_ext: bool) -> Self {
		Self {
			strip_xt_nav_ext,
			..Self::default()
		}
	}

	fn sync_modifier_group(&mut self, out: &mut Vec<u8>, active: bool, left: u32, right: u32) {
		let left_held = self.held_modifiers.contains(&left);
		let right_held = self.held_modifiers.contains(&right);
		if active {
			if !left_held && !right_held {
				self.held_modifiers.insert(left);
				self.synthetic_modifiers.insert(left);
				push_evdev_scancode(out, left, false, self.strip_xt_nav_ext);
			}
		} else {
			if left_held {
				self.held_modifiers.remove(&left);
				self.synthetic_modifiers.remove(&left);
				push_evdev_scancode(out, left, true, self.strip_xt_nav_ext);
			}
			if right_held {
				self.held_modifiers.remove(&right);
				self.synthetic_modifiers.remove(&right);
				push_evdev_scancode(out, right, true, self.strip_xt_nav_ext);
			}
		}
	}

	pub(crate) fn press(&mut self, gdk_keycode: u32, mods: gdk::ModifierType) -> Vec<u8> {
		let evdev = gdk_keycode.saturating_sub(8);
		if evdev_to_set1(evdev).is_none() {
			return Vec::new();
		}
		let mut out = Vec::new();
		if is_modifier_evdev(evdev) {
			if self.held_modifiers.contains(&evdev) && !self.synthetic_modifiers.contains(&evdev) {
				return out;
			}
			self.synthetic_modifiers.remove(&evdev);
			if self.held_modifiers.insert(evdev) {
				push_evdev_scancode(&mut out, evdev, false, self.strip_xt_nav_ext);
			}
			return out;
		}
		self.sync_modifier_group(&mut out, mods.contains(gdk::ModifierType::SHIFT_MASK), EVDEV_LSHIFT, EVDEV_RSHIFT);
		self.sync_modifier_group(&mut out, mods.contains(gdk::ModifierType::CONTROL_MASK), EVDEV_LCTRL, EVDEV_RCTRL);
		self.sync_modifier_group(&mut out, mods.contains(gdk::ModifierType::ALT_MASK), EVDEV_LALT, EVDEV_RALT);
		self.held_keys.insert(evdev);
		push_evdev_scancode(&mut out, evdev, false, self.strip_xt_nav_ext);
		out
	}

	pub(crate) fn release(&mut self, gdk_keycode: u32, mods: gdk::ModifierType) -> Vec<u8> {
		let evdev = gdk_keycode.saturating_sub(8);
		if evdev_to_set1(evdev).is_none() {
			return Vec::new();
		}
		let mut out = Vec::new();
		if is_modifier_evdev(evdev) {
			self.synthetic_modifiers.remove(&evdev);
			if self.held_modifiers.remove(&evdev) {
				push_evdev_scancode(&mut out, evdev, true, self.strip_xt_nav_ext);
			}
			return out;
		}
		self.held_keys.remove(&evdev);
		push_evdev_scancode(&mut out, evdev, true, self.strip_xt_nav_ext);
		let synth: Vec<u32> = self.synthetic_modifiers.iter().copied().collect();
		for m in synth {
			let still_down = match m {
				EVDEV_LSHIFT | EVDEV_RSHIFT => mods.contains(gdk::ModifierType::SHIFT_MASK),
				EVDEV_LCTRL | EVDEV_RCTRL => mods.contains(gdk::ModifierType::CONTROL_MASK),
				EVDEV_LALT | EVDEV_RALT => mods.contains(gdk::ModifierType::ALT_MASK),
				_ => false,
			};
			if !still_down {
				self.synthetic_modifiers.remove(&m);
				self.held_modifiers.remove(&m);
				push_evdev_scancode(&mut out, m, true, self.strip_xt_nav_ext);
			}
		}
		out
	}

	pub(crate) fn release_all(&mut self) -> Vec<u8> {
		let mut out = Vec::new();
		let keys: Vec<u32> = self.held_keys.drain().collect();
		for k in keys {
			push_evdev_scancode(&mut out, k, true, self.strip_xt_nav_ext);
		}
		let mods: Vec<u32> = self.synthetic_modifiers.drain().collect();
		let _ = mods;
		let all_mods: Vec<u32> = self.held_modifiers.drain().collect();
		for m in all_mods {
			push_evdev_scancode(&mut out, m, true, self.strip_xt_nav_ext);
		}
		out
	}
}

fn send_scancodes(tx: &Sender<Input>, bytes: &[u8]) {
	for &b in bytes {
		let _ = tx.send(Input::Key(b));
	}
}

/// The guest thread: owns the engine, paces it to VIBEBOX_FPS (default 120 Hz, clamped 30..=240), publishes frames.
fn guest_thread(mut o: RunOpts, vds: Option<crate::snapcache::SnapBytes>, shared: Arc<Mutex<Shared>>, overlay_mode: Arc<AtomicU8>, rx: Receiver<Input>, t0: Instant) {
	let mut e: Box<dyn Engine> = match &vds {
		Some(bytes) => match crate::open_engine(o.engine, &o, bytes) {
			Ok(e) => e,
			Err(err) => {
				shared.lock().unwrap().error = Some(err);
				return;
			}
		},
		None => {
			o.engine = EngineKind::Legacy;
			match crate::open_cold_engine(&o) {
				Ok(e) => e,
				Err(err) => {
					shared.lock().unwrap().error = Some(err);
					return;
				}
			}
		}
	};
	e.set_host_cursor_active(true);
	let mut tools = Tools::new(&o);
	let mut hot = (o.hot && o.engine == EngineKind::Legacy).then(HotWatch::new);
	let mut rust_hot = (o.hot && o.engine == EngineKind::Rust).then(|| crate::hot_rust::RustHotWatch::new(&crate::repo_root()));
	let target_fps = std::env::var("VIBEBOX_FPS")
		.ok()
		.and_then(|v| v.trim().parse::<f64>().ok())
		.filter(|v| v.is_finite())
		.map(|v| v.clamp(30.0, 240.0))
		.unwrap_or(120.0);
	let frame = Duration::from_secs_f64(1.0 / target_fps);
	let mut paused = false;
	let mut px = Vec::new();
	let mut last_status = Instant::now();
	let mut tracker = ProfileTracker::new();
	let (mut insns, mut frames, mut render_ms, mut run_ms, mut total_insns) = (0u64, 0u64, 0.0f64, 0.0f64, 0u64);
	let (mut last_w, mut last_h) = (0u32, 0u32);
	let mut resize_hold: Option<(u32, u32, u32, u32, Instant)> = None;
	let mut last_sent_buttons: u8 = 0;
	loop {
		let start = Instant::now();
		let mut pending_mouse: Option<(i32, i32, u8)> = None;
		let mut pending_resize: Option<(u32, u32)> = None;
		let flush_mouse = |e: &mut dyn Engine, pending: &mut Option<(i32, i32, u8)>, lw: u32, lh: u32, last_btn: &mut u8| {
			if let Some((x, y, b)) = pending.take() {
				let cx = if lw > 0 { x.clamp(0, lw as i32 - 1) } else { x.max(0) };
				let cy = if lh > 0 { y.clamp(0, lh as i32 - 1) } else { y.max(0) };
				let b = b & 7;
				e.mouse_abs(cx, cy, b);
				*last_btn = b;
			}
		};
		for msg in rx.try_iter() {
			match msg {
				Input::Mouse(x, y, b) => {
					let b = b & 7;
					if b != last_sent_buttons {
						if let Some((px, py, pb)) = pending_mouse {
							if px != x || py != y || pb != last_sent_buttons {
								flush_mouse(e.as_mut(), &mut pending_mouse, last_w, last_h, &mut last_sent_buttons);
							} else {
								pending_mouse = None;
							}
						}
						let cx = if last_w > 0 { x.clamp(0, last_w as i32 - 1) } else { x.max(0) };
						let cy = if last_h > 0 { y.clamp(0, last_h as i32 - 1) } else { y.max(0) };
						e.mouse_abs(cx, cy, b);
						last_sent_buttons = b;
					} else {
						// Coalesce consecutive pure-motion updates with identical buttons.
						pending_mouse = Some((x, y, b));
					}
				}
				Input::Resize(rw, rh) => {
					// Coalesce burst resize events so only the newest viewport size is applied per frame.
					pending_resize = Some((rw, rh));
				}
				other => {
					flush_mouse(e.as_mut(), &mut pending_mouse, last_w, last_h, &mut last_sent_buttons);
					match other {
						Input::Key(k) => e.key(k),
						Input::Mouse(..) | Input::Resize(..) => unreachable!(),
						Input::Wheel(notches) => e.mouse_wheel(notches),
						Input::Pause(p) => paused = p,
						Input::Screenshot(path) => {
							let (w, h) = e.render(&mut px);
							match crate::write_png(&path, w, h, &px) {
								Ok(()) => println!("[window] wrote {path}"),
								Err(err) => println!("[window] {err}"),
							}
						}
						Input::SaveState(path) => match e.save() {
							Some(b) => match std::fs::write(&path, &b) {
								Ok(()) => println!("[window] saved {path} ({:.1} MB)", b.len() as f64 / 1e6),
								Err(err) => println!("[window] {path}: {err}"),
							},
							None => println!("[window] the {} engine cannot save snapshots yet", e.name()),
						},
						Input::CtrlAltDel => {
							for k in [0x1D, 0x38, 0xE0, 0x53] {
								e.key(k);
							}
							let _ = e.run_until(Instant::now() + Duration::from_millis(40));
							for k in [0xE0, 0xD3, 0xB8, 0x9D] {
								e.key(k);
							}
						}
						Input::SwitchEngine(kind) if kind != o.engine => {
							let from = e.name();
							let t = Instant::now();
							// a saved state carries the guest across; an engine that cannot save hands
							// over the snapshot the window started from instead, and says so
							let (state, resumed) = match e.save() {
								Some(b) => (Some(b), true),
								None => (vds.as_ref().map(|b| b.to_vec()), false),
							};
							let Some(state) = state else {
								shared.lock().unwrap().error = Some("cannot switch engines without a snapshot".into());
								continue;
							};
							match crate::open_engine(kind, &o, &state) {
								Ok(next) => {
									e = next;
									e.set_host_cursor_active(true);
									resize_hold = None;
									shared.lock().unwrap().last_aligned_resize = (0, 0);
									o.engine = kind;
									hot = (o.hot && o.engine == EngineKind::Legacy).then(HotWatch::new);
									rust_hot = (o.hot && o.engine == EngineKind::Rust).then(|| crate::hot_rust::RustHotWatch::new(&crate::repo_root()));
									println!(
										"[window] switched {from} -> {} in {:.0} ms ({})",
										e.name(),
										t.elapsed().as_secs_f64() * 1e3,
										if resumed { "live state handed over" } else { "restarted from the start snapshot" }
									);
								}
								Err(err) => shared.lock().unwrap().error = Some(format!("switching to {kind:?}: {err}")),
							}
						}
						Input::SwitchEngine(_) => {}
						Input::Quit => return,
					}
				}
			}
		}
		flush_mouse(e.as_mut(), &mut pending_mouse, last_w, last_h, &mut last_sent_buttons);
		if let Some((rw, rh)) = pending_resize.take() {
			let (aw, ah) = e.request_display_resize(rw, rh);
			if aw == 0 || ah == 0 || (aw, ah) == (last_w, last_h) {
				resize_hold = None;
				shared.lock().unwrap().last_aligned_resize = (0, 0);
			} else if last_w > 0 && last_h > 0 {
				shared.lock().unwrap().last_aligned_resize = (aw, ah);
				let now = Instant::now();
				let deadline = match resize_hold {
					Some((ow, oh, tw, th, d)) if tw == aw && th == ah => {
						let _ = (ow, oh);
						d
					}
					Some((ow, oh, _, _, d)) if ow == last_w && oh == last_h && now < d => d,
					_ => now + Duration::from_millis(250),
				};
				resize_hold = Some((last_w, last_h, aw, ah, deadline));
			}
		}
		if !paused {
			// Leave about 500 us of the frame for render and copy. During an active resize, allow a
			// bounded burst slice (capped tightly by the 250 ms resize deadline) so the guest mode
			// switch and synchronous redraw finish within 1-2 frames.
			let slice_deadline = match resize_hold {
				Some((_, _, _, _, deadline)) => {
					let burst_end = start + Duration::from_millis(8);
					burst_end.min(deadline)
				}
				None => start + frame.saturating_sub(Duration::from_micros(500)),
			};
			match tools.run_until(e.as_mut(), slice_deadline) {
				Ok(st) => {
					insns += st.instructions;
					run_ms += st.elapsed.as_secs_f64() * 1e3;
				}
				Err(err) => {
					shared.lock().unwrap().error = Some(err);
					return;
				}
			}
		}
		let r = Instant::now();
		let (w, h) = e.render(&mut px);
		let rms = r.elapsed().as_secs_f64() * 1e3;
		let cur_name = e.cursor_name();
		let cur_suppressed = e.is_guest_cursor_suppressed();
		render_ms += rms;
		frames += 1;
		let mut hold_old_frame = false;
		if let Some((old_w, old_h, target_w, target_h, deadline)) = resize_hold {
			let resized = w > 0 && h > 0 && ((w, h) == (target_w, target_h) || (w, h) != (old_w, old_h));
			if resized || Instant::now() >= deadline {
				resize_hold = None;
			} else if w == old_w && h == old_h {
				hold_old_frame = true;
			}
		}
		if w > 0 && h > 0 {
			(last_w, last_h) = (w, h);
		}
		{
			let mut s = shared.lock().unwrap();
			let can_hold = hold_old_frame && s.first_frame_ms.is_some() && s.w > 0 && s.h > 0;
			if !can_hold {
				let frame_changed = s.first_frame_ms.is_none() || s.w != w || s.h != h || s.frame != px;
				if frame_changed {
					std::mem::swap(&mut s.frame, &mut px);
					s.w = w;
					s.h = h;
					s.serial += 1;
				}
				s.cursor_name = cur_name;
				s.guest_cursor_suppressed = cur_suppressed;
			}
			if s.first_frame_ms.is_none() && w > 0 {
				let ms = t0.elapsed().as_secs_f64() * 1e3;
				s.first_frame_ms = Some(ms);
				println!("[window] first frame {ms:.1} ms after start ({w}x{h})");
			}
		}
		if last_status.elapsed() >= Duration::from_millis(500) {
			let secs = last_status.elapsed().as_secs_f64();
			total_insns += insns;
			let mips = insns as f64 / secs / 1e6;
			let fps = frames as f64 / secs;
			let frame_ms = render_ms / frames.max(1) as f64;
			let guest_ms = run_ms / frames.max(1) as f64;
			let rss = devtools::rss_mb();
			(insns, frames, render_ms, run_ms) = (0, 0, 0.0, 0.0);
			last_status = Instant::now();
			let mode = OverlayMode::from_u8(overlay_mode.load(Ordering::Relaxed));
			let active_overlay = mode != OverlayMode::Hidden;
			let probe = if active_overlay { e.profile_probe() } else { EngineProfileProbe::default() };
			let extra = if active_overlay { e.extra_stats() } else { String::new() };
			let mut s = shared.lock().unwrap();
			s.status = format!(
				"{}  |  {}  |  {mips:.1} MIPS  |  {fps:.0} fps  |  {frame_ms:.1} ms  |  {rss:.0} MB  |  F12: {}",
				if paused { "Paused" } else { "Running" },
				e.name(),
				mode.label()
			);
			s.profile.vm_title = o.title.clone();
			s.profile.engine_name = e.name().to_string();
			s.profile.width = w;
			s.profile.height = h;
			s.profile.cpus = o.cpus;
			s.profile.total_instructions = total_insns;
			s.profile.extra_line = extra.lines().next().unwrap_or("").to_string();
			tracker.update(&mut s.profile, mips, fps, frame_ms, guest_ms, rss, paused, &probe, active_overlay);
			s.profile_serial += 1;
			if o.perf {
				println!("[perf] {}: {fps:.0} fps, {mips:.1} MIPS, render {frame_ms:.2} ms, RSS {rss:.0} MB", e.name());
			}
		}
		if let Some(h) = &mut hot {
			if h.changed() {
				e = h.reload(e, &o);
				e.set_host_cursor_active(true);
			}
		}
		if let Some(rh) = &mut rust_hot {
			if rh.changed() {
				if let Err(err) = crate::hot_rust::hot_reload_live(e.as_mut(), &o.raw_args, &crate::repo_root()) {
					eprintln!("[hot-rust] {err}\n[hot-rust] keeping the running VM alive");
				}
			}
		}
		let spent = start.elapsed();
		if spent < frame {
			let rem = frame - spent;
			let spin_tail = Duration::from_micros(1200);
			if rem > spin_tail {
				std::thread::sleep(rem - spin_tail);
			}
			while start.elapsed() < frame {
				std::hint::spin_loop();
			}
		}
	}
}

fn action(app: &gtk::Application, name: &str, f: impl Fn() + 'static) {
	let a = gio::SimpleAction::new(name, None);
	a.connect_activate(move |_, _| f());
	app.add_action(&a);
}

pub fn run(o: &RunOpts, vds: Option<crate::snapcache::SnapBytes>, t0: Instant) -> Result<(), String> {
	let desktop_theme = crate::theme::detect_desktop_theme();
	let shared = Arc::new(Mutex::new(Shared::default()));
	let initial_mode = initial_overlay_mode(o.profile_view);
	let overlay_mode = Arc::new(AtomicU8::new(initial_mode as u8));
	let (tx, rx) = mpsc::channel::<Input>();
	let guest = {
		let (o, shared, mode) = (o.clone(), shared.clone(), overlay_mode.clone());
		std::thread::Builder::new().name("vibebox-guest".into()).stack_size(64 << 20).spawn(move || guest_thread(o, vds, shared, mode, rx, t0)).map_err(|e| e.to_string())?
	};
	let title = format!("{} - vibeBox", o.title);
	let shot = o.window_screenshot.clone();
	let html_ui = o.html_ui;
	let vm_title = o.title.clone();
	let cursor_era = crate::win_cursors::cursor_era_for_preset(&o.title)
		.or_else(|| crate::win_cursors::cursor_era_for_preset(&o.snapshot));
	let strip_xt_nav_ext = {
		let t = o.title.to_ascii_lowercase();
		let s = o.snapshot.to_ascii_lowercase();
		t.contains("win101") || t.contains("windows 1.0") || s.contains("win101")
	};
	let close_after = o.window_seconds;
	let start_engine = o.engine;
	let app = gtk::Application::builder().application_id("al.fracit.vibebox").flags(gio::ApplicationFlags::NON_UNIQUE).build();
	let txa = tx.clone();
	app.connect_activate(move |app| {
		let tx = txa.clone();
		let (init_mon_w, init_mon_h) = monitor_size_for_window(None);
		let init_chrome_h = if html_ui { 38 } else { 96 };
		let (init_w, init_h) = compute_clamped_window_size(800, 600, 0, init_chrome_h, init_mon_w, init_mon_h);
		let win = gtk::ApplicationWindow::builder().application(app).decorated(true).title(&title).default_width(init_w).default_height(init_h).build();
		win.add_css_class("vb-window");
		let (header, _) = crate::theme::build_headerbar(&title);
		win.set_titlebar(Some(&header));
		crate::theme::apply_gtk_theme(&gtk::prelude::WidgetExt::display(&win), &desktop_theme);

		let menu = gio::Menu::new();
		let machine = gio::Menu::new();
		machine.append(Some("Pause"), Some("app.pause"));
		machine.append(Some("Resume"), Some("app.resume"));
		machine.append(Some("Save State"), Some("app.save-state"));
		machine.append(Some("Take Screenshot"), Some("app.screenshot"));
		machine.append(Some("Quit"), Some("app.quit"));
		menu.append_submenu(Some("Machine"), &machine);
		let view = gio::Menu::new();
		view.append(Some("Adjust Window Size"), Some("app.adjust-window-size"));
		view.append(Some("Cycle Profile Overlay (F12)"), Some("app.perf"));
		view.append(Some("Compact VirtualBox HUD"), Some("app.perf-compact"));
		view.append(Some("Full Profile Viewer"), Some("app.perf-full"));
		menu.append_submenu(Some("View"), &view);
		let engines = gio::Menu::new();
		engines.append(Some("vibeDOS RS (Rust)"), Some("app.engine-rust"));
		engines.append(Some("vibeDOS (TypeScript in V8)"), Some("app.engine-legacy"));
		let kvm_probe = crate::kvm_backend::probe_kvm();
		let kvm_label = if kvm_probe.available {
			"vibeBox KVM (x86_64 Hardware)"
		} else {
			"vibeBox KVM (unavailable)"
		};
		engines.append(Some(kvm_label), Some("app.engine-kvm"));
		menu.append_submenu(Some("Engine"), &engines);
		let input = gio::Menu::new();
		input.append(Some("Send Ctrl+Alt+Del"), Some("app.cad"));
		menu.append_submenu(Some("Input"), &input);
		let bar = gtk::PopoverMenuBar::from_model(Some(&menu));

		let nearest_paintable = NearestPaintable::new();
		let picture = gtk::Picture::new();
		picture.set_paintable(Some(&nearest_paintable));
		picture.set_content_fit(gtk::ContentFit::Contain);
		picture.set_hexpand(true);
		picture.set_vexpand(true);
		picture.set_can_shrink(true);
		picture.set_focusable(true);
		let perf_area = gtk::DrawingArea::new();
		perf_area.set_hexpand(true);
		perf_area.set_vexpand(true);
		perf_area.set_can_target(false);
		perf_area.set_visible(initial_mode != OverlayMode::Hidden);
		{
			let (sh, om) = (shared.clone(), overlay_mode.clone());
			perf_area.set_draw_func(move |_, cr, w, h| {
				let mode = OverlayMode::from_u8(om.load(Ordering::Relaxed));
				if mode == OverlayMode::Hidden {
					return;
				}
				let s = sh.lock().unwrap();
				profile::draw_overlay(cr, w as f64, h as f64, mode, &s.profile);
			});
		}
		let overlay = gtk::Overlay::new();
		overlay.set_child(Some(&picture));
		overlay.add_overlay(&perf_area);
		let status = gtk::Label::new(Some("Starting"));
		status.set_halign(gtk::Align::Start);
		status.set_margin_start(6);
		status.set_margin_top(3);
		status.set_margin_bottom(3);
		let vbox = gtk::Box::new(gtk::Orientation::Vertical, 0);
		vbox.append(&bar);
		bar.set_visible(!html_ui);
		vbox.append(&overlay);
		vbox.append(&status);
		status.set_visible(!html_ui);
		win.set_child(Some(&vbox));

		let css = gtk::CssProvider::new();
		css.load_from_string("picture { background: black; }");
		gtk::style_context_add_provider_for_display(&gtk::prelude::WidgetExt::display(&win), &css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);

		let set_overlay_mode = {
			let (om, pa) = (overlay_mode.clone(), perf_area.clone());
			move |mode: OverlayMode| {
				om.store(mode as u8, Ordering::Relaxed);
				pa.set_visible(mode != OverlayMode::Hidden);
				if mode != OverlayMode::Hidden {
					pa.queue_draw();
				}
			}
		};

		let key_state = Arc::new(Mutex::new(WindowKeyboardState::with_strip_xt_nav_ext(strip_xt_nav_ext)));
		let suppress_resize_until = std::rc::Rc::new(std::cell::Cell::new(None::<Instant>));
		let pending_user_resize = std::rc::Rc::new(std::cell::Cell::new(None::<(u32, u32, Instant)>));
		{
			let t = tx.clone();
			action(app, "pause", move || drop(t.send(Input::Pause(true))));
			let t = tx.clone();
			action(app, "resume", move || drop(t.send(Input::Pause(false))));
			let t = tx.clone();
			action(app, "screenshot", move || drop(t.send(Input::Screenshot(format!("vibebox-{}.png", std::process::id())))));
			let t = tx.clone();
			action(app, "save-state", move || drop(t.send(Input::SaveState(format!("vibebox-{}.vds", std::process::id())))));
			let (t, ks, pic_cad) = (tx.clone(), key_state.clone(), picture.clone());
			action(app, "cad", move || {
				let released = ks.lock().unwrap().release_all();
				send_scancodes(&t, &released);
				let _ = t.send(Input::CtrlAltDel);
				pic_cad.grab_focus();
			});
			let t = tx.clone();
			action(app, "engine-rust", move || drop(t.send(Input::SwitchEngine(EngineKind::Rust))));
			let t = tx.clone();
			action(app, "engine-legacy", move || drop(t.send(Input::SwitchEngine(EngineKind::Legacy))));
			{
				let t = tx.clone();
				let a = gio::SimpleAction::new("engine-kvm", None);
				a.set_enabled(kvm_probe.available);
				a.connect_activate(move |_, _| {
					let _ = t.send(Input::SwitchEngine(EngineKind::Kvm));
				});
				app.add_action(&a);
			}
			let (om, sm) = (overlay_mode.clone(), set_overlay_mode.clone());
			action(app, "perf", move || {
				let next = OverlayMode::from_u8(om.load(Ordering::Relaxed)).next();
				sm(next);
			});
			let sm = set_overlay_mode.clone();
			action(app, "perf-compact", move || sm(OverlayMode::Compact));
			let sm = set_overlay_mode.clone();
			action(app, "perf-full", move || sm(OverlayMode::Full));
			let (w_adj, sh_adj, bar_adj, st_adj, hdr_adj, pic_adj) = (win.clone(), shared.clone(), bar.clone(), status.clone(), header.clone(), picture.clone());
			let (sup_adj, pend_adj) = (suppress_resize_until.clone(), pending_user_resize.clone());
			action(app, "adjust-window-size", move || {
				if w_adj.is_fullscreen() {
					return;
				}
				if w_adj.is_maximized() {
					w_adj.unmaximize();
				}
				let (gw, gh) = {
					let s = sh_adj.lock().unwrap();
					(s.w, s.h)
				};
				if gw > 0 && gh > 0 {
					let chrome_h = measure_window_chrome_height(&w_adj, &pic_adj, &hdr_adj, &bar_adj, &st_adj, html_ui);
					let (mon_w, mon_h) = monitor_size_for_window(Some(&w_adj));
					let (tw, th) = compute_clamped_window_size(gw, gh, 0, chrome_h, mon_w, mon_h);
					pend_adj.set(None);
					sup_adj.set(Some(Instant::now() + Duration::from_millis(350)));
					w_adj.set_default_size(tw, th);
				}
			});
			let w = win.clone();
			action(app, "quit", move || w.close());
		}

		// Keyboard: VirtualBox-style Ctrl+Q and Right-Ctrl Host+ chords are handled here;
		// plain F12 cycles the performance overlay; everything else goes to the guest.
		let host_key_down = std::rc::Rc::new(std::cell::Cell::new(false));
		let paused_ui = std::rc::Rc::new(std::cell::Cell::new(false));
		let keys = gtk::EventControllerKey::new();
		keys.set_propagation_phase(gtk::PropagationPhase::Capture);
		{
			let (t, om, sm, ks) = (tx.clone(), overlay_mode.clone(), set_overlay_mode.clone(), key_state.clone());
			let (hkd, pu, w_kb, app_kb, bar_kb) = (
				host_key_down.clone(),
				paused_ui.clone(),
				win.clone(),
				app.clone(),
				bar.clone(),
			);
			keys.connect_key_pressed(move |_, key, code, state| {
				if key == gdk::Key::Control_R {
					hkd.set(true);
					return glib::Propagation::Stop;
				}
				let ctrl = state.contains(gdk::ModifierType::CONTROL_MASK);
				let alt = state.contains(gdk::ModifierType::ALT_MASK);
				let shift = state.contains(gdk::ModifierType::SHIFT_MASK);
				let any_mod = ctrl || alt || shift;
				if key == gdk::Key::F12 && !any_mod {
					let next = OverlayMode::from_u8(om.load(Ordering::Relaxed)).next();
					sm(next);
					return glib::Propagation::Stop;
				}
				// Only Host+Q (Right Ctrl + Q) closes the VM window; plain Ctrl+Q passes straight to the guest.
				if (key == gdk::Key::q || key == gdk::Key::Q) && hkd.get() {
					let released = ks.lock().unwrap().release_all();
					send_scancodes(&t, &released);
					w_kb.close();
					return glib::Propagation::Stop;
				}
				// VirtualBox Right-Ctrl Host+<key> shortcuts.
				if hkd.get() {
					let handled = match key {
						gdk::Key::f | gdk::Key::F => {
							if w_kb.is_fullscreen() {
								w_kb.unfullscreen();
							} else {
								w_kb.fullscreen();
							}
							true
						}
						gdk::Key::a | gdk::Key::A if shift => {
							gio::prelude::ActionGroupExt::activate_action(&app_kb, "adjust-window-size", None);
							true
						}
						gdk::Key::a | gdk::Key::A => {
							// Forward plain Right-Ctrl+A as Left-Ctrl+A chord to the guest.
							send_scancodes(&t, &[0x1d, 0x1e, 0x9e, 0x9d]);
							true
						}
						gdk::Key::p | gdk::Key::P => {
							let next = !pu.get();
							pu.set(next);
							let _ = t.send(Input::Pause(next));
							true
						}
						gdk::Key::e | gdk::Key::E => {
							gio::prelude::ActionGroupExt::activate_action(&app_kb, "screenshot", None);
							true
						}
						gdk::Key::s | gdk::Key::S => {
							gio::prelude::ActionGroupExt::activate_action(&app_kb, "save-state", None);
							true
						}
						gdk::Key::Delete | gdk::Key::KP_Delete => {
							gio::prelude::ActionGroupExt::activate_action(&app_kb, "cad", None);
							true
						}
						gdk::Key::Home => {
							bar_kb.set_visible(!bar_kb.is_visible());
							true
						}
						_ => false,
					};
					if handled {
						return glib::Propagation::Stop;
					}
				}
				let bytes = ks.lock().unwrap().press(code, state);
				send_scancodes(&t, &bytes);
				glib::Propagation::Stop
			});
			let (t, ks, hkd) = (tx.clone(), key_state.clone(), host_key_down.clone());
			keys.connect_key_released(move |_, key, code, state| {
				if key == gdk::Key::Control_R {
					hkd.set(false);
					return;
				}
				if key == gdk::Key::F12 && !state.intersects(
					gdk::ModifierType::CONTROL_MASK | gdk::ModifierType::ALT_MASK | gdk::ModifierType::SHIFT_MASK,
				) {
					return;
				}
				let bytes = ks.lock().unwrap().release(code, state);
				send_scancodes(&t, &bytes);
			});
		}
		win.add_controller(keys);
		{
			let (t_blur, ks_blur, hkd_blur) = (tx.clone(), key_state.clone(), host_key_down.clone());
			win.connect_is_active_notify(move |w| {
				if !w.is_active() {
					hkd_blur.set(false);
					let released = ks_blur.lock().unwrap().release_all();
					send_scancodes(&t_blur, &released);
				}
			});
		}

		// mouse: widget coordinates mapped through exact ContentFit::Contain letterboxing to guest pixels
		let mouse_state = Arc::new(Mutex::new((0i32, 0i32, 0u8)));
		// with --html-ui the picture shows the whole vibe-html page: (page w, page h, canvas box)
		let page_geom: Arc<Mutex<Option<(f64, f64, f64, f64, f64, f64)>>> = Arc::new(Mutex::new(None));
		let to_guest = {
			let (pic, sh, pg) = (picture.clone(), shared.clone(), page_geom.clone());
			move |x: f64, y: f64| -> (i32, i32, bool) {
				let (gw, gh) = {
					let s = sh.lock().unwrap();
					(s.w, s.h)
				};
				let geom = *pg.lock().unwrap();
				map_widget_to_guest(x, y, pic.width() as f64, pic.height() as f64, gw, gh, geom)
			}
		};
		// Keep the host GTK4 cursor hidden while the guest software cursor is unsuppressed so
		// boot/resume never renders two overlapping pointers; once suppression confirms, show the
		// authentic per-version Windows cursor with 0ms latency.
		let last_host_cursor: Arc<Mutex<Option<(&'static str, u32)>>> = Arc::new(Mutex::new(None));
		if cursor_era.is_some() {
			picture.set_cursor_from_name(Some("none"));
			*last_host_cursor.lock().unwrap() = Some(("none", 1));
		}
		let pointer_inside = std::rc::Rc::new(std::cell::Cell::new(false));
		let sync_host_cursor = {
			let (pic, sh, lhc) = (picture.clone(), shared.clone(), last_host_cursor.clone());
			move |inside: bool| {
				if !inside {
					let mut cur = lhc.lock().unwrap();
					if cur.is_some() {
						*cur = None;
						pic.set_cursor(None);
					}
					return;
				}
				let (raw_opt, suppressed) = {
					let s = sh.lock().unwrap();
					(s.cursor_name, s.guest_cursor_suppressed)
				};
				if let Some(era) = cursor_era {
					if !suppressed {
						let desired = Some(("none", 1u32));
						let mut cur = lhc.lock().unwrap();
						if *cur != desired {
							*cur = desired;
							pic.set_cursor_from_name(Some("none"));
						}
						return;
					}
					let raw = raw_opt.unwrap_or("arrow");
					let win_name = crate::win_cursors::css_to_win_cursor_name(raw);
					let scale = crate::win_cursors::cursor_scale_for_widget(&pic);
					let desired = Some((win_name, scale));
					let mut cur = lhc.lock().unwrap();
					if *cur != desired {
						*cur = desired;
						pic.set_cursor(crate::win_cursors::cursor_for(era, win_name, scale).as_ref());
					}
					return;
				}
				if !suppressed {
					let desired = Some(("none", 1u32));
					let mut cur = lhc.lock().unwrap();
					if *cur != desired {
						*cur = desired;
						pic.set_cursor_from_name(Some("none"));
					}
					return;
				}
				let desired = raw_opt
					.filter(|&c| !c.is_empty() && c != "none" && c != "auto")
					.map(|c| (c, 1u32));
				let mut cur = lhc.lock().unwrap();
				if *cur != desired {
					*cur = desired;
					match desired {
						Some((name, _)) => pic.set_cursor_from_name(Some(name)),
						None => pic.set_cursor(None),
					}
				}
			}
		};
		let motion = gtk::EventControllerMotion::new();
		{
			let (t, ms, tg, sync_cur, pi) = (tx.clone(), mouse_state.clone(), to_guest.clone(), sync_host_cursor.clone(), pointer_inside.clone());
			motion.connect_enter(move |_, x, y| {
				let (gx, gy, inside) = tg(x, y);
				pi.set(inside);
				sync_cur(inside);
				let mut m = ms.lock().unwrap();
				*m = (gx, gy, m.2);
				let _ = t.send(Input::Mouse(gx, gy, m.2));
			});
			let (t, ms, tg, sync_cur, pi) = (tx.clone(), mouse_state.clone(), to_guest.clone(), sync_host_cursor.clone(), pointer_inside.clone());
			motion.connect_motion(move |_, x, y| {
				let (gx, gy, inside) = tg(x, y);
				pi.set(inside);
				sync_cur(inside);
				let mut m = ms.lock().unwrap();
				*m = (gx, gy, m.2);
				let _ = t.send(Input::Mouse(gx, gy, m.2));
			});
			let (sync_cur, pi) = (sync_host_cursor.clone(), pointer_inside.clone());
			motion.connect_leave(move |_| {
				pi.set(false);
				sync_cur(false);
				// Preserve active button state when the pointer leaves the widget so drags at the
				// edge continue until GestureClick emits released or cancel.
			});
		}
		picture.add_controller(motion);
		let click = gtk::GestureClick::new();
		click.set_button(0);
		{
			let pressed_btns = std::rc::Rc::new(std::cell::RefCell::new(Vec::<u32>::new()));
			let (t, ms, tg, pic, sync_cur, pbs, pi) = (tx.clone(), mouse_state.clone(), to_guest.clone(), picture.clone(), sync_host_cursor.clone(), pressed_btns.clone(), pointer_inside.clone());
			click.connect_pressed(move |g, _, x, y| {
				pic.grab_focus();
				let raw = g.current_button();
				let bit = match raw { 1 => 1, 3 => 2, 2 => 4, _ => 0 };
				if bit == 0 { return; }
				let mut btns = pbs.borrow_mut();
				if !btns.contains(&raw) {
					btns.push(raw);
				}
				let (gx, gy, inside) = tg(x, y);
				pi.set(inside);
				sync_cur(inside);
				let mut m = ms.lock().unwrap();
				*m = (gx, gy, m.2 | bit);
				let _ = t.send(Input::Mouse(gx, gy, m.2));
			});
			let (t, ms, tg, sync_cur, pbs, pi) = (tx.clone(), mouse_state.clone(), to_guest.clone(), sync_host_cursor.clone(), pressed_btns.clone(), pointer_inside.clone());
			click.connect_released(move |g, _, x, y| {
				let mut raw = g.current_button();
				if raw == 0 {
					raw = g
						.current_event()
						.and_then(|ev| ev.downcast::<gdk::ButtonEvent>().ok())
						.map(|be| be.button())
						.unwrap_or(0);
				}
				let mut clear_mask = 0u8;
				{
					let mut btns = pbs.borrow_mut();
					if raw != 0 {
						btns.retain(|&b| b != raw);
						clear_mask = match raw { 1 => 1, 3 => 2, 2 => 4, _ => 0 };
					} else {
						// When GTK ends a gesture without reporting a button id, release all
						// tracked chorded buttons so none stay stuck down.
						for b in btns.drain(..) {
							clear_mask |= match b { 1 => 1, 3 => 2, 2 => 4, _ => 0 };
						}
					}
				}
				let (gx, gy, inside) = tg(x, y);
				pi.set(inside);
				sync_cur(inside);
				let mut m = ms.lock().unwrap();
				let next_buttons = if raw == 0 { 0 } else { m.2 & !clear_mask };
				if clear_mask == 0 && next_buttons == m.2 { return; }
				*m = (gx, gy, next_buttons);
				let _ = t.send(Input::Mouse(gx, gy, m.2));
			});
			let (t, ms, pbs, sync_cur, pi) = (tx.clone(), mouse_state.clone(), pressed_btns.clone(), sync_host_cursor.clone(), pointer_inside.clone());
			click.connect_cancel(move |_, _| {
				pbs.borrow_mut().clear();
				let mut m = ms.lock().unwrap();
				if m.2 != 0 {
					*m = (m.0, m.1, 0);
					let _ = t.send(Input::Mouse(m.0, m.1, 0));
				}
				sync_cur(pi.get());
			});
		}
		picture.add_controller(click);
		let scroll = gtk::EventControllerScroll::new(gtk::EventControllerScrollFlags::VERTICAL);
		{
			let (t, ms) = (tx.clone(), mouse_state.clone());
			scroll.connect_scroll(move |c, _dx, dy| {
				let raw = if c.unit() == gdk::ScrollUnit::Wheel { -dy } else { -dy / 40.0 };
				let notches = if raw > 0.0 { raw.round().max(1.0) as i32 } else if raw < 0.0 { raw.round().min(-1.0) as i32 } else { 0 };
				if notches != 0 {
					let m = *ms.lock().unwrap();
					let _ = t.send(Input::Mouse(m.0, m.1, m.2));
					let _ = t.send(Input::Wheel(notches));
				}
				glib::Propagation::Stop
			});
		}
		picture.add_controller(scroll);
		// Release held keys, modifiers, and mouse buttons when the window loses focus (e.g. Alt+Tab)
		// so nothing stays stuck in the guest.
		{
			let (t, ks, ms, sync_cur, pi) = (tx.clone(), key_state.clone(), mouse_state.clone(), sync_host_cursor.clone(), pointer_inside.clone());
			win.connect_is_active_notify(move |w| {
				if !w.is_active() {
					let bytes = ks.lock().unwrap().release_all();
					send_scancodes(&t, &bytes);
					let mut m = ms.lock().unwrap();
					if m.2 != 0 {
						m.2 = 0;
						let _ = t.send(Input::Mouse(m.0, m.1, 0));
					}
					pi.set(false);
					sync_cur(false);
				}
			});
		}

		// present the newest guest frame on every display frame
		let last_gen = std::cell::Cell::new(0u64);
		let last_profile_gen = std::cell::Cell::new(0u64);
		let last_guest_size = std::cell::Cell::new((0u32, 0u32));
		let last_pic_size = std::cell::Cell::new((0i32, 0i32));
		let last_sent_resize = std::cell::Cell::new((0u32, 0u32));
		let last_resize_sent_at = std::cell::Cell::new(None::<Instant>);
		let shot_done = std::cell::Cell::new(false);
		let opened = Instant::now();
		{
			let (sh, st, pf, w2, shot, app2) = (shared.clone(), status.clone(), perf_area.clone(), win.clone(), shot.clone(), app.clone());
			let (bar2, hdr2) = (bar.clone(), header.clone());
			let (t_resize, sup_resize, pend_resize) = (tx.clone(), suppress_resize_until.clone(), pending_user_resize.clone());
			let chrome: std::cell::RefCell<Option<crate::ui::HtmlChrome>> = std::cell::RefCell::new(None);
			let chrome_failed = std::cell::Cell::new(false);
			let np = nearest_paintable.clone();
			let (pg, vm_title, sync_cur_tick, pi_tick) = (page_geom.clone(), vm_title.clone(), sync_host_cursor.clone(), pointer_inside.clone());
			picture.add_tick_callback(move |pic, _| {
				let mut s = sh.lock().unwrap();
				if let Some(err) = s.error.take() {
					st.set_text(&format!("Error: {err}"));
					eprintln!("vibebox: {err}");
				}
				let mut resized_guest: Option<(u32, u32)> = None;
				let last_aligned_resize = s.last_aligned_resize;
				if s.serial != last_gen.get() && s.w > 0 {
					last_gen.set(s.serial);
					if (s.w, s.h) != last_guest_size.get() {
						last_guest_size.set((s.w, s.h));
						resized_guest = Some((s.w, s.h));
					}
					if Some(s.frame.len()) != (s.w as usize).checked_mul(s.h as usize) {
						return glib::ControlFlow::Continue;
					}
					let bytes: &[u8] = unsafe { std::slice::from_raw_parts(s.frame.as_ptr() as *const u8, s.frame.len() * 4) };
					let mut chrome = chrome.borrow_mut();
					if html_ui && chrome.is_none() && !chrome_failed.get() {
						match crate::ui::HtmlChrome::open(&vm_title, s.w, s.h) {
							Ok(c) => {
								if let Some(r) = c.canvas_rect() {
									*pg.lock().unwrap() = Some((c.w as f64, c.h as f64, r.x as f64, r.y as f64, r.w as f64, r.h as f64));
								}
								*chrome = Some(c);
							}
							Err(err) => {
								chrome_failed.set(true);
								eprintln!("vibebox: --html-ui: {err}; showing the plain frame");
							}
						}
					} else if let Some(c) = chrome.as_mut() {
						if resized_guest.is_some() && (c.w != s.w || c.h != s.h.saturating_add(crate::ui::CHROME_EXTRA_H)) {
							if let Err(err) = c.resize(s.w, s.h) {
								eprintln!("vibebox: --html-ui resize: {err}");
							} else if let Some(r) = c.canvas_rect() {
								*pg.lock().unwrap() = Some((c.w as f64, c.h as f64, r.x as f64, r.y as f64, r.w as f64, r.h as f64));
							}
						}
					}
					let tex = match chrome.as_mut() {
						Some(c) => {
							let (cw, ch) = (c.w, c.h);
							let msg = s.status.split("  |  ").next().unwrap_or("Running");
							let (page, _) = c.frame(bytes, s.w, s.h, msg);
							gdk::MemoryTexture::new(cw as i32, ch as i32, gdk::MemoryFormat::R8g8b8a8, &glib::Bytes::from(&page[..]), (cw * 4) as usize)
						}
						None => gdk::MemoryTexture::new(s.w as i32, s.h as i32, gdk::MemoryFormat::R8g8b8x8, &glib::Bytes::from(bytes), (s.w * 4) as usize),
					};
					np.set_texture(tex);
				}
				if !s.status.is_empty() {
					st.set_text(&s.status);
				}
				if pf.is_visible() && s.profile_serial != last_profile_gen.get() {
					last_profile_gen.set(s.profile_serial);
					pf.queue_draw();
				}
				let have_frame = s.w > 0;
				drop(s);
				sync_cur_tick(pi_tick.get());
				if let Some((gw, gh)) = resized_guest {
					let (lrw, lrh) = last_sent_resize.get();
					let (arw, arh) = last_aligned_resize;
					let matches_sent = lrw > 0 && lrh > 0 && gw.abs_diff(lrw) <= 8 && gh.abs_diff(lrh) <= 2;
					let matches_aligned = arw > 0 && arh > 0 && gw.abs_diff(arw) <= 8 && gh.abs_diff(arh) <= 2;
					let echo_of_user_resize = matches_sent || matches_aligned;
					if echo_of_user_resize {
						last_sent_resize.set((0, 0));
						sh.lock().unwrap().last_aligned_resize = (0, 0);
					} else if !w2.is_maximized() && !w2.is_fullscreen() {
						let chrome_h = measure_window_chrome_height(&w2, pic, &hdr2, &bar2, &st, html_ui);
						let (mon_w, mon_h) = monitor_size_for_window(Some(&w2));
						let (tw, th) = compute_clamped_window_size(gw, gh, 0, chrome_h, mon_w, mon_h);
						// Suppress the GTK size-change echo past the 250 ms guest resize hold.
						pend_resize.set(None);
						sup_resize.set(Some(Instant::now() + Duration::from_millis(350)));
						w2.set_default_size(tw, th);
					}
				}
				if !html_ui && have_frame {
					let now = Instant::now();
					if let Some(until) = sup_resize.get() {
						if now >= until {
							sup_resize.set(None);
						}
					}
					let (gw, gh) = last_guest_size.get();
					let (pw, ph) = (pic.width(), pic.height());
					if pw > 0 && ph > 0 {
						let prev = last_pic_size.get();
						if prev == (0, 0) {
							last_pic_size.set((pw, ph));
						} else if (pw, ph) != prev {
							last_pic_size.set((pw, ph));
							let suppressed = sup_resize.get().is_some_and(|until| now < until);
							let matches_guest = (pw as u32).abs_diff(gw) <= 8 && (ph as u32).abs_diff(gh) <= 2;
							if !suppressed && !matches_guest && pw >= 320 && ph >= 240 {
								pend_resize.set(Some((pw as u32, ph as u32, now)));
							} else if matches_guest {
								pend_resize.set(None);
							}
						}
					}
					if let Some((rw, rh, at)) = pend_resize.get() {
						let debounced = now.saturating_duration_since(at) >= Duration::from_millis(150);
						let cooled = last_resize_sent_at
							.get()
							.map_or(true, |t| now.saturating_duration_since(t) >= Duration::from_millis(250));
						if debounced && cooled {
							pend_resize.set(None);
							let differs_from_guest = rw.abs_diff(gw) > 8 || rh.abs_diff(gh) > 2;
							if rw >= 320 && rh >= 240 && differs_from_guest && (rw, rh) != last_sent_resize.get() {
								last_sent_resize.set((rw, rh));
								last_resize_sent_at.set(Some(now));
								let _ = t_resize.send(Input::Resize(rw, rh));
							}
						}
					}
				}
				if let (Some(path), Some(secs)) = (&shot, close_after) {
					if !shot_done.get() && have_frame && opened.elapsed().as_secs_f64() >= secs {
						shot_done.set(true);
						match snapshot_widget(&w2, path) {
							Ok(()) => println!("[window] window screenshot {path}"),
							Err(err) => eprintln!("vibebox: window screenshot: {err}"),
						}
						app2.quit();
					}
				} else if let Some(secs) = close_after {
					if opened.elapsed().as_secs_f64() >= secs {
						app2.quit();
					}
				}
				glib::ControlFlow::Continue
			});
		}
		// VIBEBOX_SWITCH_AFTER=SECONDS flips to the other engine once, for headless checks of the
		// Engine menu path (menus cannot be clicked under Xvfb without a window manager)
		if let Some(secs) = std::env::var("VIBEBOX_SWITCH_AFTER").ok().and_then(|v| v.parse::<f64>().ok()) {
			let (t, other) = (tx.clone(), if start_engine == EngineKind::Rust { EngineKind::Legacy } else { EngineKind::Rust });
			glib::timeout_add_local_once(Duration::from_secs_f64(secs), move || drop(t.send(Input::SwitchEngine(other))));
		}
		crate::theme::center_window_on_monitor(&win, init_w, init_h);
		win.present();
		picture.grab_focus();
	});
	app.run_with_args::<&str>(&[]);
	let _ = tx.send(Input::Quit);
	let _ = guest.join();
	Ok(())
}

// --profile-view or VIBEBOX_PROFILE_VIEW=1 opens the Full Profile Viewer;
// VIBEBOX_PERF_OVERLAY=1 opens the Compact VirtualBox HUD (or "full" for Full).
fn initial_overlay_mode(profile_view: bool) -> OverlayMode {
	if profile_view || std::env::var_os("VIBEBOX_PROFILE_VIEW").is_some() {
		return OverlayMode::Full;
	}
	match std::env::var("VIBEBOX_PERF_OVERLAY").ok().as_deref() {
		Some("full" | "FULL" | "2") => OverlayMode::Full,
		Some(_) => OverlayMode::Compact,
		None => OverlayMode::Hidden,
	}
}

/// Captures the window as the display server shows it (X11: xdotool finds the window by its
/// title, ImageMagick's import grabs it), so the screenshot includes GTK's own decorations,
/// menus and status bar exactly as drawn.
fn snapshot_widget(win: &gtk::ApplicationWindow, path: &str) -> Result<(), String> {
	let title = win.title().map(|t| t.to_string()).unwrap_or_default();
	let out = std::process::Command::new("xdotool").args(["search", "--name", &title]).output().map_err(|e| format!("xdotool: {e}"))?;
	let id = String::from_utf8_lossy(&out.stdout).lines().last().map(str::to_string).ok_or("window not found (X11 only)")?;
	let ok = std::process::Command::new("import").args(["-window", &id, path]).status().map(|s| s.success()).unwrap_or(false);
	if ok { Ok(()) } else { Err("import failed".into()) }
}

/// `vibebox` with no arguments: the machine list. Each machine opens in its own display window
/// (a child `vibebox run --window` process, so several can run at once and a crashing guest
/// cannot take the list down), on the engine picked here; the display window's Engine menu
/// switches engines live after that.
#[allow(dead_code)]
pub fn launcher() -> Result<(), String> {
	let desktop_theme = crate::theme::detect_desktop_theme();
	let exe = std::env::current_exe().map_err(|e| format!("cannot find the vibebox binary: {e}"))?;
	let app = gtk::Application::builder().application_id("al.fracit.vibebox.manager").flags(gio::ApplicationFlags::NON_UNIQUE).build();
	app.connect_activate(move |app| {
		if let Some(w) = app.active_window() {
			w.present();
			return;
		}
		let win = gtk::ApplicationWindow::builder().application(app).decorated(true).title("vibeBox").default_width(460).default_height(560).icon_name("vibebox").build();
		win.add_css_class("vb-window");
		let (header, _) = crate::theme::build_headerbar("vibeBox");
		win.set_titlebar(Some(&header));
		crate::theme::apply_gtk_theme(&gtk::prelude::WidgetExt::display(&win), &desktop_theme);

		let list = gtk::ListBox::new();
		list.set_selection_mode(gtk::SelectionMode::Single);
		list.set_activate_on_single_click(false);
		for p in crate::PRESETS {
			let have = !p.state.is_empty() && crate::snapcache::find_local_snapshot(p.state).is_some();
			let row = gtk::Box::new(gtk::Orientation::Vertical, 2);
			row.set_margin_start(10);
			row.set_margin_end(10);
			row.set_margin_top(6);
			row.set_margin_bottom(6);
			let name = gtk::Label::new(Some(p.label));
			name.set_halign(gtk::Align::Start);
			name.add_css_class("heading");
			let detail = gtk::Label::new(Some(&if have { format!("{} · saved state ready", p.name) } else { format!("{} · no saved state on this machine", p.name) }));
			detail.set_halign(gtk::Align::Start);
			detail.add_css_class("dim-label");
			row.append(&name);
			row.append(&detail);
			list.append(&row);
		}
		if let Some(first) = list.row_at_index(0) {
			list.select_row(Some(&first));
		}
		let scroll = gtk::ScrolledWindow::new();
		scroll.set_child(Some(&list));
		scroll.set_vexpand(true);

		let kvm_available = crate::kvm_backend::probe_kvm().available;
		let engine_labels = [
			"vibeDOS RS (Rust)",
			"vibeDOS (TypeScript in V8)",
			if kvm_available { "vibeBox KVM (x86_64 Hardware)" } else { "vibeBox KVM (unavailable)" },
		];
		let engine = gtk::DropDown::from_strings(&engine_labels);
		let start = gtk::Button::with_label("Start");
		start.add_css_class("suggested-action");
		let bar = gtk::Box::new(gtk::Orientation::Horizontal, 8);
		bar.set_margin_start(10);
		bar.set_margin_end(10);
		bar.set_margin_top(8);
		bar.set_margin_bottom(10);
		let label = gtk::Label::new(Some("Engine"));
		bar.append(&label);
		bar.append(&engine);
		let spacer = gtk::Box::new(gtk::Orientation::Horizontal, 0);
		spacer.set_hexpand(true);
		bar.append(&spacer);
		bar.append(&start);

		let vbox = gtk::Box::new(gtk::Orientation::Vertical, 0);
		vbox.append(&scroll);
		vbox.append(&bar);
		win.set_child(Some(&vbox));

		let launch = {
			let (exe, list, engine) = (exe.clone(), list.clone(), engine.clone());
			move || {
				let Some(row) = list.selected_row() else { return };
				let Some(p) = crate::PRESETS.get(row.index() as usize) else { return };
				let eng = match engine.selected() {
					1 => "--engine=legacy",
					2 if kvm_available => "--engine=kvm",
					2 => {
						eprintln!("vibebox: KVM is unavailable on this host; falling back to --engine=rust");
						"--engine=rust"
					}
					_ => "--engine=rust",
				};
				match std::process::Command::new(&exe).args(["run", "--window", eng, p.name]).spawn() {
					Ok(child) => println!("[vibebox] started {} on {eng} (pid {})", p.name, child.id()),
					Err(err) => eprintln!("vibebox: cannot start {}: {err}", p.name),
				}
			}
		};
		{
			let l = launch.clone();
			start.connect_clicked(move |_| l());
		}
		list.connect_row_activated(move |_, _| launch());
		crate::theme::center_window_on_monitor(&win, 460, 560);
		win.present();
	});
	app.run_with_args::<&str>(&[]);
	Ok(())
}

/// Maps GTK4 Picture widget coordinates `(wx, wy)` through exact `ContentFit::Contain`
/// letterboxing into guest framebuffer pixel coordinates `(gx, gy)` and reports whether
/// `(wx, wy)` lies inside the rendered guest image rect.
pub(crate) fn map_widget_to_guest(
	wx: f64,
	wy: f64,
	widget_w: f64,
	widget_h: f64,
	guest_w: u32,
	guest_h: u32,
	page_geom: Option<(f64, f64, f64, f64, f64, f64)>,
) -> (i32, i32, bool) {
	if widget_w <= 0.0 || widget_h <= 0.0 || guest_w == 0 || guest_h == 0 {
		return (0, 0, false);
	}
	let (mut lx, mut ly, mut bw, mut bh) = (wx, wy, widget_w, widget_h);
	if let Some((pw, ph, cx, cy, cw, ch)) = page_geom {
		if pw <= 0.0 || ph <= 0.0 || cw <= 0.0 || ch <= 0.0 {
			return (0, 0, false);
		}
		let page_scale = (widget_w / pw).min(widget_h / ph);
		if page_scale <= 0.0 {
			return (0, 0, false);
		}
		let page_img_x = (widget_w - pw * page_scale) * 0.5;
		let page_img_y = (widget_h - ph * page_scale) * 0.5;
		lx = (wx - page_img_x) / page_scale - cx;
		ly = (wy - page_img_y) / page_scale - cy;
		bw = cw;
		bh = ch;
	}
	let fw = guest_w as f64;
	let fh = guest_h as f64;
	let scale = (bw / fw).min(bh / fh);
	if scale <= 0.0 {
		return (0, 0, false);
	}
	let img_w = fw * scale;
	let img_h = fh * scale;
	let img_x = (bw - img_w) * 0.5;
	let img_y = (bh - img_h) * 0.5;
	let gx_f = (lx - img_x) * fw / img_w;
	let gy_f = (ly - img_y) * fh / img_h;
	let inside = lx >= img_x && lx < img_x + img_w && ly >= img_y && ly < img_y + img_h;
	let gx = (gx_f.floor() as i32).clamp(0, guest_w as i32 - 1);
	let gy = (gy_f.floor() as i32).clamp(0, guest_h as i32 - 1);
	(gx, gy, inside)
}

/// Computes a window size `(outer_w, outer_h)` that fits `guest_w x guest_h` plus window chrome
/// strictly inside the monitor workarea `(mon_w, mon_h)` while preserving exact aspect ratio.
pub(crate) fn compute_clamped_window_size(
	guest_w: u32,
	guest_h: u32,
	chrome_w: i32,
	chrome_h: i32,
	mon_w: i32,
	mon_h: i32,
) -> (i32, i32) {
	let mw = mon_w.max(1);
	let mh = mon_h.max(1);
	let cw = chrome_w.max(0);
	let ch = chrome_h.max(0);
	let gw = guest_w.max(1) as f64;
	let gh = guest_h.max(1) as f64;

	let max_w = ((mw as f64 * 0.94).floor() as i32).min(mw - 16).max(320.min(mw)).min(mw);
	let max_h = ((mh as f64 * 0.92).floor() as i32).min(mh - 48).max(240.min(mh)).min(mh);

	let avail_vp_w = (max_w - cw).max(1) as f64;
	let avail_vp_h = (max_h - ch).max(1) as f64;
	let scale = 1.0f64.min(avail_vp_w / gw).min(avail_vp_h / gh);

	let vp_w = ((gw * scale).round() as i32).max(1).min(max_w - cw).max(1);
	let vp_h = ((gh * scale).round() as i32).max(1).min(max_h - ch).max(1);

	let win_w = (vp_w + cw).min(max_w).min(mw).max(1);
	let win_h = (vp_h + ch).min(max_h).min(mh).max(1);
	(win_w, win_h)
}

fn monitor_size_for_window(win: Option<&gtk::ApplicationWindow>) -> (i32, i32) {
	let display = win
		.map(|w| WidgetExt::display(w))
		.or_else(gdk::Display::default);
	let Some(display) = display else {
		return (1280, 800);
	};
	let monitor = win
		.and_then(|w| w.surface())
		.and_then(|s| display.monitor_at_surface(&s))
		.or_else(|| display.monitors().item(0).and_then(|o| o.downcast::<gdk::Monitor>().ok()));
	let Some(mon) = monitor else {
		return (1280, 800);
	};
	let geom = mon.geometry();
	if geom.width() > 0 && geom.height() > 0 {
		(geom.width(), geom.height())
	} else {
		(1280, 800)
	}
}

fn measure_window_chrome_height(
	win: &gtk::ApplicationWindow,
	pic: &gtk::Picture,
	header: &gtk::HeaderBar,
	bar: &gtk::PopoverMenuBar,
	status: &gtk::Label,
	html_ui: bool,
) -> i32 {
	let hh = header.height();
	let bh = if bar.is_visible() { bar.height() } else { 0 };
	let sh = if status.is_visible() { status.height() + 6 } else { 0 };
	let sum_parts = hh + bh + sh;
	// Prefer the actual rendered delta between window height and picture viewport height so
	// headerbar borders, menubar padding, and statusbar margins are never under-counted.
	let rendered_delta = if win.height() > 0 && pic.height() > 0 && win.height() > pic.height() {
		win.height() - pic.height()
	} else {
		0
	};
	let measured = sum_parts.max(rendered_delta);
	if measured > 0 {
		measured
	} else if html_ui {
		38
	} else {
		96
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn small_guest_fits_1to1_on_large_monitor() {
		let (w, h) = compute_clamped_window_size(640, 480, 0, 96, 1920, 1080);
		assert_eq!(w, 640);
		assert_eq!(h, 576);
	}

	#[test]
	fn large_guest_clamps_strictly_inside_smaller_monitor_preserving_aspect() {
		let (w, h) = compute_clamped_window_size(1920, 1080, 0, 96, 1366, 768);
		assert!(w <= 1366, "window width {w} exceeded monitor width 1366");
		assert!(h <= 768, "window height {h} exceeded monitor height 768");
		let vp_w = w as f64;
		let vp_h = (h - 96) as f64;
		let ratio = vp_w / vp_h;
		let expected = 1920.0 / 1080.0;
		assert!((ratio - expected).abs() < 0.02, "aspect ratio drifted: {ratio} vs {expected}");
	}

	#[test]
	fn square_ish_guest_clamps_inside_compact_monitor() {
		let (w, h) = compute_clamped_window_size(1280, 1024, 0, 96, 1024, 700);
		assert!(w <= 1024);
		assert!(h <= 700);
		let vp_w = w as f64;
		let vp_h = (h - 96) as f64;
		let ratio = vp_w / vp_h;
		let expected = 1280.0 / 1024.0;
		assert!((ratio - expected).abs() < 0.02, "aspect ratio drifted: {ratio} vs {expected}");
	}

	#[test]
	fn ctrl_shortcuts_produce_exact_ps2_make_break_sequences() {
		let mut ks = WindowKeyboardState::default();
		// Press LCtrl (evdev 29 -> gdk keycode 37)
		assert_eq!(ks.press(29 + 8, gdk::ModifierType::empty()), vec![0x1D]);
		// Repeated LCtrl press while held must not spam 0x1D
		assert!(ks.press(29 + 8, gdk::ModifierType::CONTROL_MASK).is_empty());

		// Ctrl+A, Ctrl+C, Ctrl+V, Ctrl+X, Ctrl+Z, Ctrl+S, Ctrl+F
		let combos: &[(u32, u8)] = &[
			(30, 0x1E), // A
			(46, 0x2E), // C
			(47, 0x2F), // V
			(45, 0x2D), // X
			(44, 0x2C), // Z
			(31, 0x1F), // S
			(33, 0x21), // F
		];
		for &(evdev, sc) in combos {
			assert_eq!(ks.press(evdev + 8, gdk::ModifierType::CONTROL_MASK), vec![sc]);
			assert_eq!(ks.release(evdev + 8, gdk::ModifierType::CONTROL_MASK), vec![sc | 0x80]);
		}
		// Release LCtrl
		assert_eq!(ks.release(29 + 8, gdk::ModifierType::CONTROL_MASK), vec![0x9D]);
	}

	#[test]
	fn ctrl_a_synthesizes_lctrl_when_held_before_focus() {
		let mut ks = WindowKeyboardState::default();
		// CONTROL_MASK is already set even though LCtrl press happened before window focus
		assert_eq!(ks.press(30 + 8, gdk::ModifierType::CONTROL_MASK), vec![0x1D, 0x1E]);
		// Releasing A while Ctrl is no longer held also releases synthetic LCtrl
		assert_eq!(ks.release(30 + 8, gdk::ModifierType::empty()), vec![0x9E, 0x9D]);
	}

	#[test]
	fn alt_f4_and_shift_arrows_emit_exact_scancodes_and_release_on_blur() {
		let mut ks = WindowKeyboardState::default();
		// Alt+F4: LAlt (evdev 56 -> 0x38) + F4 (evdev 62 -> 0x3E)
		assert_eq!(ks.press(56 + 8, gdk::ModifierType::empty()), vec![0x38]);
		assert_eq!(ks.press(62 + 8, gdk::ModifierType::ALT_MASK), vec![0x3E]);
		assert_eq!(ks.release(62 + 8, gdk::ModifierType::ALT_MASK), vec![0xBE]);
		assert_eq!(ks.release(56 + 8, gdk::ModifierType::ALT_MASK), vec![0xB8]);

		// Shift+ArrowLeft (evdev 42 -> 0x2A, evdev 105 -> E0 4B)
		assert_eq!(ks.press(42 + 8, gdk::ModifierType::empty()), vec![0x2A]);
		assert_eq!(ks.press(105 + 8, gdk::ModifierType::SHIFT_MASK), vec![0xE0, 0x4B]);
		assert_eq!(ks.release(105 + 8, gdk::ModifierType::SHIFT_MASK), vec![0xE0, 0xCB]);

		// Focus loss releases still-held LShift cleanly
		assert_eq!(ks.release_all(), vec![0xAA]);
		assert!(ks.release_all().is_empty());
	}

	#[test]
	fn map_widget_to_guest_exact_match() {
		assert_eq!(map_widget_to_guest(0.0, 0.0, 800.0, 600.0, 800, 600, None), (0, 0, true));
		assert_eq!(map_widget_to_guest(400.0, 300.0, 800.0, 600.0, 800, 600, None), (400, 300, true));
		assert_eq!(map_widget_to_guest(799.5, 599.5, 800.0, 600.0, 800, 600, None), (799, 599, true));
	}

	#[test]
	fn map_widget_to_guest_wide_letterbox() {
		// 800x600 guest inside 1600x600 widget: rendered image rect is x=[400..1200), y=[0..600)
		assert_eq!(map_widget_to_guest(400.0, 0.0, 1600.0, 600.0, 800, 600, None), (0, 0, true));
		assert_eq!(map_widget_to_guest(800.0, 300.0, 1600.0, 600.0, 800, 600, None), (400, 300, true));
		assert_eq!(map_widget_to_guest(1199.0, 599.0, 1600.0, 600.0, 800, 600, None), (799, 599, true));
		// Left and right pillarbox bars clamp cleanly to edges with inside=false
		assert_eq!(map_widget_to_guest(100.0, 250.0, 1600.0, 600.0, 800, 600, None), (0, 250, false));
		assert_eq!(map_widget_to_guest(1500.0, 250.0, 1600.0, 600.0, 800, 600, None), (799, 250, false));
	}

	#[test]
	fn map_widget_to_guest_tall_letterbox() {
		// 800x600 guest inside 800x1000 widget: rendered image rect is x=[0..800), y=[200..800)
		assert_eq!(map_widget_to_guest(0.0, 200.0, 800.0, 1000.0, 800, 600, None), (0, 0, true));
		assert_eq!(map_widget_to_guest(400.0, 500.0, 800.0, 1000.0, 800, 600, None), (400, 300, true));
		assert_eq!(map_widget_to_guest(799.0, 799.0, 800.0, 1000.0, 800, 600, None), (799, 599, true));
		// Top and bottom letterbox bars clamp cleanly to edges with inside=false
		assert_eq!(map_widget_to_guest(300.0, 50.0, 800.0, 1000.0, 800, 600, None), (300, 0, false));
		assert_eq!(map_widget_to_guest(300.0, 950.0, 800.0, 1000.0, 800, 600, None), (300, 599, false));
	}

	#[test]
	fn map_widget_to_guest_scaled_and_clamped_out_of_bounds() {
		// 640x480 guest inside 1920x1080 widget: scale = 2.25, img = 1440x1080 at x=[240..1680)
		assert_eq!(map_widget_to_guest(240.0, 0.0, 1920.0, 1080.0, 640, 480, None), (0, 0, true));
		assert_eq!(map_widget_to_guest(960.0, 540.0, 1920.0, 1080.0, 640, 480, None), (320, 240, true));
		assert_eq!(map_widget_to_guest(-50.0, -20.0, 1920.0, 1080.0, 640, 480, None), (0, 0, false));
		assert_eq!(map_widget_to_guest(2500.0, 1500.0, 1920.0, 1080.0, 640, 480, None), (639, 479, false));
		// Zero-sized widget or guest returns (0, 0, false) safely
		assert_eq!(map_widget_to_guest(10.0, 10.0, 0.0, 600.0, 800, 600, None), (0, 0, false));
		assert_eq!(map_widget_to_guest(10.0, 10.0, 800.0, 600.0, 0, 600, None), (0, 0, false));
	}

	#[test]
	fn map_widget_to_guest_with_html_ui_page_geom() {
		// Page 1000x800 with canvas at (100, 100, 800, 600) shown inside 2000x800 widget
		let geom = Some((1000.0, 800.0, 100.0, 100.0, 800.0, 600.0));
		// Page image is at x=[500..1500), canvas is at x=[600..1400), y=[100..700)
		assert_eq!(map_widget_to_guest(600.0, 100.0, 2000.0, 800.0, 800, 600, geom), (0, 0, true));
		assert_eq!(map_widget_to_guest(1000.0, 400.0, 2000.0, 800.0, 800, 600, geom), (400, 300, true));
		assert_eq!(map_widget_to_guest(550.0, 400.0, 2000.0, 800.0, 800, 600, geom), (0, 300, false));
	}
}
