//! Streamed hard disks for the Rust engine: a VEXT extent map (the format of
//! src/dos/catalogExtentBlockDevice.ts) whose sectors live in brotli packs, loaded on first read
//! from the shared pack cache (legacy::load_pack). The XP, NT 4 and 9x presets boot from these.

use std::collections::VecDeque;
use std::io::Read;
use std::time::Instant;

use vibe_dev::disk::SectorSource;

#[cfg(target_pointer_width = "64")]
const DEFAULT_MAX_MAPPED_PACKS: usize = 256;
#[cfg(not(target_pointer_width = "64"))]
const DEFAULT_MAX_MAPPED_PACKS: usize = 32;
const PREFETCH_AHEAD: usize = 3;
const PREFETCH_EXTENT_SCAN: usize = 64;
const PREFETCH_MAX_SCAN: usize = 8192;

fn parse_max_mapped_packs() -> usize {
	std::env::var("VIBE_VEXT_MAX_MAPPED")
		.ok()
		.and_then(|v| v.parse::<usize>().ok())
		.filter(|&n| n > 0)
		.unwrap_or(DEFAULT_MAX_MAPPED_PACKS)
}

fn parse_prefetch_ahead(urls: &[String]) -> usize {
	if let Some(v) = std::env::var("VIBE_VEXT_PREFETCH_AHEAD")
		.ok()
		.and_then(|v| v.parse::<usize>().ok())
	{
		return v;
	}
	// pages.eli.gift resets slow origin sockets after ~12-13 s; sequential pack prefetch
	// competes with non-sequential NTFS boot reads and increases curl (18) truncations.
	if urls.iter().any(|u| u.contains("pages.eli.gift")) {
		return 0;
	}
	PREFETCH_AHEAD
}

struct Extent {
	lba: u64,
	count: u64,
	pack: usize,
	off: u64,
}

enum PackState {
	Unloaded,
	Loaded(crate::legacy::PackBuf),
	Failed,
}

pub struct VextSource {
	total_sectors: u64,
	sector: u64,
	urls: Vec<String>,
	extents: Vec<Extent>,
	packs: Vec<PackState>,
	trace: bool,
	loaded_packs: u64,
	failed_packs: u64,
	missing_bytes_zeroed: u64,
	zeroed_by_pack: Vec<u64>,
	pack_seen: Vec<bool>,
	last_extent_idx: usize,
	max_mapped_packs: usize,
	prefetch_ahead: usize,
	mapped_lru: VecDeque<usize>,
	total_load_ms: f64,
	pack_hits: u64,
	pack_misses: u64,
	pack_evictions: u64,
	prefetched_packs: u64,
	extent_hits: u64,
	extent_misses: u64,
}

fn varint(raw: &[u8], pos: &mut usize) -> Result<u64, String> {
	let mut v = 0u64;
	let mut shift = 0;
	loop {
		let b = *raw.get(*pos).ok_or("truncated VEXT extent stream")?;
		*pos += 1;
		v |= ((b & 0x7F) as u64) << shift;
		if b & 0x80 == 0 {
			return Ok(v);
		}
		shift += 7;
	}
}

impl VextSource {
	/// `bytes` is the .vext map, brotli compressed or not.
	pub fn parse(bytes: &[u8]) -> Result<VextSource, String> {
		let raw = if bytes.starts_with(b"VEXT") {
			bytes.to_vec()
		} else {
			let mut out = Vec::new();
			brotli_decompressor::Decompressor::new(bytes, 1 << 16).read_to_end(&mut out).map_err(|e| format!("vext brotli: {e}"))?;
			out
		};
		if raw.len() < 28 || !raw.starts_with(b"VEXT") {
			return Err("not a VEXT extent map".into());
		}
		let u16_at = |o: usize| u16::from_le_bytes([raw[o], raw[o + 1]]);
		let u32_at = |o: usize| u32::from_le_bytes(raw[o..o + 4].try_into().unwrap());
		if u16_at(4) != 1 {
			return Err(format!("VEXT version {} is not 1", u16_at(4)));
		}
		let total_sectors = u64::from_le_bytes(raw[8..16].try_into().unwrap());
		let sector = u32_at(16) as u64;
		let packs = u32_at(20) as usize;
		let count = u32_at(24) as usize;
		let mut pos = 28;
		let mut urls = Vec::with_capacity(packs);
		for _ in 0..packs {
			let n = u16_at(pos) as usize;
			pos += 2;
			urls.push(String::from_utf8_lossy(raw.get(pos..pos + n).ok_or("truncated VEXT pack URL")?).into_owned());
			pos += n;
		}
		let mut extents = Vec::with_capacity(count);
		let mut legacy_offs = Vec::with_capacity(count);
		let (mut prev_end, mut prev_pack, mut prev_pack_end, mut prev_off) = (0u64, 0usize, 0i128, 0i128);
		let (mut spec_neg, mut legacy_neg) = (false, false);
		let sector_i = sector as i128;
		for _ in 0..count {
			let gap = varint(&raw, &mut pos)?;
			let n = varint(&raw, &mut pos)?;
			let pack = varint(&raw, &mut pos)? as usize;
			let zz = varint(&raw, &mut pos)?;
			let delta = if zz & 1 == 0 {
				(zz >> 1) as i128
			} else {
				-(((zz >> 1) + 1) as i128)
			};
			let lba = prev_end + gap;
			let expected = if pack == prev_pack { prev_pack_end } else { 0 };
			let spec_off = expected + delta;
			if spec_off < 0 {
				spec_neg = true;
			}
			let legacy_off = prev_off + delta;
			if legacy_off < 0 {
				legacy_neg = true;
			}
			extents.push(Extent { lba, count: n, pack, off: spec_off.max(0) as u64 });
			legacy_offs.push(legacy_off.max(0) as u64);
			prev_end = lba + n;
			prev_pack = pack;
			prev_pack_end = spec_off + (n as i128) * sector_i;
			prev_off = legacy_off;
		}
		if spec_neg && !legacy_neg {
			// Some rebuilt VEXT catalogs encoded delta = off - prev_off without resetting
			// on pack switches or advancing by count * sector; negative spec-v1 offsets
			// prove the stream uses that layout instead of spec-v1 prev_pack_end deltas.
			eprintln!("[vext] detected prev-off delta encoding; decoded {count} extents using fallback");
			for (ext, off) in extents.iter_mut().zip(legacy_offs) {
				ext.off = off;
			}
		}
		let trace = std::env::var_os("VIBE_DISK_TRACE").is_some_and(|v| v == "1");
		let pack_count = urls.len();
		let max_mapped_packs = parse_max_mapped_packs();
		let prefetch_ahead = parse_prefetch_ahead(&urls);
		Ok(VextSource {
			total_sectors,
			sector,
			packs: (0..pack_count).map(|_| PackState::Unloaded).collect(),
			urls,
			extents,
			trace,
			loaded_packs: 0,
			failed_packs: 0,
			missing_bytes_zeroed: 0,
			zeroed_by_pack: vec![0; pack_count],
			pack_seen: vec![false; pack_count],
			last_extent_idx: 0,
			max_mapped_packs,
			prefetch_ahead,
			mapped_lru: VecDeque::with_capacity(max_mapped_packs),
			total_load_ms: 0.0,
			pack_hits: 0,
			pack_misses: 0,
			pack_evictions: 0,
			prefetched_packs: 0,
			extent_hits: 0,
			extent_misses: 0,
		})
	}

	/// Returns `(loaded_packs, failed_packs, total_packs)` for startup/exit diagnostics.
	pub fn health_summary(&self) -> (u64, u64, u64) {
		(self.loaded_packs, self.failed_packs, self.urls.len() as u64)
	}

	/// Total bytes zero-filled due to failed or out-of-bounds packs.
	pub fn missing_bytes_zeroed(&self) -> u64 {
		self.missing_bytes_zeroed
	}

	#[inline]
	fn touch_lru(&mut self, id: usize) {
		if self.mapped_lru.back() == Some(&id) {
			return;
		}
		if let Some(pos) = self.mapped_lru.iter().position(|&p| p == id) {
			self.mapped_lru.remove(pos);
		}
		self.mapped_lru.push_back(id);
	}

	#[inline]
	fn find_extent_idx(&mut self, lba: u64) -> usize {
		let len = self.extents.len();
		if len == 0 {
			return 0;
		}
		let last = self.last_extent_idx;
		if last < len {
			let e = &self.extents[last];
			if e.lba <= lba && lba < e.lba + e.count {
				self.extent_hits += 1;
				return last;
			}
			let next = last + 1;
			if next < len {
				let ne = &self.extents[next];
				if lba >= e.lba + e.count && lba < ne.lba + ne.count {
					self.extent_hits += 1;
					self.last_extent_idx = next;
					return next;
				}
			}
		}
		self.extent_misses += 1;
		let idx = self.extents.partition_point(|e| e.lba + e.count <= lba);
		self.last_extent_idx = idx.min(len - 1);
		idx
	}

	fn evict_if_needed(&mut self) {
		while self.mapped_lru.len() >= self.max_mapped_packs {
			let Some(evict_id) = self.mapped_lru.pop_front() else { break };
			if matches!(self.packs.get(evict_id), Some(PackState::Loaded(_))) {
				self.packs[evict_id] = PackState::Unloaded;
				self.pack_evictions += 1;
			}
		}
	}

	fn pack_with(&mut self, id: usize, loader: impl FnOnce(&str) -> Option<crate::legacy::PackBuf>) -> Option<&[u8]> {
		if matches!(self.packs[id], PackState::Unloaded) {
			self.pack_misses += 1;
			self.pack_seen[id] = true;
			let t0 = if self.trace { Some(Instant::now()) } else { None };
			if let Some(bytes) = loader(&self.urls[id]) {
				self.loaded_packs += 1;
				if let Some(t0) = t0 {
					let ms = t0.elapsed().as_secs_f64() * 1e3;
					self.total_load_ms += ms;
					eprintln!("[vext] loaded pack {id} ({} bytes) in {ms:.2} ms: {}", bytes.len(), self.urls[id]);
				}
				self.evict_if_needed();
				self.packs[id] = PackState::Loaded(bytes);
				self.mapped_lru.push_back(id);
			} else {
				// Negative-cache failed packs so subsequent sector reads do not retry synchronously.
				eprintln!("[vext] pack {id} failed to load; caching failure and returning zero sectors: {}", self.urls[id]);
				self.packs[id] = PackState::Failed;
				self.failed_packs += 1;
			}
		} else if matches!(self.packs[id], PackState::Loaded(_)) {
			self.pack_hits += 1;
			self.touch_lru(id);
		}
		match &self.packs[id] {
			PackState::Loaded(bytes) => Some(bytes.as_ref()),
			PackState::Unloaded | PackState::Failed => None,
		}
	}

	fn collect_prefetch_urls(&self, current_pack: usize, extent_idx: usize, ahead: usize) -> Vec<String> {
		if ahead == 0 {
			return Vec::new();
		}
		let mut batch = Vec::with_capacity(ahead);
		let mut seen = Vec::with_capacity(ahead);
		// Skip same-pack extents before counting toward PREFETCH_EXTENT_SCAN: real VEXT packs
		// span up to 1,567 extents on win81 and 4,184 on winxp-x64, so a raw 64-extent cap
		// leaves the prefetch batch empty on 39-74% of cold pack loads.
		let start = extent_idx.saturating_add(1).min(self.extents.len());
		let max_end = start.saturating_add(PREFETCH_MAX_SCAN).min(self.extents.len());
		let mut other_seen = 0usize;
		for ext in &self.extents[start..max_end] {
			let p = ext.pack;
			if p == current_pack {
				continue;
			}
			other_seen += 1;
			if !self.pack_seen.get(p).copied().unwrap_or(false)
				&& matches!(self.packs.get(p), Some(PackState::Unloaded))
				&& !seen.contains(&p)
			{
				seen.push(p);
				batch.push(self.urls[p].clone());
				if batch.len() >= ahead {
					break;
				}
			}
			if other_seen >= PREFETCH_EXTENT_SCAN {
				break;
			}
		}
		batch
	}

	fn pack(&mut self, id: usize, extent_idx: usize) -> Option<&[u8]> {
		let was_unloaded = matches!(self.packs[id], PackState::Unloaded);
		let was_seen = self.pack_seen[id];
		// Load the foreground pack first so background prefetch never starves it on slow links.
		let _ = self.pack_with(id, crate::legacy::load_pack_cached);
		if was_unloaded && !was_seen && matches!(self.packs[id], PackState::Loaded(_)) {
			let batch = self.collect_prefetch_urls(id, extent_idx, self.prefetch_ahead);
			if !batch.is_empty() {
				self.prefetched_packs += batch.len() as u64;
				crate::legacy::prefetch_packs(batch);
			}
		}
		match &self.packs[id] {
			PackState::Loaded(bytes) => Some(bytes.as_ref()),
			PackState::Unloaded | PackState::Failed => None,
		}
	}

	fn read_sector(&mut self, lba: u64, out: &mut [u8]) {
		let idx = self.find_extent_idx(lba);
		let Some(e) = self.extents.get(idx).filter(|e| e.lba <= lba) else {
			out.fill(0);
			return;
		};
		let off = (e.off + (lba - e.lba) * self.sector) as usize;
		let pack_id = e.pack;
		let s = self.sector as usize;
		match self.pack(pack_id, idx) {
			Some(p) if off < p.len() => {
				let n = s.min(p.len() - off);
				out[..n].copy_from_slice(&p[off..off + n]);
				out[n..].fill(0);
			}
			Some(p) => {
				let plen = p.len();
				self.missing_bytes_zeroed += out.len() as u64;
				self.zeroed_by_pack[pack_id] += out.len() as u64;
				eprintln!("[vext] pack {pack_id} offset {off} out of bounds (len={plen}), returning zero sector for lba {lba}");
				out.fill(0);
			}
			None => {
				self.missing_bytes_zeroed += out.len() as u64;
				self.zeroed_by_pack[pack_id] += out.len() as u64;
				if self.trace {
					eprintln!("[vext] pack {pack_id} unavailable; returning zero sector for lba {lba}");
				}
				out.fill(0);
			}
		}
	}
}

impl Drop for VextSource {
	fn drop(&mut self) {
		if self.trace || self.failed_packs > 0 {
			let (loaded, failed, total) = self.health_summary();
			for (id, &bytes) in self.zeroed_by_pack.iter().enumerate() {
				if bytes > 0 {
					eprintln!("[vext] missing pack {id} zeroed {bytes} bytes: {}", self.urls[id]);
				}
			}
			let pack_total = self.pack_hits + self.pack_misses;
			let pack_hit_pct = if pack_total > 0 { self.pack_hits as f64 * 100.0 / pack_total as f64 } else { 0.0 };
			let ext_total = self.extent_hits + self.extent_misses;
			let ext_hit_pct = if ext_total > 0 { self.extent_hits as f64 * 100.0 / ext_total as f64 } else { 0.0 };
			eprintln!(
				"[vext] summary: loaded_packs={loaded} failed_packs={failed} total_packs={total} missing_bytes_zeroed={} total_load_ms={:.2} pack_hits={} pack_misses={} pack_hit_rate={pack_hit_pct:.1}% evictions={} prefetched={} extent_hits={} extent_misses={} extent_hit_rate={ext_hit_pct:.1}%",
				self.missing_bytes_zeroed,
				self.total_load_ms,
				self.pack_hits,
				self.pack_misses,
				self.pack_evictions,
				self.prefetched_packs,
				self.extent_hits,
				self.extent_misses,
			);
		}
	}
}

impl SectorSource for VextSource {
	fn size_bytes(&self) -> u64 {
		self.total_sectors * self.sector
	}

	fn read_at(&mut self, off: u64, buf: &mut [u8]) {
		let s = self.sector as usize;
		if s == 0 || buf.is_empty() {
			return;
		}
		if off % self.sector != 0 || buf.len() % s != 0 {
			for (i, chunk) in buf.chunks_mut(s).enumerate() {
				let lba = off / self.sector + i as u64;
				if chunk.len() == s {
					self.read_sector(lba, chunk);
				} else {
					let mut tmp = vec![0u8; s];
					self.read_sector(lba, &mut tmp);
					chunk.copy_from_slice(&tmp[..chunk.len()]);
				}
			}
			return;
		}
		// Fast contiguous extent copy: avoids one binary search per 512-byte sector during
		// multi-sector boot reads and sequential read-ahead prefetches.
		let mut lba = off / self.sector;
		let mut pos = 0usize;
		let mut remaining = (buf.len() / s) as u64;
		let mut idx = self.find_extent_idx(lba);
		while remaining > 0 {
			while idx < self.extents.len() && self.extents[idx].lba + self.extents[idx].count <= lba {
				idx += 1;
			}
			let Some(e) = self.extents.get(idx) else {
				buf[pos..].fill(0);
				break;
			};
			self.last_extent_idx = idx;
			if lba < e.lba {
				let gap = (e.lba - lba).min(remaining);
				let bytes = gap as usize * s;
				buf[pos..pos + bytes].fill(0);
				lba += gap;
				pos += bytes;
				remaining -= gap;
				continue;
			}
			let avail = (e.lba + e.count - lba).min(remaining);
			let bytes = avail as usize * s;
			let pack_off = (e.off + (lba - e.lba) * self.sector) as usize;
			let pack_id = e.pack;
			match self.pack(pack_id, idx) {
				Some(p) if pack_off < p.len() => {
					let n = bytes.min(p.len() - pack_off);
					buf[pos..pos + n].copy_from_slice(&p[pack_off..pack_off + n]);
					if n < bytes {
						buf[pos + n..pos + bytes].fill(0);
					}
				}
				Some(p) => {
					let plen = p.len();
					self.missing_bytes_zeroed += bytes as u64;
					self.zeroed_by_pack[pack_id] += bytes as u64;
					eprintln!("[vext] pack {pack_id} offset {pack_off} out of bounds (len={plen}), returning {bytes} zero bytes for lba {lba}");
					buf[pos..pos + bytes].fill(0);
				}
				None => {
					self.missing_bytes_zeroed += bytes as u64;
					self.zeroed_by_pack[pack_id] += bytes as u64;
					if self.trace {
						eprintln!("[vext] pack {pack_id} unavailable; returning {bytes} zero bytes for lba {lba}");
					}
					buf[pos..pos + bytes].fill(0);
				}
			}
			lba += avail;
			pos += bytes;
			remaining -= avail;
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn build_test_vext(url: &str) -> Vec<u8> {
		let mut raw = Vec::new();
		raw.extend_from_slice(b"VEXT");
		raw.extend_from_slice(&1u16.to_le_bytes()); // version
		raw.extend_from_slice(&0u16.to_le_bytes()); // reserved
		raw.extend_from_slice(&4u64.to_le_bytes()); // total_sectors
		raw.extend_from_slice(&512u32.to_le_bytes()); // sector
		raw.extend_from_slice(&1u32.to_le_bytes()); // packs
		raw.extend_from_slice(&1u32.to_le_bytes()); // extents
		raw.extend_from_slice(&(url.len() as u16).to_le_bytes());
		raw.extend_from_slice(url.as_bytes());
		// Single extent: gap=0, count=4, pack=0, delta=0.
		raw.extend_from_slice(&[0, 4, 0, 0]);
		raw
	}

	#[test]
	fn failed_pack_is_negative_cached_and_requested_only_once() {
		let raw = build_test_vext("https://example.invalid/missing.vpack.br");
		let mut src = VextSource::parse(&raw).expect("parse minimal vext");
		let mut calls = 0usize;

		for _ in 0..5 {
			let res = src.pack_with(0, |_url| {
				calls += 1;
				None
			});
			assert!(res.is_none());
		}
		assert_eq!(calls, 1, "failed pack fetch must not be retried");
		assert!(matches!(src.packs[0], PackState::Failed));

		let mut buf = vec![0xAAu8; 1024];
		src.read_at(0, &mut buf);
		assert!(buf.iter().all(|&b| b == 0), "failed pack reads must zero-fill");
		assert_eq!(src.health_summary(), (0, 1, 1));
		assert_eq!(src.missing_bytes_zeroed(), 1024);
	}

	#[test]
	fn extent_prefetch_collects_distinct_upcoming_packs() {
		let urls = [
			"https://example.invalid/p0.vpack.br",
			"https://example.invalid/p1.vpack.br",
			"https://example.invalid/p2.vpack.br",
			"https://example.invalid/p15.vpack.br",
			"https://example.invalid/p299.vpack.br",
		];
		let src = VextSource {
			total_sectors: 64,
			sector: 512,
			urls: urls.iter().map(|s| s.to_string()).collect(),
			extents: vec![
				Extent { lba: 0, count: 1, pack: 0, off: 0 },
				Extent { lba: 1, count: 1, pack: 3, off: 0 },
				Extent { lba: 2, count: 1, pack: 0, off: 512 },
				Extent { lba: 3, count: 1, pack: 3, off: 512 },
				Extent { lba: 4, count: 1, pack: 4, off: 0 },
				Extent { lba: 5, count: 1, pack: 2, off: 0 },
			],
			packs: vec![
				PackState::Unloaded,
				PackState::Unloaded,
				PackState::Unloaded,
				PackState::Unloaded,
				PackState::Unloaded,
			],
			trace: false,
			loaded_packs: 0,
			failed_packs: 0,
			missing_bytes_zeroed: 0,
			zeroed_by_pack: vec![0; 5],
			pack_seen: vec![false; 5],
			last_extent_idx: 0,
			max_mapped_packs: 32,
			prefetch_ahead: PREFETCH_AHEAD,
			mapped_lru: VecDeque::new(),
			total_load_ms: 0.0,
			pack_hits: 0,
			pack_misses: 0,
			pack_evictions: 0,
			prefetched_packs: 0,
			extent_hits: 0,
			extent_misses: 0,
		};
		let got = src.collect_prefetch_urls(0, 0, 3);
		assert_eq!(got, vec![urls[3], urls[4], urls[2]]);
		assert!(src.collect_prefetch_urls(0, 0, 0).is_empty());
	}

	#[test]
	fn extent_prefetch_skips_long_same_pack_run() {
		let urls = [
			"https://example.invalid/p0.vpack.br",
			"https://example.invalid/p1.vpack.br",
			"https://example.invalid/p2.vpack.br",
		];
		let mut extents = Vec::with_capacity(202);
		for i in 0..200u64 {
			extents.push(Extent { lba: i, count: 1, pack: 0, off: i * 512 });
		}
		extents.push(Extent { lba: 200, count: 1, pack: 1, off: 0 });
		extents.push(Extent { lba: 201, count: 1, pack: 2, off: 0 });
		let src = VextSource {
			total_sectors: 202,
			sector: 512,
			urls: urls.iter().map(|s| s.to_string()).collect(),
			extents,
			packs: (0..3).map(|_| PackState::Unloaded).collect(),
			trace: false,
			loaded_packs: 0,
			failed_packs: 0,
			missing_bytes_zeroed: 0,
			zeroed_by_pack: vec![0; 3],
			pack_seen: vec![false; 3],
			last_extent_idx: 0,
			max_mapped_packs: 32,
			prefetch_ahead: PREFETCH_AHEAD,
			mapped_lru: VecDeque::new(),
			total_load_ms: 0.0,
			pack_hits: 0,
			pack_misses: 0,
			pack_evictions: 0,
			prefetched_packs: 0,
			extent_hits: 0,
			extent_misses: 0,
		};
		assert_eq!(src.collect_prefetch_urls(0, 0, 3), vec![urls[1], urls[2]]);
	}

	#[test]
	fn find_extent_idx_handles_hits_sequential_gaps_and_rewind() {
		let raw = build_test_vext("https://example.invalid/p0.vpack.br");
		let mut src = VextSource::parse(&raw).expect("parse minimal vext");
		src.extents = vec![
			Extent { lba: 0, count: 2, pack: 0, off: 0 },
			Extent { lba: 10, count: 4, pack: 0, off: 1024 },
			Extent { lba: 14, count: 3, pack: 0, off: 3072 },
		];
		assert_eq!(src.find_extent_idx(0), 0);
		assert_eq!(src.find_extent_idx(1), 0);
		assert_eq!(src.find_extent_idx(5), 1);
		assert_eq!(src.find_extent_idx(12), 1);
		assert_eq!(src.find_extent_idx(14), 2);
		assert_eq!(src.find_extent_idx(16), 2);
		assert_eq!(src.find_extent_idx(0), 0);
		assert_eq!(src.find_extent_idx(99), 3);
	}

	#[test]
	fn touch_lru_mru_fast_path_preserves_order() {
		let raw = build_test_vext("https://example.invalid/p0.vpack.br");
		let mut src = VextSource::parse(&raw).expect("parse minimal vext");
		src.mapped_lru.extend([1, 2, 3]);
		src.touch_lru(3);
		assert_eq!(src.mapped_lru.iter().copied().collect::<Vec<_>>(), vec![1, 2, 3]);
		src.touch_lru(1);
		assert_eq!(src.mapped_lru.iter().copied().collect::<Vec<_>>(), vec![2, 3, 1]);
	}

	#[test]
	fn pack_with_marks_seen_across_eviction() {
		let raw = build_test_vext("https://example.invalid/p0.vpack.br");
		let mut src = VextSource::parse(&raw).expect("parse minimal vext");
		assert!(!src.pack_seen[0]);
		let _ = src.pack_with(0, |_url| Some(crate::legacy::PackBuf::Owned(vec![0u8; 512])));
		assert!(src.pack_seen[0]);
		src.packs[0] = PackState::Unloaded;
		assert!(src.pack_seen[0], "seen flag must persist after LRU eviction");
	}

	fn push_varint(out: &mut Vec<u8>, mut v: u64) {
		while v >= 0x80 {
			out.push((v as u8 & 0x7F) | 0x80);
			v >>= 7;
		}
		out.push(v as u8);
	}

	fn zigzag(d: i64) -> u64 {
		if d >= 0 {
			(d as u64) << 1
		} else {
			(((-d) as u64) << 1) - 1
		}
	}

	#[test]
	fn parse_falls_back_for_prev_off_delta_vext() {
		let urls = [
			"https://example.invalid/p0.vpack.br",
			"https://example.invalid/p1.vpack.br",
		];
		let mut raw = Vec::new();
		raw.extend_from_slice(b"VEXT");
		raw.extend_from_slice(&1u16.to_le_bytes());
		raw.extend_from_slice(&0u16.to_le_bytes());
		raw.extend_from_slice(&100u64.to_le_bytes());
		raw.extend_from_slice(&512u32.to_le_bytes());
		raw.extend_from_slice(&(urls.len() as u32).to_le_bytes());
		raw.extend_from_slice(&3u32.to_le_bytes());
		for u in urls {
			raw.extend_from_slice(&(u.len() as u16).to_le_bytes());
			raw.extend_from_slice(u.as_bytes());
		}
		// Encode using broken delta = off - prev_off (no reset on pack switch, no +n*512).
		let items = [(0u64, 2u64, 0u64, 0i64), (10, 3, 0, 1024), (20, 4, 1, 0)];
		let (mut prev_end, mut prev_off) = (0u64, 0i64);
		for (lba, n, pack, off) in items {
			push_varint(&mut raw, lba - prev_end);
			push_varint(&mut raw, n);
			push_varint(&mut raw, pack);
			push_varint(&mut raw, zigzag(off - prev_off));
			prev_end = lba + n;
			prev_off = off;
		}
		let src = VextSource::parse(&raw).expect("parse prev-off delta vext");
		assert_eq!(src.extents.len(), 3);
		assert_eq!((src.extents[0].pack, src.extents[0].off), (0, 0));
		assert_eq!((src.extents[1].pack, src.extents[1].off), (0, 1024));
		assert_eq!((src.extents[2].pack, src.extents[2].off), (1, 0));
	}
}
