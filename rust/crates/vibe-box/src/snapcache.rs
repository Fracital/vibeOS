//! Local-first snapshot loading for instant resume.
//!
//! A .vds.br costs a full Brotli decode on every start (winxp.vds.br: 23 MB to 111 MB, about
//! 290 ms on devbox), which alone breaks the 100 ms command-to-first-frame budget. The first
//! run decodes once and keeps the raw VDS1 bytes in the cache directory, keyed by the source
//! file's name, size and mtime; every later run maps that file read-only and hands the
//! mapping to `Machine::restore`, which copies each page straight out of the page cache.
//! Uncompressed .vds files are mapped directly. URLs are fetched once into the same cache.
//!
//! Next to each cached snapshot sits `<key>.ram`: guest RAM as one flat sparse file (ramSize
//! bytes, the snapshot's 4 KiB pages at their physical offsets, holes for zero pages), so the
//! machine can back RAM with a private copy-on-write mapping of it instead of copying pages.
//!
//! Cache directory: $VIBEBOX_CACHE, else $XDG_CACHE_HOME/vibebox, else ~/.cache/vibebox.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs::File;
use std::io::{Read, Write};
use std::os::unix::fs::FileExt;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub enum SnapBytes {
	Mapped(memmap2::Mmap),
	Owned(Vec<u8>),
}

impl Deref for SnapBytes {
	type Target = [u8];
	fn deref(&self) -> &[u8] {
		match self {
			SnapBytes::Mapped(m) => m,
			SnapBytes::Owned(v) => v,
		}
	}
}

/// Where the bytes came from, for the startup timing line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
	/// raw .vds mapped in place
	Mapped,
	/// decoded copy from an earlier run, mapped
	Cached,
	/// decoded now (first run); the decoded copy was written to the cache
	Decoded,
}

pub fn cache_dir() -> PathBuf {
	if let Some(d) = std::env::var_os("VIBEBOX_CACHE") {
		return PathBuf::from(d);
	}
	if let Some(d) = std::env::var_os("XDG_CACHE_HOME") {
		return PathBuf::from(d).join("vibebox");
	}
	PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".cache/vibebox")
}

fn map(path: &Path) -> Result<memmap2::Mmap, String> {
	let f = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
	// SAFETY: cache files are written to a temporary name and renamed into place, so a mapped
	// file is never truncated or rewritten underneath the mapping by vibebox itself
	unsafe { memmap2::Mmap::map(&f) }.map_err(|e| format!("mmap {}: {e}", path.display()))
}

fn safe_name(s: &str) -> String {
	let mut out = String::with_capacity(s.len());
	for c in s.chars() {
		let c = if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' };
		if !(c == '_' && out.ends_with('_')) {
			out.push(c);
		}
	}
	out
}

/// Extracts the base snapshot stem (for example `"tiny10"` from
/// `"https://pages.eli.gift/vibedos/states/tiny10.vds.br"`, `"/vibedos-states/tiny10.vds"`,
/// `"tiny10.vds.manifest.json"`, `"tiny10.vds.br"`, or `"tiny10"`).
pub fn snapshot_stem(spec: &str) -> Option<String> {
	let trimmed = spec.trim();
	if trimmed.is_empty() {
		return None;
	}
	let without_query = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
	let file = without_query.rsplit('/').next().unwrap_or(without_query);
	if file.is_empty() {
		return None;
	}
	let stem = file
		.strip_suffix(".vds.manifest.json")
		.or_else(|| file.strip_suffix(".br").and_then(|s| s.strip_suffix(".vds")))
		.or_else(|| file.strip_suffix(".vds"))
		.unwrap_or(file);
	if stem.is_empty() { None } else { Some(stem.to_string()) }
}

/// Returns true when `spec` references a sharded `.vds.manifest.json` snapshot manifest.
pub fn is_sharded_manifest_spec(spec: &str) -> bool {
	let trimmed = spec.trim();
	if trimmed.is_empty() {
		return false;
	}
	let without_query = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
	without_query.to_ascii_lowercase().ends_with(".vds.manifest.json")
}

const SHARD_MAX_CHUNK_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VdsChunk {
	pub hash: String,
	pub offset: u64,
	pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VdsShardManifest {
	pub version: u64,
	pub kind: String,
	pub id: String,
	pub filename: String,
	pub codec: String,
	pub total_bytes: u64,
	pub sha256: String,
	pub chunk_dir: String,
	pub chunk_max_bytes: u64,
	pub chunks: Vec<VdsChunk>,
}

fn is_valid_sha256_lower_hex(s: &str) -> bool {
	s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn json_exact_u64(v: &crate::ui::serde_json_lite::Value) -> Option<u64> {
	let n = v.num()?;
	if !n.is_finite() || n < 0.0 || n.fract() != 0.0 || n > (1u64 << 53) as f64 {
		return None;
	}
	Some(n as u64)
}

fn validate_chunk_dir(dir: &str) -> Result<String, String> {
	let cleaned = dir.trim().trim_end_matches('/');
	if cleaned.is_empty() || cleaned.starts_with('/') || cleaned.contains('\\') {
		return Err(format!("invalid chunkDir: {dir:?}"));
	}
	for part in cleaned.split('/') {
		if part.is_empty() || part == "." || part == ".." {
			return Err(format!("invalid chunkDir: {dir:?}"));
		}
	}
	Ok(cleaned.to_string())
}

/// Parses and validates a `<stem>.vds.manifest.json` payload.
pub fn parse_vds_shard_manifest(text: &str) -> Result<VdsShardManifest, String> {
	let root = crate::ui::serde_json_lite::parse(text).map_err(|e| format!("invalid manifest JSON: {e}"))?;
	let version = root.get("version").and_then(json_exact_u64).ok_or_else(|| "missing or invalid version".to_string())?;
	if version != 1 {
		return Err(format!("unsupported manifest version: {version}"));
	}
	let kind = root.get("kind").and_then(|v| v.str()).unwrap_or("").trim().to_string();
	if kind != "vds-brotli" {
		return Err(format!("unsupported manifest kind: {kind:?}"));
	}
	let codec = root.get("codec").and_then(|v| v.str()).unwrap_or("").trim().to_string();
	if codec != "br" {
		return Err(format!("unsupported manifest codec: {codec:?}"));
	}
	let id = root.get("id").and_then(|v| v.str()).unwrap_or("").trim().to_string();
	if id.is_empty() {
		return Err("missing manifest id".into());
	}
	let filename = root.get("filename").and_then(|v| v.str()).unwrap_or("").trim().to_string();
	if filename.is_empty() {
		return Err("missing manifest filename".into());
	}
	let total_bytes = root.get("totalBytes").and_then(json_exact_u64).ok_or_else(|| "missing or invalid totalBytes".to_string())?;
	let sha256 = root.get("sha256").and_then(|v| v.str()).unwrap_or("").trim().to_string();
	if !is_valid_sha256_lower_hex(&sha256) {
		return Err("missing or invalid full sha256".into());
	}
	let chunk_dir_raw = match root.get("chunkDir") {
		Some(v) => v.str().ok_or_else(|| "invalid chunkDir".to_string())?,
		None => "chunks",
	};
	let chunk_dir = validate_chunk_dir(chunk_dir_raw)?;
	let chunk_max_bytes = root
		.get("chunkMaxBytes")
		.and_then(json_exact_u64)
		.ok_or_else(|| "missing or invalid chunkMaxBytes".to_string())?;
	if chunk_max_bytes == 0 || chunk_max_bytes > SHARD_MAX_CHUNK_BYTES {
		return Err(format!("invalid chunkMaxBytes: {chunk_max_bytes}"));
	}
	let raw_chunks = match root.get("chunks") {
		Some(crate::ui::serde_json_lite::Value::Arr(a)) => a.as_slice(),
		_ => return Err("manifest chunks must be an array".into()),
	};
	if total_bytes > 0 && raw_chunks.is_empty() {
		return Err("non-empty snapshot has no chunks".into());
	}
	let mut expected_offset = 0u64;
	let mut chunks = Vec::with_capacity(raw_chunks.len());
	for (i, item) in raw_chunks.iter().enumerate() {
		let hash = item.get("hash").and_then(|v| v.str()).unwrap_or("").trim().to_string();
		if !is_valid_sha256_lower_hex(&hash) {
			return Err(format!("chunk {i} has invalid hash"));
		}
		let offset = item.get("offset").and_then(json_exact_u64).ok_or_else(|| format!("chunk {i} missing or invalid offset"))?;
		if offset != expected_offset {
			return Err(format!("chunk {i} offset {offset} != expected {expected_offset}"));
		}
		let size = item.get("size").and_then(json_exact_u64).ok_or_else(|| format!("chunk {i} missing or invalid size"))?;
		if size == 0 || size > chunk_max_bytes {
			return Err(format!("chunk {i} has invalid size {size}"));
		}
		chunks.push(VdsChunk { hash, offset, size });
		expected_offset = expected_offset.checked_add(size).ok_or_else(|| format!("chunk {i} offset overflow"))?;
	}
	if expected_offset != total_bytes {
		return Err(format!("chunk sizes sum to {expected_offset}, expected {total_bytes}"));
	}
	Ok(VdsShardManifest {
		version,
		kind,
		id,
		filename,
		codec,
		total_bytes,
		sha256,
		chunk_dir,
		chunk_max_bytes,
		chunks,
	})
}

fn manifest_base_dir_url(manifest_url: &str) -> String {
	let trimmed = manifest_url.trim();
	let without_query = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
	match without_query.rfind('/') {
		Some(idx) => without_query[..=idx].to_string(),
		None => String::new(),
	}
}

fn file_matches_size_and_sha256(path: &Path, expected_size: u64, expected_sha256: &str) -> bool {
	let Ok(meta) = std::fs::metadata(path) else {
		return false;
	};
	if meta.len() != expected_size {
		return false;
	}
	crate::update::file_sha256(path).as_deref() == Some(expected_sha256)
}


fn is_transient_curl_exit(code: Option<i32>) -> bool {
	matches!(code, Some(18 | 28 | 52 | 55 | 56 | 92))
}

/// Retries curl only on transient transport resets or partial transfers (never HTTP 404 exit 22).
/// Preserves partial downloads and resumes with `--http1.1 -C -` (restarting fresh once on exit 33).
fn run_curl_with_retry(base_args: &[&str], out_path: Option<&Path>, url: &str) -> Option<std::process::Output> {
	// Multi-MB downloads from DYNAMIC origins (e.g. pages.eli.gift) can close every ~12 s;
	// preserve partial bytes immediately on attempt 1+ with `--http1.1 -C -` and stop only
	// after 3 consecutive zero-progress attempts (matching legacy.rs run_curl_download).
	const MAX_RESUME_ATTEMPTS: usize = 24;
	const MAX_STALL_ATTEMPTS: usize = 3;
	let file_len = |p: &Path| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
	let max_attempts = if out_path.is_some() { MAX_RESUME_ATTEMPTS } else { 4 };
	let mut use_http1 = out_path.is_some_and(|p| file_len(p) > 0) || url.contains("pages.eli.gift");
	let mut restarted_no_range = false;
	let mut stalls = 0usize;
	let mut last: Option<std::process::Output> = None;
	for _ in 0..max_attempts {
		let before = out_path.map(file_len).unwrap_or(0);
		let mut cmd = std::process::Command::new("curl");
		cmd.args(base_args).args(["--speed-limit", "1024", "--speed-time", "12", "--keepalive-time", "10"]);
		if use_http1 {
			cmd.arg("--http1.1");
		}
		if let Some(p) = out_path {
			if before > 0 {
				cmd.args(["-C", "-"]);
			}
			cmd.arg("-o").arg(p);
		}
		cmd.arg(url).stderr(std::process::Stdio::null());
		let out = cmd.output().ok()?;
		if out.status.success() {
			return Some(out);
		}
		let code = out.status.code();
		last = Some(out);
		if code == Some(33) && out_path.is_some() && !restarted_no_range {
			restarted_no_range = true;
			if let Some(p) = out_path {
				let _ = std::fs::remove_file(p);
			}
			use_http1 = true;
			stalls = 0;
			continue;
		}
		if !is_transient_curl_exit(code) {
			break;
		}
		use_http1 = true;
		if let Some(p) = out_path {
			if file_len(p) > before {
				stalls = 0;
			} else {
				stalls += 1;
				if stalls >= MAX_STALL_ATTEMPTS {
					break;
				}
			}
		}
	}
	last
}

fn fetch_chunk_verified(url: &str, dest: &Path, expected_size: u64, expected_hash: &str) -> Result<(), String> {
	if dest.is_file() {
		if file_matches_size_and_sha256(dest, expected_size, expected_hash) {
			return Ok(());
		}
		let _ = std::fs::remove_file(dest);
	}
	if let Some(dir) = dest.parent() {
		std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
	}
	let tmp = dest.with_extension(format!("bin.{}.tmp", std::process::id()));
	for attempt in 0..2 {
		let out = run_curl_with_retry(
			&["-fsSL", "--retry", "0", "--connect-timeout", "10", "--max-time", "60"],
			Some(&tmp),
			url,
		);
		let code = out.as_ref().and_then(|o| o.status.code());
		if code != Some(0) {
			let _ = std::fs::remove_file(&tmp);
			if attempt == 0 && is_transient_curl_exit(code) {
				continue;
			}
			return Err(format!("cannot fetch chunk {expected_hash} from {url}"));
		}
		let meta = std::fs::metadata(&tmp).map_err(|e| format!("{}: {e}", tmp.display()))?;
		if meta.len() != expected_size {
			let _ = std::fs::remove_file(&tmp);
			if attempt == 0 {
				continue;
			}
			return Err(format!("chunk {expected_hash} size mismatch from {url}: got {}, expected {expected_size}", meta.len()));
		}
		let have = crate::update::file_sha256(&tmp).unwrap_or_default();
		if have != expected_hash {
			let _ = std::fs::remove_file(&tmp);
			if attempt == 0 {
				continue;
			}
			return Err(format!("chunk SHA-256 mismatch for {url}: expected {expected_hash}, got {have}"));
		}
		std::fs::rename(&tmp, dest).map_err(|e| {
			let _ = std::fs::remove_file(&tmp);
			format!("cannot install chunk to {}: {e}", dest.display())
		})?;
		return Ok(());
	}
	Err(format!("cannot fetch chunk {expected_hash} from {url}"))
}

fn reassemble_sharded_manifest_with_dir(
	manifest: &VdsShardManifest,
	manifest_url: Option<&str>,
	local_manifest_dir: Option<&Path>,
	chunks_cache_dir: &Path,
	dest_vds_br: &Path,
) -> Result<PathBuf, String> {
	if dest_vds_br.is_file() && file_matches_size_and_sha256(dest_vds_br, manifest.total_bytes, &manifest.sha256) {
		return Ok(dest_vds_br.to_path_buf());
	}
	let mut chunk_paths: Vec<PathBuf> = Vec::with_capacity(manifest.chunks.len());
	let base_url = manifest_url.map(manifest_base_dir_url);
	for chunk in &manifest.chunks {
		if let Some(local_dir) = local_manifest_dir {
			let local_chunk = local_dir.join(&manifest.chunk_dir).join(format!("{}.bin", chunk.hash));
			if local_chunk.is_file() && file_matches_size_and_sha256(&local_chunk, chunk.size, &chunk.hash) {
				chunk_paths.push(local_chunk);
				continue;
			}
		}
		let cached_chunk = chunks_cache_dir.join(format!("{}.bin", chunk.hash));
		if cached_chunk.is_file() && file_matches_size_and_sha256(&cached_chunk, chunk.size, &chunk.hash) {
			chunk_paths.push(cached_chunk);
			continue;
		}
		let Some(ref base) = base_url else {
			return Err(format!("missing local chunk {} in {}", chunk.hash, chunks_cache_dir.display()));
		};
		let chunk_url = format!("{base}{}/{}.bin", manifest.chunk_dir, chunk.hash);
		fetch_chunk_verified(&chunk_url, &cached_chunk, chunk.size, &chunk.hash)?;
		chunk_paths.push(cached_chunk);
	}
	if let Some(dir) = dest_vds_br.parent() {
		std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
	}
	let tmp = dest_vds_br.with_extension(format!("br.{}.tmp", std::process::id()));
	let write_res = (|| -> std::io::Result<()> {
		let mut out = File::create(&tmp)?;
		for chunk_path in &chunk_paths {
			let mut src = File::open(chunk_path)?;
			std::io::copy(&mut src, &mut out)?;
		}
		out.flush()?;
		Ok(())
	})();
	if let Err(e) = write_res {
		let _ = std::fs::remove_file(&tmp);
		return Err(format!("cannot reassemble {}: {e}", dest_vds_br.display()));
	}
	let meta = std::fs::metadata(&tmp).map_err(|e| {
		let _ = std::fs::remove_file(&tmp);
		format!("{}: {e}", tmp.display())
	})?;
	if meta.len() != manifest.total_bytes {
		let _ = std::fs::remove_file(&tmp);
		return Err(format!("reassembled snapshot size mismatch: got {}, expected {}", meta.len(), manifest.total_bytes));
	}
	let have = crate::update::file_sha256(&tmp).unwrap_or_default();
	if have != manifest.sha256 {
		let _ = std::fs::remove_file(&tmp);
		return Err(format!("reassembled snapshot SHA-256 mismatch: expected {}, got {have}", manifest.sha256));
	}
	std::fs::rename(&tmp, dest_vds_br).map_err(|e| {
		let _ = std::fs::remove_file(&tmp);
		format!("cannot install reassembled snapshot to {}: {e}", dest_vds_br.display())
	})?;
	Ok(dest_vds_br.to_path_buf())
}

/// Downloads a sharded `.vds.manifest.json`, caches verified chunks under
/// `<cache_dir>/chunks/<sha256>.bin`, and stream-reassembles to `dest_vds_br`
/// only when its SHA-256 mismatches or it does not exist yet.
pub fn fetch_sharded_manifest(manifest_url: &str, dest_vds_br: &Path) -> Result<PathBuf, String> {
	let out = run_curl_with_retry(
		&["-fsSL", "--retry", "3", "--connect-timeout", "15", "--max-time", "30"],
		None,
		manifest_url,
	)
	.ok_or_else(|| format!("cannot fetch manifest {manifest_url}"))?;
	if !out.status.success() {
		return Err(format!("cannot fetch manifest {manifest_url}"));
	}
	let text = String::from_utf8_lossy(&out.stdout);
	let manifest = parse_vds_shard_manifest(&text)?;
	let chunks_cache_dir = cache_dir().join("chunks");
	reassemble_sharded_manifest_with_dir(&manifest, Some(manifest_url), None, &chunks_cache_dir, dest_vds_br)
}

fn find_local_manifest_path(spec: &str) -> Option<PathBuf> {
	let trimmed = spec.trim();
	if !is_sharded_manifest_spec(trimmed) {
		return None;
	}
	if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
		return None;
	}
	let direct = PathBuf::from(trimmed);
	if direct.is_file() {
		return Some(direct);
	}
	let root = crate::repo_root();
	let rel = trimmed.trim_start_matches('/');
	let pub_path = root.join("public").join(rel);
	if pub_path.is_file() {
		return Some(pub_path);
	}
	let root_path = root.join(rel);
	if root_path.is_file() {
		return Some(root_path);
	}
	None
}

/// Checks local snapshot locations without performing any network request.
/// Lookup order:
/// 1. Exact path and `<path>.br` (for non-URL specs)
/// 2. `<repo_root>/public/<spec>` and `.br` (for `/vibedos-states/...` paths)
/// 3. `<repo_root>/public/vibedos-states/<name>.vds.br` and `.vds`
/// 4. `/tmp/vibedos-cache/states/<name>.vds.br` and `.vds`
/// 5. `<cache_dir>/states/<name>.vds.br` and `.vds`
/// 6. `<cache_dir>/download/<name>.vds.br` and `.vds`
pub fn find_local_snapshot(spec: &str) -> Option<PathBuf> {
	let trimmed = spec.trim();
	if trimmed.is_empty() {
		return None;
	}
	let is_url = trimmed.starts_with("http://") || trimmed.starts_with("https://");
	let root = crate::repo_root();
	if !is_url && !is_sharded_manifest_spec(trimmed) {
		let direct = PathBuf::from(trimmed);
		if direct.is_file() {
			return Some(direct);
		}
		let direct_br = PathBuf::from(format!("{trimmed}.br"));
		if direct_br.is_file() {
			return Some(direct_br);
		}
		let rel = trimmed.trim_start_matches('/');
		let pub_path = root.join("public").join(rel);
		if pub_path.is_file() {
			return Some(pub_path);
		}
		let pub_br = root.join("public").join(format!("{rel}.br"));
		if pub_br.is_file() {
			return Some(pub_br);
		}
		let root_path = root.join(rel);
		if root_path.is_file() {
			return Some(root_path);
		}
		let root_br = root.join(format!("{rel}.br"));
		if root_br.is_file() {
			return Some(root_br);
		}
	}

	let stem = snapshot_stem(trimmed)?;
	let dirs = [
		root.join("public/vibedos-states"),
		PathBuf::from("/tmp/vibedos-cache/states"),
		cache_dir().join("states"),
		cache_dir().join("download"),
	];
	for dir in dirs {
		for ext in ["vds.br", "vds"] {
			let cand = dir.join(format!("{stem}.{ext}"));
			if cand.is_file() {
				return Some(cand);
			}
		}
	}
	None
}

/// Returns true when the leading bytes look like an HTML error page or SPA fallback.
fn looks_like_html(head: &[u8]) -> bool {
	let trimmed = match head.iter().position(|b| !b.is_ascii_whitespace()) {
		Some(i) => &head[i..],
		None => return false,
	};
	let n = trimmed.len().min(16);
	let lower = String::from_utf8_lossy(&trimmed[..n]).to_ascii_lowercase();
	lower.starts_with("<!doctype") || lower.starts_with("<html") || lower.starts_with("<!--")
}

/// Validates a downloaded snapshot temp file before atomic rename into the cache.
/// Rejects empty files, HTML fallback pages, invalid brotli streams, and SHA-256 mismatches.
fn validate_downloaded_file(path: &Path, expect_brotli: bool, expected_sha_prefix: Option<&str>) -> Result<(), String> {
	let meta = std::fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
	if meta.len() == 0 {
		return Err("downloaded file is empty".into());
	}
	let mut f = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
	let mut head = [0u8; 128];
	let n = f.read(&mut head).map_err(|e| format!("{}: {e}", path.display()))?;
	if looks_like_html(&head[..n]) {
		return Err("server returned HTML instead of binary asset".into());
	}
	if expect_brotli {
		let bf = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
		let mut dec = brotli_decompressor::Decompressor::new(bf, 1 << 16);
		let mut sink = std::io::sink();
		let decoded = std::io::copy(&mut dec, &mut sink).map_err(|e| format!("invalid brotli stream: {e}"))?;
		if decoded == 0 {
			return Err("decoded brotli stream is empty".into());
		}
	}
	if let Some(want) = expected_sha_prefix {
		let have = crate::update::file_sha256(path).ok_or_else(|| "cannot compute SHA-256 of downloaded file".to_string())?;
		if !have.starts_with(want) {
			return Err(format!("SHA-256 mismatch (got {}, want prefix {want})", &have[..want.len().min(have.len())]));
		}
	}
	Ok(())
}

/// Fetches a URL into `dest` atomically via curl and returns `dest`.
/// Validates the downloaded temp file before renaming so dead mirrors and HTML SPA fallbacks
/// never clobber an existing working cache entry.
fn fetch_to_validated(url: &str, dest: PathBuf, force_replace: bool, expect_brotli: bool, expected_sha_prefix: Option<&str>) -> Result<PathBuf, String> {
	if !force_replace && dest.is_file() {
		return Ok(dest);
	}
	if let Some(dir) = dest.parent() {
		std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
	}
	let tmp = dest.with_extension(format!("{}.tmp", std::process::id()));
	let ok = run_curl_with_retry(
		&["-fsSL", "--retry", "0", "--connect-timeout", "10", "--max-time", "60"],
		Some(&tmp),
		url,
	)
	.map(|o| o.status.success())
	.unwrap_or(false);
	if !ok {
		let _ = std::fs::remove_file(&tmp);
		return Err(format!("cannot fetch {url}"));
	}
	if let Err(reason) = validate_downloaded_file(&tmp, expect_brotli, expected_sha_prefix) {
		let _ = std::fs::remove_file(&tmp);
		return Err(format!("invalid download from {url}: {reason}"));
	}
	if std::fs::rename(&tmp, &dest).is_err() {
		let _ = std::fs::remove_file(&tmp);
		return Err(format!("cannot install downloaded file to {}", dest.display()));
	}
	Ok(dest)
}

/// Fetches a URL into `dest` atomically via curl and returns `dest`.
fn fetch_to(url: &str, dest: PathBuf) -> Result<PathBuf, String> {
	let expect_brotli = dest.extension() == Some(OsStr::new("br"));
	fetch_to_validated(url, dest, false, expect_brotli, None)
}

/// Fetches a URL into the cache once (curl, as the pack cache does) and returns the local path.
/// Refreshes stale cached `.br` snapshots only after validating the replacement download, so a
/// dead mirror or HTML error page never deletes a working cached snapshot.
fn fetch(url: &str) -> Result<PathBuf, String> {
	let dir = cache_dir().join("download");
	let file = dir.join(safe_name(url.trim_start_matches("https://").trim_start_matches("http://")));
	let expect_brotli = file.extension() == Some(OsStr::new("br"));
	if file.is_file() && expect_brotli {
		if let Some(want) = remote_snapshot_manifest().get(url) {
			if let Some(have) = crate::update::file_sha256(&file) {
				if !have.starts_with(want.as_str()) {
					println!("[vibebox] updating cached snapshot {url} ({} -> {want})...", &have[..want.len().min(have.len())]);
					match fetch_to_validated(url, file.clone(), true, true, Some(want.as_str())) {
						Ok(p) => return Ok(p),
						Err(e) => {
							eprintln!("[vibebox] warning: snapshot update failed ({e}); keeping existing cache");
							return Ok(file);
						}
					}
				}
			}
		}
		return Ok(file);
	}
	fetch_to_validated(url, file, false, expect_brotli, None)
}

const SNAPSHOT_MANIFEST_URL: &str = "https://vibeos.fracit.al/vibedos-states/manifest.json";

/// Parses `public/vibedos-states/manifest.json` into a map of key -> lowercase hash prefix.
fn parse_manifest_hashes(text: &str) -> HashMap<String, String> {
	let Ok(crate::ui::serde_json_lite::Value::Obj(entries)) = crate::ui::serde_json_lite::parse(text) else {
		return HashMap::new();
	};
	let mut out = HashMap::with_capacity(entries.len());
	for (k, v) in entries {
		if let Some(s) = v.str() {
			let hash = s.trim().to_ascii_lowercase();
			if !hash.is_empty() && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
				out.insert(k, hash);
			}
		}
	}
	out
}

/// Fetches the remote snapshot manifest once per process with a short timeout so offline runs
/// stay fast and never block.
fn remote_snapshot_manifest() -> &'static HashMap<String, String> {
	static MANIFEST: OnceLock<HashMap<String, String>> = OnceLock::new();
	MANIFEST.get_or_init(|| {
		let out = std::process::Command::new("curl")
			.args(["-fsSL", "--connect-timeout", "2", "--max-time", "4", SNAPSHOT_MANIFEST_URL])
			.stderr(std::process::Stdio::null())
			.output();
		match out {
			Ok(o) if o.status.success() => parse_manifest_hashes(&String::from_utf8_lossy(&o.stdout)),
			_ => HashMap::new(),
		}
	})
}

/// True when `path` lives inside vibeBox's downloaded state cache (`<cache>/states` or
/// `<cache>/download`), never matching a local repo checkout under `public/vibedos-states/`.
fn is_in_download_cache(path: &Path) -> bool {
	let base = cache_dir();
	path.starts_with(base.join("states")) || path.starts_with(base.join("download"))
}

/// Resolves a snapshot spec (path, preset stem, `/vibedos-states/...`, or URL) to a local file,
/// checking local directories first and auto-downloading from the remote state mirrors if missing.
/// For cached `.br` snapshots, verifies against `manifest.json` and refreshes if stale.
pub fn resolve_snapshot(spec: &str) -> Result<PathBuf, String> {
	let trimmed = spec.trim();
	let is_url = trimmed.starts_with("http://") || trimmed.starts_with("https://");
	if is_sharded_manifest_spec(trimmed) {
		let stem = snapshot_stem(trimmed).ok_or_else(|| format!("{trimmed}: invalid manifest snapshot spec"))?;
		let dest = cache_dir().join("states").join(format!("{stem}.vds.br"));
		if is_url {
			return fetch_sharded_manifest(trimmed, &dest);
		}
		let remote_url = format!("https://vibeos.fracit.al/vibedos-states/{stem}.vds.manifest.json");
		if let Some(local_manifest) = find_local_manifest_path(trimmed) {
			let text = std::fs::read_to_string(&local_manifest)
				.map_err(|e| format!("{}: {e}", local_manifest.display()))?;
			let manifest = parse_vds_shard_manifest(&text)?;
			let chunks_cache_dir = cache_dir().join("chunks");
			return reassemble_sharded_manifest_with_dir(
				&manifest,
				Some(&remote_url),
				local_manifest.parent(),
				&chunks_cache_dir,
				&dest,
			);
		}
		return fetch_sharded_manifest(&remote_url, &dest);
	}
	if let Some(local) = find_local_snapshot(spec) {
		if is_in_download_cache(&local) && local.extension() == Some(OsStr::new("br")) {
			let manifest = remote_snapshot_manifest();
			let expected = if is_url {
				manifest.get(trimmed)
			} else {
				snapshot_stem(trimmed).and_then(|stem| manifest.get(&format!("/vibedos-states/{stem}.vds.br")))
			};
			if let Some(want) = expected {
				if let Some(have) = crate::update::file_sha256(&local) {
					if !have.starts_with(want.as_str()) {
						let stem = snapshot_stem(trimmed).unwrap_or_else(|| "snapshot".into());
						println!("[vibebox] updating cached snapshot {stem} ({} -> {want})...", &have[..want.len().min(have.len())]);
						let urls: Vec<String> = if is_url {
							vec![trimmed.to_string()]
						} else if trimmed.starts_with("public/vibedos-states/") || trimmed.starts_with("/vibedos-states/") {
							vec![
								format!("https://vibeos.fracit.al/vibedos-states/{stem}.vds.br"),
								format!("https://vibedos-catalog.pages.dev/vibedos/states/{stem}.vds.br"),
							]
						} else {
							vec![
								format!("https://vibedos-catalog.pages.dev/vibedos/states/{stem}.vds.br"),
								format!("https://vibeos.fracit.al/vibedos-states/{stem}.vds.br"),
							]
						};
						for url in urls {
							if let Ok(path) = fetch_to_validated(&url, local.clone(), true, true, Some(want.as_str())) {
								return Ok(path);
							}
						}
						eprintln!("[vibebox] warning: cannot refresh snapshot {stem}; keeping existing cache");
						return Ok(local);
					}
				}
			}
		}
		return Ok(local);
	}
	if is_url {
		return fetch(trimmed);
	}
	if let Some(stem) = snapshot_stem(trimmed) {
		let dest = cache_dir().join("states").join(format!("{stem}.vds.br"));
		let urls = if trimmed.starts_with("public/vibedos-states/") || trimmed.starts_with("/vibedos-states/") {
			[
				format!("https://vibeos.fracit.al/vibedos-states/{stem}.vds.br"),
				format!("https://vibedos-catalog.pages.dev/vibedos/states/{stem}.vds.br"),
			]
		} else {
			[
				format!("https://vibedos-catalog.pages.dev/vibedos/states/{stem}.vds.br"),
				format!("https://vibeos.fracit.al/vibedos-states/{stem}.vds.br"),
			]
		};
		for url in urls {
			if let Ok(path) = fetch_to_validated(&url, dest.clone(), false, true, None) {
				return Ok(path);
			}
		}
	}
	Err(format!("{trimmed}: snapshot not found locally or remotely"))
}

/// Resolves a disk asset path, auto-downloading known repo-relative floppy/disk images
/// from `https://vibeos.fracit.al/` into `<cache_dir>/disks/` when running standalone.
pub fn resolve_disk_asset(spec: &str) -> Result<PathBuf, String> {
	let direct = PathBuf::from(spec);
	if direct.is_file() {
		return Ok(direct);
	}
	let norm = spec.replace('\\', "/");
	let rel_url = if let Some(idx) = norm.find("scripts/v86/images/") {
		Some(norm[idx..].to_string())
	} else if let Some(idx) = norm.find("public/vibedos-disks/") {
		Some(norm[idx + "public/".len()..].to_string())
	} else if let Some(idx) = norm.find("public/") {
		Some(norm[idx + "public/".len()..].to_string())
	} else {
		None
	};
	if let Some(rel) = rel_url {
		let fname = rel.rsplit('/').next().unwrap_or(&rel);
		let dest = cache_dir().join("disks").join(fname);
		let url = format!("https://vibeos.fracit.al/{rel}");
		return fetch_to(&url, dest);
	}
	Err(format!("{spec}: No such file or directory"))
}

/// Maximum contiguous byte run buffered before issuing a single `write_all_at` syscall.
const RAM_WRITE_BATCH_BYTES: usize = 512 * 1024;

/// Writes non-zero snapshot pages to `f`, coalescing consecutive pages into contiguous
/// buffers up to `RAM_WRITE_BATCH_BYTES` so sparse gaps remain holes. Returns the number
/// of `write_all_at` calls issued.
fn write_ram_pages(f: &File, size: u64, ram_pages: &[(u32, &[u8])]) -> std::io::Result<usize> {
	let page = vibe_dev::snapshot::PAGE as u64;
	let mut buf = Vec::with_capacity(RAM_WRITE_BATCH_BYTES);
	let mut run_start: u64 = 0;
	let mut writes: usize = 0;

	for &(idx, data) in ram_pages {
		let off = idx as u64 * page;
		let Some(end) = off.checked_add(data.len() as u64) else { continue };
		if end > size || vibe_dev::snapshot::is_zero_slice(data) {
			continue;
		}
		if !buf.is_empty() && (off != run_start + buf.len() as u64 || buf.len() + data.len() > RAM_WRITE_BATCH_BYTES) {
			f.write_all_at(&buf, run_start)?;
			buf.clear();
			writes += 1;
		}
		if buf.is_empty() {
			run_start = off;
		}
		buf.extend_from_slice(data);
	}
	if !buf.is_empty() {
		f.write_all_at(&buf, run_start)?;
		writes += 1;
	}
	Ok(writes)
}

/// Writes the flat RAM image for `vds` to `ram` (through a temporary name). False when the
/// snapshot does not parse or the write fails.
fn write_ram(vds: &[u8], ram: &Path) -> bool {
	let Ok((raw_ram_size, ram_pages)) = vibe_dev::snapshot::parse_ram_image(vds) else { return false };
	// same floor as Machine::restore: the HRT BIOS needs the first MiB plus the HMA
	let size = raw_ram_size.max(0x11_0000);
	let tmp = ram.with_extension(format!("ram.{}.tmp", std::process::id()));
	let ok = (|| -> std::io::Result<()> {
		let f = File::create(&tmp)?;
		f.set_len(size)?;
		write_ram_pages(&f, size, &ram_pages)?;
		Ok(())
	})()
	.is_ok();
	if ok && std::fs::rename(&tmp, ram).is_ok() {
		return true;
	}
	let _ = std::fs::remove_file(&tmp);
	false
}

/// Loads a snapshot (path or URL, .vds or .vds.br) as raw VDS1 bytes, plus the flat RAM image
/// of a cached .vds.br snapshot (written on first use).
pub fn load_with_ram(spec: &str) -> Result<(SnapBytes, Origin, Option<PathBuf>), String> {
	let (bytes, origin, cached) = load_inner(spec)?;
	let ram = cached.and_then(|c| {
		let r = c.with_extension("ram");
		(r.exists() || write_ram(&bytes, &r)).then_some(r)
	});
	Ok((bytes, origin, ram))
}

fn load_inner(spec: &str) -> Result<(SnapBytes, Origin, Option<PathBuf>), String> {
	let path = resolve_snapshot(spec)?;
	if path.extension().and_then(|e| e.to_str()) != Some("br") {
		return Ok((SnapBytes::Mapped(map(&path)?), Origin::Mapped, None));
	}
	let meta = std::fs::metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?;
	let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
	let stem = snapshot_stem(spec)
		.or_else(|| path.file_name().and_then(|f| f.to_str()).and_then(snapshot_stem))
		.unwrap_or_default();
	let safe_stem = safe_name(&stem);
	let dir = cache_dir().join("states");
	let cached = dir.join(format!("{safe_stem}-{}-{mtime}.vds", meta.len()));
	if let Ok(m) = map(&cached) {
		return Ok((SnapBytes::Mapped(m), Origin::Cached, Some(cached)));
	}
	let raw = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
	let mut out = Vec::with_capacity(raw.len() * 6);
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut out).map_err(|e| format!("brotli: {e}"))?;
	// a failed cache write only costs the decode again next time
	let mut kept = None;
	if std::fs::create_dir_all(&dir).is_ok() {
		let tmp = cached.with_extension(format!("vds.{}.tmp", std::process::id()));
		let written = File::create(&tmp).and_then(|mut f| f.write_all(&out));
		if written.is_err() || std::fs::rename(&tmp, &cached).is_err() {
			let _ = std::fs::remove_file(&tmp);
		} else {
			kept = Some(cached.clone());
			// older decodes of the same snapshot name are stale once the source changed
			let prefix = format!("{safe_stem}-");
			if let Ok(rd) = std::fs::read_dir(&dir) {
				for e in rd.flatten() {
					let n = e.file_name().to_string_lossy().into_owned();
					let matches_stem = n.starts_with(&prefix) || n.contains(&format!("_states_{prefix}"));
					if matches_stem && (n.ends_with(".vds") || n.ends_with(".ram")) && e.path() != cached && e.path() != cached.with_extension("ram") {
						let _ = std::fs::remove_file(e.path());
					}
				}
			}
		}
	}
	if let Some(ref c) = kept {
		drop(out);
		if let Ok(m) = map(c) {
			return Ok((SnapBytes::Mapped(m), Origin::Decoded, kept));
		}
		let v = std::fs::read(c).map_err(|e| format!("{}: {e}", c.display()))?;
		return Ok((SnapBytes::Owned(v), Origin::Decoded, kept));
	}
	Ok((SnapBytes::Owned(out), Origin::Decoded, kept))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn extracts_snapshot_stem_from_paths_and_urls() {
		assert_eq!(snapshot_stem("tiny10").as_deref(), Some("tiny10"));
		assert_eq!(snapshot_stem("tiny10.vds").as_deref(), Some("tiny10"));
		assert_eq!(snapshot_stem("tiny10.vds.br").as_deref(), Some("tiny10"));
		assert_eq!(snapshot_stem("tiny10.vds.manifest.json").as_deref(), Some("tiny10"));
		assert_eq!(snapshot_stem("/vibedos-states/win2k-smp.vds.manifest.json?h=abc").as_deref(), Some("win2k-smp"));
		assert_eq!(snapshot_stem("/vibedos-states/winxp.vds.br").as_deref(), Some("winxp"));
		assert_eq!(snapshot_stem("https://pages.eli.gift/vibedos/states/tiny10.vds.br").as_deref(), Some("tiny10"));
		assert!(is_sharded_manifest_spec("/vibedos-states/tiny7.vds.manifest.json"));
		assert!(is_sharded_manifest_spec("https://vibeos.fracit.al/vibedos-states/tiny7.vds.manifest.json?v=1"));
		assert!(!is_sharded_manifest_spec("/vibedos-states/tiny7.vds.br"));
	}

	#[test]
	fn parse_vds_shard_manifest_validates_schema_and_contiguity() {
		let h0 = "a".repeat(64);
		let h1 = "b".repeat(64);
		let full = "c".repeat(64);
		let valid = format!(
			r#"{{
				"version": 1,
				"kind": "vds-brotli",
				"id": "tiny7",
				"filename": "tiny7.vds.br",
				"codec": "br",
				"totalBytes": 15,
				"sha256": "{full}",
				"chunkDir": "chunks",
				"chunkMaxBytes": 16777216,
				"chunks": [
					{{ "hash": "{h0}", "offset": 0, "size": 10 }},
					{{ "hash": "{h1}", "offset": 10, "size": 5 }}
				]
			}}"#
		);
		let parsed = parse_vds_shard_manifest(&valid).unwrap();
		assert_eq!(parsed.id, "tiny7");
		assert_eq!(parsed.total_bytes, 15);
		assert_eq!(parsed.chunks.len(), 2);

		let bad_gap = valid.replace(r#""offset": 10"#, r#""offset": 11"#);
		assert!(parse_vds_shard_manifest(&bad_gap).is_err());
		let bad_dir = valid.replace(r#""chunks""#, r#""../escape""#);
		assert!(parse_vds_shard_manifest(&bad_dir).is_err());
	}

	#[test]
	fn reassemble_sharded_manifest_caches_and_verifies_sha256() {
		let dir = std::env::temp_dir().join(format!("vibebox-shard-test-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&dir);
		let manifest_dir = dir.join("manifest");
		let chunks_dir = manifest_dir.join("chunks");
		let cache_chunks = dir.join("cache_chunks");
		std::fs::create_dir_all(&chunks_dir).unwrap();
		std::fs::create_dir_all(&cache_chunks).unwrap();

		let c0 = b"hello-shard-0-".to_vec();
		let c1 = b"world-shard-1".to_vec();
		let mut full = Vec::new();
		full.extend_from_slice(&c0);
		full.extend_from_slice(&c1);

		let p0_tmp = chunks_dir.join("p0.tmp");
		let p1_tmp = chunks_dir.join("p1.tmp");
		let full_tmp = dir.join("full.tmp");
		std::fs::write(&p0_tmp, &c0).unwrap();
		std::fs::write(&p1_tmp, &c1).unwrap();
		std::fs::write(&full_tmp, &full).unwrap();

		let Some(h0) = crate::update::file_sha256(&p0_tmp) else {
			let _ = std::fs::remove_dir_all(&dir);
			return;
		};
		let h1 = crate::update::file_sha256(&p1_tmp).unwrap();
		let hfull = crate::update::file_sha256(&full_tmp).unwrap();

		std::fs::rename(&p0_tmp, chunks_dir.join(format!("{h0}.bin"))).unwrap();
		std::fs::rename(&p1_tmp, chunks_dir.join(format!("{h1}.bin"))).unwrap();
		let _ = std::fs::remove_file(&full_tmp);

		let manifest = VdsShardManifest {
			version: 1,
			kind: "vds-brotli".into(),
			id: "test".into(),
			filename: "test.vds.br".into(),
			codec: "br".into(),
			total_bytes: full.len() as u64,
			sha256: hfull,
			chunk_dir: "chunks".into(),
			chunk_max_bytes: 16 * 1024 * 1024,
			chunks: vec![
				VdsChunk { hash: h0, offset: 0, size: c0.len() as u64 },
				VdsChunk { hash: h1, offset: c0.len() as u64, size: c1.len() as u64 },
			],
		};

		let dest = dir.join("states/test.vds.br");
		let out = reassemble_sharded_manifest_with_dir(&manifest, None, Some(&manifest_dir), &cache_chunks, &dest).unwrap();
		assert_eq!(out, dest);
		assert_eq!(std::fs::read(&dest).unwrap(), full);

		// Second call hits verified dest directly even if local chunks are removed.
		std::fs::remove_dir_all(&chunks_dir).unwrap();
		let out2 = reassemble_sharded_manifest_with_dir(&manifest, None, Some(&manifest_dir), &cache_chunks, &dest).unwrap();
		assert_eq!(out2, dest);

		let _ = std::fs::remove_dir_all(&dir);
	}

	#[test]
	fn resolves_shipped_msdos_and_winxp_snapshots_locally() {
		assert!(find_local_snapshot("msdos").is_some());
		assert!(find_local_snapshot("msdos.vds").is_some());
		assert!(find_local_snapshot("/vibedos-states/winxp.vds.br").is_some());
	}

	#[test]
	fn write_ram_pages_coalesces_runs_and_preserves_sparse_gaps() {
		let page = vibe_dev::snapshot::PAGE;
		// 140 pages spans more than one 512 KiB batch (128 pages per batch) so we
		// test batch splitting, sparse zero gaps, explicit zero-page skipping,
		// out-of-range filtering, and out-of-order/overwrite semantics.
		let total_pages = 200u32;
		let size = total_pages as u64 * page as u64;
		let zero_page = vec![0u8; page];

		let mut owned_pages: Vec<(u32, Vec<u8>)> = Vec::new();
		// Contiguous run crossing the 512 KiB batch boundary (pages 0..140).
		for i in 0..140u32 {
			owned_pages.push((i, vec![(i as u8).wrapping_add(1); page]));
		}
		// Explicit zero page at 140 (must be skipped and left as a hole).
		owned_pages.push((140, zero_page.clone()));
		// Gap at 141..145, then a second contiguous run at 145..150.
		for i in 145..150u32 {
			owned_pages.push((i, vec![0xA0 | (i as u8); page]));
		}
		// Out-of-order single page in the middle of the gap (142).
		owned_pages.push((142, vec![0x55; page]));
		// Overwrite an earlier page (3) to verify last-write-wins order.
		owned_pages.push((3, vec![0xEE; page]));
		// Out-of-bounds page (must be ignored).
		owned_pages.push((total_pages, vec![0xFF; page]));

		let pages: Vec<(u32, &[u8])> = owned_pages.iter().map(|(idx, data)| (*idx, data.as_slice())).collect();

		let dir = std::env::temp_dir().join(format!("vibebox-snapcache-test-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&dir);
		std::fs::create_dir_all(&dir).unwrap();
		let batched_path = dir.join("batched.ram");
		let reference_path = dir.join("reference.ram");

		let bf = File::create(&batched_path).unwrap();
		bf.set_len(size).unwrap();
		let writes = write_ram_pages(&bf, size, &pages).unwrap();
		drop(bf);

		let rf = File::create(&reference_path).unwrap();
		rf.set_len(size).unwrap();
		for &(idx, data) in &pages {
			let off = idx as u64 * page as u64;
			if off + data.len() as u64 <= size && !vibe_dev::snapshot::is_zero_slice(data) {
				rf.write_all_at(data, off).unwrap();
			}
		}
		drop(rf);

		let batched_bytes = std::fs::read(&batched_path).unwrap();
		let reference_bytes = std::fs::read(&reference_path).unwrap();
		let _ = std::fs::remove_dir_all(&dir);

		assert_eq!(batched_bytes, reference_bytes);
		// Expect 5 writes: [0..128], [128..140], [145..150], [142], [3].
		assert_eq!(writes, 5);
	}

	#[test]
	fn parse_manifest_hashes_reads_valid_hex_entries() {
		let json = r#"{
			"/vibedos-states/winxp.vds.br": "1F21D81C875B",
			"https://pages.eli.gift/vibedos/states/win2k.vds.br": "b81a7740b379",
			"/vibedos-states/bad.vds.br": "not-hex",
			"/vibedos-states/num.vds.br": 123
		}"#;
		let map = parse_manifest_hashes(json);
		assert_eq!(map.get("/vibedos-states/winxp.vds.br").map(String::as_str), Some("1f21d81c875b"));
		assert_eq!(map.get("https://pages.eli.gift/vibedos/states/win2k.vds.br").map(String::as_str), Some("b81a7740b379"));
		assert!(!map.contains_key("/vibedos-states/bad.vds.br"));
		assert!(!map.contains_key("/vibedos-states/num.vds.br"));
	}

	#[test]
	fn is_in_download_cache_scopes_to_cache_subdirs() {
		let base = cache_dir();
		assert!(is_in_download_cache(&base.join("states/winxp.vds.br")));
		assert!(is_in_download_cache(&base.join("download/winxp.vds.br")));
		assert!(!is_in_download_cache(Path::new("/home/dev/src/vibeos/public/vibedos-states/winxp.vds.br")));
	}

	#[test]
	fn looks_like_html_rejects_error_pages_and_allows_binary() {
		assert!(looks_like_html(b"<!DOCTYPE html><html></html>"));
		assert!(looks_like_html(b"  \n<!-- generated by https://estro.help --><!DOCTYPE html>"));
		assert!(looks_like_html(b"<html><body>404</body></html>"));
		assert!(!looks_like_html(b"VDS1\x00\x00\x00\x00"));
		assert!(!looks_like_html(b"\x1b\x00\x00\x00brotli"));
	}
}
