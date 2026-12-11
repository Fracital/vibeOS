//! Guest RAM storage. A fresh machine allocates zeroed memory; a restore from vibebox's
//! snapshot cache maps the flat `.ram` image copy-on-write (MAP_PRIVATE), so resuming a
//! 256 MiB guest touches only the pages the guest actually reads, and guest writes never
//! reach the cache file.

use std::ops::{Deref, DerefMut};

pub enum Ram {
	Owned(Vec<u8>),
	#[cfg(not(target_arch = "wasm32"))]
	Mapped(memmap2::MmapMut),
}

/// Where restore_with_ram gets guest memory from.
pub enum RamBacking {
	/// A flat image of exactly ramSize bytes (holes read as zero), mapped privately.
	#[cfg(not(target_arch = "wasm32"))]
	MapPrivate(std::path::PathBuf),
	/// Memory the caller already filled.
	Owned(Vec<u8>),
}

impl Ram {
	pub fn zeroed(size: usize) -> Ram {
		// vec![0; n] is calloc: untouched pages stay unmapped until written
		Ram::Owned(vec![0u8; size])
	}

	pub fn open(b: RamBacking, size: usize) -> Result<Ram, String> {
		match b {
			RamBacking::Owned(v) => {
				if v.len() != size {
					return Err(format!("RAM image is {} bytes, snapshot wants {}", v.len(), size));
				}
				Ok(Ram::Owned(v))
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
				let m = unsafe { memmap2::MmapOptions::new().len(size).map_copy(&f) }.map_err(|e| format!("mmap {}: {}", path.display(), e))?;
				Ok(Ram::Mapped(m))
			}
		}
	}
}

impl Deref for Ram {
	type Target = [u8];
	#[inline]
	fn deref(&self) -> &[u8] {
		match self {
			Ram::Owned(v) => v,
			#[cfg(not(target_arch = "wasm32"))]
			Ram::Mapped(m) => m,
		}
	}
}

impl DerefMut for Ram {
	#[inline]
	fn deref_mut(&mut self) -> &mut [u8] {
		match self {
			Ram::Owned(v) => v,
			#[cfg(not(target_arch = "wasm32"))]
			Ram::Mapped(m) => m,
		}
	}
}
