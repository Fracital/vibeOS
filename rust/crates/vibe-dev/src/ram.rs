//! Guest RAM storage.
//!
//! Low RAM is stored as one contiguous slice (`Owned(Vec<u8>)` or copy-on-write `MAP_PRIVATE`
//! `Mapped(MmapMut)`), exposed through `Deref<Target = [u8]>` and `DerefMut` so the JIT fast
//! path, VGA renderer, and VDS1 snapshot restore operate directly on a flat slice.
//!
//! Guests configured with more than the flat cap (default 2 GiB on 64-bit native, 256 MiB on
//! wasm32) back the remaining physical memory with `ChunkedRam`: lazy 4 MiB chunks allocated
//! on first non-zero write. Physical memory follows the standard x86 PC layout:
//! - `[0 .. low_ram_end)` where `low_ram_end = min(total_bytes, PCI_HOLE_START)`
//! - `[PCI_HOLE_START .. HIGH_RAM_BASE)` (3.5 GiB .. 4 GiB) reserved for PCI MMIO / APIC / ROM
//! - `[HIGH_RAM_BASE .. high_ram_end)` for RAM above 4 GiB when `total_bytes > PCI_HOLE_START`

use std::collections::HashMap;
use std::ops::{Deref, DerefMut};

/// Start of the 32-bit PCI MMIO hole (3.5 GiB). SVGA LFB (0xE0000000), VMMDev, IOAPIC,
/// HPET, LAPIC, and the top-of-4G BIOS ROM alias live in `[PCI_HOLE_START .. HIGH_RAM_BASE)`.
pub const PCI_HOLE_START: u64 = 0xE000_0000;

/// Base physical address for guest RAM remapped above the 4 GiB boundary.
pub const HIGH_RAM_BASE: u64 = 0x1_0000_0000;

/// Granularity of lazily allocated chunks in `ChunkedRam` (4 MiB).
pub const RAM_CHUNK_SIZE: usize = 4 * 1024 * 1024;

/// Maximum contiguous flat RAM allocation on 64-bit native hosts (2 GiB).
pub const MAX_FLAT_RAM_NATIVE: usize = 0x8000_0000;

/// Maximum contiguous flat RAM allocation on wasm32 targets (1.5 GiB) so 512 MiB - 1024 MiB
/// Windows 7/10 snapshots stay flat and fast without truncating pages above 256 MiB, while
/// >1.5 GiB guests spill cleanly into ChunkedRam without hitting 32-bit isize::MAX overflow.
pub const MAX_FLAT_RAM_WASM: usize = 1536 * 1024 * 1024;

/// Minimum guest RAM size (1 MiB + 64 KiB HMA).
pub const MIN_RAM_SIZE: u64 = 0x11_0000;

enum FlatRam {
	Owned(Vec<u8>),
	#[cfg(not(target_arch = "wasm32"))]
	Mapped(memmap2::MmapMut),
}

/// Sparse, lazily allocated backing store for guest physical RAM above the flat slice.
/// Unallocated chunks read as zero without consuming host memory.
#[derive(Default)]
struct ChunkedRam {
	chunks: HashMap<u64, Box<[u8]>>,
}

impl ChunkedRam {
	fn read(&self, pa: u64, out: &mut [u8]) {
		let mut pos = 0usize;
		let mut addr = pa;
		while pos < out.len() {
			let chunk_idx = addr / RAM_CHUNK_SIZE as u64;
			let chunk_off = (addr % RAM_CHUNK_SIZE as u64) as usize;
			let take = (RAM_CHUNK_SIZE - chunk_off).min(out.len() - pos);
			if let Some(chunk) = self.chunks.get(&chunk_idx) {
				out[pos..pos + take].copy_from_slice(&chunk[chunk_off..chunk_off + take]);
			} else {
				out[pos..pos + take].fill(0);
			}
			pos += take;
			addr += take as u64;
		}
	}

	fn write(&mut self, pa: u64, data: &[u8]) -> bool {
		let mut pos = 0usize;
		let mut addr = pa;
		while pos < data.len() {
			let chunk_idx = addr / RAM_CHUNK_SIZE as u64;
			let chunk_off = (addr % RAM_CHUNK_SIZE as u64) as usize;
			let take = (RAM_CHUNK_SIZE - chunk_off).min(data.len() - pos);
			let slice = &data[pos..pos + take];
			if let Some(chunk) = self.chunks.get_mut(&chunk_idx) {
				chunk[chunk_off..chunk_off + take].copy_from_slice(slice);
			} else if slice.iter().any(|&b| b != 0) {
				let mut buf = Vec::new();
				if buf.try_reserve_exact(RAM_CHUNK_SIZE).is_err() {
					return false;
				}
				buf.resize(RAM_CHUNK_SIZE, 0);
				buf[chunk_off..chunk_off + take].copy_from_slice(slice);
				self.chunks.insert(chunk_idx, buf.into_boxed_slice());
			}
			pos += take;
			addr += take as u64;
		}
		true
	}

	fn allocated_chunks(&self) -> usize {
		self.chunks.len()
	}
}

pub struct Ram {
	flat: FlatRam,
	total_bytes: u64,
	high: ChunkedRam,
}

/// Where restore_with_ram gets guest memory from.
pub enum RamBacking {
	/// A flat image of exactly ramSize bytes (holes read as zero), mapped privately.
	#[cfg(not(target_arch = "wasm32"))]
	MapPrivate(std::path::PathBuf),
	/// Memory the caller already filled.
	Owned(Vec<u8>),
}

/// Platform default cap for the contiguous flat RAM buffer.
#[inline]
pub fn default_flat_ram_cap() -> usize {
	#[cfg(target_arch = "wasm32")]
	{
		MAX_FLAT_RAM_WASM
	}
	#[cfg(not(target_arch = "wasm32"))]
	{
		MAX_FLAT_RAM_NATIVE
	}
}

impl Ram {
	/// Allocates zeroed guest RAM of `size` bytes. On wasm32 (or when `size` exceeds the
	/// platform flat cap), bytes above the flat cap are backed lazily by `ChunkedRam`.
	pub fn zeroed(size: usize) -> Ram {
		let total = size as u64;
		let flat_len = (total.min(PCI_HOLE_START) as usize).min(default_flat_ram_cap());
		// vec![0; n] is calloc: untouched pages stay unmapped until written
		Ram {
			flat: FlatRam::Owned(vec![0u8; flat_len]),
			total_bytes: total,
			high: ChunkedRam::default(),
		}
	}

	/// Fallibly allocates guest RAM of `total_bytes` (supporting >2 GiB via lazy chunked RAM
	/// and returning `Err` instead of panicking on OOM).
	pub fn try_zeroed(total_bytes: u64) -> Result<Ram, String> {
		Self::try_zeroed_with_flat_cap(total_bytes, default_flat_ram_cap())
	}

	/// Fallibly allocates guest RAM of `total_bytes` with an explicit contiguous flat cap.
	/// Bytes above `flat_cap` (below `PCI_HOLE_START` and above `HIGH_RAM_BASE`) are backed
	/// lazily by 4 MiB chunks.
	pub fn try_zeroed_with_flat_cap(total_bytes: u64, flat_cap: usize) -> Result<Ram, String> {
		let total = total_bytes.max(MIN_RAM_SIZE);
		let effective_cap = if flat_cap == 0 {
			default_flat_ram_cap()
		} else {
			flat_cap.min(default_flat_ram_cap())
		}
		.max(MIN_RAM_SIZE as usize);
		let flat_len = (total.min(PCI_HOLE_START) as usize).min(effective_cap);
		let mut buf = Vec::new();
		buf.try_reserve_exact(flat_len)
			.map_err(|_| format!("failed to allocate {} bytes of guest RAM", flat_len))?;
		buf.resize(flat_len, 0);
		Ok(Ram {
			flat: FlatRam::Owned(buf),
			total_bytes: total,
			high: ChunkedRam::default(),
		})
	}

	pub fn open(b: RamBacking, size: usize) -> Result<Ram, String> {
		match b {
			RamBacking::Owned(v) => {
				if v.len() != size {
					return Err(format!("RAM image is {} bytes, snapshot wants {}", v.len(), size));
				}
				Ok(Ram {
					flat: FlatRam::Owned(v),
					total_bytes: size as u64,
					high: ChunkedRam::default(),
				})
			}
			#[cfg(not(target_arch = "wasm32"))]
			RamBacking::MapPrivate(path) => {
				let f = std::fs::File::open(&path).map_err(|e| format!("{}: {}", path.display(), e))?;
				let len = f.metadata().map_err(|e| format!("{}: {}", path.display(), e))?.len();
				if len != size as u64 {
					return Err(format!("{} is {} bytes, snapshot wants {}", path.display(), len, size));
				}
				// SAFETY: vibebox writes the image once under a temporary name and renames it
				// into place, never rewriting it, and a private mapping keeps guest writes out of
				// the file, so nothing else mutates the pages this mapping can see
				let m = unsafe { memmap2::MmapOptions::new().len(size).map_copy(&f) }
					.map_err(|e| format!("mmap {}: {}", path.display(), e))?;
				Ok(Ram {
					flat: FlatRam::Mapped(m),
					total_bytes: size as u64,
					high: ChunkedRam::default(),
				})
			}
		}
	}

	/// Total configured guest RAM in bytes (flat + chunked regions).
	#[inline]
	pub fn total_size(&self) -> u64 {
		self.total_bytes
	}

	/// End of RAM below the 32-bit PCI MMIO hole (`min(total_size, PCI_HOLE_START)`).
	#[inline]
	pub fn low_ram_end(&self) -> u64 {
		self.total_bytes.min(PCI_HOLE_START)
	}

	/// End of RAM mapped above 4 GiB (`HIGH_RAM_BASE + max(0, total_size - PCI_HOLE_START)`).
	#[inline]
	pub fn high_ram_end(&self) -> u64 {
		HIGH_RAM_BASE + self.total_bytes.saturating_sub(PCI_HOLE_START)
	}

	/// True if `pa..pa+len` lies completely inside a chunked (non-flat) guest RAM window.
	#[inline]
	pub fn is_chunked_range(&self, pa: u64, len: usize) -> bool {
		let Some(end) = pa.checked_add(len as u64) else {
			return false;
		};
		let flat_end = self.len() as u64;
		let low_end = self.low_ram_end();
		if pa >= flat_end && end <= low_end {
			return true;
		}
		let high_end = self.high_ram_end();
		pa >= HIGH_RAM_BASE && end <= high_end
	}

	/// True if `pa..pa+len` lies completely inside guest RAM (either flat or chunked,
	/// never crossing into the PCI MMIO hole).
	#[inline]
	pub fn contains_range(&self, pa: u64, len: usize) -> bool {
		let Some(end) = pa.checked_add(len as u64) else {
			return false;
		};
		let low_end = self.low_ram_end();
		if end <= low_end {
			return true;
		}
		let high_end = self.high_ram_end();
		pa >= HIGH_RAM_BASE && end <= high_end
	}

	/// Reads physical guest RAM across flat and/or chunked regions.
	/// Returns false if any byte of `pa..pa+out.len()` is outside guest RAM (e.g. PCI hole).
	pub fn read_phys(&self, pa: u64, out: &mut [u8]) -> bool {
		if out.is_empty() {
			return true;
		}
		if !self.contains_range(pa, out.len()) {
			return false;
		}
		let flat_end = self.len() as u64;
		let end = pa + out.len() as u64;
		if end <= flat_end {
			let s = pa as usize;
			out.copy_from_slice(&self[s..s + out.len()]);
			return true;
		}
		if pa >= flat_end {
			self.high.read(pa, out);
			return true;
		}
		// Spans the flat -> chunked boundary below PCI_HOLE_START.
		let flat_part = (flat_end - pa) as usize;
		let s = pa as usize;
		out[..flat_part].copy_from_slice(&self[s..s + flat_part]);
		self.high.read(flat_end, &mut out[flat_part..]);
		true
	}

	/// Writes physical guest RAM across flat and/or chunked regions.
	/// Returns false if outside guest RAM or if lazy chunk allocation fails.
	pub fn write_phys(&mut self, pa: u64, data: &[u8]) -> bool {
		if data.is_empty() {
			return true;
		}
		if !self.contains_range(pa, data.len()) {
			return false;
		}
		let flat_end = self.len() as u64;
		let end = pa + data.len() as u64;
		if end <= flat_end {
			let s = pa as usize;
			self[s..s + data.len()].copy_from_slice(data);
			return true;
		}
		if pa >= flat_end {
			return self.high.write(pa, data);
		}
		let flat_part = (flat_end - pa) as usize;
		let s = pa as usize;
		self[s..s + flat_part].copy_from_slice(&data[..flat_part]);
		self.high.write(flat_end, &data[flat_part..])
	}

	/// Number of 4 MiB chunked RAM blocks currently allocated on the host.
	pub fn allocated_chunk_count(&self) -> usize {
		self.high.allocated_chunks()
	}
}

impl Deref for Ram {
	type Target = [u8];
	#[inline]
	fn deref(&self) -> &[u8] {
		match &self.flat {
			FlatRam::Owned(v) => v,
			#[cfg(not(target_arch = "wasm32"))]
			FlatRam::Mapped(m) => m,
		}
	}
}

impl DerefMut for Ram {
	#[inline]
	fn deref_mut(&mut self) -> &mut [u8] {
		match &mut self.flat {
			FlatRam::Owned(v) => v,
			#[cfg(not(target_arch = "wasm32"))]
			FlatRam::Mapped(m) => m,
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn chunked_ram_supports_over_4gib_and_excludes_pci_hole() {
		// 6 GiB guest with a 4 MiB flat cap so tests run fast and exercise flat->chunked
		// boundary, below-4G chunked RAM, PCI hole exclusion, and above-4G chunked RAM.
		let six_gib = 6u64 << 30;
		let mut ram = Ram::try_zeroed_with_flat_cap(six_gib, 4 << 20).expect("alloc 6 GiB");
		assert_eq!(ram.total_size(), six_gib);
		assert_eq!(ram.len(), 4 << 20);
		assert_eq!(ram.low_ram_end(), PCI_HOLE_START);
		assert_eq!(ram.high_ram_end(), HIGH_RAM_BASE + (six_gib - PCI_HOLE_START));
		assert_eq!(ram.allocated_chunk_count(), 0);

		// Reading untouched chunked RAM reads zeros without allocating chunks.
		let mut buf = [0xAAu8; 16];
		assert!(ram.read_phys(0x9000_0000, &mut buf));
		assert_eq!(buf, [0u8; 16]);
		assert!(ram.read_phys(HIGH_RAM_BASE + 0x2000_0000, &mut buf));
		assert_eq!(buf, [0u8; 16]);
		assert_eq!(ram.allocated_chunk_count(), 0);

		// Writing all zeros to an unallocated chunk also allocates nothing.
		assert!(ram.write_phys(0xA000_0000, &[0u8; 32]));
		assert_eq!(ram.allocated_chunk_count(), 0);

		// PCI MMIO hole [0xE000_0000 .. 0x1_0000_0000) is NOT guest RAM.
		assert!(!ram.contains_range(PCI_HOLE_START, 4));
		assert!(!ram.read_phys(0xFEE0_0000, &mut buf));
		assert!(!ram.write_phys(0xFEC0_0000, &[1, 2, 3, 4]));

		// Write spanning the flat->chunked boundary at 4 MiB.
		let boundary = (4u64 << 20) - 4;
		let pat = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88];
		assert!(ram.write_phys(boundary, &pat));
		let mut out = [0u8; 8];
		assert!(ram.read_phys(boundary, &mut out));
		assert_eq!(out, pat);
		assert_eq!(ram.allocated_chunk_count(), 1);

		// Write spanning a 4 MiB chunk boundary above 4 GiB (at 5 GiB - 3).
		let high_addr = HIGH_RAM_BASE + (1u64 << 30) - 3;
		let high_pat = [0xDE, 0xAD, 0xBE, 0xEF, 0xCA, 0xFE];
		assert!(ram.write_phys(high_addr, &high_pat));
		let mut high_out = [0u8; 6];
		assert!(ram.read_phys(high_addr, &mut high_out));
		assert_eq!(high_out, high_pat);
		// Two chunks touched above 4 GiB + one at 4 MiB boundary = 3 chunks total.
		assert_eq!(ram.allocated_chunk_count(), 3);

		// Out-of-bounds past 6 GiB fails cleanly.
		assert!(!ram.read_phys(ram.high_ram_end(), &mut out));
		assert!(!ram.write_phys(ram.high_ram_end(), &pat));
	}
}
