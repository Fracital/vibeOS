//! Streamed hard disks for the Rust engine: a VEXT extent map (the format of
//! src/dos/catalogExtentBlockDevice.ts) whose sectors live in brotli packs, loaded on first read
//! from the shared pack cache (legacy::load_pack). The XP, NT 4 and 9x presets boot from these.

use std::io::Read;
use std::time::Instant;

use vibe_dev::disk::SectorSource;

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
	total_load_ms: f64,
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
		let (mut prev_end, mut prev_pack, mut prev_pack_end) = (0u64, 0usize, 0i64);
		for _ in 0..count {
			let gap = varint(&raw, &mut pos)?;
			let n = varint(&raw, &mut pos)?;
			let pack = varint(&raw, &mut pos)? as usize;
			let zz = varint(&raw, &mut pos)? as i64;
			let delta = if zz % 2 == 0 { zz / 2 } else { -(zz + 1) / 2 };
			let lba = prev_end + gap;
			let expected = if pack == prev_pack { prev_pack_end } else { 0 };
			let off = (expected + delta) as u64;
			extents.push(Extent { lba, count: n, pack, off });
			prev_end = lba + n;
			prev_pack = pack;
			prev_pack_end = (off + n * sector) as i64;
		}
		let trace = std::env::var_os("VIBE_DISK_TRACE").is_some_and(|v| v == "1");
		Ok(VextSource {
			total_sectors,
			sector,
			packs: (0..urls.len()).map(|_| PackState::Unloaded).collect(),
			urls,
			extents,
			trace,
			loaded_packs: 0,
			total_load_ms: 0.0,
		})
	}

	fn pack_with(&mut self, id: usize, loader: impl FnOnce(&str) -> Option<crate::legacy::PackBuf>) -> Option<&[u8]> {
		if matches!(self.packs[id], PackState::Unloaded) {
			let t0 = if self.trace { Some(Instant::now()) } else { None };
			if let Some(bytes) = loader(&self.urls[id]) {
				if let Some(t0) = t0 {
					let ms = t0.elapsed().as_secs_f64() * 1e3;
					self.loaded_packs += 1;
					self.total_load_ms += ms;
					eprintln!("[vext] loaded pack {id} ({} bytes) in {ms:.2} ms: {}", bytes.len(), self.urls[id]);
				}
				self.packs[id] = PackState::Loaded(bytes);
			} else {
				// Negative-cache failed packs so subsequent sector reads do not retry synchronously.
				eprintln!("[vext] pack {id} failed to load; caching failure and returning zero sectors: {}", self.urls[id]);
				self.packs[id] = PackState::Failed;
			}
		}
		match &self.packs[id] {
			PackState::Loaded(bytes) => Some(bytes.as_ref()),
			PackState::Unloaded | PackState::Failed => None,
		}
	}

	fn pack(&mut self, id: usize) -> Option<&[u8]> {
		self.pack_with(id, crate::legacy::load_pack_cached)
	}

	fn read_sector(&mut self, lba: u64, out: &mut [u8]) {
		let idx = self.extents.partition_point(|e| e.lba + e.count <= lba);
		let Some(e) = self.extents.get(idx).filter(|e| e.lba <= lba) else {
			out.fill(0);
			return;
		};
		let off = (e.off + (lba - e.lba) * self.sector) as usize;
		let pack_id = e.pack;
		let s = self.sector as usize;
		match self.pack(pack_id) {
			Some(p) if off < p.len() => {
				let n = s.min(p.len() - off);
				out[..n].copy_from_slice(&p[off..off + n]);
				out[n..].fill(0);
			}
			Some(p) => {
				eprintln!("[vext] pack {pack_id} offset {off} out of bounds (len={}), returning zero sector for lba {lba}", p.len());
				out.fill(0);
			}
			None => {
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
		if self.trace {
			eprintln!("[vext] summary: loaded_packs={} total_load_ms={:.2}", self.loaded_packs, self.total_load_ms);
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
		let mut idx = self.extents.partition_point(|e| e.lba + e.count <= lba);
		while remaining > 0 {
			while idx < self.extents.len() && self.extents[idx].lba + self.extents[idx].count <= lba {
				idx += 1;
			}
			let Some(e) = self.extents.get(idx) else {
				buf[pos..].fill(0);
				break;
			};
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
			match self.pack(pack_id) {
				Some(p) if pack_off < p.len() => {
					let n = bytes.min(p.len() - pack_off);
					buf[pos..pos + n].copy_from_slice(&p[pack_off..pack_off + n]);
					if n < bytes {
						buf[pos + n..pos + bytes].fill(0);
					}
				}
				Some(p) => {
					eprintln!("[vext] pack {pack_id} offset {pack_off} out of bounds (len={}), returning {bytes} zero bytes for lba {lba}", p.len());
					buf[pos..pos + bytes].fill(0);
				}
				None => {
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
	}
}
