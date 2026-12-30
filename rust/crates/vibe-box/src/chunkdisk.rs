//! Hard disks backed by the local chunk cache that the vibeDOS node tools fill
//! (tooling/vm-dev-harness.mjs, capture-modern-windows-states.mjs): `<cache>/<os>/chunk-N.bin`,
//! each one 256 KiB of the raw image at offset N * 256 KiB, zero padded at the end of the disk.
//! Present chunks are mapped read-only and used in place, so a cached disk costs no copy and no
//! decode; a missing chunk is fetched once with an HTTP range request when the disk has a URL,
//! and reads as zeros otherwise. Guest writes stay in vibe-dev's overlay; the cache is never
//! written except to add fetched chunks.
//!
//! Cache root: $VIBEDOS_CHUNK_CACHE, else /tmp/vibedos-cache (the default of the node tools).

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Instant;

use vibe_dev::disk::SectorSource;

pub const DEFAULT_CHUNK: u64 = 262_144;
const MAX_PREFETCH_WORKERS: usize = 4;
const PREFETCH_AHEAD_MISS: u64 = 4;
const PREFETCH_AHEAD_SEQ: u64 = 8;

pub fn default_root() -> PathBuf {
	std::env::var_os("VIBEDOS_CHUNK_CACHE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/tmp/vibedos-cache"))
}

enum Chunk {
	Mapped(memmap2::Mmap),
}

struct DiskStats {
	fetched: AtomicU64,
	cache_hits: AtomicU64,
	total_fetch_ms: AtomicU64,
}

impl DiskStats {
	fn new() -> Self {
		DiskStats {
			fetched: AtomicU64::new(0),
			cache_hits: AtomicU64::new(0),
			total_fetch_ms: AtomicU64::new(0),
		}
	}
}

struct PrefetchInner {
	queue: VecDeque<u64>,
	in_flight: HashSet<u64>,
	failed_chunks: HashSet<u64>,
	workers: usize,
	shutdown: bool,
}

struct PrefetchState {
	inner: Mutex<PrefetchInner>,
	cv: Condvar,
	dir: PathBuf,
	url: String,
	size: u64,
	chunk: u64,
	trace: bool,
	stats: Arc<DiskStats>,
}

impl PrefetchState {
	fn new(dir: PathBuf, url: String, size: u64, chunk: u64, trace: bool, stats: Arc<DiskStats>) -> Arc<Self> {
		Arc::new(PrefetchState {
			inner: Mutex::new(PrefetchInner {
				queue: VecDeque::new(),
				in_flight: HashSet::new(),
				failed_chunks: HashSet::new(),
				workers: 0,
				shutdown: false,
			}),
			cv: Condvar::new(),
			dir,
			url,
			size,
			chunk,
			trace,
			stats,
		})
	}

	fn enqueue(self: &Arc<Self>, start_i: u64, count: u64, loaded: &HashMap<u64, Chunk>) {
		let mut candidates = Vec::new();
		for offset in 1..=count {
			let Some(next_i) = start_i.checked_add(offset) else { break };
			if next_i * self.chunk >= self.size {
				break;
			}
			if loaded.contains_key(&next_i) {
				continue;
			}
			if self.dir.join(format!("chunk-{next_i}.bin")).exists() {
				continue;
			}
			candidates.push(next_i);
		}
		if candidates.is_empty() {
			return;
		}
		let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
		if inner.shutdown {
			return;
		}
		for next_i in candidates {
			if inner.failed_chunks.contains(&next_i) {
				continue;
			}
			if inner.in_flight.insert(next_i) {
				inner.queue.push_back(next_i);
			}
		}
		while inner.workers < MAX_PREFETCH_WORKERS && !inner.queue.is_empty() {
			inner.workers += 1;
			let state = Arc::clone(self);
			let spawned = std::thread::Builder::new()
				.name(format!("chunk-prefetch-{}", inner.workers))
				.spawn(move || state.worker_loop());
			if spawned.is_err() {
				inner.workers = inner.workers.saturating_sub(1);
				break;
			}
		}
	}

	fn worker_loop(self: Arc<Self>) {
		loop {
			let next = {
				let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
				if inner.shutdown {
					inner.workers = inner.workers.saturating_sub(1);
					return;
				}
				match inner.queue.pop_front() {
					Some(i) => i,
					None => {
						inner.workers = inner.workers.saturating_sub(1);
						return;
					}
				}
			};
			let file = self.dir.join(format!("chunk-{next}.bin"));
			let mut failed = false;
			if !file.exists() {
				if !fetch_chunk_file(&self.dir, &self.url, self.size, self.chunk, next, &file, &self.stats, self.trace) {
					failed = true;
				}
			}
			let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
			if failed {
				inner.failed_chunks.insert(next);
			}
			inner.in_flight.remove(&next);
			self.cv.notify_all();
		}
	}

	/// Fetch `i` on the caller thread, coordinating with background prefetch workers so we never
	/// double-fetch the same chunk. Returns `true` if `file` was freshly fetched by this call.
	fn fetch_foreground(&self, i: u64, file: &Path) -> bool {
		let should_fetch = {
			let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
			if inner.failed_chunks.contains(&i) {
				return false;
			}
			if let Some(pos) = inner.queue.iter().position(|&q| q == i) {
				// Steal queued chunk so the foreground read does not wait behind other prefetches.
				inner.queue.remove(pos);
				true
			} else if inner.in_flight.contains(&i) {
				while inner.in_flight.contains(&i) && !inner.shutdown {
					inner = self.cv.wait(inner).unwrap_or_else(|e| e.into_inner());
				}
				if file.exists() || inner.failed_chunks.contains(&i) {
					return false;
				}
				inner.in_flight.insert(i);
				true
			} else {
				inner.in_flight.insert(i);
				true
			}
		};
		if !should_fetch {
			return false;
		}
		let ok = fetch_chunk_file(&self.dir, &self.url, self.size, self.chunk, i, file, &self.stats, self.trace);
		let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
		if !ok {
			inner.failed_chunks.insert(i);
		}
		inner.in_flight.remove(&i);
		self.cv.notify_all();
		ok
	}

	fn shutdown(&self) {
		let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
		inner.shutdown = true;
		inner.queue.clear();
		self.cv.notify_all();
	}
}

fn fetch_chunk_file(dir: &Path, url: &str, size: u64, chunk: u64, i: u64, file: &Path, stats: &DiskStats, trace: bool) -> bool {
	static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
	let start = i * chunk;
	if start >= size {
		return false;
	}
	let end = (start + chunk).min(size).saturating_sub(1);
	let _ = std::fs::create_dir_all(dir);
	let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
	let tmp = file.with_extension(format!("bin.{}.{}.{}.tmp", std::process::id(), i, seq));
	let t0 = Instant::now();
	let ok = std::process::Command::new("curl")
		.args(["-fsSL", "--retry", "1", "--connect-timeout", "5", "--max-time", "30", "-r", &format!("{start}-{end}"), "-o"])
		.arg(&tmp)
		.arg(url)
		.status()
		.map(|s| s.success())
		.unwrap_or(false);
	// Pad short tail chunks in place without reading the chunk back into RAM.
	let padded = ok
		&& OpenOptions::new()
			.write(true)
			.open(&tmp)
			.and_then(|f| {
				if f.metadata()?.len() < chunk {
					f.set_len(chunk)?;
				}
				Ok(())
			})
			.is_ok();
	let installed = padded && std::fs::rename(&tmp, file).is_ok();
	let elapsed_ms = t0.elapsed().as_millis() as u64;
	stats.total_fetch_ms.fetch_add(elapsed_ms, Ordering::Relaxed);
	if installed {
		stats.fetched.fetch_add(1, Ordering::Relaxed);
		if trace {
			eprintln!("[chunkdisk] fetched chunk-{i} in {elapsed_ms}ms");
		}
		return true;
	}
	let _ = std::fs::remove_file(&tmp);
	if trace {
		eprintln!("[chunkdisk] failed chunk-{i} in {elapsed_ms}ms");
	}
	false
}

pub struct ChunkDisk {
	dir: PathBuf,
	size: u64,
	chunk: u64,
	chunks: HashMap<u64, Chunk>,
	last_chunk: Option<u64>,
	prefetch: Option<Arc<PrefetchState>>,
	stats: Arc<DiskStats>,
	trace: bool,
	/// chunks fetched over the network during this run
	pub fetched: u64,
}

impl ChunkDisk {
	/// `dir` is `<root>/<os>`; `size` is the image size in bytes (the preset's totalSize).
	pub fn new(dir: &Path, url: Option<String>, size: u64, chunk: u64) -> ChunkDisk {
		let chunk = chunk.max(512);
		let stats = Arc::new(DiskStats::new());
		let trace = std::env::var_os("VIBE_DISK_TRACE").is_some_and(|v| v == "1");
		let prefetch = url.map(|u| PrefetchState::new(dir.to_path_buf(), u, size, chunk, trace, Arc::clone(&stats)));
		ChunkDisk {
			dir: dir.to_path_buf(),
			size,
			chunk,
			chunks: HashMap::new(),
			last_chunk: None,
			prefetch,
			stats,
			trace,
			fetched: 0,
		}
	}

	fn maybe_prefetch(&self, i: u64, was_miss: bool) {
		let Some(prefetch) = &self.prefetch else { return };
		let is_seq = self.last_chunk == Some(i.saturating_sub(1));
		let count = if is_seq {
			PREFETCH_AHEAD_SEQ
		} else if was_miss {
			PREFETCH_AHEAD_MISS
		} else {
			return;
		};
		prefetch.enqueue(i, count, &self.chunks);
	}

	fn chunk(&mut self, i: u64) -> Option<&Chunk> {
		let mut was_miss = false;
		if !self.chunks.contains_key(&i) {
			let file = self.dir.join(format!("chunk-{i}.bin"));
			if !file.exists() {
				was_miss = true;
				if let Some(prefetch) = &self.prefetch {
					if prefetch.fetch_foreground(i, &file) {
						self.fetched += 1;
					}
				}
			} else {
				self.stats.cache_hits.fetch_add(1, Ordering::Relaxed);
			}
			// Do not permanently cache missing chunks on transient fetch failures.
			let Some(c) = File::open(&file).ok().and_then(|f| unsafe { memmap2::Mmap::map(&f) }.ok()).map(Chunk::Mapped) else {
				return None;
			};
			self.chunks.insert(i, c);
		} else {
			self.stats.cache_hits.fetch_add(1, Ordering::Relaxed);
		}
		self.maybe_prefetch(i, was_miss);
		self.last_chunk = Some(i);
		self.chunks.get(&i)
	}
}

impl Drop for ChunkDisk {
	fn drop(&mut self) {
		if let Some(prefetch) = &self.prefetch {
			prefetch.shutdown();
		}
		let fetched = self.stats.fetched.load(Ordering::Relaxed);
		if self.trace || fetched > 0 {
			let hits = self.stats.cache_hits.load(Ordering::Relaxed);
			let ms = self.stats.total_fetch_ms.load(Ordering::Relaxed);
			eprintln!(
				"[chunkdisk] {} fetched={} cache_hits={} total_fetch_ms={}",
				self.dir.display(),
				fetched,
				hits,
				ms
			);
		}
	}
}

impl SectorSource for ChunkDisk {
	fn size_bytes(&self) -> u64 {
		self.size
	}

	fn read_at(&mut self, off: u64, buf: &mut [u8]) {
		let mut done = 0usize;
		while done < buf.len() {
			let pos = off + done as u64;
			let i = pos / self.chunk;
			let within = (pos % self.chunk) as usize;
			let n = (buf.len() - done).min(self.chunk as usize - within);
			let dst = &mut buf[done..done + n];
			if pos >= self.size {
				dst.fill(0);
			} else {
				match self.chunk(i) {
					Some(Chunk::Mapped(m)) if m.len() >= within + n => dst.copy_from_slice(&m[within..within + n]),
					Some(Chunk::Mapped(m)) => {
						let have = m.len().saturating_sub(within);
						dst[..have].copy_from_slice(&m[within..within + have]);
						dst[have..].fill(0);
					}
					None => dst.fill(0),
				}
			}
			done += n;
		}
	}
}
