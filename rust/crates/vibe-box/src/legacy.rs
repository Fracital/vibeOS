//! `--engine=legacy`: the TypeScript vibeDOS engine (src/dos) running in an embedded V8 isolate.
//!
//! legacy/bundle.mjs bundles legacy/engine.ts with src/dos into one ES module, cached under
//! `~/.cache/vibebox/legacy`. This module loads it through V8's ES module loader, gives it the few
//! host functions the engine needs (clock, console, TextEncoder/TextDecoder, the extent pack
//! cache) and calls the module's exports once per step, so the instruction loop stays in V8.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Instant, SystemTime};

use crate::engine::{CpuState, Engine, EngineProfileProbe, RunStats};

static START: OnceLock<Instant> = OnceLock::new();
static PACK_CACHE: OnceLock<PathBuf> = OnceLock::new();
static V8_INIT: OnceLock<()> = OnceLock::new();

thread_local! {
	// identity hash of a compiled module -> its file, so a nested import resolves against
	// the importing file; and file -> module, so each file compiles once per isolate
	static MODULE_PATHS: RefCell<HashMap<i32, PathBuf>> = RefCell::new(HashMap::new());
	static MODULES: RefCell<HashMap<PathBuf, v8::Global<v8::Module>>> = RefCell::new(HashMap::new());
}

/// Exports of legacy/engine.ts that vibebox calls.
const EXPORTS: &[&str] = &[
	"attachDisk", "attachExtentHda", "restore", "bootCold", "save", "run", "halted", "key", "mouseAbs", "mouseRel", "frame", "frameSize", "requestDisplayResize", "videoDirty", "cpuState", "textScreen", "setTrace", "hleStats",
];

// browser globals the engine touches (bundle grep: performance, TextEncoder, TextDecoder,
// console), backed by __vibebox host functions
const PRELUDE: &str = r#"
globalThis.performance = { now: () => __vibebox.now() };
globalThis.console = {
	log: (...a) => __vibebox.print(a.join(' ')),
	info: (...a) => __vibebox.print(a.join(' ')),
	warn: (...a) => __vibebox.print('warn: ' + a.join(' ')),
	error: (...a) => __vibebox.print('error: ' + a.join(' ')),
	debug: () => {},
};
globalThis.TextEncoder = class { encode(s) { return __vibebox.utf8Encode(String(s ?? '')); } };
globalThis.TextDecoder = class {
	constructor(label) { this.latin1 = /^(latin1|iso-8859-1|ascii|us-ascii|windows-1252)$/i.test(label ?? ''); }
	decode(b) {
		if (b == null) return '';
		const u = b instanceof Uint8Array ? b : new Uint8Array(b.buffer ?? b, b.byteOffset ?? 0, b.byteLength);
		return this.latin1 ? __vibebox.latin1Decode(u) : __vibebox.utf8Decode(u);
	}
};
"#;

pub fn bundle_dir() -> PathBuf {
	let base = std::env::var_os("XDG_CACHE_HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".cache"));
	base.join("vibebox/legacy")
}

fn mtime(p: &Path) -> Option<SystemTime> {
	std::fs::metadata(p).and_then(|m| m.modified()).ok()
}

/// The source files the current bundle was built from (legacy/bundle.mjs writes inputs.txt).
pub fn bundle_inputs() -> Vec<PathBuf> {
	std::fs::read_to_string(bundle_dir().join("inputs.txt")).map(|s| s.lines().filter(|l| !l.is_empty()).map(PathBuf::from).collect()).unwrap_or_default()
}

/// Newest mtime over the bundle's inputs; a change means the bundle is stale.
pub fn inputs_stamp(inputs: &[PathBuf]) -> Option<SystemTime> {
	inputs.iter().filter_map(|p| mtime(p)).max()
}

fn resolve_bundle_script() -> PathBuf {
	if let Some(root) = std::env::var_os("VIBEOS_ROOT") {
		let cand = PathBuf::from(root).join("rust/crates/vibe-box/legacy/bundle.mjs");
		if cand.is_file() {
			return cand;
		}
	}
	if let Ok(cwd) = std::env::current_dir() {
		for anc in cwd.ancestors() {
			for rel in ["rust/crates/vibe-box/legacy/bundle.mjs", "legacy/bundle.mjs"] {
				let cand = anc.join(rel);
				if cand.is_file() {
					return cand;
				}
			}
		}
	}
	if let Ok(exe) = std::env::current_exe() {
		for anc in exe.ancestors() {
			for rel in ["rust/crates/vibe-box/legacy/bundle.mjs", "legacy/bundle.mjs"] {
				let cand = anc.join(rel);
				if cand.is_file() {
					return cand;
				}
			}
		}
	}
	crate::repo_root().join("rust/crates/vibe-box/legacy/bundle.mjs")
}

/// Rebuilds the bundle when it is missing or older than any input. Stat-ing the inputs
/// short-circuits on the first newer file without allocating a `Vec<PathBuf>`.
pub fn ensure_bundle(force: bool) -> Result<PathBuf, String> {
	let dir = bundle_dir();
	let bundle = dir.join("vibedos.mjs");
	let stale = force
		|| match mtime(&bundle) {
			None => true,
			Some(b) => std::fs::read_to_string(dir.join("inputs.txt"))
				.map(|s| {
					let mut any_input = false;
					let newer = s.lines().filter(|l| !l.is_empty()).any(|l| {
						any_input = true;
						mtime(Path::new(l)).map(|m| m > b).unwrap_or(true)
					});
					!any_input || newer
				})
				.unwrap_or(true),
		};
	if stale {
		let script = resolve_bundle_script();
		let out = std::process::Command::new("node").arg(&script).arg(&dir).output().map_err(|e| format!("cannot run node to bundle the legacy engine: {e}"))?;
		if !out.status.success() {
			return Err(format!("legacy bundle failed:\n{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)));
		}
		eprint!("vibebox: {}", String::from_utf8_lossy(&out.stdout));
	}
	Ok(bundle)
}

const V8_CACHE_MAGIC: &[u8; 4] = b"V8CC";
const V8_CACHE_HDR: usize = 16;

fn code_cache_path(script_path: &Path) -> Option<PathBuf> {
	let name = script_path.file_name()?.to_string_lossy();
	Some(script_path.with_file_name(format!("{name}.v8cache")))
}

/// Reads a fresh V8 bytecode cache for `script_path` if it is at least as new as the script
/// and matches the current V8 version tag and source byte length. Returns `(buf, payload_offset)`.
pub(crate) fn read_code_cache(script_path: &Path, src_len: usize) -> Option<Vec<u8>> {
	let cache = code_cache_path(script_path)?;
	let src_mt = mtime(script_path)?;
	let cache_mt = mtime(&cache)?;
	if cache_mt < src_mt {
		return None;
	}
	let buf = std::fs::read(&cache).ok()?;
	if buf.len() <= V8_CACHE_HDR || &buf[0..4] != V8_CACHE_MAGIC {
		return None;
	}
	let tag = u32::from_le_bytes(buf[4..8].try_into().ok()?);
	if tag != v8::script_compiler::cached_data_version_tag() {
		return None;
	}
	let len = u64::from_le_bytes(buf[8..16].try_into().ok()?);
	if len != src_len as u64 {
		return None;
	}
	Some(buf)
}

pub(crate) const V8_CACHE_PAYLOAD_OFFSET: usize = V8_CACHE_HDR;

/// Atomically writes a V8 bytecode cache next to `script_path`. Failures are ignored so
/// read-only script directories still run normally.
pub(crate) fn write_code_cache(script_path: &Path, src_len: usize, data: &[u8]) {
	if data.is_empty() {
		return;
	}
	let Some(cache) = code_cache_path(script_path) else { return };
	let tmp = cache.with_file_name(format!(
		"{}.{}.tmp",
		cache.file_name().unwrap_or_default().to_string_lossy(),
		std::process::id()
	));
	let mut buf = Vec::with_capacity(V8_CACHE_HDR + data.len());
	buf.extend_from_slice(V8_CACHE_MAGIC);
	buf.extend_from_slice(&v8::script_compiler::cached_data_version_tag().to_le_bytes());
	buf.extend_from_slice(&(src_len as u64).to_le_bytes());
	buf.extend_from_slice(data);
	if std::fs::write(&tmp, &buf).is_ok() {
		if std::fs::rename(&tmp, &cache).is_err() {
			let _ = std::fs::remove_file(&tmp);
		}
	} else {
		let _ = std::fs::remove_file(&tmp);
	}
}

pub(crate) fn init_v8() {
	V8_INIT.get_or_init(|| {
		START.get_or_init(Instant::now);
		let platform = v8::new_default_platform(0, false).make_shared();
		v8::V8::initialize_platform(platform);
		v8::V8::initialize();
	});
}

fn arg_bytes(args: &v8::FunctionCallbackArguments, i: i32) -> Vec<u8> {
	match v8::Local::<v8::ArrayBufferView>::try_from(args.get(i)) {
		Ok(view) => {
			let mut v = vec![0u8; view.byte_length()];
			view.copy_contents(&mut v);
			v
		}
		Err(_) => Vec::new(),
	}
}

fn new_u8array<'s>(scope: &mut v8::PinScope<'s, '_>, bytes: Vec<u8>) -> v8::Local<'s, v8::Uint8Array> {
	let len = bytes.len();
	let store = v8::ArrayBuffer::new_backing_store_from_vec(bytes).make_shared();
	let ab = v8::ArrayBuffer::with_backing_store(scope, &store);
	v8::Uint8Array::new(scope, ab, 0, len).unwrap()
}

fn host_now(scope: &mut v8::PinScope, _args: v8::FunctionCallbackArguments, mut rv: v8::ReturnValue<v8::Value>) {
	let ms = START.get().unwrap().elapsed().as_secs_f64() * 1e3;
	rv.set(v8::Number::new(scope, ms).into());
}

fn host_print(scope: &mut v8::PinScope, args: v8::FunctionCallbackArguments, _rv: v8::ReturnValue<v8::Value>) {
	let s = args.get(0).to_rust_string_lossy(scope);
	if !s.is_empty() {
		println!("[legacy] {s}");
	}
}

fn host_utf8_encode(scope: &mut v8::PinScope, args: v8::FunctionCallbackArguments, mut rv: v8::ReturnValue<v8::Value>) {
	let s = args.get(0).to_rust_string_lossy(scope);
	let a = new_u8array(scope, s.into_bytes());
	rv.set(a.into());
}

fn host_utf8_decode(scope: &mut v8::PinScope, args: v8::FunctionCallbackArguments, mut rv: v8::ReturnValue<v8::Value>) {
	let b = arg_bytes(&args, 0);
	let s = v8::String::new_from_utf8(scope, &b, v8::NewStringType::Normal).unwrap_or_else(|| v8::String::empty(scope));
	rv.set(s.into());
}

fn host_latin1_decode(scope: &mut v8::PinScope, args: v8::FunctionCallbackArguments, mut rv: v8::ReturnValue<v8::Value>) {
	let b = arg_bytes(&args, 0);
	let s = v8::String::new_from_one_byte(scope, &b, v8::NewStringType::Normal).unwrap_or_else(|| v8::String::empty(scope));
	rv.set(s.into());
}

/// Read-only pack bytes backed by either an mmap'd decompressed sidecar file or an owned Vec.
pub enum PackBuf {
	Mapped(memmap2::Mmap),
	Owned(Vec<u8>),
}

impl std::ops::Deref for PackBuf {
	type Target = [u8];
	fn deref(&self) -> &[u8] {
		match self {
			PackBuf::Mapped(m) => m,
			PackBuf::Owned(v) => v,
		}
	}
}

fn cleanup_orphan_part_files(file: &Path) {
	let part = push_suffix(file, ".part");
	let lock = push_suffix(file, ".part.lock");
	if lock.exists() && !is_lock_owner_dead(&lock) {
		return;
	}
	let _ = std::fs::remove_file(&part);
	let _ = std::fs::remove_file(&lock);
}

fn reap_stale_pack_tmp_files(dir: &Path) {
	const MAX_TMP_AGE_SECS: u64 = 3600;
	let Ok(now) = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH) else { return };
	let Ok(entries) = std::fs::read_dir(dir) else { return };
	for entry in entries.flatten() {
		let path = entry.path();
		let name = entry.file_name();
		let name = name.to_string_lossy();
		if let Some(base) = name.strip_suffix(".part").or_else(|| name.strip_suffix(".part.lock")) {
			let final_path = dir.join(base);
			if is_nonempty_file(&final_path) {
				cleanup_orphan_part_files(&final_path);
			}
			continue;
		}
		if let Some((base, idx)) = name.rsplit_once(".part.r") {
			if idx.chars().all(|c| c.is_ascii_digit()) && !idx.is_empty() {
				let final_path = dir.join(base);
				let lock = push_suffix(&final_path, ".part.lock");
				if is_nonempty_file(&final_path) && (!lock.exists() || is_lock_owner_dead(&lock)) {
					let _ = std::fs::remove_file(&path);
				}
			}
			continue;
		}
		if path.extension().and_then(|e| e.to_str()) != Some("tmp") {
			continue;
		}
		let Ok(meta) = entry.metadata() else { continue };
		if !meta.is_file() {
			continue;
		}
		let Some(mtime) = meta.modified().ok().and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()) else {
			continue;
		};
		if now.saturating_sub(mtime).as_secs() >= MAX_TMP_AGE_SECS {
			let _ = std::fs::remove_file(&path);
		}
	}
}

fn pack_cache_path(url: &str) -> PathBuf {
	let dir = PACK_CACHE.get_or_init(|| {
		let d = default_pack_cache();
		reap_stale_pack_tmp_files(&d);
		d
	});
	let name: String = url
		.trim_start_matches("https://")
		.trim_start_matches("http://")
		.chars()
		.map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' })
		.collect();
	let mut collapsed = String::with_capacity(name.len());
	for c in name.chars() {
		if c == '_' && collapsed.ends_with('_') {
			continue;
		}
		collapsed.push(c);
	}
	dir.join(&collapsed)
}

fn raw_sidecar_path(file: &Path) -> PathBuf {
	let mut os = file.as_os_str().to_os_string();
	os.push(".raw");
	PathBuf::from(os)
}

fn failed_pack_urls() -> &'static Mutex<HashSet<String>> {
	// Per-session negative cache so unreachable .vpack/.vext URLs are only requested once.
	static FAILED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
	FAILED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn is_pack_url_failed(url: &str) -> bool {
	failed_pack_urls().lock().map(|s| s.contains(url)).unwrap_or(false)
}

fn mark_pack_url_failed(url: &str) {
	if let Ok(mut s) = failed_pack_urls().lock() {
		s.insert(url.to_string());
	}
}

fn is_brotli_url(url: &str) -> bool {
	url.split(['?', '#']).next().unwrap_or(url).ends_with(".br")
}

struct InFlightState {
	mu: Mutex<HashSet<String>>,
	cv: Condvar,
}

fn in_flight_packs() -> &'static InFlightState {
	static STATE: OnceLock<InFlightState> = OnceLock::new();
	STATE.get_or_init(|| InFlightState {
		mu: Mutex::new(HashSet::new()),
		cv: Condvar::new(),
	})
}

struct BatchInFlightGuard {
	urls: Vec<String>,
}

impl Drop for BatchInFlightGuard {
	fn drop(&mut self) {
		let state = in_flight_packs();
		if let Ok(mut set) = state.mu.lock() {
			for u in &self.urls {
				set.remove(u);
			}
		}
		state.cv.notify_all();
	}
}

static ACTIVE_PREFETCH: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
const MAX_ACTIVE_PREFETCH: usize = 2;
const MAX_PREFETCH_BATCH_URLS: usize = 4;

fn try_acquire_prefetch_slot(limit: usize) -> bool {
	let mut cur = ACTIVE_PREFETCH.load(std::sync::atomic::Ordering::Acquire);
	while cur < limit {
		match ACTIVE_PREFETCH.compare_exchange_weak(
			cur,
			cur + 1,
			std::sync::atomic::Ordering::AcqRel,
			std::sync::atomic::Ordering::Acquire,
		) {
			Ok(_) => return true,
			Err(next) => cur = next,
		}
	}
	false
}

fn release_in_flight_url(url: &str) {
	let state = in_flight_packs();
	if let Ok(mut set) = state.mu.lock() {
		set.remove(url);
	}
	state.cv.notify_all();
}

struct PrefetchActiveGuard;

impl Drop for PrefetchActiveGuard {
	fn drop(&mut self) {
		ACTIVE_PREFETCH.fetch_sub(1, std::sync::atomic::Ordering::Release);
	}
}

fn next_tmp_path(file: &Path) -> PathBuf {
	static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
	let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
	file.with_extension(format!("{}.{}.tmp", std::process::id(), seq))
}

struct PartLockGuard(PathBuf);

impl Drop for PartLockGuard {
	fn drop(&mut self) {
		let _ = std::fs::remove_file(&self.0);
	}
}

fn push_suffix(file: &Path, suffix: &str) -> PathBuf {
	let mut os = file.as_os_str().to_os_string();
	os.push(suffix);
	PathBuf::from(os)
}

/// Claims a deterministic `<file>.part` path guarded by `<file>.part.lock` so interrupted
/// or timed-out downloads resume across process restarts instead of leaking orphaned `.tmp`
/// files. Falls back to a PID-scoped `.tmp` path if another live process owns the lock.
fn is_lock_owner_dead(lock: &Path) -> bool {
	#[cfg(target_os = "linux")]
	{
		if let Ok(raw) = std::fs::read_to_string(lock) {
			if let Ok(pid) = raw.trim().parse::<u32>() {
				return pid > 0 && !Path::new(&format!("/proc/{pid}")).exists();
			}
		}
	}
	#[cfg(not(target_os = "linux"))]
	let _ = lock;
	false
}

fn claim_part_path(file: &Path) -> (PathBuf, Option<PartLockGuard>) {
	let part = push_suffix(file, ".part");
	let lock = push_suffix(file, ".part.lock");
	for attempt in 0..2 {
		match std::fs::OpenOptions::new().write(true).create_new(true).open(&lock) {
			Ok(mut f) => {
				let _ = std::io::Write::write_all(&mut f, std::process::id().to_string().as_bytes());
				return (part, Some(PartLockGuard(lock)));
			}
			Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && attempt == 0 => {
				let owner_dead = is_lock_owner_dead(&lock);
				let stale = owner_dead
					|| std::fs::metadata(&lock)
						.and_then(|m| m.modified())
						.ok()
						.and_then(|t| t.elapsed().ok())
						.is_some_and(|age| age > std::time::Duration::from_secs(180));
				if stale {
					let _ = std::fs::remove_file(&lock);
					continue;
				}
				break;
			}
			Err(_) => break,
		}
	}
	(next_tmp_path(file), None)
}

enum DownloadOutcome {
	Ok,
	TransientFail,
	FatalFail,
}

fn is_nonempty_file(path: &Path) -> bool {
	std::fs::metadata(path).is_ok_and(|m| m.len() > 0)
}

fn file_len(path: &Path) -> u64 {
	std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

fn is_transient_curl_exit(code: Option<i32>) -> bool {
	matches!(code, Some(18 | 28 | 52 | 55 | 56 | 92))
}

fn is_transient_http_status(http: Option<u16>) -> bool {
	matches!(http, Some(408 | 429 | 500 | 502 | 503 | 504 | 520..=524))
}

fn is_transient_curl_result(code: Option<i32>, http: Option<u16>) -> bool {
	// curl -f exits 22 on HTTP 502/503/504/429/52x; retry those instead of
	// deleting partial downloads and negative-caching zero sectors.
	is_transient_curl_exit(code) || (code == Some(22) && is_transient_http_status(http))
}

fn parse_curl_http_code(stdout: &[u8]) -> Option<u16> {
	std::str::from_utf8(stdout).ok()?.trim().parse::<u16>().ok()
}

fn parse_prefetch_parallel(claimed: &[(String, PathBuf)]) -> usize {
	if let Some(v) = std::env::var("VIBE_VEXT_PREFETCH_PARALLEL")
		.ok()
		.and_then(|s| s.parse::<usize>().ok())
		.filter(|&n| n > 0)
	{
		return v.min(MAX_PREFETCH_BATCH_URLS);
	}
	// pages.eli.gift currently terminates slow origin sockets after ~12-13 s over Wi-Fi;
	// keep parallel downloads at 1 so each pack finishes more bytes before reset.
	if claimed.iter().any(|(u, _)| u.contains("pages.eli.gift")) {
		return 1;
	}
	MAX_PREFETCH_BATCH_URLS
}

fn probe_range_content_length(url: &str) -> Option<u64> {
	let out = std::process::Command::new("curl")
		.args(["-fsSLI", "--http1.1", "--connect-timeout", "8", "--max-time", "15", url])
		.output()
		.ok()?;
	if !out.status.success() {
		return None;
	}
	let text = String::from_utf8_lossy(&out.stdout);
	let mut accept_ranges = false;
	let mut content_len: Option<u64> = None;
	for line in text.lines() {
		let Some((k, v)) = line.split_once(':') else { continue };
		let key = k.trim().to_ascii_lowercase();
		let val = v.trim();
		if key == "accept-ranges" && val.eq_ignore_ascii_case("bytes") {
			accept_ranges = true;
		} else if key == "content-length" {
			if let Ok(n) = val.parse::<u64>() {
				content_len = Some(n);
			}
		}
	}
	accept_ranges.then_some(content_len).flatten()
}

/// Downloads large `pages.eli.gift` packs in parallel 512 KiB HTTP Range chunks to avoid
/// the ~582-839 KiB stream cutoff over cloudflared/Wi-Fi (measured ~981 KB/s vs ~50 KB/s).
fn download_ranged_chunks(url: &str, tmp: &Path) -> Option<DownloadOutcome> {
	// Stay under the ~582 KiB cloudflared Range cutoff (768 KiB hit curl 18 with 204094 B missing).
	const RANGE_CHUNK_BYTES: u64 = 512 * 1024;
	const RANGE_PARALLEL: usize = 4;
	if !url.contains("pages.eli.gift") {
		return None;
	}
	let total = probe_range_content_length(url)?;
	if total <= RANGE_CHUNK_BYTES || total > 64 * 1024 * 1024 {
		return None;
	}
	// Resume stale `.part` files via parallel Range chunks instead of falling back to the
	// slow single-stream `curl -C -` loop that stalls on the ~582-839 KiB cutoff.
	let mut base = file_len(tmp);
	if base == total {
		return Some(DownloadOutcome::Ok);
	}
	if base > total {
		let _ = std::fs::remove_file(tmp);
		base = 0;
	}
	let remaining = total - base;
	let count = ((remaining + RANGE_CHUNK_BYTES - 1) / RANGE_CHUNK_BYTES) as usize;
	let chunk_paths: Vec<PathBuf> = (0..count)
		.map(|i| push_suffix(tmp, &format!(".r{i}")))
		.collect();
	let next_idx = std::sync::atomic::AtomicUsize::new(0);
	let failed = std::sync::atomic::AtomicBool::new(false);
	let workers = RANGE_PARALLEL.min(count);
	std::thread::scope(|s| {
		for _ in 0..workers {
			s.spawn(|| {
				while !failed.load(std::sync::atomic::Ordering::Relaxed) {
					let i = next_idx.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
					if i >= count {
						break;
					}
					let start = base + i as u64 * RANGE_CHUNK_BYTES;
					let end = (start + RANGE_CHUNK_BYTES).min(total) - 1;
					let want = end - start + 1;
					let cpath = &chunk_paths[i];
					if file_len(cpath) == want {
						continue;
					}
					let range = format!("{start}-{end}");
					let mut ok = false;
					for _ in 0..3 {
						let out = std::process::Command::new("curl")
							.args([
								"-fsSL", "--http1.1", "--retry", "0",
								"--connect-timeout", "8", "--max-time", "30",
								"--speed-limit", "1024", "--speed-time", "12",
								"-w", "%{http_code}",
								"-r", &range, "-o",
							])
							.arg(cpath)
							.arg(url)
							.output();
						let code = out.as_ref().ok().and_then(|o| o.status.code());
						let http = out.as_ref().ok().and_then(|o| parse_curl_http_code(&o.stdout));
						if code == Some(0) && file_len(cpath) == want {
							ok = true;
							break;
						}
						let _ = std::fs::remove_file(cpath);
						if !is_transient_curl_result(code, http) {
							break;
						}
						if code == Some(22) && is_transient_http_status(http) {
							std::thread::sleep(std::time::Duration::from_millis(250));
						}
					}
					if !ok {
						failed.store(true, std::sync::atomic::Ordering::Relaxed);
						break;
					}
				}
			});
		}
	});
	if failed.load(std::sync::atomic::Ordering::Relaxed) {
		for p in &chunk_paths {
			let _ = std::fs::remove_file(p);
		}
		return None;
	}
	let assembled = (|| -> std::io::Result<()> {
		let mut out = if base > 0 {
			std::fs::OpenOptions::new().write(true).append(true).open(tmp)?
		} else {
			std::fs::File::create(tmp)?
		};
		for p in &chunk_paths {
			let mut src = std::fs::File::open(p)?;
			std::io::copy(&mut src, &mut out)?;
		}
		Ok(())
	})();
	for p in &chunk_paths {
		let _ = std::fs::remove_file(p);
	}
	if assembled.is_ok() && file_len(tmp) == total {
		Some(DownloadOutcome::Ok)
	} else {
		let _ = std::fs::remove_file(tmp);
		None
	}
}

fn run_curl_download(url: &str, tmp: &Path) -> DownloadOutcome {
	if let Some(outcome) = download_ranged_chunks(url, tmp) {
		return outcome;
	}
	// Resume with -C - across transient drops without letting curl --retry discard partial
	// bytes (4.2-8 MiB packs need >3 resumes when origin sockets close every ~12-13 s).
	const MAX_RESUME_ATTEMPTS: usize = 24;
	const MAX_STALL_ATTEMPTS: usize = 3;
	let mut stalls = 0usize;
	let mut use_http1 = file_len(tmp) > 0 || url.contains("pages.eli.gift");
	let mut restarted_after_33 = false;
	for _ in 0..MAX_RESUME_ATTEMPTS {
		let before = file_len(tmp);
		let mut cmd = std::process::Command::new("curl");
		cmd.args([
			"-fsSL", "--retry", "0",
			"--connect-timeout", "8", "--max-time", "60",
			"--speed-limit", "1024", "--speed-time", "12", "--keepalive-time", "10",
			"-w", "%{http_code}",
		]);
		if use_http1 {
			cmd.arg("--http1.1");
		}
		if before > 0 {
			cmd.args(["-C", "-"]);
		}
		let out = cmd.arg("-o").arg(tmp).arg(url).output().ok();
		let code = out.as_ref().and_then(|o| o.status.code());
		let http = out.as_ref().and_then(|o| parse_curl_http_code(&o.stdout));
		if code == Some(0) {
			return DownloadOutcome::Ok;
		}
		if code == Some(33) {
			let _ = std::fs::remove_file(tmp);
			if restarted_after_33 {
				return DownloadOutcome::FatalFail;
			}
			restarted_after_33 = true;
			use_http1 = true;
			stalls = 0;
			continue;
		}
		if !is_transient_curl_result(code, http) {
			return DownloadOutcome::FatalFail;
		}
		use_http1 = true;
		if file_len(tmp) > before {
			stalls = 0;
		} else {
			stalls += 1;
			if stalls >= MAX_STALL_ATTEMPTS {
				return DownloadOutcome::TransientFail;
			}
			if code == Some(22) && is_transient_http_status(http) {
				std::thread::sleep(std::time::Duration::from_millis((250 * stalls as u64).min(1000)));
			}
		}
	}
	DownloadOutcome::TransientFail
}

fn fetch_pack_file(url: &str, file: &Path) -> bool {
	let state = in_flight_packs();
	{
		let mut set = match state.mu.lock() {
			Ok(g) => g,
			Err(e) => e.into_inner(),
		};
		while set.contains(url) {
			set = match state.cv.wait(set) {
				Ok(g) => g,
				Err(e) => e.into_inner(),
			};
		}
		if is_nonempty_file(file) {
			return true;
		}
		if is_pack_url_failed(url) {
			return false;
		}
		set.insert(url.to_string());
	}
	let _guard = BatchInFlightGuard { urls: vec![url.to_string()] };
	if let Some(dir) = file.parent() {
		let _ = std::fs::create_dir_all(dir);
	}
	let (tmp, part_guard) = claim_part_path(file);
	match run_curl_download(url, &tmp) {
		DownloadOutcome::Ok if is_nonempty_file(&tmp) && std::fs::rename(&tmp, file).is_ok() => {
			if part_guard.is_none() {
				cleanup_orphan_part_files(file);
			}
			true
		}
		DownloadOutcome::TransientFail if part_guard.is_some() => {
			// Keep the locked `.part` file so the next vibebox run resumes where this one stopped.
			mark_pack_url_failed(url);
			false
		}
		_ => {
			let _ = std::fs::remove_file(&tmp);
			mark_pack_url_failed(url);
			false
		}
	}
}

/// Prefetches up to 4 uncached extent packs in one multiplexed `curl -Z` transfer.
/// Parses per-URL exit codes from `%{urlnum}|%{exitcode}|%{http_code}` so healthy shards are
/// kept, HTTP 404 (exit 22) fails fast without retry, and only transient exits retry over HTTP/1.1.
pub fn prefetch_packs(urls: Vec<String>) {
	// Cap concurrent prefetch threads at 1 on pages.eli.gift so two threads do not
	// double-saturate the congested tunnel (matches parse_prefetch_parallel).
	let slot_limit = if urls.iter().any(|u| u.contains("pages.eli.gift")) {
		1
	} else {
		MAX_ACTIVE_PREFETCH
	};
	if !try_acquire_prefetch_slot(slot_limit) {
		return;
	}
	let state = in_flight_packs();
	let claimed: Vec<(String, PathBuf)> = {
		let mut set = match state.mu.lock() {
			Ok(g) => g,
			Err(e) => e.into_inner(),
		};
		let mut out = Vec::with_capacity(MAX_PREFETCH_BATCH_URLS);
		for url in urls {
			if out.len() >= MAX_PREFETCH_BATCH_URLS {
				break;
			}
			if is_pack_url_failed(&url) || set.contains(&url) {
				continue;
			}
			let file = pack_cache_path(&url);
			if is_nonempty_file(&file) {
				continue;
			}
			set.insert(url.clone());
			out.push((url, file));
		}
		out
	};
	if claimed.is_empty() {
		ACTIVE_PREFETCH.fetch_sub(1, std::sync::atomic::Ordering::Release);
		return;
	}
	let _ = std::thread::Builder::new().name("vext-prefetch".into()).spawn(move || {
		let _active = PrefetchActiveGuard;
		let _guard = BatchInFlightGuard { urls: claimed.iter().map(|(u, _)| u.clone()).collect() };
		let parallel = parse_prefetch_parallel(&claimed).min(claimed.len()).max(1);
		let parallel_s = parallel.to_string();
		let mut fresh_items = Vec::with_capacity(claimed.len());
		let mut resume_items = Vec::new();
		for (url, file) in claimed {
			if let Some(dir) = file.parent() {
				let _ = std::fs::create_dir_all(dir);
			}
			let (tmp, part_guard) = claim_part_path(&file);
			// Resume existing `.part` files individually so `-C -` never leaks across curl -Z URLs.
			if file_len(&tmp) > 0 {
				resume_items.push((url, file, tmp, part_guard));
			} else {
				fresh_items.push((url, file, tmp, part_guard));
			}
		}
		let mut per_url_result: Vec<(Option<i32>, Option<u16>)> = vec![(None, None); fresh_items.len()];
		if !fresh_items.is_empty() {
			let mut cmd = std::process::Command::new("curl");
			cmd.args([
				"-fsSL", "-Z", "--parallel-immediate",
				"--parallel-max", &parallel_s, "--parallel-max-host", &parallel_s,
				"--connect-timeout", "8", "--max-time", "60", "--speed-limit", "1024", "--speed-time", "12", "--keepalive-time", "10",
				"-w", "%{urlnum}|%{exitcode}|%{http_code}\n",
			]);
			if fresh_items.iter().any(|(u, _, _, _)| u.contains("pages.eli.gift")) {
				cmd.arg("--http1.1");
			}
			for (url, _, tmp, _) in &fresh_items {
				cmd.arg("-o").arg(tmp).arg(url);
			}
			let out = cmd.output().ok();
			if let Some(o) = out {
				for line in String::from_utf8_lossy(&o.stdout).lines() {
					let mut parts = line.trim().split('|');
					if let (Some(idx_s), Some(code_s)) = (parts.next(), parts.next()) {
						if let (Ok(idx), Ok(code)) = (idx_s.parse::<usize>(), code_s.parse::<i32>()) {
							let http = parts.next().and_then(|s| s.parse::<u16>().ok());
							if let Some(slot) = per_url_result.get_mut(idx) {
								*slot = (Some(code), http);
							}
						}
					}
				}
			}
		}
		for (url, file, tmp, part_guard) in resume_items {
			match run_curl_download(&url, &tmp) {
				DownloadOutcome::Ok if is_nonempty_file(&tmp) && std::fs::rename(&tmp, &file).is_ok() => {
					if part_guard.is_none() {
						cleanup_orphan_part_files(&file);
					}
					prewarm_raw_sidecar(&url, &file);
				}
				DownloadOutcome::TransientFail if part_guard.is_some() => {
					mark_pack_url_failed(&url);
				}
				_ => {
					let _ = std::fs::remove_file(&tmp);
					mark_pack_url_failed(&url);
				}
			}
			release_in_flight_url(&url);
		}
		for ((url, file, tmp, part_guard), (code, http)) in fresh_items.into_iter().zip(per_url_result.into_iter()) {
			if code == Some(0) && is_nonempty_file(&tmp) {
				if std::fs::rename(&tmp, &file).is_ok() {
					if part_guard.is_none() {
						cleanup_orphan_part_files(&file);
					}
					prewarm_raw_sidecar(&url, &file);
				} else {
					let _ = std::fs::remove_file(&tmp);
					mark_pack_url_failed(&url);
				}
				release_in_flight_url(&url);
				continue;
			}
			if code.is_some() && !is_transient_curl_result(code, http) {
				let _ = std::fs::remove_file(&tmp);
				mark_pack_url_failed(&url);
				release_in_flight_url(&url);
				continue;
			}
			// Preserve partial bytes left by curl -Z so run_curl_download resumes with -C -.
			match run_curl_download(&url, &tmp) {
				DownloadOutcome::Ok if is_nonempty_file(&tmp) && std::fs::rename(&tmp, &file).is_ok() => {
					if part_guard.is_none() {
						cleanup_orphan_part_files(&file);
					}
					prewarm_raw_sidecar(&url, &file);
				}
				DownloadOutcome::TransientFail if part_guard.is_some() => {
					mark_pack_url_failed(&url);
				}
				_ => {
					let _ = std::fs::remove_file(&tmp);
					mark_pack_url_failed(&url);
				}
			}
			release_in_flight_url(&url);
		}
	});
}

fn is_sidecar_fresh(raw_file: &Path, br_file: &Path) -> bool {
	let Ok(raw_meta) = std::fs::metadata(raw_file) else { return false };
	if raw_meta.len() == 0 {
		return false;
	}
	match (raw_meta.modified(), std::fs::metadata(br_file).and_then(|m| m.modified())) {
		(Ok(rm), Ok(bm)) => rm >= bm,
		(Ok(_), Err(_)) => true,
		_ => false,
	}
}

fn write_raw_sidecar(raw_file: &Path, data: &[u8]) -> bool {
	static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
	let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
	let tmp = raw_file.with_extension(format!("raw.{}.{}.tmp", std::process::id(), seq));
	if std::fs::write(&tmp, data).is_err() {
		let _ = std::fs::remove_file(&tmp);
		return false;
	}
	if std::fs::rename(&tmp, raw_file).is_err() {
		let _ = std::fs::remove_file(&tmp);
		return false;
	}
	true
}

fn write_and_map_sidecar(raw_file: &Path, data: &[u8]) -> Option<memmap2::Mmap> {
	if !write_raw_sidecar(raw_file, data) {
		return None;
	}
	let f = std::fs::File::open(raw_file).ok()?;
	unsafe { memmap2::Mmap::map(&f).ok() }
}

/// Pre-decompresses a prefetched `.vpack.br` into its `.raw` sidecar on the background
/// thread so the foreground guest thread gets an immediate mmap hit instead of blocking
/// on synchronous brotli decoding and an 8 MiB write.
fn prewarm_raw_sidecar(url: &str, file: &Path) {
	if !is_brotli_url(url) {
		return;
	}
	let raw_file = raw_sidecar_path(file);
	if is_sidecar_fresh(&raw_file, file) {
		return;
	}
	let Ok(raw) = std::fs::read(file) else {
		return;
	};
	let mut out = Vec::with_capacity(raw.len() * 4);
	if brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut out).is_ok() {
		let _ = write_raw_sidecar(&raw_file, &out);
	}
}

/// Extent packs backed by a lazily created uncompressed `.raw` sidecar file and read-only mmap.
/// Avoids paying synchronous brotli decompression on every emulator run (e.g. ~35 ms/pack on
/// winxp-x64). Falls back to an owned Vec if creating or mapping the sidecar fails.
pub fn load_pack_cached(url: &str) -> Option<PackBuf> {
	let file = pack_cache_path(url);
	if !is_brotli_url(url) {
		if !is_nonempty_file(&file) {
			if is_pack_url_failed(url) {
				return None;
			}
			if !fetch_pack_file(url, &file) {
				eprintln!("vibebox: cannot fetch pack {url}");
				return None;
			}
		}
		if let Ok(f) = std::fs::File::open(&file) {
			if let Ok(m) = unsafe { memmap2::Mmap::map(&f) } {
				return Some(PackBuf::Mapped(m));
			}
		}
		return std::fs::read(&file).ok().map(PackBuf::Owned);
	}

	let raw_file = raw_sidecar_path(&file);
	if is_sidecar_fresh(&raw_file, &file) {
		if let Ok(f) = std::fs::File::open(&raw_file) {
			if let Ok(m) = unsafe { memmap2::Mmap::map(&f) } {
				return Some(PackBuf::Mapped(m));
			}
		}
	}

	if !is_nonempty_file(&file) {
		if is_pack_url_failed(url) {
			return None;
		}
		if !fetch_pack_file(url, &file) {
			eprintln!("vibebox: cannot fetch pack {url}");
			return None;
		}
	}
	for attempt in 0..2 {
		let raw = match std::fs::read(&file) {
			Ok(r) => r,
			Err(_) => {
				if attempt == 0 {
					let _ = std::fs::remove_file(&file);
					let _ = std::fs::remove_file(&raw_file);
					if fetch_pack_file(url, &file) {
						continue;
					}
				}
				return None;
			}
		};
		let mut out = Vec::with_capacity(raw.len() * 4);
		if brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut out).is_ok() {
			if let Some(m) = write_and_map_sidecar(&raw_file, &out) {
				return Some(PackBuf::Mapped(m));
			}
			return Some(PackBuf::Owned(out));
		}
		// Corrupt cached .br file: remove both compressed file and sidecar, then re-fetch once.
		let _ = std::fs::remove_file(&file);
		let _ = std::fs::remove_file(&raw_file);
		if attempt == 0 && !fetch_pack_file(url, &file) {
			eprintln!("vibebox: corrupt pack {url} and re-fetch failed");
			mark_pack_url_failed(url);
			return None;
		}
	}
	mark_pack_url_failed(url);
	None
}

/// Extent packs: read from the shared pack cache (the same file names as
/// tooling/record-vm-boot-manifest.mjs uses), downloading a missing pack with curl, and
/// decompressed here so the JS side never runs its brotli decoder.
pub fn load_pack(url: &str) -> Option<Vec<u8>> {
	let file = pack_cache_path(url);
	if !is_nonempty_file(&file) {
		if is_pack_url_failed(url) {
			return None;
		}
		if !fetch_pack_file(url, &file) {
			eprintln!("vibebox: cannot fetch pack {url}");
			return None;
		}
	}
	for attempt in 0..2 {
		let raw = match std::fs::read(&file) {
			Ok(r) => r,
			Err(_) => {
				if attempt == 0 {
					let _ = std::fs::remove_file(&file);
					if fetch_pack_file(url, &file) {
						continue;
					}
				}
				return None;
			}
		};
		if !is_brotli_url(url) {
			return Some(raw);
		}
		let mut out = Vec::with_capacity(raw.len() * 4);
		if brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut out).is_ok() {
			return Some(out);
		}
		// Corrupt cached .br file: remove and re-fetch once before giving up.
		let _ = std::fs::remove_file(&file);
		if attempt == 0 && !fetch_pack_file(url, &file) {
			eprintln!("vibebox: corrupt pack {url} and re-fetch failed");
			mark_pack_url_failed(url);
			return None;
		}
	}
	mark_pack_url_failed(url);
	None
}

pub fn default_pack_cache() -> PathBuf {
	PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".cache/vibeos-vpack")
}

fn host_pack_load(scope: &mut v8::PinScope, args: v8::FunctionCallbackArguments, mut rv: v8::ReturnValue<v8::Value>) {
	let url = args.get(0).to_rust_string_lossy(scope);
	match load_pack(&url) {
		Some(b) => {
			let a = new_u8array(scope, b);
			rv.set(a.into());
		}
		None => rv.set(v8::null(scope).into()),
	}
}

fn resolve_module<'s>(context: v8::Local<'s, v8::Context>, specifier: v8::Local<'s, v8::String>, _attrs: v8::Local<'s, v8::FixedArray>, referrer: v8::Local<'s, v8::Module>) -> Option<v8::Local<'s, v8::Module>> {
	v8::callback_scope!(unsafe scope, context);
	let spec = specifier.to_rust_string_lossy(scope);
	let base = MODULE_PATHS.with(|m| m.borrow().get(&referrer.get_identity_hash().get()).cloned())?;
	let path = base.parent()?.join(&spec);
	let path = std::fs::canonicalize(&path).unwrap_or(path);
	compile_module_file(scope, &path).ok().map(|(m, _, _)| m)
}

fn compile_module_file<'s>(scope: &mut v8::PinScope<'s, '_>, path: &Path) -> Result<(v8::Local<'s, v8::Module>, usize, bool), String> {
	if let Some(g) = MODULES.with(|m| m.borrow().get(path).cloned()) {
		return Ok((v8::Local::new(scope, &g), 0, true));
	}
	let code = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
	let code_len = code.len();
	let src = v8::String::new(scope, &code).ok_or("module source too large")?;
	let name = v8::String::new(scope, &path.display().to_string()).unwrap();
	let origin = v8::ScriptOrigin::new(scope, name.into(), 0, 0, false, 0, None, false, false, true, None);
	let cache_buf = read_code_cache(path, code_len);
	let (module, cache_hit) = if let Some(ref buf) = cache_buf {
		let cached = v8::script_compiler::CachedData::new(&buf[V8_CACHE_PAYLOAD_OFFSET..]);
		let mut source = v8::script_compiler::Source::new_with_cached_data(src, Some(&origin), cached);
		let m = v8::script_compiler::compile_module2(
			scope,
			&mut source,
			v8::script_compiler::CompileOptions::ConsumeCodeCache,
			v8::script_compiler::NoCacheReason::NoReason,
		)
		.ok_or_else(|| format!("{}: syntax error", path.display()))?;
		let hit = !source.get_cached_data().map(|d| d.rejected()).unwrap_or(true);
		(m, hit)
	} else {
		let mut source = v8::script_compiler::Source::new(src, Some(&origin));
		let m = v8::script_compiler::compile_module(scope, &mut source).ok_or_else(|| format!("{}: syntax error", path.display()))?;
		(m, false)
	};
	MODULE_PATHS.with(|m| m.borrow_mut().insert(module.get_identity_hash().get(), path.to_path_buf()));
	let g = v8::Global::new(scope, module);
	MODULES.with(|m| m.borrow_mut().insert(path.to_path_buf(), g));
	Ok((module, code_len, cache_hit))
}

fn exception_text(tc: &mut v8::PinnedRef<'_, v8::TryCatch<v8::HandleScope>>) -> String {
	let Some(exc) = tc.exception() else { return "unknown exception".into() };
	let mut s = exc.to_rust_string_lossy(tc);
	if let Some(stack) = tc.stack_trace() {
		let st = stack.to_rust_string_lossy(tc);
		if !st.is_empty() {
			s = st;
		}
	}
	s
}

pub struct Legacy {
	exports: HashMap<&'static str, v8::Global<v8::Function>>,
	context: v8::Global<v8::Context>,
	// dropped last: the globals above belong to this isolate
	isolate: v8::OwnedIsolate,
	pub bundle_ms: f64,
	pub load_ms: f64,
	cpus: u32,
}

/// A JS argument for `Legacy::call`.
pub enum Arg<'a> {
	Num(f64),
	Bytes(&'a [u8]),
	Str(&'a str),
}

impl Legacy {
	pub fn new() -> Result<Legacy, String> {
		let t0 = Instant::now();
		let bundle = ensure_bundle(false)?;
		let bundle_ms = t0.elapsed().as_secs_f64() * 1e3;
		init_v8();
		let mut isolate = v8::Isolate::new(v8::CreateParams::default());
		MODULE_PATHS.with(|m| m.borrow_mut().clear());
		MODULES.with(|m| m.borrow_mut().clear());
		let (context, exports) = {
			v8::scope!(let hs, &mut isolate);
			let context = v8::Context::new(hs, Default::default());
			let cs = &mut v8::ContextScope::new(hs, context);
			v8::tc_scope!(let tc, cs);
			let global = context.global(tc);
			let host = v8::Object::new(tc);
			let fns: &[(&str, v8::Local<v8::Function>)] = &[
				("now", v8::Function::new(tc, host_now).unwrap()),
				("print", v8::Function::new(tc, host_print).unwrap()),
				("utf8Encode", v8::Function::new(tc, host_utf8_encode).unwrap()),
				("utf8Decode", v8::Function::new(tc, host_utf8_decode).unwrap()),
				("latin1Decode", v8::Function::new(tc, host_latin1_decode).unwrap()),
				("packLoad", v8::Function::new(tc, host_pack_load).unwrap()),
			];
			for (name, f) in fns {
				let k = v8::String::new(tc, name).unwrap();
				host.set(tc, k.into(), (*f).into());
			}
			let k = v8::String::new(tc, "__vibebox").unwrap();
			global.set(tc, k.into(), host.into());
			let src = v8::String::new(tc, PRELUDE).unwrap();
			let script = v8::Script::compile(tc, src, None).ok_or("prelude does not compile")?;
			if script.run(tc).is_none() {
				return Err(format!("prelude: {}", exception_text(tc)));
			}
			let (module, bundle_len, cache_hit) = match compile_module_file(tc, &bundle) {
				Ok(m) => m,
				Err(e) => return Err(format!("{e}: {}", exception_text(tc))),
			};
			if module.instantiate_module(tc, resolve_module) != Some(true) {
				return Err(format!("instantiate: {}", exception_text(tc)));
			}
			if module.evaluate(tc).is_none() || module.get_status() == v8::ModuleStatus::Errored {
				let e = if tc.has_caught() { exception_text(tc) } else { module.get_exception().to_rust_string_lossy(tc) };
				return Err(format!("evaluate: {e}"));
			}
			if !cache_hit && bundle_len > 0 {
				if let Some(cd) = module.get_unbound_module_script(tc).create_code_cache() {
					write_code_cache(&bundle, bundle_len, &cd);
				}
			}
			let ns: v8::Local<v8::Object> = module.get_module_namespace().try_into().map_err(|_| "module namespace is not an object")?;
			let mut exports = HashMap::new();
			for name in EXPORTS {
				let k = v8::String::new(tc, name).unwrap();
				let v = ns.get(tc, k.into()).ok_or_else(|| format!("export {name} missing"))?;
				let f: v8::Local<v8::Function> = v.try_into().map_err(|_| format!("export {name} is not a function"))?;
				exports.insert(*name, v8::Global::new(tc, f));
			}
			(v8::Global::new(tc, context), exports)
		};
		Ok(Legacy { exports, context, isolate, bundle_ms, load_ms: t0.elapsed().as_secs_f64() * 1e3 - bundle_ms, cpus: 2 })
	}

	/// Calls an export and hands the result to `read` inside the same scope.
	pub fn call<R>(&mut self, name: &str, args: &[Arg], read: impl for<'s, 'i> FnOnce(&mut v8::PinScope<'s, 'i>, v8::Local<'s, v8::Value>) -> R) -> Result<R, String> {
		let f = self.exports.get(name).ok_or_else(|| format!("no export {name}"))?;
		v8::scope!(let hs, &mut self.isolate);
		let ctx = v8::Local::new(hs, &self.context);
		let cs = &mut v8::ContextScope::new(hs, ctx);
		v8::tc_scope!(let tc, cs);
		let f = v8::Local::new(tc, f);
		let mut argv: Vec<v8::Local<v8::Value>> = Vec::with_capacity(args.len());
		for a in args {
			argv.push(match a {
				Arg::Num(n) => v8::Number::new(tc, *n).into(),
				Arg::Bytes(b) => new_u8array(tc, b.to_vec()).into(),
				Arg::Str(t) => v8::String::new(tc, t).unwrap().into(),
			});
		}
		let recv = v8::undefined(tc).into();
		match f.call(tc, recv, &argv) {
			Some(v) => Ok(read(tc, v)),
			None => Err(format!("{name}: {}", exception_text(tc))),
		}
	}

	fn call_num(&mut self, name: &str, args: &[Arg]) -> Result<f64, String> {
		self.call(name, args, |s, v| v.number_value(s).unwrap_or(0.0))
	}

	fn call_string(&mut self, name: &str, args: &[Arg]) -> Result<String, String> {
		self.call(name, args, |s, v| v.to_rust_string_lossy(s))
	}

	fn call_bytes(&mut self, name: &str, args: &[Arg]) -> Result<Vec<u8>, String> {
		self.call(name, args, |_s, v| match v8::Local::<v8::ArrayBufferView>::try_from(v) {
			Ok(view) => {
				let mut out = vec![0u8; view.byte_length()];
				view.copy_contents(&mut out);
				out
			}
			Err(_) => Vec::new(),
		})
	}

	fn call_nums(&mut self, name: &str, args: &[Arg]) -> Result<Vec<f64>, String> {
		self.call(name, args, |s, v| match v8::Local::<v8::Array>::try_from(v) {
			Ok(a) => (0..a.length()).map(|i| a.get_index(s, i).and_then(|x| x.number_value(s)).unwrap_or(0.0)).collect(),
			Err(_) => Vec::new(),
		})
	}

	pub fn attach_disk(&mut self, drive: u8, bytes: &[u8]) -> Result<(), String> {
		self.call("attachDisk", &[Arg::Num(drive as f64), Arg::Bytes(bytes)], |_, _| ())
	}

	pub fn attach_extent_hda(&mut self, map: &[u8]) -> Result<usize, String> {
		Ok(self.call_num("attachExtentHda", &[Arg::Bytes(map)])? as usize)
	}

	pub fn set_trace(&mut self, filters: &[String]) -> Result<(), String> {
		let joined = filters.join(",");
		self.call("setTrace", &[Arg::Str(&joined)], |_, _| ())
	}

	pub fn hle_stats(&mut self) -> String {
		self.call_string("hleStats", &[]).unwrap_or_default()
	}

	/// V8 heap in use, for the perf overlay.
	pub fn heap_bytes(&mut self) -> usize {
		let s = self.isolate.get_heap_statistics();
		s.used_heap_size()
	}

	pub fn restore(&mut self, vds: &[u8], cpus: u32) -> Result<String, String> {
		self.cpus = cpus;
		self.call_string("restore", &[Arg::Bytes(vds), Arg::Num(cpus as f64)])
	}

	pub fn boot_cold(&mut self, memory_mb: u32, cpus: u32) -> Result<String, String> {
		self.cpus = cpus;
		self.call_string("bootCold", &[Arg::Num(memory_mb as f64), Arg::Num(cpus as f64)])
	}

	fn run_js(&mut self, budget: u64, deadline_ms: f64) -> RunStats {
		let t = Instant::now();
		let n = match self.call_num("run", &[Arg::Num(budget as f64), Arg::Num(deadline_ms)]) {
			Ok(n) => n as u64,
			Err(e) => {
				eprintln!("vibebox: legacy run: {e}");
				0
			}
		};
		let halted = self.call("halted", &[], |_, v| v.is_true()).unwrap_or(false);
		RunStats { instructions: n, elapsed: t.elapsed(), halted }
	}
}

impl Engine for Legacy {
	fn name(&self) -> &'static str {
		"legacy (V8)"
	}

	fn run(&mut self, n: u64) -> RunStats {
		self.run_js(n, 0.0)
	}

	fn run_until(&mut self, deadline: Instant) -> RunStats {
		let t0 = Instant::now();
		let mut total = 0u64;
		let mut halted = false;
		loop {
			let now = Instant::now();
			if now >= deadline {
				break;
			}
			let now_ms = START.get().unwrap().elapsed().as_secs_f64() * 1e3;
			let left = deadline.saturating_duration_since(now).as_secs_f64() * 1e3;
			let s = self.run_js(0, now_ms + left);
			total += s.instructions;
			halted = s.halted;
			if !halted {
				continue;
			}
			let rem = deadline.saturating_duration_since(Instant::now());
			if rem.is_zero() {
				break;
			}
			std::thread::sleep(rem.min(std::time::Duration::from_millis(8)));
		}
		RunStats { instructions: total, elapsed: t0.elapsed(), halted }
	}

	fn key(&mut self, scancode: u8) {
		let _ = self.call("key", &[Arg::Num(scancode as f64)], |_, _| ());
	}

	fn mouse_rel(&mut self, dx: i32, dy: i32, buttons: u8) {
		let _ = self.call("mouseRel", &[Arg::Num(dx as f64), Arg::Num(dy as f64), Arg::Num(buttons as f64)], |_, _| ());
	}

	fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8) {
		let _ = self.call("mouseAbs", &[Arg::Num(x as f64), Arg::Num(y as f64), Arg::Num(buttons as f64)], |_, _| ());
	}

	fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		// the frame buffer lives in V8; copy it straight out of the typed array's backing store
		let res = self.call("frame", &[], |_s, v| {
			if let Ok(view) = v8::Local::<v8::ArrayBufferView>::try_from(v) {
				let n = view.byte_length() / 4;
				out.resize(n, 0);
				let bytes = unsafe { std::slice::from_raw_parts_mut(out.as_mut_ptr() as *mut u8, n * 4) };
				view.copy_contents(bytes);
			}
		});
		if res.is_err() {
			return (0, 0);
		}
		let wh = self.call_nums("frameSize", &[]).unwrap_or_default();
		let (w, h) = (wh.first().copied().unwrap_or(0.0) as u32, wh.get(1).copied().unwrap_or(0.0) as u32);
		out.truncate((w * h) as usize);
		(w, h)
	}

	fn request_display_resize(&mut self, width: u32, height: u32) -> (u32, u32) {
		let wh = self.call_nums("requestDisplayResize", &[Arg::Num(width as f64), Arg::Num(height as f64)]).unwrap_or_default();
		let w = wh.first().copied().unwrap_or(width as f64) as u32;
		let h = wh.get(1).copied().unwrap_or(height as f64) as u32;
		(w, h)
	}

	fn cpu_state(&mut self) -> CpuState {
		let v = self.call_nums("cpuState", &[]).unwrap_or_default();
		let g64 = |i: usize| {
			let lo = v.get(i * 2).copied().unwrap_or(0.0) as u32 as u64;
			let hi = v.get(i * 2 + 1).copied().unwrap_or(0.0) as u32 as u64;
			lo | (hi << 32)
		};
		CpuState { ip: g64(0), regs: std::array::from_fn(|i| g64(1 + i)), sregs: std::array::from_fn(|i| v.get(18 + i).copied().unwrap_or(0.0) as u16) }
	}

	fn text_screen(&mut self) -> String {
		self.call_string("textScreen", &[]).unwrap_or_default()
	}

	fn save(&mut self) -> Option<Vec<u8>> {
		self.call_bytes("save", &[]).ok()
	}

	fn load(&mut self, vds: &[u8]) -> Result<(), String> {
		self.restore(vds, self.cpus).map(|_| ())
	}

	fn extra_stats(&mut self) -> String {
		let mut s = format!("V8 heap {:.1} MB", self.heap_bytes() as f64 / 1e6);
		let hle = self.hle_stats();
		if !hle.is_empty() {
			s.push_str("\nHLE calls:\n");
			s.push_str(&hle);
		}
		s
	}

	fn profile_probe(&mut self) -> EngineProfileProbe {
		let st = self.cpu_state();
		let hle = self.hle_stats();
		let mut by_mod: HashMap<String, f64> = HashMap::new();
		for line in hle.lines() {
			let trimmed = line.trim();
			if let Some((sym, rest)) = trimmed.split_once(':') {
				let module = sym.split('!').next().unwrap_or(sym).trim();
				let count: f64 = rest.trim().split_whitespace().next().and_then(|n| n.parse().ok()).unwrap_or(1.0);
				if !module.is_empty() {
					*by_mod.entry(module.to_string()).or_insert(0.0) += count.max(1.0);
				}
			}
		}
		let mut guest_modules: Vec<(String, String, f64)> = by_mod.into_iter().map(|(m, w)| (m, "HRT/V8".to_string(), w)).collect();
		guest_modules.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
		EngineProfileProbe {
			rip: st.ip,
			cr3: 0,
			cpl: (st.sregs[1] & 3) as u8,
			is_protected: st.ip > 0xF_FFFF,
			is_64bit: false,
			guest_ram_mb: self.heap_bytes() as f64 / 1e6,
			svga_enabled: true,
			jit_enabled: false,
			disk_ops: 0,
			disk_irq_pending: false,
			net_ops: 0,
			audio_active: false,
			guest_modules,
		}
	}
}
