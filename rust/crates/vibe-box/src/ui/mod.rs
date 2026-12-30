//! vibeBox Native's UI: Rust code that builds the vibeBox components (manager, settings, the
//! VM window, about) through vibe-html's DOM-ops API, with the browser vibeBox's own CSS and
//! icons, so both builds draw the same pixels.
//!
//! ```text
//! vibebox ui all --diff                 # render every scene, pixel-diff against the browser
//! vibebox ui manager --png out.png
//! vibebox ui about --replay --diff      # the browser's captured markup instead of the Rust UI
//! ```
//!
//! References come from tooling/vibebox-ui-capture.mjs (~/.cache/vibebox/ui-ref): the browser's
//! style.css with its assets under res/ (site paths, res/vibebox-icons/...), a Chromium screenshot
//! of each component (<scene>.png), its markup (<scene>.html) and the VM list (vms.json).

pub mod dom;
mod scenes;
pub mod splash;
mod widgets;

use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::devtools::{pixel_diff, read_png};

pub const SCENES: &[&str] = &["manager", "settings", "runtime", "statusbar", "splash", "about"];

pub fn ref_dir() -> PathBuf {
	PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".cache/vibebox/ui-ref")
}

/// The page every scene renders in: the browser's <html> attributes (theme, fonts, xfwm
/// variables) and its full stylesheet.
fn write_shell(dir: &Path) -> Result<PathBuf, String> {
	let root: serde_json_lite::Value = serde_json_lite::parse(&std::fs::read_to_string(dir.join("root.json")).map_err(|e| format!("{}: {e} (run tooling/vibebox-ui-capture.mjs)", dir.display()))?)?;
	let attrs = |v: Option<&serde_json_lite::Value>| -> String {
		let mut s = String::new();
		if let Some(serde_json_lite::Value::Obj(m)) = v {
			for (k, v) in m {
				if let serde_json_lite::Value::Str(v) = v {
					s.push_str(&format!(" {k}=\"{}\"", v.replace('&', "&amp;").replace('"', "&quot;")));
				}
			}
		}
		s
	};
	// the window's ancestors (#vibeos-root with the xfwm theme attributes and variables, then the
	// windows layer), from the manager capture; scenes build inside the innermost one
	let scene = serde_json_lite::parse(&std::fs::read_to_string(dir.join("manager.json")).unwrap_or_default()).unwrap_or(serde_json_lite::Value::Null);
	let (mut open, mut close) = (String::new(), String::new());
	for a in scene.get("ancestors").map(|v| v.arr()).unwrap_or(&[]) {
		let tag = a.get("tag").and_then(|t| t.str()).unwrap_or("div");
		open.push_str(&format!("<{tag}{}>", attrs(a.get("attrs"))));
		close.insert_str(0, &format!("</{tag}>"));
	}
	let html = format!(
		"<!doctype html><html{}><head><meta charset=\"utf-8\"><link rel=\"stylesheet\" href=\"style.css\"></head><body{} style=\"margin:0;background:transparent\">{open}{close}</body></html>",
		attrs(root.get("html")),
		attrs(root.get("body"))
	);
	let path = dir.join("vibebox-native-shell.html");
	std::fs::write(&path, html).map_err(|e| e.to_string())?;
	Ok(path)
}

pub struct Rendered {
	pub w: u32,
	pub h: u32,
	pub rgba: Vec<u8>,
	pub build_ms: f64,
	pub render_ms: f64,
}

/// Size of a scene: the browser component's box from the capture.
fn scene_size(dir: &Path, scene: &str) -> (u32, u32) {
	let file = if scene == "statusbar" { "manager" } else { scene };
	let j = std::fs::read_to_string(dir.join(format!("{file}.json"))).unwrap_or_default();
	let v = serde_json_lite::parse(&j).unwrap_or(serde_json_lite::Value::Null);
	let num = |k: &str| v.get(k).and_then(|x| x.num()).unwrap_or(0.0).round() as u32;
	(num("width").max(1), num("height").max(1))
}

/// Builds `scene` with the Rust UI (or replays the captured markup) and renders it.
#[allow(dead_code)]
pub fn render_scene(dir: &Path, scene: &str, replay: bool) -> Result<Rendered, String> {
	render_scene_dpr(dir, scene, replay, 1.0)
}

pub fn render_scene_dpr(dir: &Path, scene: &str, replay: bool, dpr: f32) -> Result<Rendered, String> {
	let shell = write_shell(dir)?;
	let (w, h) = scene_size(dir, scene);
	let pw = ((w as f32 * dpr).round() as u32).max(1);
	let ph = ((h as f32 * dpr).round() as u32).max(1);
	dom::open_with_dpr(&shell.display().to_string(), w, h, dpr)?;
	let t = Instant::now();
	let host = dom::query("#vo-windows").unwrap_or_else(dom::body);
	if replay {
		let file = if scene == "statusbar" { "manager" } else { scene };
		let markup = std::fs::read_to_string(dir.join(format!("{file}.html"))).map_err(|e| e.to_string())?;
		host.html(&scenes::pin_to_origin(&markup));
	} else {
		if scene == "splash" {
			// the boot screen canvas at the time the browser capture was taken (the frame
			// matching it best among every fade step and progress cell)
			let sp = splash::XpSplash::load(&crate::repo_root().join("public/vibedos-boot"))?;
			let t = match read_png(&dir.join("splash.png")) {
				Ok((_, _, r)) => sp.best_match(&r).0,
				Err(_) => 2600.0,
			};
			let canvas = scenes::splash(host);
			canvas.canvas_put(&sp.frame(t), splash::W, splash::H);
		} else {
			scenes::build(host, dir, scene)?;
		}
	}
	// the windows layer starts below the panel (--vo-workarea-top); shift the window back to 0,0
	let _ = dom::render(pw, ph);
	if let Some(win) = dom::query("#vo-windows > section.vo-window") {
		if let Some(r) = win.rect() {
			if r.x != 0.0 || r.y != 0.0 {
				win.style(&format!("width: {w}px; height: {h}px; left: {}px; top: {}px; z-index: 102;", -r.x.round(), -r.y.round()));
			}
		}
	}
	let build_ms = t.elapsed().as_secs_f64() * 1e3;
	// two frames: images decode and fonts load during the first
	let _ = dom::render(pw, ph);
	let t = Instant::now();
	let (rgba, _) = dom::render(pw, ph);
	let render_ms = t.elapsed().as_secs_f64() * 1e3;
	dom::close();
	let mut out = Rendered { w: pw, h: ph, rgba, build_ms, render_ms };
	if scene == "statusbar" {
		crop_bottom(&mut out, ((22.0 * dpr).round() as u32).min(ph));
	}
	Ok(out)
}

/// The status bar scene is the manager's bottom 22 px (the vqt-statusbar), cut from the same
/// render as the reference is cut from the browser screenshot.
fn crop_bottom(r: &mut Rendered, rows: u32) {
	let start = ((r.h - rows) * r.w * 4) as usize;
	r.rgba = r.rgba[start..].to_vec();
	r.h = rows;
}

fn reference(dir: &Path, scene: &str) -> Result<(u32, u32, Vec<u8>), String> {
	if scene == "statusbar" {
		let (w, h, px) = read_png(&dir.join("manager.png"))?;
		let rows = 22;
		return Ok((w, rows, px[((h - rows) * w * 4) as usize..].to_vec()));
	}
	read_png(&dir.join(format!("{scene}.png")))
}

pub fn main(args: &[String]) -> Result<(), String> {
	let mut scenes_arg = Vec::new();
	let (mut diff, mut replay) = (false, false);
	let mut png: Option<String> = None;
	let mut out_dir: Option<PathBuf> = None;
	let mut dpr: f32 = 1.0;
	let mut dir = ref_dir();
	let mut i = 0;
	while i < args.len() {
		match args[i].as_str() {
			"--diff" => diff = true,
			"--replay" => replay = true,
			"--dpr" => {
				i += 1;
				dpr = args.get(i).ok_or("--dpr needs a value")?.parse().map_err(|_| "--dpr N")?;
				if !dpr.is_finite() || !(0.5..=4.0).contains(&dpr) {
					return Err("--dpr must be between 0.5 and 4.0".into());
				}
			}
			"--png" => {
				i += 1;
				png = args.get(i).cloned();
			}
			"--out" => {
				i += 1;
				out_dir = args.get(i).map(PathBuf::from);
			}
			"--ref" => {
				i += 1;
				dir = args.get(i).map(PathBuf::from).ok_or("--ref needs a directory")?;
			}
			"all" => scenes_arg.extend(SCENES.iter().map(|s| s.to_string())),
			s if SCENES.contains(&s) => scenes_arg.push(s.to_string()),
			s => return Err(format!("unknown ui argument {s}; scenes: all, {}", SCENES.join(", "))),
		}
		i += 1;
	}
	if scenes_arg.is_empty() {
		return Err(format!("usage: vibebox ui <all|{}> [--diff] [--replay] [--png PATH] [--out DIR] [--ref DIR]", SCENES.join("|")));
	}
	let out_dir = out_dir.unwrap_or_else(|| dir.join("native"));
	std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
	for scene in &scenes_arg {
		let r = render_scene_dpr(&dir, scene, replay, dpr)?;
		let path = match (&png, scenes_arg.len()) {
			(Some(p), 1) => p.clone(),
			_ => out_dir.join(format!("{scene}{}.png", if replay { "-replay" } else { "" })).display().to_string(),
		};
		let px: Vec<u32> = r.rgba.chunks(4).map(|p| u32::from_le_bytes([p[0], p[1], p[2], p[3]])).collect();
		crate::write_png(&path, r.w, r.h, &px)?;
		let mut line = format!("{scene:<10} {}x{} build {:.1} ms, render {:.1} ms -> {path}", r.w, r.h, r.build_ms, r.render_ms);
		if diff {
			match reference(&dir, scene) {
				Ok((rw, rh, refpx)) if (rw, rh) == (r.w, r.h) => {
					let exact = pixel_diff(&r.rgba, &refpx, 0);
					let tol = pixel_diff(&r.rgba, &refpx, 32);
					line.push_str(&format!("\n           vs browser: {exact:.2}% of pixels differ, {tol:.2}% by more than 32 levels"));
					write_diff_png(&r.rgba, &refpx, r.w, r.h, &out_dir.join(format!("{scene}{}-diff.png", if replay { "-replay" } else { "" })))?;
				}
				Ok((rw, rh, _)) => line.push_str(&format!("\n           reference is {rw}x{rh}, render is {}x{}", r.w, r.h)),
				Err(e) => line.push_str(&format!("\n           no reference: {e}")),
			}
		}
		println!("{line}");
	}
	Ok(())
}

/// Red where the pixels differ by more than 32 levels in a channel, the reference dimmed elsewhere.
fn write_diff_png(a: &[u8], b: &[u8], w: u32, h: u32, path: &Path) -> Result<(), String> {
	let px: Vec<u32> = a
		.chunks(4)
		.zip(b.chunks(4))
		.map(|(p, q)| {
			if (0..3).any(|c| p[c].abs_diff(q[c]) > 32) {
				0xFF0000FF
			} else {
				let g = ((q[0] as u32 + q[1] as u32 + q[2] as u32) / 3 / 3 + 170) & 0xFF;
				0xFF000000 | (g << 16) | (g << 8) | g
			}
		})
		.collect();
	crate::write_png(&path.display().to_string(), w, h, &px)
}

/// A minimal JSON reader for the capture files (root.json, <scene>.json, vms.json), so the
/// crate needs no serde for three small inputs.
pub mod serde_json_lite {
	#[derive(Debug, Clone)]
	pub enum Value {
		Null,
		Bool(bool),
		Num(f64),
		Str(String),
		Arr(Vec<Value>),
		Obj(Vec<(String, Value)>),
	}

	impl Value {
		pub fn get(&self, k: &str) -> Option<&Value> {
			match self {
				Value::Obj(m) => m.iter().find(|(kk, _)| kk == k).map(|(_, v)| v),
				_ => None,
			}
		}
		pub fn str(&self) -> Option<&str> {
			match self {
				Value::Str(s) => Some(s),
				_ => None,
			}
		}
		pub fn num(&self) -> Option<f64> {
			match self {
				Value::Num(n) => Some(*n),
				_ => None,
			}
		}
		pub fn arr(&self) -> &[Value] {
			match self {
				Value::Arr(a) => a,
				_ => &[],
			}
		}
	}

	pub fn parse(s: &str) -> Result<Value, String> {
		let b = s.as_bytes();
		let mut i = 0;
		let v = value(b, &mut i)?;
		Ok(v)
	}

	fn ws(b: &[u8], i: &mut usize) {
		while *i < b.len() && b[*i].is_ascii_whitespace() {
			*i += 1;
		}
	}

	fn value(b: &[u8], i: &mut usize) -> Result<Value, String> {
		ws(b, i);
		match b.get(*i) {
			Some(b'{') => {
				*i += 1;
				let mut m = Vec::new();
				loop {
					ws(b, i);
					if b.get(*i) == Some(&b'}') {
						*i += 1;
						return Ok(Value::Obj(m));
					}
					let Value::Str(k) = value(b, i)? else { return Err("object key".into()) };
					ws(b, i);
					*i += 1; // ':'
					let v = value(b, i)?;
					m.push((k, v));
					ws(b, i);
					if b.get(*i) == Some(&b',') {
						*i += 1;
					}
				}
			}
			Some(b'[') => {
				*i += 1;
				let mut a = Vec::new();
				loop {
					ws(b, i);
					if b.get(*i) == Some(&b']') {
						*i += 1;
						return Ok(Value::Arr(a));
					}
					a.push(value(b, i)?);
					ws(b, i);
					if b.get(*i) == Some(&b',') {
						*i += 1;
					}
				}
			}
			Some(b'"') => {
				*i += 1;
				let mut s = String::new();
				while *i < b.len() && b[*i] != b'"' {
					if b[*i] == b'\\' {
						*i += 1;
						match b.get(*i) {
							Some(b'n') => s.push('\n'),
							Some(b't') => s.push('\t'),
							Some(b'u') => {
								let h = std::str::from_utf8(&b[*i + 1..*i + 5]).map_err(|e| e.to_string())?;
								s.push(char::from_u32(u32::from_str_radix(h, 16).map_err(|e| e.to_string())?).unwrap_or('?'));
								*i += 4;
							}
							Some(&c) => s.push(c as char),
							None => break,
						}
						*i += 1;
					} else {
						let start = *i;
						while *i < b.len() && b[*i] != b'"' && b[*i] != b'\\' {
							*i += 1;
						}
						s.push_str(std::str::from_utf8(&b[start..*i]).map_err(|e| e.to_string())?);
					}
				}
				*i += 1;
				Ok(Value::Str(s))
			}
			Some(b't') => {
				*i += 4;
				Ok(Value::Bool(true))
			}
			Some(b'f') => {
				*i += 5;
				Ok(Value::Bool(false))
			}
			Some(b'n') => {
				*i += 4;
				Ok(Value::Null)
			}
			Some(_) => {
				let start = *i;
				while *i < b.len() && (b[*i] == b'-' || b[*i] == b'+' || b[*i] == b'.' || b[*i] == b'e' || b[*i] == b'E' || b[*i].is_ascii_digit()) {
					*i += 1;
				}
				std::str::from_utf8(&b[start..*i]).ok().and_then(|t| t.parse().ok()).map(Value::Num).ok_or_else(|| "bad number".into())
			}
			None => Err("unexpected end of JSON".into()),
		}
	}
}

/// The VM window chrome drawn by vibe-html for `vibebox run --window --html-ui`: the runtime
/// window of scenes::runtime (title bar, File..Help menubar, LED status bar) with the guest
/// frame in its canvas, composed into one page image per frame on the GTK thread.
pub struct HtmlChrome {
	pub w: u32,
	pub h: u32,
	title: String,
	shell: PathBuf,
	canvas: dom::El,
	msg: Option<dom::El>,
	last_msg: String,
	surface: Vec<u8>,
	last_timings: dom::Timings,
	chrome_dirty: bool,
	canvas_dirty_in_dom: bool,
	canvas_rect: Option<dom::HtmlRect>,
	last_fw: u32,
	last_fh: u32,
	last_rgba: Vec<u8>,
}

/// Rows the runtime window adds around the guest screen (title bar, menubar, status bar and
/// borders), from the 720x400 MS-DOS guest in its 720x478 browser window.
pub const CHROME_EXTRA_H: u32 = 78;

fn build_chrome(
	shell: &Path,
	title: &str,
	w: u32,
	h: u32,
	status: &str,
	surface: &mut Vec<u8>,
) -> Result<(dom::El, Option<dom::El>, dom::Timings, bool, Option<dom::HtmlRect>), String> {
	dom::open(&shell.display().to_string(), w, h)?;
	let host = dom::query("#vo-windows").unwrap_or_else(dom::body);
	let (win, canvas) = scenes::runtime(title, w, h);
	host.child(win);
	let msg = dom::query(".vibebox-statusbar .vqt-statusbar-msg");
	if !status.is_empty() {
		if let Some(m) = msg {
			m.set_text(status);
		}
	}
	let last_timings = dom::render_into(surface, w, h);
	let mut chrome_dirty = false;
	if let Some(r) = win.rect() {
		if r.x != 0.0 || r.y != 0.0 {
			win.style(&format!("width: {w}px; height: {h}px; left: {}px; top: {}px; z-index: 102;", -r.x.round(), -r.y.round()));
			chrome_dirty = true;
		}
	}
	let canvas_rect = if chrome_dirty { None } else { canvas.rect() };
	Ok((canvas, msg, last_timings, chrome_dirty, canvas_rect))
}

impl HtmlChrome {
	/// Opens the page for a guest of `fw` x `fh`; None when the UI references are missing.
	pub fn open(title: &str, fw: u32, fh: u32) -> Result<HtmlChrome, String> {
		let dir = ref_dir();
		let shell = write_shell(&dir)?;
		let (w, h) = (fw, fh + CHROME_EXTRA_H);
		let mut surface = Vec::new();
		let (canvas, msg, last_timings, chrome_dirty, canvas_rect) = build_chrome(&shell, title, w, h, "", &mut surface)?;
		Ok(HtmlChrome {
			w,
			h,
			title: title.to_string(),
			shell,
			canvas,
			msg,
			last_msg: String::new(),
			surface,
			last_timings,
			chrome_dirty,
			canvas_dirty_in_dom: false,
			canvas_rect,
			last_fw: 0,
			last_fh: 0,
			last_rgba: Vec::new(),
		})
	}

	/// Resizes the chrome layout to match a new guest framebuffer size so the 1:1 blit fast
	/// path stays active after guest mode switches instead of falling back to full HTML renders.
	pub fn resize(&mut self, fw: u32, fh: u32) -> Result<(), String> {
		if fw == 0 || fh == 0 {
			return Ok(());
		}
		let (w, h) = (fw, fh.saturating_add(CHROME_EXTRA_H));
		if self.w == w && self.h == h {
			return Ok(());
		}
		let (canvas, msg, last_timings, chrome_dirty, canvas_rect) =
			build_chrome(&self.shell, &self.title, w, h, &self.last_msg, &mut self.surface)?;
		self.w = w;
		self.h = h;
		self.canvas = canvas;
		self.msg = msg;
		self.last_timings = last_timings;
		self.chrome_dirty = chrome_dirty;
		self.canvas_rect = canvas_rect;
		self.canvas_dirty_in_dom = false;
		self.last_fw = 0;
		self.last_fh = 0;
		Ok(())
	}

	/// Puts the guest frame into the canvas, updates the status message and renders the page
	/// into the persistent surface buffer, skipping full chrome re-rasterization when clean.
	/// Alpha is forced to 255 during the blit/upload so callers can pass raw `R8g8b8x8` bytes.
	pub fn frame(&mut self, rgba: &[u8], fw: u32, fh: u32, status: &str) -> (&[u8], dom::Timings) {
		let status_changed = status != self.last_msg;
		let expected_len = (fw as usize).saturating_mul(fh as usize).saturating_mul(4);
		let can_blit_1to1 = !self.chrome_dirty
			&& !status_changed
			&& rgba.len() == expected_len
			&& self.surface.len() == (self.w as usize).saturating_mul(self.h as usize).saturating_mul(4)
			&& self.canvas_rect.is_some_and(|r| {
				let rx = r.x.round();
				let ry = r.y.round();
				let rw = r.w.round();
				let rh = r.h.round();
				rx >= 0.0
					&& ry >= 0.0
					&& rw == fw as f32
					&& rh == fh as f32
					&& (rx as u32).saturating_add(fw) <= self.w
					&& (ry as u32).saturating_add(fh) <= self.h
			});
		// Fast path: when chrome layout/status are clean and the canvas maps 1:1 into surface,
		// blit the guest frame straight into the persistent surface with fused opaque alpha fixup.
		if can_blit_1to1 {
			let r = self.canvas_rect.unwrap();
			let rx = r.x.round() as usize;
			let ry = r.y.round() as usize;
			let row_bytes = (fw as usize) * 4;
			let dst_stride = (self.w as usize) * 4;
			let dx = rx * 4;
			for row in 0..fh as usize {
				let src_off = row * row_bytes;
				let dst_off = (ry + row) * dst_stride + dx;
				let src_row = &rgba[src_off..src_off + row_bytes];
				let dst_row = &mut self.surface[dst_off..dst_off + row_bytes];
				for (dp, sp) in dst_row.chunks_exact_mut(4).zip(src_row.chunks_exact(4)) {
					dp[0] = sp[0];
					dp[1] = sp[1];
					dp[2] = sp[2];
					dp[3] = 255;
				}
			}
			self.last_fw = fw;
			self.last_fh = fh;
			self.canvas_dirty_in_dom = true;
			return (&self.surface, self.last_timings);
		}
		if status_changed {
			if let Some(m) = self.msg {
				m.set_text(status);
			}
			self.last_msg = status.to_string();
			self.chrome_dirty = true;
		}
		if self.canvas_dirty_in_dom || fw != self.last_fw || fh != self.last_fh || rgba != self.last_rgba.as_slice() {
			self.last_fw = fw;
			self.last_fh = fh;
			self.last_rgba.resize(rgba.len(), 0);
			let n = (rgba.len() / 4) * 4;
			for (dp, sp) in self.last_rgba[..n].chunks_exact_mut(4).zip(rgba[..n].chunks_exact(4)) {
				dp[0] = sp[0];
				dp[1] = sp[1];
				dp[2] = sp[2];
				dp[3] = 255;
			}
			if n < rgba.len() {
				self.last_rgba[n..].copy_from_slice(&rgba[n..]);
			}
			self.canvas.canvas_put(&self.last_rgba, self.last_fw, self.last_fh);
			self.canvas_dirty_in_dom = false;
		}
		self.last_timings = dom::render_into(&mut self.surface, self.w, self.h);
		self.canvas_rect = self.canvas.rect();
		self.chrome_dirty = false;
		(&self.surface, self.last_timings)
	}

	/// The canvas box in page pixels.
	pub fn canvas_rect(&self) -> Option<dom::HtmlRect> {
		self.canvas.rect()
	}
}
