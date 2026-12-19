//! `vibebox native ...`: run a script app on the vibeNative runtime headless (PNG, timings) or
//! in a GTK window, and bundle TypeScript entries for it.
//!
//! ```text
//! vibebox native run app.ts [--css a.css] [--root DIR] [--size 1280x800] [--png out.png]
//!     [--frames N] [--ms N] [--eval CODE] [--click X,Y] [--type TEXT] [--window] [--bench]
//! vibebox native bundle entry.ts out.js [--alias module=shim.ts]...
//! ```

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{AppEvent, AppSpec, Input, Mods, shell_html, spawn};

pub fn bundle_dir() -> PathBuf {
	let base = std::env::var_os("XDG_CACHE_HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".cache"));
	base.join("vibebox/native")
}

fn mtime(p: &Path) -> Option<std::time::SystemTime> {
	std::fs::metadata(p).and_then(|m| m.modified()).ok()
}

/// Bundles `entry` into `out` (and out.css) with native/bundle.mjs when it is missing or older
/// than one of its inputs.
pub fn ensure_bundle(entry: &Path, out: &Path, extra: &[String]) -> Result<(), String> {
	ensure_bundle_inner(entry, out, extra, false)
}

/// Unconditionally re-bundles `entry` into `out` (and out.css) with native/bundle.mjs.
pub fn ensure_bundle_force(entry: &Path, out: &Path, extra: &[String]) -> Result<(), String> {
	ensure_bundle_inner(entry, out, extra, true)
}

fn ensure_bundle_inner(entry: &Path, out: &Path, extra: &[String], force: bool) -> Result<(), String> {
	if !force {
		let inputs = out.with_extension("inputs.txt");
		let stale = match mtime(out) {
			None => true,
			Some(b) => std::fs::read_to_string(&inputs).map(|s| s.lines().filter(|l| !l.is_empty()).any(|l| mtime(Path::new(l)).map(|m| m > b).unwrap_or(true))).unwrap_or(true),
		};
		if !stale {
			return Ok(());
		}
	}
	let script = crate::repo_root().join("rust/crates/vibe-box/native/bundle.mjs");
	let o = std::process::Command::new("node").arg(&script).arg(entry).arg(out).args(extra).current_dir(crate::repo_root()).output().map_err(|e| format!("cannot run node: {e}"))?;
	if !o.status.success() {
		return Err(format!("bundle failed:\n{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)));
	}
	eprint!("vibebox native: {}", String::from_utf8_lossy(&o.stdout));
	Ok(())
}

/// Premultiplied RGBA over white, as straight RGBA for a PNG.
pub fn over_white(px: &[u8]) -> Vec<u8> {
	let mut out = Vec::with_capacity(px.len());
	for p in px.chunks_exact(4) {
		let k = 255 - p[3] as u32;
		out.extend_from_slice(&[(p[0] as u32 + k).min(255) as u8, (p[1] as u32 + k).min(255) as u8, (p[2] as u32 + k).min(255) as u8, 255]);
	}
	out
}

pub fn save_png(path: &Path, w: u32, h: u32, rgba: &[u8]) -> Result<(), String> {
	let f = std::fs::File::create(path).map_err(|e| format!("{}: {e}", path.display()))?;
	let mut enc = png::Encoder::new(std::io::BufWriter::new(f), w, h);
	enc.set_color(png::ColorType::Rgba);
	enc.set_depth(png::BitDepth::Eight);
	let mut wr = enc.write_header().map_err(|e| e.to_string())?;
	wr.write_image_data(rgba).map_err(|e| e.to_string())
}

enum Step {
	Ms(u64),
	Frames(u32),
	Eval(String),
	Click(f32, f32),
	Move(f32, f32),
	Type(String),
	Key(String),
	Png(PathBuf),
}

fn key_code_for(c: char) -> (String, String) {
	match c {
		'\r' | '\n' => ("Enter".into(), "Enter".into()),
		'\t' => ("Tab".into(), "Tab".into()),
		' ' => (" ".into(), "Space".into()),
		c if c.is_ascii_alphabetic() => (c.to_string(), format!("Key{}", c.to_ascii_uppercase())),
		c if c.is_ascii_digit() => (c.to_string(), format!("Digit{c}")),
		c => (c.to_string(), String::new()),
	}
}

pub fn main(args: &[String]) -> Result<(), String> {
	match args.first().map(String::as_str) {
		Some("bundle") => {
			let entry = args.get(1).ok_or("usage: vibebox native bundle entry.ts out.js")?;
			let out = args.get(2).ok_or("usage: vibebox native bundle entry.ts out.js")?;
			let _ = std::fs::remove_file(out);
			ensure_bundle(Path::new(entry), Path::new(out), &args[3..])
		}
		Some("run") => run(&args[1..]),
		_ => Err("usage: vibebox native run <script> [options] | vibebox native bundle <entry> <out>".into()),
	}
}

fn run(args: &[String]) -> Result<(), String> {
	let mut script: Option<PathBuf> = None;
	let mut css: Vec<String> = Vec::new();
	let mut root = {
		let repo_pub = crate::repo_root().join("public");
		if repo_pub.is_dir() {
			repo_pub
		} else {
			let fallback = bundle_dir().join("public");
			let _ = std::fs::create_dir_all(&fallback);
			crate::vbui::ensure_embedded_public_assets(&fallback);
			fallback
		}
	};
	let (mut w, mut h) = (1280u32, 800u32);
	let mut dpr: Option<f32> = None;
	let mut steps: Vec<Step> = Vec::new();
	let mut window = false;
	let mut body = String::new();
	let mut bench = false;
	let mut hot = false;
	let mut i = 0;
	while i < args.len() {
		let a = args[i].as_str();
		let mut val = || -> Result<String, String> {
			i += 1;
			args.get(i).cloned().ok_or(format!("{a} needs a value"))
		};
		match a {
			"--css" => css.push(val()?),
			"--root" => root = PathBuf::from(val()?),
			"--body" => body = val()?,
			"--size" => {
				let v = val()?;
				let (a, b) = v.split_once('x').ok_or("--size WxH")?;
				w = a.parse().map_err(|_| "--size WxH")?;
				h = b.parse().map_err(|_| "--size WxH")?;
			}
			"--dpr" => {
				let v: f32 = val()?.parse().map_err(|_| "--dpr N")?;
				if !v.is_finite() || !(0.5..=4.0).contains(&v) {
					return Err("--dpr must be between 0.5 and 4.0".into());
				}
				dpr = Some(v);
			}
			"--ms" => steps.push(Step::Ms(val()?.parse().map_err(|_| "--ms N")?)),
			"--frames" => steps.push(Step::Frames(val()?.parse().map_err(|_| "--frames N")?)),
			"--eval" => steps.push(Step::Eval(val()?)),
			"--click" | "--move" => {
				let v = val()?;
				let (x, y) = v.split_once(',').ok_or("--click X,Y")?;
				let (x, y) = (x.parse().map_err(|_| "X,Y")?, y.parse().map_err(|_| "X,Y")?);
				steps.push(if a == "--click" { Step::Click(x, y) } else { Step::Move(x, y) });
			}
			"--type" => steps.push(Step::Type(val()?.replace("\\r", "\r").replace("\\n", "\n"))),
			"--key" => steps.push(Step::Key(val()?)),
			"--png" => steps.push(Step::Png(PathBuf::from(val()?))),
			"--window" => window = true,
			"--headless" => window = false,
			"--bench" => bench = true,
			"--hot" => hot = true,
			s if !s.starts_with("--") && script.is_none() => script = Some(PathBuf::from(s)),
			s => return Err(format!("unknown option {s}")),
		}
		i += 1;
	}
	let mut scripts = Vec::new();
	let mut hmr_entry: Option<PathBuf> = None;
	let mut hmr_out: Option<PathBuf> = None;
	let mut hmr_extra: Vec<String> = Vec::new();
	if let Some(s) = &script {
		let s = std::fs::canonicalize(s).map_err(|e| format!("{}: {e}", s.display()))?;
		if s.extension().map(|e| e == "ts" || e == "tsx").unwrap_or(false) {
			let stem = s.file_stem().unwrap().to_string_lossy().into_owned();
			let out = bundle_dir().join(format!("{stem}.js"));
			let is_desktop = s.ends_with("native/desktop/entry.ts");
			let extra: Vec<String> = if is_desktop {
				vec![
					"--define".into(),
					"__VIBEOS_NATIVE__=true".into(),
					"--define".into(),
					"import.meta.env.PUBLIC_VIBEOS_VARIANT=\"full\"".into(),
				]
			} else {
				Vec::new()
			};
			ensure_bundle(&s, &out, &extra)?;
			let sheet = out.with_extension("css");
			if std::fs::metadata(&sheet).map(|m| m.len() > 0).unwrap_or(false) {
				css.push(format!("file://{}", sheet.display()));
			}
			hmr_entry = Some(s);
			hmr_out = Some(out.clone());
			hmr_extra = extra;
			scripts.push(out);
		} else {
			hmr_out = Some(s.clone());
			scripts.push(s);
		}
	}
	let hmr = hot.then(|| super::hmr::HmrConfig::new(crate::repo_root(), hmr_entry, hmr_out, hmr_extra));
	// stylesheets outside the root (the bundle's collected CSS) go inline: the document can only
	// reach files under its root
	let mut links: Vec<String> = Vec::new();
	let mut inline = String::new();
	for c in &css {
		match c.strip_prefix("file://") {
			Some(p) => inline.push_str(&std::fs::read_to_string(p).map_err(|e| format!("{p}: {e}"))?),
			None => links.push(c.clone()),
		}
	}
	let link_refs: Vec<&str> = links.iter().map(String::as_str).collect();
	let html = if inline.is_empty() {
		shell_html(&link_refs, &body)
	} else {
		let mut s = String::with_capacity(inline.len() + body.len() + 256);
		s.push_str("<!doctype html><html><head><meta charset=\"utf-8\">");
		for c in &link_refs {
			s.push_str("<link rel=\"stylesheet\" href=\"");
			if c.contains('"') {
				s.push_str(&c.replace('"', "&quot;"));
			} else {
				s.push_str(c);
			}
			s.push_str("\">");
		}
		s.push_str("<style>");
		if inline.contains("</style") {
			s.push_str(&inline.replace("</style", "<\\/style"));
		} else {
			s.push_str(&inline);
		}
		s.push_str("</style></head><body>");
		s.push_str(&body);
		s.push_str("</body></html>");
		s
	};
	if window {
		return super::window_run(AppSpec { scripts, width: w, height: h, dpr: dpr.unwrap_or(0.0), hmr, ..AppSpec::new("native", root, html) });
	}
	let (ftx, frx) = mpsc::channel::<String>();
	let ftx = Mutex::new(ftx);
	let exited: Arc<Mutex<Option<Option<String>>>> = Arc::new(Mutex::new(None));
	let ex2 = exited.clone();
	let sink: super::EventSink = Arc::new(move |e: AppEvent| match e {
		AppEvent::Frame { view } => {
			let _ = ftx.lock().unwrap().send(view);
		}
		AppEvent::Exited(err) => *ex2.lock().unwrap() = Some(err),
		_ => {}
	});
	let t0 = Instant::now();
	let mut spec = AppSpec::new("native", root, html);
	spec.scripts = scripts;
	spec.width = w;
	spec.height = h;
	spec.dpr = dpr.unwrap_or(1.0);
	spec.hmr = hmr;
	spec.on_event = Some(sink);
	let app = spawn(spec)?;
	// the first frame
	let first = frx.recv_timeout(Duration::from_secs(30));
	let first_ms = t0.elapsed().as_secs_f64() * 1e3;
	if first.is_err() {
		if let Some(Some(e)) = exited.lock().unwrap().clone() {
			return Err(e);
		}
		return Err("no frame within 30 s".into());
	}
	eprintln!("vibebox native: first frame {first_ms:.1} ms after spawn");
	let wait_frame = |timeout: Duration| -> bool {
		while frx.try_recv().is_ok() {}
		frx.recv_timeout(timeout).is_ok()
	};
	let mut mods = Mods::default();
	for st in steps {
		match st {
			Step::Ms(ms) => std::thread::sleep(Duration::from_millis(ms)),
			Step::Frames(n) => {
				for _ in 0..n {
					wait_frame(Duration::from_millis(500));
				}
			}
			Step::Eval(code) => {
				app.eval(&code);
				wait_frame(Duration::from_millis(300));
			}
			Step::Move(x, y) => {
				app.send(Input::MouseMove { x, y });
				wait_frame(Duration::from_millis(300));
			}
			Step::Click(x, y) => {
				let t = Instant::now();
				app.send(Input::MouseMove { x, y });
				app.send(Input::MouseButton { button: 0, down: true, mods });
				app.send(Input::MouseButton { button: 0, down: false, mods });
				let got = wait_frame(Duration::from_millis(500));
				eprintln!("vibebox native: click {x},{y} -> {} {:.1} ms (app input-to-frame {:.1} ms)", if got { "frame" } else { "no change" }, t.elapsed().as_secs_f64() * 1e3, app.stats().last_input_to_frame_ms);
			}
			Step::Type(t) => {
				for c in t.chars() {
					let (key, code) = key_code_for(c);
					app.send(Input::Key { down: true, key: key.clone(), code: code.clone(), mods, repeat: false });
					app.send(Input::Key { down: false, key, code, mods, repeat: false });
				}
				wait_frame(Duration::from_millis(300));
			}
			Step::Key(k) => {
				// "Control+a", "Escape", "Shift+Tab"
				let parts: Vec<&str> = k.split('+').collect();
				mods = Mods::default();
				for p in &parts[..parts.len() - 1] {
					match *p {
						"Control" | "Ctrl" => mods.ctrl = true,
						"Shift" => mods.shift = true,
						"Alt" => mods.alt = true,
						"Meta" => mods.meta = true,
						_ => {}
					}
				}
				let last = parts[parts.len() - 1];
				let (key, code) = if last.chars().count() == 1 { key_code_for(last.chars().next().unwrap()) } else { (last.to_string(), last.to_string()) };
				app.send(Input::Key { down: true, key: key.clone(), code: code.clone(), mods, repeat: false });
				app.send(Input::Key { down: false, key, code, mods, repeat: false });
				mods = Mods::default();
				wait_frame(Duration::from_millis(300));
			}
			Step::Png(p) => {
				std::thread::sleep(Duration::from_millis(30));
				let f = app.frame().ok_or("no frame")?;
				save_png(&p, f.w, f.h, &over_white(&f.rgba))?;
				eprintln!("vibebox native: wrote {} ({}x{}, render {:.2} ms: restyle {:.2} layout {:.2} paint {:.2} raster {:.2}, {} items)", p.display(), f.w, f.h, f.render_ms, f.timings.restyle_ms, f.timings.layout_ms, f.timings.paint_ms, f.timings.raster_ms, f.timings.dl_items);
			}
		}
	}
	if bench {
		bench_app(&app, w, h, &frx);
	}
	let st = app.stats();
	eprintln!("vibebox native: {} frames, render avg {:.2} ms max {:.2} ms, input-to-frame avg {:.2} ms", st.frames, st.avg_render_ms, st.max_render_ms, st.avg_input_to_frame_ms);
	app.quit();
	Ok(())
}

/// Frame time under continuous pointer motion and the input-to-frame latency of clicks.
fn bench_app(app: &super::AppHandle, w: u32, h: u32, frx: &mpsc::Receiver<String>) {
	let mut lat = Vec::new();
	let t0 = Instant::now();
	let mut n = 0;
	while t0.elapsed() < Duration::from_secs(3) {
		let x = (n as f32 * 7.0) % w as f32;
		let y = (n as f32 * 3.0) % h as f32;
		while frx.try_recv().is_ok() {}
		let t = Instant::now();
		app.send(Input::MouseMove { x, y });
		if frx.recv_timeout(Duration::from_millis(100)).is_ok() {
			lat.push(t.elapsed().as_secs_f64() * 1e3);
		}
		n += 1;
	}
	lat.sort_by(|a, b| a.partial_cmp(b).unwrap());
	let p = |q: f64| lat.get(((lat.len() as f64 - 1.0) * q) as usize).copied().unwrap_or(0.0);
	let st = app.stats();
	eprintln!("vibebox native bench: {} moves, {} frames; move-to-frame p50 {:.2} ms p95 {:.2} ms; render avg {:.2} ms max {:.2} ms", n, lat.len(), p(0.5), p(0.95), st.avg_render_ms, st.max_render_ms);
}
