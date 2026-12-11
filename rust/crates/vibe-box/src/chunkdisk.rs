//! Hard disks backed by the local chunk cache that the vibeDOS node tools fill
//! (tooling/vm-dev-harness.mjs, capture-modern-windows-states.mjs): `<cache>/<os>/chunk-N.bin`,
//! each one 256 KiB of the raw image at offset N * 256 KiB, zero padded at the end of the disk.
//! Present chunks are mapped read-only and used in place, so a cached disk costs no copy and no
//! decode; a missing chunk is fetched once with an HTTP range request when the disk has a URL,
//! and reads as zeros otherwise. Guest writes stay in vibe-dev's overlay; the cache is never
//! written except to add fetched chunks.
//!
//! Cache root: $VIBEDOS_CHUNK_CACHE, else /tmp/vibedos-cache (the default of the node tools).

use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};

use vibe_dev::disk::SectorSource;

pub const DEFAULT_CHUNK: u64 = 262_144;

pub fn default_root() -> PathBuf {
	std::env::var_os("VIBEDOS_CHUNK_CACHE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/tmp/vibedos-cache"))
}

enum Chunk {
	Mapped(memmap2::Mmap),
	Missing,
}

pub struct ChunkDisk {
	dir: PathBuf,
	url: Option<String>,
	size: u64,
	chunk: u64,
	chunks: HashMap<u64, Chunk>,
	/// chunks fetched over the network during this run
	pub fetched: u64,
}

impl ChunkDisk {
	/// `dir` is `<root>/<os>`; `size` is the image size in bytes (the preset's totalSize).
	pub fn new(dir: &Path, url: Option<String>, size: u64, chunk: u64) -> ChunkDisk {
		ChunkDisk { dir: dir.to_path_buf(), url, size, chunk: chunk.max(512), chunks: HashMap::new(), fetched: 0 }
	}

	/// Number of chunk files already in the cache directory.
	pub fn cached_chunks(&self) -> usize {
		std::fs::read_dir(&self.dir).map(|rd| rd.flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".bin")).count()).unwrap_or(0)
	}

	fn fetch(&mut self, i: u64, file: &Path) -> bool {
		let Some(url) = &self.url else { return false };
		let start = i * self.chunk;
		let end = (start + self.chunk).min(self.size).saturating_sub(1);
		let _ = std::fs::create_dir_all(&self.dir);
		let tmp = file.with_extension(format!("bin.{}.tmp", std::process::id()));
		let ok = std::process::Command::new("curl")
			.args(["-fsSL", "--retry", "2", "--max-time", "45", "-r", &format!("{start}-{end}"), "-o"])
			.arg(&tmp)
			.arg(url)
			.status()
			.map(|s| s.success())
			.unwrap_or(false);
		// pad to a full chunk, as the node tools store them
		let padded = ok
			&& std::fs::read(&tmp).is_ok_and(|mut b| {
				b.resize(self.chunk as usize, 0);
				std::fs::write(&tmp, b).is_ok()
			});
		if padded && std::fs::rename(&tmp, file).is_ok() {
			self.fetched += 1;
			return true;
		}
		let _ = std::fs::remove_file(&tmp);
		false
	}

	fn chunk(&mut self, i: u64) -> &Chunk {
		if !self.chunks.contains_key(&i) {
			let file = self.dir.join(format!("chunk-{i}.bin"));
			if !file.exists() {
				self.fetch(i, &file);
			}
			// SAFETY: chunk files are only ever created by rename and never rewritten
			let c = File::open(&file).ok().and_then(|f| unsafe { memmap2::Mmap::map(&f) }.ok()).map(Chunk::Mapped).unwrap_or(Chunk::Missing);
			self.chunks.insert(i, c);
		}
		&self.chunks[&i]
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
					Chunk::Mapped(m) if m.len() >= within + n => dst.copy_from_slice(&m[within..within + n]),
					Chunk::Mapped(m) => {
						let have = m.len().saturating_sub(within);
						dst[..have].copy_from_slice(&m[within..within + have]);
						dst[have..].fill(0);
					}
					Chunk::Missing => dst.fill(0),
				}
			}
			done += n;
		}
	}
}
