//! Live HMR (`--hot`) watcher for vibeNative (`vibebox desktop --hot` / `vibeos --hot`).
//!
//! Polls source directories every 300 ms using file mtime and size (no inotify dependency) and
//! classifies edits into CSS-only, WASM-only, CSS+WASM, or JS/TS bundle reloads:
//! - CSS-only edits hot-inject updated styles directly into the live vibe-html document without
//!   restarting the V8 isolate or losing open windows.
//! - WASM edits under `public/vibedos-wasm/*.wasm` invoke `globalThis.__vibeNativeWasmHotReload`
//!   so `vibe-hot.wasm` can hot-swap in place.
//! - JS/TS edits re-bundle via rolldown (`ensure_bundle_force`); on bundle error the error is
//!   logged and the running desktop stays alive; on success the runtime reloads live.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant, SystemTime};

use super::Input;

/// Poll interval for the mtime scanner.
pub const POLL_INTERVAL: Duration = Duration::from_millis(300);

/// One watched directory with its allowed file extensions and recursion mode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchRoot {
	pub dir: PathBuf,
	pub extensions: Vec<String>,
	pub recursive: bool,
}

impl WatchRoot {
	pub fn new(dir: PathBuf, extensions: &[&str], recursive: bool) -> Self {
		Self {
			dir,
			extensions: extensions.iter().map(|s| s.to_ascii_lowercase()).collect(),
			recursive,
		}
	}

	fn matches_ext(&self, path: &Path) -> bool {
		let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
			return false;
		};
		let lower = ext.to_ascii_lowercase();
		self.extensions.iter().any(|e| e == &lower)
	}
}

/// Default watched roots for `vibebox desktop --hot` / `vibeos --hot`:
/// - `src/dom/**/*.{ts,css}`
/// - `src/nt/**/*.{ts,css}`
/// - `src/vgtk/**/*.{ts,css}`
/// - `rust/crates/vibe-box/native/**/*.{js,ts}`
/// - `public/vibedos-wasm/*.wasm`
pub fn default_watch_roots(repo_root: &Path) -> Vec<WatchRoot> {
	vec![
		WatchRoot::new(repo_root.join("src/dom"), &["ts", "css"], true),
		WatchRoot::new(repo_root.join("src/nt"), &["ts", "css"], true),
		WatchRoot::new(repo_root.join("src/vgtk"), &["ts", "css"], true),
		WatchRoot::new(repo_root.join("rust/crates/vibe-box/native"), &["js", "ts"], true),
		WatchRoot::new(repo_root.join("public/vibedos-wasm"), &["wasm"], false),
	]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
	Css,
	JsTs,
	Wasm,
}

/// Classifies a single file path by extension.
pub fn classify_file(path: &Path) -> Option<FileKind> {
	let ext = path.extension()?.to_str()?.to_ascii_lowercase();
	match ext.as_str() {
		"css" => Some(FileKind::Css),
		"ts" | "tsx" | "js" | "mjs" | "cjs" => Some(FileKind::JsTs),
		"wasm" => Some(FileKind::Wasm),
		_ => None,
	}
}

/// Classified batch of changed files from a single poll cycle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HmrChange {
	/// Only CSS files changed: inject into vibe-html without restarting V8.
	CssOnly(Vec<PathBuf>),
	/// Only WASM files changed: notify the isolate in place.
	WasmOnly(Vec<PathBuf>),
	/// Both CSS and WASM changed, with no JS/TS changes: apply both in place without restarting V8.
	CssAndWasm { css: Vec<PathBuf>, wasm: Vec<PathBuf> },
	/// One or more JS/TS files changed (possibly alongside CSS or WASM): re-bundle and reload.
	BundleReload { js_ts: Vec<PathBuf>, css: Vec<PathBuf>, wasm: Vec<PathBuf> },
}

/// Classifies a list of changed paths into an `HmrChange`.
pub fn classify_changes(changed: &[PathBuf]) -> Option<HmrChange> {
	let mut css = Vec::new();
	let mut js_ts = Vec::new();
	let mut wasm = Vec::new();
	for p in changed {
		match classify_file(p) {
			Some(FileKind::Css) => css.push(p.clone()),
			Some(FileKind::JsTs) => js_ts.push(p.clone()),
			Some(FileKind::Wasm) => wasm.push(p.clone()),
			None => {}
		}
	}
	if !js_ts.is_empty() {
		return Some(HmrChange::BundleReload { js_ts, css, wasm });
	}
	match (!css.is_empty(), !wasm.is_empty()) {
		(true, false) => Some(HmrChange::CssOnly(css)),
		(false, true) => Some(HmrChange::WasmOnly(wasm)),
		(true, true) => Some(HmrChange::CssAndWasm { css, wasm }),
		(false, false) => None,
	}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
	mtime: SystemTime,
	len: u64,
}

fn read_stamp(path: &Path) -> Option<FileStamp> {
	let md = std::fs::metadata(path).ok()?;
	if !md.is_file() {
		return None;
	}
	let mtime = md.modified().ok()?;
	Some(FileStamp { mtime, len: md.len() })
}

fn should_skip_dir(name: &std::ffi::OsStr) -> bool {
	matches!(name.to_str(), Some("node_modules" | ".git" | "target" | "dist" | ".worktrees"))
}

fn scan_dir(dir: &Path, root: &WatchRoot, out: &mut HashMap<PathBuf, FileStamp>) {
	let Ok(rd) = std::fs::read_dir(dir) else {
		return;
	};
	for entry in rd.flatten() {
		let path = entry.path();
		let Ok(ft) = entry.file_type() else {
			continue;
		};
		if ft.is_dir() {
			if root.recursive && !should_skip_dir(&entry.file_name()) {
				scan_dir(&path, root, out);
			}
		} else if ft.is_file() && root.matches_ext(&path) {
			if let Some(st) = read_stamp(&path) {
				out.insert(path, st);
			}
		}
	}
}

/// Fast mtime + size scanner across configured `WatchRoot`s.
pub struct HmrScanner {
	roots: Vec<WatchRoot>,
	stamps: HashMap<PathBuf, FileStamp>,
}

impl HmrScanner {
	/// Performs an initial baseline scan; existing files are not reported as changed.
	pub fn new(roots: Vec<WatchRoot>) -> Self {
		let mut stamps = HashMap::new();
		for r in &roots {
			if r.dir.is_dir() {
				scan_dir(&r.dir, r, &mut stamps);
			}
		}
		Self { roots, stamps }
	}

	/// Number of files currently tracked by the scanner.
	pub fn tracked_count(&self) -> usize {
		self.stamps.len()
	}

	/// Scans all roots and returns sorted paths that were created or modified since the last scan.
	pub fn scan_now(&mut self) -> Vec<PathBuf> {
		let mut current = HashMap::with_capacity(self.stamps.len());
		for r in &self.roots {
			if r.dir.is_dir() {
				scan_dir(&r.dir, r, &mut current);
			}
		}
		let mut changed = Vec::new();
		for (path, stamp) in &current {
			match self.stamps.get(path) {
				Some(prev) if prev == stamp => {}
				_ => changed.push(path.clone()),
			}
		}
		self.stamps = current;
		changed.sort();
		changed
	}

	/// Scans all roots and classifies any detected changes.
	pub fn poll(&mut self) -> Option<HmrChange> {
		let changed = self.scan_now();
		classify_changes(&changed)
	}
}

/// Configuration for the background HMR watcher attached to an `AppSpec`.
#[derive(Clone)]
pub struct HmrConfig {
	pub repo_root: PathBuf,
	/// TypeScript entry path (e.g. `rust/crates/vibe-box/native/desktop/entry.ts`).
	pub entry: Option<PathBuf>,
	/// Output JS bundle path (e.g. `~/.cache/vibebox/native/entry.js`).
	pub bundle_out: Option<PathBuf>,
	/// Extra CLI flags passed to `bundle.mjs` (such as `--define` or `--alias`).
	pub bundle_extra: Vec<String>,
	pub watch_roots: Vec<WatchRoot>,
}

impl HmrConfig {
	pub fn new(repo_root: PathBuf, entry: Option<PathBuf>, bundle_out: Option<PathBuf>, bundle_extra: Vec<String>) -> Self {
		let watch_roots = default_watch_roots(&repo_root);
		Self { repo_root, entry, bundle_out, bundle_extra, watch_roots }
	}
}

/// Rewrites relative `url(...)` references in a CSS file to root-relative paths when they resolve
/// inside `public/`, matching `native/bundle.mjs`.
fn rewrite_css_urls(css: &str, css_file: &Path, public_dir: &Path) -> String {
	let Some(base_dir) = css_file.parent() else {
		return css.to_string();
	};
	let mut out = String::with_capacity(css.len());
	let mut rest = css;
	while let Some(pos) = rest.find("url(") {
		out.push_str(&rest[..pos + 4]);
		rest = &rest[pos + 4..];
		let Some(end) = rest.find(')') else {
			out.push_str(rest);
			return out;
		};
		let inner = &rest[..end];
		let trimmed = inner.trim();
		let (quote, raw) = if let Some(s) = trimmed.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
			("\"", s)
		} else if let Some(s) = trimmed.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
			("'", s)
		} else {
			("", trimmed)
		};
		let skip = raw.is_empty()
			|| raw.starts_with("data:")
			|| raw.starts_with("http:")
			|| raw.starts_with("https:")
			|| raw.starts_with('/')
			|| raw.starts_with('#');
		if !skip {
			let resolved = base_dir.join(raw);
			let canon = std::fs::canonicalize(&resolved).unwrap_or(resolved);
			let pub_canon = std::fs::canonicalize(public_dir).unwrap_or_else(|_| public_dir.to_path_buf());
			if let Ok(rel) = canon.strip_prefix(&pub_canon) {
				out.push_str(quote);
				out.push('/');
				out.push_str(&rel.to_string_lossy());
				out.push_str(quote);
				out.push(')');
				rest = &rest[end + 1..];
				continue;
			}
		}
		out.push_str(inner);
		out.push(')');
		rest = &rest[end + 1..];
	}
	out.push_str(rest);
	out
}

/// Collects CSS for instant hot injection into `vibe-html`.
///
/// When `bundle_out` has an `.inputs.txt`, all CSS files in bundle import order are combined so
/// cascade order is preserved, plus any changed CSS files not yet listed.
pub fn collect_hot_css(repo_root: &Path, bundle_out: Option<&Path>, changed_css: &[PathBuf]) -> Result<String, String> {
	let public_dir = repo_root.join("public");
	let mut ordered: Vec<PathBuf> = Vec::new();
	let mut seen: HashSet<PathBuf> = HashSet::new();

	if let Some(out) = bundle_out {
		let inputs_path = out.with_extension("inputs.txt");
		if let Ok(text) = std::fs::read_to_string(&inputs_path) {
			for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
				let p = PathBuf::from(line);
				if classify_file(&p) == Some(FileKind::Css) {
					let canon = std::fs::canonicalize(&p).unwrap_or(p);
					if seen.insert(canon.clone()) {
						ordered.push(canon);
					}
				}
			}
		}
	}
	for p in changed_css {
		let canon = std::fs::canonicalize(p).unwrap_or_else(|_| p.clone());
		if seen.insert(canon.clone()) {
			ordered.push(canon);
		}
	}
	if ordered.is_empty() {
		return Err("no CSS files to inject".into());
	}

	let mut combined = String::new();
	for p in &ordered {
		let text = std::fs::read_to_string(p).map_err(|e| format!("{}: {e}", p.display()))?;
		let label = p.strip_prefix(repo_root).unwrap_or(p).display();
		combined.push_str(&format!("/* {label} */\n"));
		combined.push_str(&rewrite_css_urls(&text, p, &public_dir));
		combined.push('\n');
	}
	Ok(combined)
}

fn rel_labels(repo_root: &Path, paths: &[PathBuf]) -> Vec<String> {
	paths.iter().map(|p| p.strip_prefix(repo_root).unwrap_or(p).display().to_string()).collect()
}

fn wasm_filenames(paths: &[PathBuf]) -> Vec<String> {
	paths.iter().filter_map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())).collect()
}

/// Spawns the background HMR watcher thread. Exits cleanly when `stop` is set or `tx` disconnects.
pub fn spawn_watcher(cfg: HmrConfig, tx: Sender<Input>, stop: Arc<AtomicBool>) -> std::thread::JoinHandle<()> {
	std::thread::Builder::new()
		.name("vn-hmr".into())
		.spawn(move || {
			let mut scanner = HmrScanner::new(cfg.watch_roots.clone());
			eprintln!("[hmr] watching {} files across {} roots (poll {} ms)", scanner.tracked_count(), cfg.watch_roots.len(), POLL_INTERVAL.as_millis());
			let sleep_step = Duration::from_millis(50);
			let mut elapsed = Duration::ZERO;
			while !stop.load(Ordering::Relaxed) {
				std::thread::sleep(sleep_step);
				elapsed += sleep_step;
				if elapsed < POLL_INTERVAL {
					continue;
				}
				elapsed = Duration::ZERO;
				let Some(change) = scanner.poll() else {
					continue;
				};
				match change {
					HmrChange::CssOnly(css_files) => {
						let t0 = Instant::now();
						let labels = rel_labels(&cfg.repo_root, &css_files);
						match collect_hot_css(&cfg.repo_root, cfg.bundle_out.as_deref(), &css_files) {
							Ok(css) => {
								let ms = t0.elapsed().as_secs_f64() * 1e3;
								eprintln!("[hmr] css hot-inject ({ms:.1} ms): {}", labels.join(", "));
								if tx.send(Input::HmrCss { css, paths: labels }).is_err() {
									break;
								}
							}
							Err(e) => eprintln!("[hmr] css read failed: {e}"),
						}
					}
					HmrChange::WasmOnly(wasm_files) => {
						let files = wasm_filenames(&wasm_files);
						if !files.is_empty() {
							eprintln!("[hmr] wasm hot-reload: {}", files.join(", "));
							if tx.send(Input::HmrWasm { files }).is_err() {
								break;
							}
						}
					}
					HmrChange::CssAndWasm { css: css_files, wasm: wasm_files } => {
						let t0 = Instant::now();
						let labels = rel_labels(&cfg.repo_root, &css_files);
						if let Ok(css) = collect_hot_css(&cfg.repo_root, cfg.bundle_out.as_deref(), &css_files) {
							let ms = t0.elapsed().as_secs_f64() * 1e3;
							eprintln!("[hmr] css hot-inject ({ms:.1} ms): {}", labels.join(", "));
							if tx.send(Input::HmrCss { css, paths: labels }).is_err() {
								break;
							}
						}
						let files = wasm_filenames(&wasm_files);
						if !files.is_empty() {
							eprintln!("[hmr] wasm hot-reload: {}", files.join(", "));
							if tx.send(Input::HmrWasm { files }).is_err() {
								break;
							}
						}
					}
					HmrChange::BundleReload { js_ts, css: _, wasm } => {
						let labels = rel_labels(&cfg.repo_root, &js_ts);
						if let (Some(entry), Some(out)) = (&cfg.entry, &cfg.bundle_out) {
							let t0 = Instant::now();
							match super::cli::ensure_bundle_force(entry, out, &cfg.bundle_extra) {
								Ok(()) => {
									let ms = t0.elapsed().as_secs_f64() * 1e3;
									let css = std::fs::read_to_string(out.with_extension("css")).ok().filter(|s| !s.is_empty());
									eprintln!("[hmr] bundled in {ms:.0} ms ({}), reloading...", labels.join(", "));
									if tx.send(Input::HmrReload { bundle_path: out.clone(), css }).is_err() {
										break;
									}
									let files = wasm_filenames(&wasm);
									if !files.is_empty() && tx.send(Input::HmrWasm { files }).is_err() {
										break;
									}
								}
								Err(e) => {
									eprintln!("[hmr] bundle failed (keeping running desktop alive):\n{e}");
								}
							}
						} else if let Some(out) = &cfg.bundle_out {
							eprintln!("[hmr] script changed ({}), reloading...", labels.join(", "));
							if tx.send(Input::HmrReload { bundle_path: out.clone(), css: None }).is_err() {
								break;
							}
						}
					}
				}
			}
		})
		.expect("spawn vn-hmr thread")
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::sync::atomic::AtomicU64;

	static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

	fn make_temp_dir(tag: &str) -> PathBuf {
		let id = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
		let dir = std::env::temp_dir().join(format!("vibeos-hmr-test-{}-{}-{id}", std::process::id(), tag));
		let _ = std::fs::remove_dir_all(&dir);
		std::fs::create_dir_all(&dir).unwrap();
		dir
	}

	#[test]
	fn classify_css_only_changes() {
		let files = vec![PathBuf::from("src/dom/page.css"), PathBuf::from("src/vgtk/theme.css")];
		assert_eq!(classify_changes(&files), Some(HmrChange::CssOnly(files)));
	}

	#[test]
	fn classify_wasm_only_changes() {
		let files = vec![PathBuf::from("public/vibedos-wasm/vibe-hot.wasm")];
		assert_eq!(classify_changes(&files), Some(HmrChange::WasmOnly(files)));
	}

	#[test]
	fn classify_js_ts_bundle_reload_takes_precedence() {
		let css = PathBuf::from("src/dom/page.css");
		let ts = PathBuf::from("src/dom/desktop.ts");
		let wasm = PathBuf::from("public/vibedos-wasm/vibe-hot.wasm");
		assert_eq!(
			classify_changes(&[css.clone(), ts.clone(), wasm.clone()]),
			Some(HmrChange::BundleReload { js_ts: vec![ts], css: vec![css], wasm: vec![wasm] })
		);
	}

	#[test]
	fn classify_css_and_wasm_without_js_stays_in_place() {
		let css = PathBuf::from("src/nt/ui.css");
		let wasm = PathBuf::from("public/vibedos-wasm/vibe-hot.wasm");
		assert_eq!(classify_changes(&[css.clone(), wasm.clone()]), Some(HmrChange::CssAndWasm { css: vec![css], wasm: vec![wasm] }));
	}

	#[test]
	fn classify_ignores_unknown_extensions() {
		assert_eq!(classify_changes(&[PathBuf::from("README.md"), PathBuf::from("notes.txt")]), None);
	}

	#[test]
	fn default_watch_roots_cover_required_directories() {
		let roots = default_watch_roots(Path::new("/repo"));
		assert_eq!(roots.len(), 5);
		assert_eq!(roots[0], WatchRoot::new(PathBuf::from("/repo/src/dom"), &["ts", "css"], true));
		assert_eq!(roots[1], WatchRoot::new(PathBuf::from("/repo/src/nt"), &["ts", "css"], true));
		assert_eq!(roots[2], WatchRoot::new(PathBuf::from("/repo/src/vgtk"), &["ts", "css"], true));
		assert_eq!(roots[3], WatchRoot::new(PathBuf::from("/repo/rust/crates/vibe-box/native"), &["js", "ts"], true));
		assert_eq!(roots[4], WatchRoot::new(PathBuf::from("/repo/public/vibedos-wasm"), &["wasm"], false));
	}

	#[test]
	fn scanner_detects_css_ts_and_wasm_edits() {
		let root = make_temp_dir("scanner");
		let dom_dir = root.join("src/dom/sub");
		let native_dir = root.join("rust/crates/vibe-box/native");
		let wasm_dir = root.join("public/vibedos-wasm");
		std::fs::create_dir_all(&dom_dir).unwrap();
		std::fs::create_dir_all(&native_dir).unwrap();
		std::fs::create_dir_all(&wasm_dir).unwrap();

		let css_file = dom_dir.join("style.css");
		let ts_file = dom_dir.join("app.ts");
		let prelude_file = native_dir.join("prelude.js");
		let wasm_file = wasm_dir.join("vibe-hot.wasm");
		let ignored_file = dom_dir.join("notes.md");

		std::fs::write(&css_file, "body { color: red; }").unwrap();
		std::fs::write(&ts_file, "export const x = 1;").unwrap();
		std::fs::write(&prelude_file, "// prelude").unwrap();
		std::fs::write(&wasm_file, b"\0asm\x01\0\0\0").unwrap();
		std::fs::write(&ignored_file, "ignored").unwrap();

		let mut scanner = HmrScanner::new(default_watch_roots(&root));
		assert_eq!(scanner.tracked_count(), 4);
		assert_eq!(scanner.poll(), None);

		// Ignored extension does not trigger HMR.
		std::fs::write(&ignored_file, "ignored updated content").unwrap();
		assert_eq!(scanner.poll(), None);

		// CSS-only edit.
		std::fs::write(&css_file, "body { color: blue; background: #111; }").unwrap();
		assert_eq!(scanner.poll(), Some(HmrChange::CssOnly(vec![css_file.clone()])));
		assert_eq!(scanner.poll(), None);

		// WASM-only edit.
		std::fs::write(&wasm_file, b"\0asm\x01\0\0\0\x00\x01").unwrap();
		assert_eq!(scanner.poll(), Some(HmrChange::WasmOnly(vec![wasm_file.clone()])));
		assert_eq!(scanner.poll(), None);

		// JS/TS edit in native/ prelude.
		std::fs::write(&prelude_file, "// prelude v2 with more bytes").unwrap();
		assert_eq!(
			scanner.poll(),
			Some(HmrChange::BundleReload { js_ts: vec![prelude_file.clone()], css: vec![], wasm: vec![] })
		);
		assert_eq!(scanner.poll(), None);

		// Newly created TS file is detected too.
		let new_ts = dom_dir.join("newWidget.ts");
		std::fs::write(&new_ts, "export const w = 42;").unwrap();
		assert_eq!(
			scanner.poll(),
			Some(HmrChange::BundleReload { js_ts: vec![new_ts], css: vec![], wasm: vec![] })
		);

		let _ = std::fs::remove_dir_all(&root);
	}

	#[test]
	fn collect_hot_css_preserves_inputs_order_and_rewrites_public_urls() {
		let root = make_temp_dir("css");
		let dom_dir = root.join("src/dom");
		let pub_img = root.join("public/tango");
		std::fs::create_dir_all(&dom_dir).unwrap();
		std::fs::create_dir_all(&pub_img).unwrap();
		std::fs::write(pub_img.join("icon.png"), b"png").unwrap();

		let css_a = dom_dir.join("a.css");
		let css_b = dom_dir.join("b.css");
		std::fs::write(&css_a, ".a { background: url('../../public/tango/icon.png'); }").unwrap();
		std::fs::write(&css_b, ".b { color: green; }").unwrap();

		let bundle_out = root.join("entry.js");
		std::fs::write(
			bundle_out.with_extension("inputs.txt"),
			format!("{}\n{}\n", css_a.display(), css_b.display()),
		)
		.unwrap();

		let combined = collect_hot_css(&root, Some(&bundle_out), &[css_b.clone()]).unwrap();
		let pos_a = combined.find(".a {").unwrap();
		let pos_b = combined.find(".b {").unwrap();
		assert!(pos_a < pos_b, "CSS inputs order should be preserved");
		assert!(combined.contains("url('/tango/icon.png')"), "expected rewritten public url, got: {combined}");

		let _ = std::fs::remove_dir_all(&root);
	}

	#[test]
	fn live_runtime_hmr_css_wasm_and_reload() {
		use std::sync::Mutex;
		use crate::native::{AppEvent, AppSpec, spawn};

		let tmp = make_temp_dir("live-rt");
		let bundle_v1 = tmp.join("app.js");
		std::fs::write(&bundle_v1, "globalThis.__appVersion = 1; vibeNative.emit('boot', 'v1');").unwrap();

		let html = "<!doctype html><html><head><style>#box { color: rgb(255, 0, 0); }</style></head><body><div id=\"box\">hi</div></body></html>";
		let events: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
		let ev_sink = events.clone();
		let mut spec = AppSpec::new("hmr-live-test", tmp.clone(), html.to_string());
		spec.scripts = vec![bundle_v1.clone()];
		spec.width = 200;
		spec.height = 100;
		spec.on_event = Some(Arc::new(move |e| {
			if let AppEvent::Emit { name, json } = e {
				ev_sink.lock().unwrap().push((name, json));
			}
		}));

		let app = spawn(spec).expect("spawn native app");
		let wait_for = |key: &str| -> String {
			let deadline = Instant::now() + Duration::from_secs(5);
			loop {
				if let Some(val) = events.lock().unwrap().iter().rev().find(|(k, _)| k == key).map(|(_, v)| v.clone()) {
					return val;
				}
				assert!(Instant::now() < deadline, "timed out waiting for emit {key}");
				std::thread::sleep(Duration::from_millis(10));
			}
		};

		assert_eq!(wait_for("boot"), "v1");

		// 1. CSS-only hot inject updates live document without restarting V8.
		app.send(Input::Eval("globalThis.__keepAlive = 'still-here';".into()));
		app.send(Input::HmrCss {
			css: "#box { width: 123px; color: rgb(0, 128, 0); }".into(),
			paths: vec!["src/dom/page.css".into()],
		});
		app.send(Input::Eval(
			"vibeNative.emit('after-css', globalThis.__keepAlive + '|' + getComputedStyle(document.getElementById('box')).width);".into(),
		));
		let after_css = wait_for("after-css");
		assert_eq!(after_css, "still-here|123px");

		// 2. WASM hot reload notifies default listener via CustomEvent.
		app.send(Input::Eval(
			"window.addEventListener('vibenative:wasm-hot-reload', (e) => vibeNative.emit('wasm', e.detail.filename));".into(),
		));
		app.send(Input::HmrWasm { files: vec!["vibe-hot.wasm".into()] });
		assert_eq!(wait_for("wasm"), "vibe-hot.wasm");

		// 3. JS/TS reload restarts the isolate cleanly when __vibeNativeHmrReload is not installed.
		std::fs::write(&bundle_v1, "globalThis.__appVersion = 2; vibeNative.emit('boot2', String(globalThis.__keepAlive) + '|v2');").unwrap();
		app.send(Input::HmrReload { bundle_path: bundle_v1.clone(), css: None });
		assert_eq!(wait_for("boot2"), "undefined|v2");

		app.quit();
		let _ = std::fs::remove_dir_all(&tmp);
	}
}
