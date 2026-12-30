//! vibeNative: the vibeOS TypeScript UI running natively. Each app is a V8 isolate on its own
//! thread with its own event loop (timers, microtasks, requestAnimationFrame at the display
//! rate) and its own vibe-html document; prelude.js implements the browser DOM over the host
//! functions in rt.rs. docs/VIBENATIVE_RUNTIME.md has the API and the JS surface.

mod canvas;
pub mod cli;
pub mod ffi;
pub mod hmr;
mod rt;
mod text;
pub mod window;
pub mod paths;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard};
use std::cell::{Cell, RefCell};

pub use cli::main;
pub use window::run as window_run;

/// A Rust function JS calls with `vibeNative.host(name, arg)`.
pub type HostFn = Box<dyn Fn(&str) -> String + Send + Sync>;
/// Notifications from an app to its embedder (the window thread).
pub type EventSink = Arc<dyn Fn(AppEvent) + Send + Sync>;

pub struct AppSpec {
	pub name: String,
	/// Base directory of the document's URLs and of fetch("/path").
	pub root: PathBuf,
	/// The document markup (see `shell_html`).
	pub html: String,
	/// Scripts run in order after the prelude: classic scripts, or ES modules for `.mjs`.
	pub scripts: Vec<PathBuf>,
	pub width: u32,
	pub height: u32,
	pub dpr: f32,
	/// requestAnimationFrame and render rate.
	pub refresh_hz: f64,
	/// Render a "main" view covering the viewport (off when the app opens its own views).
	pub main_view: bool,
	pub hosts: Vec<(String, HostFn)>,
	pub on_event: Option<EventSink>,
	/// Where localStorage persists (localStorage.json); default
	/// $XDG_DATA_HOME/vibebox/native/<name>.
	pub storage_dir: Option<PathBuf>,
	/// Optional live HMR (`--hot`) watcher configuration.
	pub hmr: Option<hmr::HmrConfig>,
}

impl AppSpec {
	pub fn new(name: &str, root: PathBuf, html: String) -> AppSpec {
		AppSpec { name: name.into(), root, html, scripts: Vec::new(), width: 1280, height: 800, dpr: 1.0, refresh_hz: 60.0, main_view: true, hosts: Vec::new(), on_event: None, storage_dir: None, hmr: None }
	}
}

/// A document with the given stylesheets in <head> and markup in <body>.
pub fn shell_html(css: &[&str], body: &str) -> String {
	let mut s = String::from("<!doctype html><html><head><meta charset=\"utf-8\">");
	for c in css {
		s.push_str(&format!("<link rel=\"stylesheet\" href=\"{}\">", c.replace('"', "&quot;")));
	}
	s.push_str("</head><body>");
	s.push_str(body);
	s.push_str("</body></html>");
	s
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Mods {
	pub shift: bool,
	pub ctrl: bool,
	pub alt: bool,
	pub meta: bool,
}

impl Mods {
	pub fn bits(self) -> i32 {
		(self.shift as i32) | (self.ctrl as i32) << 1 | (self.alt as i32) << 2 | (self.meta as i32) << 3
	}
}

#[allow(dead_code)]
pub enum Input {
	/// Pointer position in CSS px of the page.
	MouseMove { x: f32, y: f32 },
	/// Relative motion while the pointer is locked (movementX / movementY).
	MouseDelta { dx: f32, dy: f32 },
	/// 0 left, 1 right, 2 middle (GLFW numbering).
	MouseButton { button: u8, down: bool, mods: Mods },
	MouseLeave,
	/// Wheel deltas in CSS px, positive dy scrolls down.
	Wheel { dx: f32, dy: f32 },
	/// DOM `key` and physical `code` ("KeyA", "Enter", "ArrowLeft").
	Key { down: bool, key: String, code: String, mods: Mods, repeat: bool },
	/// Committed text from an input method, inserted into the focused control.
	Text(String),
	Resize { width: u32, height: u32 },
	/// innerWidth / innerHeight scripts see, without resizing the layout viewport.
	ScreenSize { width: u32, height: u32 },
	PointerLockChanged(bool),
	FullscreenChanged(bool),
	Message { name: String, json: String },
	Eval(String),
	HmrCss { css: String, paths: Vec<String> },
	HmrWasm { files: Vec<String> },
	HmrReload { bundle_path: PathBuf, css: Option<String> },
	Wake,
	Quit,
	#[doc(hidden)]
	FetchDone(rt::FetchResult),
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub enum AppEvent {
	Frame { view: String },
	ViewOpen { id: String, x: f32, y: f32, w: f32, h: f32 },
	ViewMove { id: String, x: f32, y: f32, w: f32, h: f32 },
	ViewClose { id: String },
	Cursor(String),
	PointerLock(bool),
	Fullscreen(bool),
	/// `vibeNative.emit(name, json)`
	Emit { name: String, json: String },
	Title(String),
	Exited(Option<String>),
}

/// One rendered view: premultiplied RGBA8, `w` x `h` device px.
pub struct Frame {
	pub w: u32,
	pub h: u32,
	pub rgba: Vec<u8>,
	pub seq: u64,
	/// restyle + layout + paint + raster of the frame this view came from
	pub render_ms: f64,
	pub timings: ffi::Timings,
}

pub(crate) struct View {
	pub id: String,
	pub x: f32,
	pub y: f32,
	pub w: f32,
	pub h: f32,
	pub frame: Option<Arc<Frame>>,
}

/// Frame and input timing counters (`AppHandle::stats`).
#[derive(Default, Clone, Debug)]
#[allow(dead_code)]
pub struct Stats {
	pub frames: u64,
	pub last_render_ms: f64,
	pub avg_render_ms: f64,
	pub max_render_ms: f64,
	/// input received on the app thread to the end of the frame that shows its effect
	pub last_input_to_frame_ms: f64,
	pub avg_input_to_frame_ms: f64,
	pub js_heap_bytes: usize,
	pub timings: ffi::Timings,
}

pub(crate) struct Shared {
	pub name: String,
	pub views: Mutex<Vec<View>>,
	pub surfaces: Mutex<HashMap<String, Surface>>,
	pub hosts: HashMap<String, HostFn>,
	pub on_event: Option<EventSink>,
	pub stats: Mutex<Stats>,
	pub tx: Sender<Input>,
	pub frame_seq: AtomicU64,
}

impl Shared {
	pub fn emit(&self, e: AppEvent) {
		if let Some(f) = &self.on_event {
			f(e);
		}
	}
}

#[derive(Clone)]
pub struct AppHandle {
	shared: Arc<Shared>,
	thread: Arc<Mutex<Option<std::thread::JoinHandle<()>>>>,
}

impl AppHandle {
	pub fn send(&self, i: Input) {
		let _ = self.shared.tx.send(i);
	}

	/// Newest frame of the "main" view.
	pub fn frame(&self) -> Option<Arc<Frame>> {
		self.view_frame("main")
	}

	pub fn view_frame(&self, id: &str) -> Option<Arc<Frame>> {
		self.shared.views.lock().unwrap().iter().find(|v| v.id == id).and_then(|v| v.frame.clone())
	}

	/// The views the app has open: id and rect in CSS px of the page.
	#[allow(dead_code)]
	pub fn views(&self) -> Vec<(String, f32, f32, f32, f32)> {
		self.shared.views.lock().unwrap().iter().map(|v| (v.id.clone(), v.x, v.y, v.w, v.h)).collect()
	}

	pub fn post(&self, name: &str, json: &str) {
		self.send(Input::Message { name: name.into(), json: json.into() });
	}

	pub fn eval(&self, code: &str) {
		self.send(Input::Eval(code.into()));
	}

	/// Shows `s` in the canvas JS binds with `vibeNative.bindSurface(canvas, name)`.
	pub fn bind_surface(&self, name: &str, s: Surface) {
		s.watch(self.shared.tx.clone());
		self.shared.surfaces.lock().unwrap().insert(name.into(), s);
		self.send(Input::Wake);
	}

	pub fn stats(&self) -> Stats {
		self.shared.stats.lock().unwrap().clone()
	}

	#[allow(dead_code)]
	pub fn name(&self) -> &str {
		&self.shared.name
	}

	/// Stops the event loop and waits for the thread.
	pub fn quit(&self) {
		self.send(Input::Quit);
		if let Some(t) = self.thread.lock().unwrap().take() {
			let _ = t.join();
		}
	}

	#[allow(dead_code)]
	pub fn is_running(&self) -> bool {
		self.thread.lock().unwrap().as_ref().map(|t| !t.is_finished()).unwrap_or(false)
	}
}

/// Starts an app on its own thread. Returns once the thread runs; the document loads there.
pub fn spawn(spec: AppSpec) -> Result<AppHandle, String> {
	let (tx, rx): (Sender<Input>, Receiver<Input>) = channel();
	let mut views = Vec::new();
	if spec.main_view {
		views.push(View { id: "main".into(), x: 0.0, y: 0.0, w: spec.width as f32, h: spec.height as f32, frame: None });
	}
	let mut spec = spec;
	let hosts: HashMap<String, HostFn> = std::mem::take(&mut spec.hosts).into_iter().collect();
	let shared = Arc::new(Shared {
		name: spec.name.clone(),
		views: Mutex::new(views),
		surfaces: Mutex::new(HashMap::new()),
		hosts,
		on_event: spec.on_event.clone(),
		stats: Mutex::new(Stats::default()),
		tx: tx.clone(),
		frame_seq: AtomicU64::new(0),
	});
	let sh = shared.clone();
	let t = std::thread::Builder::new()
		.name(format!("vn-{}", spec.name))
		.stack_size(16 << 20)
		.spawn(move || {
			let r = rt::run(spec, sh.clone(), rx);
			sh.emit(AppEvent::Exited(r.err()));
		})
		.map_err(|e| e.to_string())?;
	Ok(AppHandle { shared, thread: Arc::new(Mutex::new(Some(t))) })
}

/// A pixel buffer Rust writes and a canvas shows (a VM display). RGBA8 straight alpha.
#[derive(Clone)]
pub struct Surface(pub(crate) Arc<SurfaceInner>);

pub(crate) struct SurfaceInner {
	pub buf: Mutex<SurfaceBuf>,
	pub watchers: Mutex<Vec<Sender<Input>>>,
}

pub(crate) struct SurfaceBuf {
	pub w: u32,
	pub h: u32,
	pub rgba: Vec<u8>,
	pub seq: u64,
}

impl Surface {
	pub fn new(w: u32, h: u32) -> Surface {
		Surface(Arc::new(SurfaceInner { buf: Mutex::new(SurfaceBuf { w, h, rgba: vec![0; (w * h * 4) as usize], seq: 0 }), watchers: Mutex::new(Vec::new()) }))
	}

	/// Writes the pixels (resize first with `resize`); the apps showing it repaint.
	#[allow(dead_code)]
	pub fn write(&self, f: impl FnOnce(&mut [u8], u32, u32)) {
		{
			let mut b = self.0.buf.lock().unwrap();
			let (w, h) = (b.w, b.h);
			f(&mut b.rgba, w, h);
			b.seq += 1;
		}
		self.notify();
	}

	/// Writes pixels into the surface and notifies watchers only when `f` returns true.
	#[allow(dead_code)]
	pub fn write_if_changed(&self, f: impl FnOnce(&mut [u8], u32, u32) -> bool) -> bool {
		let changed = {
			let mut b = self.0.buf.lock().unwrap();
			let (w, h) = (b.w, b.h);
			let changed = f(&mut b.rgba, w, h);
			if changed {
				b.seq += 1;
			}
			changed
		};
		if changed {
			self.notify();
		}
		changed
	}

	/// Atomically resizes the backing buffer (without emitting a transient zeroed `seq` bump)
	/// and writes pixels via `f`. Notifies watchers only when resized or when `f` returns true.
	pub fn resize_and_write_if_changed(
		&self,
		w: u32,
		h: u32,
		f: impl FnOnce(&mut [u8], u32, u32, bool) -> bool,
	) -> bool {
		let changed = {
			let mut b = self.0.buf.lock().unwrap();
			let resized = b.w != w || b.h != h;
			if resized {
				b.w = w;
				b.h = h;
				let need = (w as usize).saturating_mul(h as usize).saturating_mul(4);
				b.rgba.clear();
				b.rgba.resize(need, 0);
			}
			let wrote = f(&mut b.rgba, w, h, resized);
			let changed = resized || wrote;
			if changed {
				b.seq += 1;
			}
			changed
		};
		if changed {
			self.notify();
		}
		changed
	}

	#[allow(dead_code)]
	pub fn resize(&self, w: u32, h: u32) {
		let mut b = self.0.buf.lock().unwrap();
		if b.w != w || b.h != h {
			b.w = w;
			b.h = h;
			b.rgba = vec![0; (w * h * 4) as usize];
			b.seq += 1;
		}
	}

	/// Copies `src` (w x h, `stride` bytes per row, BGRA when `bgra`) in, resizing as needed.
	#[allow(dead_code)]
	pub fn put(&self, src: &[u8], w: u32, h: u32, stride: usize, bgra: bool) {
		self.resize_and_write_if_changed(w, h, |dst, w, h, _| {
			for y in 0..h as usize {
				let s = &src[y * stride..y * stride + w as usize * 4];
				let d = &mut dst[y * w as usize * 4..(y + 1) * w as usize * 4];
				if bgra {
					for (dp, sp) in d.chunks_exact_mut(4).zip(s.chunks_exact(4)) {
						dp[0] = sp[2];
						dp[1] = sp[1];
						dp[2] = sp[0];
						dp[3] = 255;
					}
				} else {
					d.copy_from_slice(s);
				}
			}
			true
		});
	}

	pub(crate) fn lock(&self) -> MutexGuard<'_, SurfaceBuf> {
		self.0.buf.lock().unwrap()
	}

	fn watch(&self, tx: Sender<Input>) {
		self.0.watchers.lock().unwrap().push(tx);
	}

	fn notify(&self) {
		self.0.watchers.lock().unwrap().retain(|t| t.send(Input::Wake).is_ok());
	}
}

// ---- the engine lock: vibe-html is one process-wide engine, so every call into it (DOM
// operations, input, rendering) holds this lock with the calling app's document selected. It is
// reentrant per thread because engine events call back into JS, which calls the DOM again.

static ENGINE: Mutex<()> = Mutex::new(());

thread_local! {
	static DEPTH: Cell<u32> = const { Cell::new(0) };
	static GUARD: RefCell<Option<MutexGuard<'static, ()>>> = const { RefCell::new(None) };
}

pub(crate) fn with_engine_lock<R>(f: impl FnOnce() -> R) -> R {
	let d = DEPTH.get();
	if d == 0 {
		let g = ENGINE.lock().unwrap_or_else(|e| e.into_inner());
		GUARD.with(|s| *s.borrow_mut() = Some(g));
	}
	DEPTH.set(d + 1);
	struct Exit(u32);
	impl Drop for Exit {
		fn drop(&mut self) {
			DEPTH.set(self.0);
			if self.0 == 0 {
				GUARD.with(|s| s.borrow_mut().take());
			}
		}
	}
	let _exit = Exit(d);
	f()
}

pub(crate) fn with_doc<R>(doc: *mut ffi::VibeHtmlDoc, f: impl FnOnce() -> R) -> R {
	let d = DEPTH.get();
	if d == 0 {
		let g = ENGINE.lock().unwrap_or_else(|e| e.into_inner());
		GUARD.with(|s| *s.borrow_mut() = Some(g));
		unsafe { ffi::vibe_html_doc_select(doc) };
	}
	DEPTH.set(d + 1);
	struct Exit(u32);
	impl Drop for Exit {
		fn drop(&mut self) {
			DEPTH.set(self.0);
			if self.0 == 0 {
				GUARD.with(|s| s.borrow_mut().take());
			}
		}
	}
	let _exit = Exit(d);
	f()
}

pub(crate) fn next_seq(s: &Shared) -> u64 {
	s.frame_seq.fetch_add(1, Ordering::Relaxed) + 1
}

static CLIPBOARD: Mutex<String> = Mutex::new(String::new());

/// Updates the shared host clipboard mirror (called from GTK clipboard sync or JS writeText).
pub fn set_clipboard_cache(text: String) {
	if let Ok(mut g) = CLIPBOARD.lock() {
		*g = text;
	}
}

/// Reads the shared host clipboard mirror, falling back to wl-paste / xclip when available.
pub fn get_clipboard_text() -> String {
	if let Some(s) = read_os_clipboard() {
		set_clipboard_cache(s.clone());
		return s;
	}
	CLIPBOARD.lock().map(|g| g.clone()).unwrap_or_default()
}

fn read_os_clipboard() -> Option<String> {
	if std::env::var_os("WAYLAND_DISPLAY").is_some() {
		if let Ok(out) = std::process::Command::new("wl-paste").arg("--no-newline").output() {
			if out.status.success() {
				return Some(String::from_utf8_lossy(&out.stdout).into_owned());
			}
		}
	}
	if std::env::var_os("DISPLAY").is_some() {
		if let Ok(out) = std::process::Command::new("xclip").args(["-o", "-selection", "clipboard"]).output() {
			if out.status.success() {
				return Some(String::from_utf8_lossy(&out.stdout).into_owned());
			}
		}
	}
	None
}
