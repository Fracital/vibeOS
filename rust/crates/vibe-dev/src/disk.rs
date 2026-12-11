//! Block devices behind INT 13h and IDE: a read-only base image (a file mapped or read into
//! memory, or a streamed extent source) with a copy-on-write overlay of 512-byte sectors.
//! Guest writes never touch the image file; the overlay is what a snapshot records as dirty
//! sectors.

use std::collections::HashMap;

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

pub struct Disk {
	pub source: Box<dyn SectorSource>,
	pub overlay: HashMap<u64, [u8; 512]>,
	pub geometry: Geometry,
	pub sector_size: u32,
	pub read_only: bool,
}

impl Disk {
	pub fn new(source: Box<dyn SectorSource>, drive: u8, read_only: bool) -> Disk {
		let geometry = detect_geometry(source.size_bytes(), drive);
		Disk { source, overlay: HashMap::new(), geometry, sector_size: 512, read_only }
	}

	pub fn size_bytes(&self) -> u64 {
		self.source.size_bytes()
	}

	pub fn read_sectors(&mut self, lba: u64, count: u32, buf: &mut [u8]) {
		let n = count as usize * 512;
		self.source.read_at(lba * 512, &mut buf[..n]);
		if !self.overlay.is_empty() {
			for i in 0..count as u64 {
				if let Some(s) = self.overlay.get(&(lba + i)) {
					let o = i as usize * 512;
					buf[o..o + 512].copy_from_slice(s);
				}
			}
		}
	}

	pub fn write_sectors(&mut self, lba: u64, data: &[u8]) {
		for (i, chunk) in data.chunks(512).enumerate() {
			let mut s = [0u8; 512];
			s[..chunk.len()].copy_from_slice(chunk);
			self.overlay.insert(lba + i as u64, s);
		}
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
}
