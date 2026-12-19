//! Block devices behind INT 13h and IDE: a read-only base image (a file mapped or read into
//! memory, or a streamed extent source) with a copy-on-write overlay of 512-byte sectors.
//! Guest writes never touch the image file; the overlay is what a snapshot records as dirty
//! sectors.

use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};
use std::sync::{Arc, Mutex};

/// Fast non-cryptographic 64-bit integer hasher for sector LBA maps (`overlay` / `cow`).
#[derive(Default)]
pub struct FastU64Hasher(u64);

impl Hasher for FastU64Hasher {
	#[inline]
	fn finish(&self) -> u64 {
		self.0
	}
	#[inline]
	fn write(&mut self, bytes: &[u8]) {
		let mut h = self.0;
		for &b in bytes {
			h = h.wrapping_mul(0x517cc1b727220a95) ^ b as u64;
		}
		self.0 = h;
	}
	#[inline]
	fn write_u64(&mut self, i: u64) {
		let mut z = i.wrapping_mul(0x9e3779b97f4a7c15);
		z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
		self.0 = z ^ (z >> 27);
	}
}

pub type FastU64BuildHasher = BuildHasherDefault<FastU64Hasher>;

/// Where sectors come from before any guest write.
pub trait SectorSource: Send {
	fn size_bytes(&self) -> u64;
	/// Fills `buf` (a multiple of 512 bytes) from byte offset `off`; bytes past the end read 0.
	fn read_at(&mut self, off: u64, buf: &mut [u8]);
}

/// A whole image held in memory (floppies, small hard disks, or an mmap copied once).
pub struct MemSource(pub Vec<u8>);

impl SectorSource for MemSource {
	fn size_bytes(&self) -> u64 {
		self.0.len() as u64
	}
	fn read_at(&mut self, off: u64, buf: &mut [u8]) {
		// clamp the start too: an offset past the image end must read zeros, not slice out of range
		let o = (off as usize).min(self.0.len());
		let n = buf.len().min(self.0.len() - o);
		buf[..n].copy_from_slice(&self.0[o..o + n]);
		buf[n..].fill(0);
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Geometry {
	pub cylinders: u32,
	pub heads: u32,
	pub sectors_per_track: u32,
	pub drive_type: u8,
}

/// detectDiskGeometry in bios.ts.
pub fn detect_geometry(bytes: u64, drive: u8) -> Geometry {
	let g = |c, h, s, t| Geometry { cylinders: c, heads: h, sectors_per_track: s, drive_type: t };
	if drive < 0x80 {
		return match bytes {
			163840 => g(40, 1, 8, 1),
			184320 => g(40, 1, 9, 1),
			327680 => g(40, 2, 8, 1),
			368640 => g(40, 2, 9, 1),
			737280 => g(80, 2, 9, 3),
			1228800 => g(80, 2, 15, 2),
			1474560 => g(80, 2, 18, 4),
			2949120 => g(80, 2, 36, 6),
			_ => {
				let total = bytes.div_ceil(512).max(1) as u32;
				g(total.div_ceil(36).max(1), 2, 18, 4)
			}
		};
	}
	let total = bytes.div_ceil(512).max(1) as u32;
	let spt = 63;
	let mut heads = 16;
	while heads < 128 && total.div_ceil(heads * spt) > 1024 {
		heads *= 2;
	}
	if total.div_ceil(heads * spt) > 1024 {
		heads = 255;
	}
	g(total.div_ceil(heads * spt).clamp(1, 1024), heads, spt, 0)
}

/// Sector data of a disk: the base image, copy-on-write overlay, and a sequential
/// read-ahead buffer that absorbs contiguous boot-loader / kernel reads in one source fetch.
///
/// The overlay keeps its LBA hash table (`overlay_index`: 16 B/entry, L3-resident) separate
/// from the 512-byte sector payloads (`overlay_data`: contiguous sequential arena) so large
/// snapshot restores (e.g. WinXP's 161K dirty sectors) avoid random cache misses and wasted
/// power-of-two table padding inside `HashMap<u64, [u8; 512]>`.
pub struct DiskData {
	pub source: Box<dyn SectorSource>,
	overlay_index: HashMap<u64, u32, FastU64BuildHasher>,
	overlay_data: Vec<[u8; 512]>,
	overlay_min_lba: u64,
	overlay_max_lba: u64,
	ra_start_lba: u64,
	ra_sectors: u32,
	ra_buf: Vec<u8>,
	last_read_end_lba: u64,
	seq_hits: u32,
	pub readahead_hits: u64,
	pub readahead_fills: u64,
}

impl DiskData {
	#[inline]
	fn overlay_get(&self, lba: u64) -> Option<&[u8; 512]> {
		self.overlay_index.get(&lba).map(|&idx| &self.overlay_data[idx as usize])
	}

	#[inline]
	fn overlay_insert(&mut self, lba: u64, sector: [u8; 512]) {
		use std::collections::hash_map::Entry;
		match self.overlay_index.entry(lba) {
			Entry::Occupied(e) => {
				self.overlay_data[*e.get() as usize] = sector;
			}
			Entry::Vacant(e) => {
				let idx = self.overlay_data.len() as u32;
				self.overlay_data.push(sector);
				e.insert(idx);
			}
		}
	}
}

/// A BIOS drive. Clones share one DiskData, because vibeDos hands the same block device
/// to INT 13h and to the IDE channel: sectors ntldr writes through the BIOS must be what
/// atapi.sys reads back, and the other way round.
#[derive(Clone)]
pub struct Disk {
	pub data: Arc<Mutex<DiskData>>,
	pub geometry: Geometry,
	pub sector_size: u32,
	pub read_only: bool,
	size: u64,
}

impl Disk {
	pub fn new(source: Box<dyn SectorSource>, drive: u8, read_only: bool) -> Disk {
		let size = source.size_bytes();
		let geometry = detect_geometry(size, drive);
		Disk {
			data: Arc::new(Mutex::new(DiskData {
				source,
				overlay_index: HashMap::with_hasher(FastU64BuildHasher::default()),
				overlay_data: Vec::new(),
				overlay_min_lba: u64::MAX,
				overlay_max_lba: 0,
				ra_start_lba: 0,
				ra_sectors: 0,
				ra_buf: Vec::new(),
				last_read_end_lba: u64::MAX,
				seq_hits: 0,
				readahead_hits: 0,
				readahead_fills: 0,
			})),
			geometry,
			sector_size: 512,
			read_only,
			size,
		}
	}

	fn lock(&self) -> std::sync::MutexGuard<'_, DiskData> {
		// a panic while holding the lock leaves the sectors intact, so keep using them
		self.data.lock().unwrap_or_else(|e| e.into_inner())
	}

	pub fn size_bytes(&self) -> u64 {
		self.size
	}

	pub fn read_sectors(&mut self, lba: u64, count: u32, buf: &mut [u8]) {
		let n = count as usize * 512;
		if n == 0 {
			return;
		}
		let mut guard = self.lock();
		let d = &mut *guard;
		let end_lba = lba.saturating_add(count as u64);
		let has_overlay = !d.overlay_index.is_empty() && end_lba > d.overlay_min_lba && lba <= d.overlay_max_lba;
		if count == 1 && has_overlay {
			if let Some(s) = d.overlay_get(lba) {
				buf[..512].copy_from_slice(s);
				d.last_read_end_lba = end_lba;
				return;
			}
		}
		let total_sectors = self.size.div_ceil(512);
		let ra_end = d.ra_start_lba.saturating_add(d.ra_sectors as u64);

		if d.ra_sectors > 0 && lba >= d.ra_start_lba && end_lba <= ra_end {
			let off = (lba - d.ra_start_lba) as usize * 512;
			buf[..n].copy_from_slice(&d.ra_buf[off..off + n]);
			d.readahead_hits += 1;
			d.last_read_end_lba = end_lba;
		} else {
			let is_seq = d.last_read_end_lba != u64::MAX
				&& lba >= d.last_read_end_lba
				&& lba <= d.last_read_end_lba.saturating_add(8);
			if is_seq {
				d.seq_hits = d.seq_hits.saturating_add(1);
			} else {
				d.seq_hits = 0;
			}
			d.last_read_end_lba = end_lba;

			// On sequential boot reads (bootmgr/ntldr/ntoskrnl), prefetch a contiguous window
			// (32 KiB -> 128 KiB -> 256 KiB) in one source fetch so follow-up reads hit RAM.
			if is_seq && count <= 256 && lba < total_sectors {
				let shift = d.seq_hits.min(2);
				let target = (count.max(64) << shift).min(512);
				let avail = total_sectors.saturating_sub(lba).min(target as u64) as u32;
				let fetch_sectors = avail.max(count);
				let fetch_bytes = fetch_sectors as usize * 512;
				if d.ra_buf.len() < fetch_bytes {
					d.ra_buf.resize(fetch_bytes, 0);
				}
				d.source.read_at(lba * 512, &mut d.ra_buf[..fetch_bytes]);
				d.ra_start_lba = lba;
				d.ra_sectors = fetch_sectors;
				d.readahead_fills += 1;
				buf[..n].copy_from_slice(&d.ra_buf[..n]);
			} else {
				d.source.read_at(lba * 512, &mut buf[..n]);
			}
		}

		if has_overlay {
			for i in 0..count as u64 {
				if let Some(s) = d.overlay_get(lba + i) {
					let o = i as usize * 512;
					buf[o..o + 512].copy_from_slice(s);
				}
			}
		}
	}

	pub fn write_sectors(&mut self, lba: u64, data: &[u8]) {
		if data.is_empty() {
			return;
		}
		let mut guard = self.lock();
		let d = &mut *guard;
		let ra_start = d.ra_start_lba;
		let ra_end = ra_start.saturating_add(d.ra_sectors as u64);
		let mut max_written = lba;
		for (i, chunk) in data.chunks(512).enumerate() {
			let cur_lba = lba + i as u64;
			max_written = cur_lba;
			let s: [u8; 512] = if let Ok(exact) = chunk.try_into() {
				exact
			} else {
				let mut padded = [0u8; 512];
				padded[..chunk.len()].copy_from_slice(chunk);
				padded
			};
			if d.ra_sectors > 0 && cur_lba >= ra_start && cur_lba < ra_end {
				let off = (cur_lba - ra_start) as usize * 512;
				d.ra_buf[off..off + 512].copy_from_slice(&s);
			}
			d.overlay_insert(cur_lba, s);
		}
		d.overlay_min_lba = d.overlay_min_lba.min(lba);
		d.overlay_max_lba = d.overlay_max_lba.max(max_written);
	}

	/// Sequential read-ahead counters: (hits served from cache, source prefetch fills).
	pub fn readahead_stats(&self) -> (u64, u64) {
		let d = self.lock();
		(d.readahead_hits, d.readahead_fills)
	}

	/// The guest-written sectors, sorted by LBA.
	pub fn overlay_sectors(&self) -> Vec<(u64, Vec<u8>)> {
		let d = self.lock();
		let mut v: Vec<(u64, Vec<u8>)> = d.overlay_index.iter().map(|(&l, &idx)| (l, d.overlay_data[idx as usize].to_vec())).collect();
		v.sort_by_key(|e| e.0);
		v
	}

	pub fn overlay_len(&self) -> usize {
		self.lock().overlay_index.len()
	}

	/// Applies `[{lba, dataB64}]` dirty sector records from a snapshot.
	pub fn apply_dirty(&mut self, list: &serde_json::Value) {
		if let Some(a) = list.as_array() {
			for e in a {
				let lba = e["lba"].as_u64().unwrap_or(0);
				let data = crate::snapshot::b64(&e["dataB64"]);
				self.write_sectors(lba, &data);
			}
		}
	}

	/// Batch-applies pre-parsed dirty sector records under a single overlay lock.
	pub fn apply_dirty_parsed(&mut self, sectors: &[crate::snapshot::ParsedSector]) {
		if sectors.is_empty() {
			return;
		}
		let mut guard = self.lock();
		let d = &mut *guard;
		let ra_start = d.ra_start_lba;
		let ra_end = ra_start.saturating_add(d.ra_sectors as u64);
		d.overlay_index.reserve(sectors.len());
		d.overlay_data.reserve(sectors.len());
		for entry in sectors {
			match &entry.data {
				crate::snapshot::SectorPayload::Fixed(s) => {
					if d.ra_sectors > 0 && entry.lba >= ra_start && entry.lba < ra_end {
						let off = (entry.lba - ra_start) as usize * 512;
						d.ra_buf[off..off + 512].copy_from_slice(s);
					}
					d.overlay_insert(entry.lba, *s);
					d.overlay_min_lba = d.overlay_min_lba.min(entry.lba);
					d.overlay_max_lba = d.overlay_max_lba.max(entry.lba);
				}
				crate::snapshot::SectorPayload::Bytes(data) => {
					for (i, chunk) in data.chunks(512).enumerate() {
						let cur_lba = entry.lba + i as u64;
						let s: [u8; 512] = if let Ok(exact) = chunk.try_into() {
							exact
						} else {
							let mut padded = [0u8; 512];
							padded[..chunk.len()].copy_from_slice(chunk);
							padded
						};
						if d.ra_sectors > 0 && cur_lba >= ra_start && cur_lba < ra_end {
							let off = (cur_lba - ra_start) as usize * 512;
							d.ra_buf[off..off + 512].copy_from_slice(&s);
						}
						d.overlay_insert(cur_lba, s);
						d.overlay_min_lba = d.overlay_min_lba.min(cur_lba);
						d.overlay_max_lba = d.overlay_max_lba.max(cur_lba);
					}
				}
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::sync::atomic::{AtomicUsize, Ordering};

	struct CountingSource {
		inner: Vec<u8>,
		reads: Arc<AtomicUsize>,
	}

	impl SectorSource for CountingSource {
		fn size_bytes(&self) -> u64 {
			self.inner.len() as u64
		}
		fn read_at(&mut self, off: u64, buf: &mut [u8]) {
			self.reads.fetch_add(1, Ordering::Relaxed);
			let o = (off as usize).min(self.inner.len());
			let n = buf.len().min(self.inner.len() - o);
			buf[..n].copy_from_slice(&self.inner[o..o + n]);
			buf[n..].fill(0);
		}
	}

	#[test]
	fn sequential_readahead_batches_source_reads_and_stays_coherent_on_writes() {
		let mut img = vec![0u8; 512 * 512];
		for (i, b) in img.iter_mut().enumerate() {
			*b = (i.wrapping_mul(17) ^ 0x3C) as u8;
		}
		let reads = Arc::new(AtomicUsize::new(0));
		let src = CountingSource { inner: img.clone(), reads: Arc::clone(&reads) };
		let mut disk = Disk::new(Box::new(src), 0x80, false);

		// 32 sequential 4-sector reads (128 sectors = 64 KiB).
		let mut buf = [0u8; 4 * 512];
		for i in 0..32u64 {
			let lba = i * 4;
			disk.read_sectors(lba, 4, &mut buf);
			let off = lba as usize * 512;
			assert_eq!(&buf[..], &img[off..off + 4 * 512]);
		}
		let (hits, fills) = disk.readahead_stats();
		assert!(hits >= 28, "expected >= 28 readahead hits, got {}", hits);
		assert!(fills >= 1, "expected >= 1 readahead fill, got {}", fills);
		assert!(reads.load(Ordering::Relaxed) <= 3, "expected <= 3 underlying reads, got {}", reads.load(Ordering::Relaxed));

		// Write into the cached read-ahead window and verify immediate coherency.
		let patch = [0xA5u8; 512];
		disk.write_sectors(20, &patch);
		let mut check = [0u8; 512];
		disk.read_sectors(20, 1, &mut check);
		assert_eq!(&check[..], &patch[..]);
	}
}
