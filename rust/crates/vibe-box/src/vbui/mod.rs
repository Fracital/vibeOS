//! `vibebox` with no arguments: vibeBox's own interface, the browser vibeBox (src/dom/vibebox:
//! manager, VM windows, settings, wizard, dialogs, the perf overlay) running unchanged in the
//! vibeNative runtime (crate::native: a V8 isolate on its own thread drawing through vibe-html).
//! ui-js/bundle.mjs bundles it, with shims for what only the page has; this module gives it its
//! host calls (vm.* for the machines, win.* for the host windows, fs.* for the VM folders) and
//! the GTK windows its views show in.
//!
//! ```text
//! vibebox                    the manager
//! vibebox gui winxp          the manager with Windows XP selected and started
//! ```

mod json;
mod vm;
mod windows;

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::SystemTime;

use gtk4 as gtk;
use gtk::prelude::*;
use gtk::{gio, glib};

use crate::native::{self, AppEvent, AppHandle, AppSpec, HostFn};

/// The page lays the windows out in slots of this viewport (ui-js/shims/nativeDesktop.ts: four
/// slots of 4096 x 2400 per row, two rows).
const PAGE_W: u32 = 4 * 4096;
const PAGE_H: u32 = 2 * 2400;

fn ui_js() -> PathBuf {
	Path::new(env!("CARGO_MANIFEST_DIR")).join("ui-js")
}

fn bundle_dir() -> PathBuf {
	let base = std::env::var_os("XDG_CACHE_HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".cache"));
	base.join("vibebox/ui")
}

/// vibeBox's per-user settings (the VM list in localStorage, saved machine states):
/// <vibeOS root>/home/<user>/.config/vibebox, the same folder vibeBox uses inside native vibeOS.
pub fn data_dir() -> PathBuf {
	native::paths::vibebox_config_dir()
}

fn mtime(p: &Path) -> Option<SystemTime> {
	std::fs::metadata(p).and_then(|m| m.modified()).ok()
}

/// Rebuilds the UI bundle when it is missing or older than one of its inputs (inputs.txt lists
/// them; stat-ing short-circuits on the first newer file without allocating a `Vec<PathBuf>`).
fn ensure_bundle() -> Result<(PathBuf, PathBuf), String> {
	let dir = bundle_dir();
	let (js, css) = (dir.join("vibebox-ui.mjs"), dir.join("vibebox-ui.css"));
	let built = mtime(&js).min(mtime(&css));
	let stale = match built {
		None => true,
		Some(b) => {
			let ui = ui_js();
			let meta_stale = [ui.join("bundle.mjs"), ui.join("shell.html")]
				.iter()
				.any(|p| mtime(p).map(|m| m > b).unwrap_or(true));
			meta_stale
				|| std::fs::read_to_string(dir.join("inputs.txt"))
					.map(|s| {
						let mut any_input = false;
						let newer = s.lines().filter(|l| !l.is_empty()).any(|l| {
							any_input = true;
							mtime(Path::new(l)).map(|m| m > b).unwrap_or(true)
						});
						!any_input || newer
					})
					.unwrap_or(true)
		}
	};
	if stale {
		let t = std::time::Instant::now();
		let out = std::process::Command::new("node").arg(ui_js().join("bundle.mjs")).arg(&dir).current_dir(crate::repo_root()).output().map_err(|e| format!("node (to bundle the vibeBox UI): {e}"))?;
		if !out.status.success() {
			return Err(format!("ui-js/bundle.mjs failed:\n{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)));
		}
		println!("[vibebox] {} ({:.0} ms)", String::from_utf8_lossy(&out.stdout).trim(), t.elapsed().as_secs_f64() * 1e3);
	}
	Ok((js, css))
}

/// The document: ui-js/shell.html with the bundled stylesheet inline (vibe-html loads URLs only
/// under the document root, public/, and the bundle lives in the cache), adapted to the live
/// desktop GTK/XFCE theme with a transparent root canvas and native GTK4 window chrome.
fn document(css: &Path, theme: &crate::theme::ThemeInfo) -> Result<String, String> {
	let shell = std::fs::read_to_string(ui_js().join("shell.html")).map_err(|e| format!("ui-js/shell.html: {e}"))?;
	// Apply theme replacements on the tiny shell.html first so we do not scan the ~430 KB CSS 5 times.
	let themed_shell = crate::theme::apply_to_shell_html(&shell, theme, true);
	let sheet = std::fs::read_to_string(css).map_err(|e| format!("{}: {e}", css.display()))?;
	const PLACEHOLDER: &str = "<link rel=\"stylesheet\" href=\"{{CSS}}\">";
	if let Some(pos) = themed_shell.find(PLACEHOLDER) {
		let mut out = String::with_capacity(themed_shell.len() + sheet.len() + 32);
		out.push_str(&themed_shell[..pos]);
		out.push_str("<style>\n");
		if sheet.contains("</style") {
			out.push_str(&sheet.replace("</style", "<\\/style"));
		} else {
			out.push_str(&sheet);
		}
		out.push_str("\n</style>");
		out.push_str(&themed_shell[pos + PLACEHOLDER.len()..]);
		Ok(out)
	} else {
		Ok(themed_shell)
	}
}

/// `fs.*` host calls: the manager's Show in File Manager and Create Shortcut on Desktop, on the
/// host file system inside the vibeOS root.
fn fs_host(name: &str, arg: &str) -> String {
	let a = json::parse(arg).unwrap_or(json::Json::Null);
	let path = a.get("path").and_then(|v| v.as_str()).unwrap_or("").to_string();
	let ok = |r: std::io::Result<()>| match r {
		Ok(()) => "{\"ok\":true}".to_string(),
		Err(e) => format!("{{\"ok\":false,\"error\":{}}}", json::quote(&e.to_string())),
	};
	// page paths ('/home/user/...') live under the vibeOS root natively
	let host_path = |p: &str| native::paths::resolve_write(p).unwrap_or_else(|_| native::paths::root().join(p.trim_start_matches('/')));
	match name {
		"fs.mkdir" => ok(std::fs::create_dir_all(host_path(&path))),
		"fs.writeFile" => {
			let data = a.get("data").and_then(|v| v.as_str()).unwrap_or("");
			let p = host_path(&path);
			ok(p.parent().map(std::fs::create_dir_all).unwrap_or(Ok(())).and_then(|_| std::fs::write(&p, data)))
		}
		"fs.open" => {
			let target = if path.starts_with("http://") || path.starts_with("https://") { path.clone() } else { host_path(&path).display().to_string() };
			ok(std::process::Command::new("xdg-open").arg(target).spawn().map(|_| ()))
		}
		_ => format!("{{\"ok\":false,\"error\":{}}}", json::quote(&format!("unknown host call {name}"))),
	}
}

pub fn run(profile: Option<String>) -> Result<(), String> {
	let desktop_theme = crate::theme::detect_desktop_theme();
	let (js, css) = ensure_bundle()?;
	let html = document(&css, &desktop_theme)?;
	let _ = native::paths::ensure();
	let data = data_dir();
	std::fs::create_dir_all(&data).map_err(|e| format!("{}: {e}", data.display()))?;

	let app_cell: Arc<OnceLock<AppHandle>> = Arc::new(OnceLock::new());
	let machines = Arc::new(vm::Machines::new(app_cell.clone()));
	let mut hosts: Vec<(String, HostFn)> = Vec::new();
	for name in ["vm.start", "vm.keys", "vm.mouse", "vm.wheel", "vm.type", "vm.pause", "vm.reset", "vm.acpi", "vm.engine", "vm.save", "vm.restore", "vm.screenshot", "vm.stop", "vm.mute", "vm.resize"] {
		let m = machines.clone();
		let n = name.to_string();
		hosts.push((name.into(), Box::new(move |arg: &str| m.host(&n, arg))));
	}
	for name in ["win.open", "win.title", "win.icon", "win.focus", "win.minimize", "win.maximize", "win.fullscreen", "win.modal", "win.transient", "win.keepAbove", "win.hints", "win.moveBy", "win.menu", "win.popup", "win.beginMove", "win.beginResize"] {
		let n = name.to_string();
		hosts.push((
			name.into(),
			Box::new(move |arg: &str| {
				let (n, arg) = (n.clone(), arg.to_string());
				// GTK is single threaded: the call runs on the window thread, the UI does not wait
				glib::MainContext::default().invoke(move || windows::host(&n, &json::parse(&arg).unwrap_or(json::Json::Null)));
				"{}".to_string()
			}),
		));
	}
	for name in ["fs.mkdir", "fs.writeFile", "fs.open"] {
		let n = name.to_string();
		hosts.push((name.into(), Box::new(move |arg: &str| fs_host(&n, arg))));
	}

	let mut spec = AppSpec::new("vibebox", crate::repo_root().join("public"), html);
	spec.scripts = vec![js];
	spec.width = PAGE_W;
	spec.height = PAGE_H;
	spec.main_view = false;
	spec.hosts = hosts;
	spec.storage_dir = Some(data.clone());
	spec.on_event = Some(Arc::new(|ev: AppEvent| {
		glib::MainContext::default().invoke(move || windows::event(ev));
	}));

	let gtk_app = gtk::Application::builder().application_id("al.fracit.vibebox.ui").flags(gio::ApplicationFlags::NON_UNIQUE).build();
	let started = std::cell::Cell::new(false);
	{
		let (app_cell, profile, desktop_theme) = (app_cell.clone(), profile.clone(), desktop_theme.clone());
		let spec = std::cell::RefCell::new(Some(spec));
		gtk_app.connect_activate(move |gapp| {
			if started.replace(true) {
				return;
			}
			let Some(mut spec) = spec.borrow_mut().take() else { return };
			spec.dpr = native::window::display_dpr();
			// hold the application while the UI opens its first window
			let hold = gapp.hold();
			match native::spawn(spec) {
				Ok(app) => {
					let _ = app_cell.set(app.clone());
					windows::install(app.clone(), gapp.clone(), desktop_theme.clone());
					app.post("open", &format!("{{\"profile\":{}}}", profile.as_deref().map(json::quote).unwrap_or_else(|| "null".into())));
					// released once the manager window exists; the last window closing quits
					glib::timeout_add_local_once(std::time::Duration::from_secs(10), move || drop(hold));
					// VIBEBOX_UI_EVAL=script.js[:SECONDS] runs a script in the UI once it is up (default
					// 3 s), for probing the DOM and layout while comparing with the browser
					if let Some(spec) = std::env::var("VIBEBOX_UI_EVAL").ok() {
						let (path, secs) = match spec.rsplit_once(':') {
							Some((p, s)) if s.parse::<f64>().is_ok() => (p.to_string(), s.parse::<f64>().unwrap_or(3.0)),
							_ => (spec.clone(), 3.0),
						};
						let app = app.clone();
						glib::timeout_add_local_once(std::time::Duration::from_secs_f64(secs), move || match std::fs::read_to_string(&path) {
							Ok(code) => app.eval(&code),
							Err(e) => eprintln!("vibebox: VIBEBOX_UI_EVAL {path}: {e}"),
						});
					}
				}
				Err(e) => {
					eprintln!("vibebox: {e}");
					gapp.quit();
				}
			}
		});
	}
	gtk_app.run_with_args::<&str>(&[]);
	if let Some(app) = app_cell.get() {
		app.quit();
	}
	drop(machines);
	Ok(())
}

/// PNG bytes of a frame (the engines' R, G, B, unused u32 pixels), for screenshots the UI shows.
pub fn png_bytes(w: u32, h: u32, px: &[u32]) -> Result<Vec<u8>, String> {
	let mut out = Vec::new();
	{
		let mut enc = png::Encoder::new(&mut out, w, h);
		enc.set_color(png::ColorType::Rgba);
		enc.set_depth(png::BitDepth::Eight);
		let mut wr = enc.write_header().map_err(|e| e.to_string())?;
		let bytes: Vec<u8> = px.iter().flat_map(|p| (p | 0xFF00_0000).to_le_bytes()).collect();
		wr.write_image_data(&bytes).map_err(|e| e.to_string())?;
	}
	Ok(out)
}

/// Base64 for the PNG screenshots and saved states that cross the host-call boundary as strings.
pub mod b64 {
	const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

	pub fn encode(b: &[u8]) -> String {
		let mut s = String::with_capacity(b.len().div_ceil(3) * 4);
		for c in b.chunks(3) {
			let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
			s.push(T[(n >> 18) as usize & 63] as char);
			s.push(T[(n >> 12) as usize & 63] as char);
			s.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
			s.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
		}
		s
	}

	pub fn decode(s: &str) -> Option<Vec<u8>> {
		let val = |c: u8| T.iter().position(|&t| t == c).map(|p| p as u32);
		let b: Vec<u8> = s.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
		if b.len() % 4 != 0 {
			return None;
		}
		let mut out = Vec::with_capacity(b.len() / 4 * 3);
		for q in b.chunks(4) {
			let mut n = 0u32;
			let mut pad = 0;
			for &c in q {
				n <<= 6;
				if c == b'=' {
					pad += 1;
				} else {
					n |= val(c)?;
				}
			}
			out.push((n >> 16) as u8);
			if pad < 2 {
				out.push((n >> 8) as u8);
			}
			if pad < 1 {
				out.push(n as u8);
			}
		}
		Some(out)
	}
}
