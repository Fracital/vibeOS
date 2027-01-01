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

const EMBEDDED_UI_JS: &str = include_str!(concat!(env!("OUT_DIR"), "/embedded-ui/vibebox-ui.mjs"));
const EMBEDDED_UI_CSS: &str = include_str!(concat!(env!("OUT_DIR"), "/embedded-ui/vibebox-ui.css"));
const EMBEDDED_SHELL_HTML: &str = include_str!("../../ui-js/shell.html");

include!(concat!(env!("OUT_DIR"), "/embedded-ui/public_assets.rs"));

/// Extracts embedded UI icons, web fonts, and boot splash/cursor assets into `dir`.
fn extract_embedded_public_assets(dir: &Path) {
	for &(rel, bytes) in EMBEDDED_PUBLIC_ASSETS {
		let dst = dir.join(rel);
		let ok = std::fs::metadata(&dst).is_ok_and(|m| m.len() == bytes.len() as u64);
		if !ok {
			if let Some(parent) = dst.parent() {
				let _ = std::fs::create_dir_all(parent);
			}
			let _ = std::fs::write(&dst, bytes);
		}
	}
}

/// Materializes embedded UI icons, web fonts, and boot splash/cursor assets into `dir` when running outside a repo checkout.
pub(crate) fn ensure_embedded_public_assets(dir: &Path) {
	static EXTRACTED: OnceLock<()> = OnceLock::new();
	let _ = EXTRACTED.get_or_init(|| extract_embedded_public_assets(dir));
}

fn ui_js() -> PathBuf {
	crate::repo_root().join("rust/crates/vibe-box/ui-js")
}

fn public_root() -> PathBuf {
	let repo_pub = crate::repo_root().join("public");
	if repo_pub.is_dir() {
		return repo_pub;
	}
	let fallback = bundle_dir().join("public");
	let _ = std::fs::create_dir_all(&fallback);
	ensure_embedded_public_assets(&fallback);
	fallback
}

fn write_if_changed(path: &Path, content: &str) -> Result<(), String> {
	let needs_write = match std::fs::metadata(path) {
		Ok(m) if m.len() == content.len() as u64 => std::fs::read_to_string(path).map(|s| s != content).unwrap_or(true),
		_ => true,
	};
	if needs_write {
		std::fs::write(path, content).map_err(|e| format!("{}: {e}", path.display()))?;
	}
	Ok(())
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
	let ui = ui_js();
	let has_repo_ui = ui.join("bundle.mjs").is_file() && crate::repo_root().join("src/dom").is_dir();
	if !has_repo_ui {
		std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
		write_if_changed(&js, EMBEDDED_UI_JS)?;
		write_if_changed(&css, EMBEDDED_UI_CSS)?;
		return Ok((js, css));
	}
	let built = mtime(&js).min(mtime(&css));
	let stale = match built {
		None => true,
		Some(b) => {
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
		match std::process::Command::new("node").arg(ui.join("bundle.mjs")).arg(&dir).current_dir(crate::repo_root()).output() {
			Ok(out) if out.status.success() => {
				println!("[vibebox] {} ({:.0} ms)", String::from_utf8_lossy(&out.stdout).trim(), t.elapsed().as_secs_f64() * 1e3);
			}
			Ok(out) => {
				return Err(format!("ui-js/bundle.mjs failed:\n{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)));
			}
			Err(_) => {
				std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
				write_if_changed(&js, EMBEDDED_UI_JS)?;
				write_if_changed(&css, EMBEDDED_UI_CSS)?;
			}
		}
	}
	Ok((js, css))
}

/// The document: ui-js/shell.html with the bundled stylesheet inline (vibe-html loads URLs only
/// under the document root, public/, and the bundle lives in the cache), adapted to the live
/// desktop GTK/XFCE theme with a transparent root canvas and native GTK4 window chrome.
fn document(css: &Path, theme: &crate::theme::ThemeInfo) -> Result<String, String> {
	let shell_path = ui_js().join("shell.html");
	let shell = if shell_path.is_file() {
		std::fs::read_to_string(&shell_path).map_err(|e| format!("ui-js/shell.html: {e}"))?
	} else {
		EMBEDDED_SHELL_HTML.to_string()
	};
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
		"app.launch" => {
			let app_id = a.get("appId").and_then(|v| v.as_str()).unwrap_or("").trim();
			if app_id.is_empty() {
				return "{\"ok\":false,\"error\":\"empty appId\"}".to_string();
			}
			let key = app_id.to_ascii_lowercase();
			let local_bins: &[&str] = match key.as_str() {
				"vscode" | "visual studio code" | "code" => &["code"],
				"vesktop" | "discord" => &["vesktop", "discord"],
				"prism" | "prism-launcher" | "prismlauncher" | "game-minecraft-launcher" | "minecraft" => &["prismlauncher"],
				"antigravity" => &["antigravity"],
				"cursor" => &["cursor"],
				"claude" => &["claude-desktop", "claude"],
				"opencode" => &["opencode"],
				"iexplore" | "internet-explorer" | "vapp-internet-explorer" | "msedge" | "edge" | "browser" => {
					return ok(std::process::Command::new("xdg-open").arg("https://www.google.com").spawn().map(|_| ()));
				}
				_ => &[],
			};
			for bin in local_bins {
				if std::process::Command::new(bin).spawn().is_ok() {
					return "{\"ok\":true}".to_string();
				}
			}
			let mut encoded = String::with_capacity(app_id.len());
			for b in app_id.bytes() {
				if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
					encoded.push(b as char);
				} else {
					encoded.push_str(&format!("%{b:02X}"));
				}
			}
			let url = format!("https://vibeos.fracit.al/?app={encoded}");
			ok(std::process::Command::new("xdg-open").arg(url).spawn().map(|_| ()))
		}
		_ => format!("{{\"ok\":false,\"error\":{}}}", json::quote(&format!("unknown host call {name}"))),
	}
}

fn seamless_host_call(
	name: &str,
	arg: &str,
	registry: &crate::seamless_host::HostShortcutRegistry,
) -> String {
	let parsed = json::parse(arg).unwrap_or(json::Json::Null);
	match name {
		"seamless.monitors" => {
			let b = crate::seamless_host::query_monitors();
			format!(
				"{{\"ok\":true,\"x\":{},\"y\":{},\"width\":{},\"height\":{},\"monitorCount\":{}}}",
				b.x, b.y, b.width, b.height, b.monitor_count
			)
		}
		"seamless.windows" => {
			let wins = crate::seamless_host::discover_x11_windows(None);
			let mut out = String::from("{\"ok\":true,\"windows\":[");
			for (i, w) in wins.iter().enumerate() {
				if i > 0 {
					out.push(',');
				}
				out.push_str(&format!(
					"{{\"hostWid\":{},\"title\":{},\"x\":{},\"y\":{},\"w\":{},\"h\":{},\"flags\":{}}}",
					w.host_wid,
					json::quote(&w.title),
					w.x,
					w.y,
					w.w,
					w.h,
					w.flags
				));
			}
			out.push_str("]}");
			out
		}
		"seamless.shortcuts" => {
			let mut out = String::from("{\"ok\":true,\"shortcuts\":[");
			for (i, sc) in registry.list().iter().enumerate() {
				if i > 0 {
					out.push(',');
				}
				out.push_str(&format!(
					"{{\"id\":{},\"name\":{},\"exec\":{},\"icon\":{}}}",
					json::quote(&sc.id),
					json::quote(&sc.name),
					json::quote(&sc.exec),
					json::quote(&sc.icon)
				));
			}
			out.push_str("]}");
			out
		}
		"seamless.launch" => {
			let target = parsed
				.get("target")
				.and_then(|v| v.as_str())
				.or_else(|| parsed.get("id").and_then(|v| v.as_str()))
				.unwrap_or("");
			let normalized = if target.starts_with(crate::seamless_host::HOST_EXEC_PREFIX) {
				target.to_string()
			} else {
				format!("{}{}", crate::seamless_host::HOST_EXEC_PREFIX, target)
			};
			match registry.launch(&normalized) {
				Ok(pid) => format!("{{\"ok\":true,\"pid\":{pid}}}"),
				Err(e) => format!("{{\"ok\":false,\"error\":{}}}", json::quote(&e)),
			}
		}
		"seamless.takeover" => {
			let enabled = parsed.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
			let id = parsed.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
			glib::MainContext::default().invoke(move || {
				windows::set_seamless_takeover(&id, enabled);
			});
			format!("{{\"ok\":true,\"enabled\":{enabled}}}")
		}
		"seamless.windowAction" => {
			let action = parsed.get("action").and_then(|v| v.as_str()).unwrap_or("");
			let wid = parsed.get("wid").and_then(|v| v.as_f64()).unwrap_or(0.0) as u64;
			if wid == 0 {
				return "{\"ok\":false,\"error\":\"missing wid\"}".to_string();
			}
			let ok = match action {
				"focus" => crate::seamless_host::focus_x11_window(wid),
				"minimize" => crate::seamless_host::minimize_x11_window(wid),
				"maximize" => crate::seamless_host::maximize_x11_window(wid),
				"restore" => crate::seamless_host::restore_x11_window(wid),
				"close" => crate::seamless_host::close_x11_window(wid),
				"moveResize" => {
					let x = parsed.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0) as i32;
					let y = parsed.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0) as i32;
					let w = parsed.get("w").and_then(|v| v.as_f64()).unwrap_or(1.0) as i32;
					let h = parsed.get("h").and_then(|v| v.as_f64()).unwrap_or(1.0) as i32;
					crate::seamless_host::move_resize_x11_window(wid, x, y, w, h)
				}
				_ => return format!("{{\"ok\":false,\"error\":{}}}", json::quote(&format!("unknown action {action}"))),
			};
			format!("{{\"ok\":{ok}}}")
		}
		_ => format!("{{\"ok\":false,\"error\":{}}}", json::quote(&format!("unknown host call {name}"))),
	}
}

pub fn run(profile: Option<String>) -> Result<(), String> {
	crate::check_graphical_display("vibebox gui")?;
	let desktop_theme = crate::theme::detect_desktop_theme();
	let (js, css) = ensure_bundle()?;
	let html = document(&css, &desktop_theme)?;
	let _ = native::paths::ensure();
	let data = data_dir();
	std::fs::create_dir_all(&data).map_err(|e| format!("{}: {e}", data.display()))?;

	let app_cell: Arc<OnceLock<AppHandle>> = Arc::new(OnceLock::new());
	let machines = Arc::new(vm::Machines::new(app_cell.clone()));
	let mut hosts: Vec<(String, HostFn)> = Vec::new();
	for name in ["vm.start", "vm.keys", "vm.mouse", "vm.wheel", "vm.type", "vm.pause", "vm.reset", "vm.acpi", "vm.engine", "vm.save", "vm.restore", "vm.screenshot", "vm.stop", "vm.mute", "vm.resize", "vm.profiler", "vm.seamless", "vm.splashHold"] {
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
	for name in ["fs.mkdir", "fs.writeFile", "fs.open", "app.launch"] {
		let n = name.to_string();
		hosts.push((name.into(), Box::new(move |arg: &str| fs_host(&n, arg))));
	}
	{
		let shortcut_registry = Arc::new(crate::seamless_host::HostShortcutRegistry::scan_system());
		for name in [
			"seamless.monitors",
			"seamless.windows",
			"seamless.shortcuts",
			"seamless.launch",
			"seamless.takeover",
			"seamless.windowAction",
		] {
			let n = name.to_string();
			let reg = shortcut_registry.clone();
			hosts.push((
				name.into(),
				Box::new(move |arg: &str| seamless_host_call(&n, arg, &reg)),
			));
		}
	}

	let mut spec = AppSpec::new("vibebox", public_root(), html);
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
			gtk::Window::set_default_icon_name("vibebox");
			spec.dpr = native::window::display_dpr();
			// hold the application while the UI opens its first window
			let hold = gapp.hold();
			match native::spawn(spec) {
				Ok(app) => {
					let _ = app_cell.set(app.clone());
					windows::install(app.clone(), gapp.clone(), desktop_theme.clone());
					app.post("open", &format!("{{\"profile\":{}}}", profile.as_deref().map(json::quote).unwrap_or_else(|| "null".into())));
					// released once the manager window exists; the last window closing quits
					let gapp_check = gapp.clone();
					glib::timeout_add_local_once(std::time::Duration::from_secs(10), move || {
						let has_win = windows::has_any_window();
						if !has_win {
							eprintln!("vibebox: timed out waiting for manager window to open after 10s");
							gapp_check.quit();
						}
						drop(hold);
					});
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
	machines.stop_all();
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

#[cfg(test)]
mod tests {
	use super::*;
	use std::time::{Duration, Instant};

	fn save_premul_png(path: &Path, w: u32, h: u32, rgba: &[u8]) {
		if let Some(parent) = path.parent() {
			let _ = std::fs::create_dir_all(parent);
		}
		let mut out = Vec::new();
		{
			let mut enc = png::Encoder::new(&mut out, w, h);
			enc.set_color(png::ColorType::Rgba);
			enc.set_depth(png::BitDepth::Eight);
			let mut wr = enc.write_header().expect("png header");
			// Un-premultiply for PNG inspection
			let mut straight = vec![0u8; rgba.len()];
			for (d, s) in straight.chunks_exact_mut(4).zip(rgba.chunks_exact(4)) {
				let a = s[3] as u32;
				if a == 0 {
					d.copy_from_slice(&[0, 0, 0, 0]);
				} else if a == 255 {
					d.copy_from_slice(s);
				} else {
					d[0] = ((s[0] as u32 * 255) / a).min(255) as u8;
					d[1] = ((s[1] as u32 * 255) / a).min(255) as u8;
					d[2] = ((s[2] as u32 * 255) / a).min(255) as u8;
					d[3] = s[3];
				}
			}
			wr.write_image_data(&straight).expect("png data");
		}
		std::fs::write(path, &out).expect("write png");
	}

	fn band_has_non_uniform_pixels(rgba: &[u8], w: u32, y0: u32, y1: u32) -> bool {
		let mut first: Option<[u8; 3]> = None;
		for y in y0..y1 {
			for x in 0..w {
				let i = ((y * w + x) * 4) as usize;
				if i + 3 >= rgba.len() {
					continue;
				}
				let rgb = [rgba[i], rgba[i + 1], rgba[i + 2]];
				match first {
					None => first = Some(rgb),
					Some(f) if f != rgb => return true,
					_ => {}
				}
			}
		}
		false
	}

	fn band_has_bright_pixels(rgba: &[u8], w: u32, y0: u32, y1: u32) -> bool {
		for y in y0..y1 {
			for x in 0..w {
				let i = ((y * w + x) * 4) as usize;
				if i + 3 >= rgba.len() {
					continue;
				}
				if rgba[i] > 80 || rgba[i + 1] > 80 || rgba[i + 2] > 80 {
					return true;
				}
			}
		}
		false
	}

	fn run_tiny10_headless(dpr: f32, out_png: Option<&Path>) {
		let theme = crate::theme::resolve_theme_name("Arc-Dark");
		let (js, css) = ensure_bundle().expect("ensure_bundle");
		let html = document(&css, &theme).expect("document");
		let temp_storage = std::env::temp_dir().join(format!("vbui-tiny10-test-dpr-{}", (dpr * 10.0) as u32));
		let _ = std::fs::remove_dir_all(&temp_storage);
		std::fs::create_dir_all(&temp_storage).expect("storage dir");

		let app_cell: Arc<OnceLock<AppHandle>> = Arc::new(OnceLock::new());
		let started_vm_id: Arc<OnceLock<String>> = Arc::new(OnceLock::new());
		let machines = Arc::new(vm::Machines::new(app_cell.clone()));
		let mut hosts: Vec<(String, HostFn)> = Vec::new();
		for name in ["vm.start", "vm.keys", "vm.mouse", "vm.wheel", "vm.type", "vm.pause", "vm.reset", "vm.acpi", "vm.engine", "vm.save", "vm.restore", "vm.screenshot", "vm.stop", "vm.mute", "vm.resize", "vm.splashHold"] {
			let m = machines.clone();
			let n = name.to_string();
			let vid = started_vm_id.clone();
			hosts.push((
				name.into(),
				Box::new(move |arg: &str| {
					if n == "vm.start" {
						if let Some(id) = json::parse(arg).ok().and_then(|j| j.get("vmId").and_then(json::Json::as_str).map(str::to_string)) {
							let _ = vid.set(id);
						}
					}
					m.host(&n, arg)
				}),
			));
		}
		for name in ["win.open", "win.title", "win.icon", "win.focus", "win.minimize", "win.maximize", "win.fullscreen", "win.modal", "win.transient", "win.keepAbove", "win.hints", "win.moveBy", "win.menu", "win.popup", "win.beginMove", "win.beginResize"] {
			hosts.push((name.into(), Box::new(|_arg: &str| "{}".to_string())));
		}
		for name in ["fs.mkdir", "fs.writeFile", "fs.open", "app.launch"] {
			let n = name.to_string();
			hosts.push((name.into(), Box::new(move |arg: &str| fs_host(&n, arg))));
		}

		let frame_count: Arc<std::sync::atomic::AtomicU64> = Arc::new(std::sync::atomic::AtomicU64::new(0));
		let fc_c = frame_count.clone();

		let mut spec = AppSpec::new("vibebox-test", public_root(), html);
		spec.scripts = vec![js];
		spec.width = PAGE_W;
		spec.height = PAGE_H;
		spec.dpr = dpr;
		spec.main_view = false;
		spec.hosts = hosts;
		spec.storage_dir = Some(temp_storage.clone());
		spec.on_event = Some(Arc::new(move |ev: AppEvent| {
			if let AppEvent::Frame { ref view } = ev {
				if view == "vo-window-2" {
					fc_c.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
				}
			}
		}));

		let app = native::spawn(spec).expect("spawn native app");
		let _ = app_cell.set(app.clone());
		app.post("open", "{\"profile\":\"tiny10\"}");

		let deadline = Instant::now() + Duration::from_secs(20);
		let mut resized_at: Option<Instant> = None;
		let mut frames_at_resize = 0u64;
		while Instant::now() < deadline {
			let views = app.views();
			if let Some((_, _, _, vw, vh)) = views.iter().find(|(id, ..)| id == "vo-window-2") {
				let fc = frame_count.load(std::sync::atomic::Ordering::Relaxed);
				if *vw >= 1020.0 && *vh >= 810.0 {
					if resized_at.is_none() {
						resized_at = Some(Instant::now());
						frames_at_resize = fc;
					}
					if resized_at.unwrap().elapsed() >= Duration::from_millis(500) && fc >= frames_at_resize + 3 {
						break;
					}
				}
			}
			std::thread::sleep(Duration::from_millis(50));
		}

		let views = app.views();
		let (_, vx, vy, vw, vh) = views.iter().find(|(id, ..)| id == "vo-window-2").cloned().expect("vo-window-2 view");
		assert_eq!(vx, 4096.0, "vo-window-2 must stay pinned at slot 1 x");
		assert_eq!(vy, 0.0, "vo-window-2 must stay pinned at slot 1 y");
		assert!(vw >= 1020.0 && vh >= 810.0, "vo-window-2 view did not resize to fit tiny10 + chrome (got {vw}x{vh})");

		let frame = app.view_frame("vo-window-2").expect("vo-window-2 frame");
		assert_eq!(frame.w, (vw * dpr).round() as u32, "frame width mismatch at dpr={dpr}");
		assert_eq!(frame.h, (vh * dpr).round() as u32, "frame height mismatch at dpr={dpr}");

		let menu_h = (24.0 * dpr).round() as u32;
		let status_y = frame.h.saturating_sub(menu_h);
		assert!(band_has_non_uniform_pixels(&frame.rgba, frame.w, 0, menu_h), "menubar band is blank at dpr={dpr}");
		assert!(band_has_bright_pixels(&frame.rgba, frame.w, menu_h, status_y), "desktop band is solid black at dpr={dpr}");
		assert!(band_has_non_uniform_pixels(&frame.rgba, frame.w, status_y, frame.h), "statusbar band is blank/missing at dpr={dpr}");

		if let Some(path) = out_png {
			save_premul_png(path, frame.w, frame.h, &frame.rgba);
		}

		// Verify vm.resize host call validates and forwards to running machine.
		let vm_id = started_vm_id.get().expect("vm.start vmId");
		let invalid = machines.host("vm.resize", &format!("{{\"vmId\":{},\"width\":0,\"height\":0}}", json::quote(vm_id)));
		assert!(invalid.contains("\"ok\":false"), "vm.resize 0x0 should fail: {invalid}");
		let valid = machines.host("vm.resize", &format!("{{\"vmId\":{},\"width\":800,\"height\":600}}", json::quote(vm_id)));
		assert!(valid.contains("\"ok\":true"), "vm.resize 800x600 should succeed: {valid}");

		machines.stop_all();
		app.quit();
		drop(machines);
		let _ = std::fs::remove_dir_all(&temp_storage);
	}

	#[test]
	fn embedded_public_assets_include_vibedos_boot_splashes() {
		let dir = std::env::temp_dir().join(format!("vbui-embedded-boot-test-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&dir);
		std::fs::create_dir_all(&dir).expect("temp dir");
		extract_embedded_public_assets(&dir);
		let required = [
			"vibedos-boot/winxp-boot.png",
			"vibedos-boot/winxp-fade.png",
			"vibedos-boot/winxp-bar.png",
			"vibedos-boot/vista-boot.png",
			"vibedos-boot/vista-fade.png",
			"vibedos-boot/vista-bar.png",
			"vibedos-boot/win7-starting-windows.png",
			"vibedos-boot/win7-copyright.png",
			"vibedos-boot/win7-activity.png",
			"vibedos-boot/win81-winlogo3n.png",
			"vibedos-boot/win81-spinner.png",
			"vibedos-boot/win11-winlogo3n.png",
			"vibedos-boot/win11-spinner.png",
			"vibedos-boot/reactos-boot.png",
			"vibedos-boot/reactos-bar.png",
			"vibedos-boot/dsl-boot.png",
			"vibedos-boot/msdos710-boot.png",
			"vibedos-boot/win2k-logo.png",
			"vibedos-boot/winnt4-logo.png",
			"vibedos-boot/winnt35-logo.png",
			"vibedos-boot/winnt31-logo.png",
			"vibedos-boot/winme-logo.png",
			"vibedos-boot/win98-logo.png",
			"vibedos-boot/win95-logo.png",
			"vibedos-boot/win31-logo.png",
			"vibedos-boot/win30-logo.png",
			"vibedos-boot/win203-logo.png",
			"vibedos-boot/win101-logo.png",
		];
		for rel in required {
			let p = dir.join(rel);
			let bytes = std::fs::read(&p).unwrap_or_else(|e| panic!("missing embedded asset {rel}: {e}"));
			assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"), "{rel} is not a valid PNG");
		}
		assert!(dir.join("vibedos-boot/cursors-xp").is_dir(), "cursor subdir missing from embedded assets");
		let _ = std::fs::remove_dir_all(&dir);
	}

	#[test]
	#[ignore]
	fn vbui_tiny10_renders_menubar_desktop_and_statusbar_dpr1_and_dpr2() {
		let save_dir = std::env::var_os("VIBEBOX_SAVE_TEST_PNG").map(PathBuf::from);
		let p1 = save_dir.as_ref().map(|d| d.join("tiny10_dpr1.png"));
		let p2 = save_dir.as_ref().map(|d| d.join("tiny10_dpr2.png"));
		run_tiny10_headless(1.0, p1.as_deref());
		run_tiny10_headless(2.0, p2.as_deref());
	}
}
