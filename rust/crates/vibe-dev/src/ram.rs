//! Guest RAM storage.
//!
//! Low RAM is stored as one contiguous slice (`Owned(Vec<u8>)`, Linux `memfd_create` +
//! `MAP_SHARED` `Memfd`, or copy-on-write `MAP_PRIVATE` `Mapped(MmapMut)`), exposed through
//! `Deref<Target = [u8]>` and `DerefMut` so the JIT fast path, VGA renderer, and VDS1 snapshot
//! restore operate directly on a flat slice.
//!
//! Guests configured with more than the flat cap (default 2 GiB on 64-bit native, 256 MiB on
//! wasm32) back the remaining physical memory with `ChunkedRam`: lazy 4 MiB chunks allocated
//! on first non-zero write. Physical memory follows the standard x86 PC layout:
//! - `[0 .. low_ram_end)` where `low_ram_end = min(total_bytes, PCI_HOLE_START)`
//! - `[PCI_HOLE_START .. HIGH_RAM_BASE)` (3.5 GiB .. 4 GiB) reserved for PCI MMIO / APIC / ROM
//! - `[HIGH_RAM_BASE .. high_ram_end)` for RAM above 4 GiB when `total_bytes > PCI_HOLE_START`

use std::ops::{Deref, DerefMut};

/// Start of the 32-bit PCI MMIO hole (3.5 GiB). SVGA LFB (0xE0000000), VMMDev, IOAPIC,
/// HPET, LAPIC, and the top-of-4G BIOS ROM alias live in `[PCI_HOLE_START .. HIGH_RAM_BASE)`.
pub const PCI_HOLE_START: u64 = 0xE000_0000;

/// Base physical address for guest RAM remapped above the 4 GiB boundary.
pub const HIGH_RAM_BASE: u64 = 0x1_0000_0000;

/// Granularity of lazily allocated chunks in `ChunkedRam` (4 MiB).
pub const RAM_CHUNK_SIZE: usize = 4 * 1024 * 1024;
const RAM_CHUNK_SHIFT: u32 = 22;
const RAM_CHUNK_MASK: u64 = (RAM_CHUNK_SIZE as u64) - 1;
/// Upper bound on chunk vector index (128 GiB physical address space ceiling) so bogus
/// physical addresses never trigger huge pointer-table allocations.
const MAX_CHUNK_INDEX: usize = 32_768;

/// Maximum contiguous flat RAM allocation on 64-bit native hosts (2 GiB).
pub const MAX_FLAT_RAM_NATIVE: usize = 0x8000_0000;

/// Maximum contiguous flat RAM allocation on wasm32 targets (128 MiB). Guests with >128 MiB
/// RAM (such as 1024 MiB Windows 2000/XP/7/10) back pages above 128 MiB lazily via 4 MiB
/// `ChunkedRam` blocks so 32-bit WebAssembly.Memory never OOMs on eager 1+ GiB allocations.
pub const MAX_FLAT_RAM_WASM: usize = 128 * 1024 * 1024;

/// Minimum guest RAM size (1 MiB + 64 KiB HMA).
pub const MIN_RAM_SIZE: u64 = 0x11_0000;

/// Soft ceiling exposed to UI/CLI presets (64 GiB = 65,536 MiB). `ChunkedRam` itself
/// imposes no artificial cap above this limit and allocates 4 MiB chunks strictly on demand.
pub const MAX_RAM_MIB: u64 = 65_536;
pub const MAX_RAM_SIZE: u64 = MAX_RAM_MIB << 20;

enum FlatRam {
	Owned(Vec<u8>),
	#[cfg(not(target_arch = "wasm32"))]
	Mapped(memmap2::MmapMut),
	#[cfg(target_os = "linux")]
	Memfd {
		// Declared before `file` so `munmap` runs before `close(fd)` on drop.
		mmap: memmap2::MmapMut,
		file: std::fs::File,
	},
}

impl FlatRam {
	fn zeroed(len: usize) -> FlatRam {
		#[cfg(target_os = "linux")]
		if let Some((mmap, file)) = alloc_memfd_shared(len) {
			return FlatRam::Memfd { mmap, file };
		}
		// vec![0; n] is calloc: untouched pages stay unmapped until written
		FlatRam::Owned(vec![0u8; len])
	}

	fn try_zeroed(len: usize) -> Result<FlatRam, String> {
		#[cfg(target_os = "linux")]
		if let Some((mmap, file)) = alloc_memfd_shared(len) {
			return Ok(FlatRam::Memfd { mmap, file });
		}
		alloc_zeroed_vec(len).map(FlatRam::Owned)
	}

	#[cfg(unix)]
	#[inline]
	pub fn backing_fd(&self) -> Option<std::os::unix::io::RawFd> {
		match self {
			#[cfg(target_os = "linux")]
			FlatRam::Memfd { file, .. } => Some(std::os::unix::io::AsRawFd::as_raw_fd(file)),
			_ => None,
		}
	}
}

/// Sparse, lazily allocated backing store for guest physical RAM above the flat slice.
/// Direct-indexed by `pa >> 22` (4 MiB chunks); unallocated slots read as zero without
/// consuming host memory.
#[derive(Default)]
struct ChunkedRam {
	chunks: Vec<Option<Box<[u8]>>>,
	allocated: usize,
}

impl ChunkedRam {
	fn read(&self, pa: u64, out: &mut [u8]) {
		let mut pos = 0usize;
		let mut addr = pa;
		while pos < out.len() {
			let raw_idx = addr >> RAM_CHUNK_SHIFT;
			let chunk_off = (addr & RAM_CHUNK_MASK) as usize;
			let take = (RAM_CHUNK_SIZE - chunk_off).min(out.len() - pos);
			if raw_idx < MAX_CHUNK_INDEX as u64 {
				if let Some(Some(chunk)) = self.chunks.get(raw_idx as usize) {
					out[pos..pos + take].copy_from_slice(&chunk[chunk_off..chunk_off + take]);
				} else {
					out[pos..pos + take].fill(0);
				}
			} else {
				out[pos..pos + take].fill(0);
			}
			pos += take;
			addr = addr.saturating_add(take as u64);
		}
	}

	fn write(&mut self, pa: u64, data: &[u8]) -> bool {
		let mut pos = 0usize;
		let mut addr = pa;
		while pos < data.len() {
			let raw_idx = addr >> RAM_CHUNK_SHIFT;
			if raw_idx >= MAX_CHUNK_INDEX as u64 {
				return false;
			}
			let chunk_idx = raw_idx as usize;
			let chunk_off = (addr & RAM_CHUNK_MASK) as usize;
			let take = (RAM_CHUNK_SIZE - chunk_off).min(data.len() - pos);
			let slice = &data[pos..pos + take];
			if let Some(Some(chunk)) = self.chunks.get_mut(chunk_idx) {
				chunk[chunk_off..chunk_off + take].copy_from_slice(slice);
			} else if slice.iter().any(|&b| b != 0) {
				let mut buf = Vec::new();
				if buf.try_reserve_exact(RAM_CHUNK_SIZE).is_err() {
					return false;
				}
				buf.resize(RAM_CHUNK_SIZE, 0);
				buf[chunk_off..chunk_off + take].copy_from_slice(slice);
				if chunk_idx >= self.chunks.len() {
					let grow = (chunk_idx + 1) - self.chunks.len();
					if self.chunks.try_reserve(grow).is_err() {
						return false;
					}
					self.chunks.resize_with(chunk_idx + 1, || None);
				}
				self.chunks[chunk_idx] = Some(buf.into_boxed_slice());
				self.allocated += 1;
			}
			pos += take;
			addr = addr.saturating_add(take as u64);
		}
		true
	}

	#[inline]
	fn allocated_chunks(&self) -> usize {
		self.allocated
	}

	fn for_each_nonzero_page<'a, F: FnMut(u32, &'a [u8])>(&'a self, page_size: usize, mut f: F) {
		if self.allocated == 0 {
			return;
		}
		let pages_per_chunk = RAM_CHUNK_SIZE / page_size;
		for (chunk_idx, slot) in self.chunks.iter().enumerate() {
			let Some(chunk) = slot.as_deref() else {
				continue;
			};
			let base_page = (chunk_idx as u64) * (pages_per_chunk as u64);
			for p in 0..pages_per_chunk {
				let off = p * page_size;
				let page = &chunk[off..off + page_size];
				if !is_zero_slice(page) {
					if let Ok(idx) = u32::try_from(base_page + p as u64) {
						f(idx, page);
					}
				}
			}
		}
	}
}

#[inline]
fn is_zero_slice(slice: &[u8]) -> bool {
	let chunks = slice.chunks_exact(8);
	let rem = chunks.remainder();
	for c in chunks {
		if u64::from_ne_bytes(c.try_into().unwrap()) != 0 {
			return false;
		}
	}
	rem.iter().all(|&b| b == 0)
}

/// Borrow-split handle to `Ram::high` (`ChunkedRam`) used by `device::PhysMem` during DMA
/// accesses above the flat RAM slice without aliasing `Ram::flat`.
#[derive(Clone, Copy)]
pub(crate) struct HighRamView {
	high: *mut ChunkedRam,
	flat_end: u64,
	low_ram_end: u64,
	high_ram_end: u64,
}

impl HighRamView {
	#[inline]
	pub(crate) fn low_ram_end(&self) -> u64 {
		self.low_ram_end
	}

	#[inline]
	fn contains(&self, pa: u64, len: usize) -> bool {
		let Some(end) = pa.checked_add(len as u64) else {
			return false;
		};
		(pa >= self.flat_end && end <= self.low_ram_end) || (pa >= HIGH_RAM_BASE && end <= self.high_ram_end)
	}

	#[inline]
	pub(crate) unsafe fn read(&self, pa: u64, out: &mut [u8]) -> bool {
		if !self.contains(pa, out.len()) {
			return false;
		}
		// SAFETY: caller holds an active scoped guard created from `&mut Ram` while `flat`
		// and `high` are disjoint fields.
		unsafe { (*self.high).read(pa, out) };
		true
	}

	#[inline]
	pub(crate) unsafe fn write(&self, pa: u64, data: &[u8]) -> bool {
		if !self.contains(pa, data.len()) {
			return false;
		}
		// SAFETY: caller holds an active scoped guard created from `&mut Ram` while `flat`
		// and `high` are disjoint fields.
		unsafe { (*self.high).write(pa, data) }
	}
}

pub struct Ram {
	// Keeps the backing Vec or MmapMut alive until Ram is dropped.
	#[allow(dead_code)]
	flat: FlatRam,
	flat_ptr: *mut u8,
	flat_len: usize,
	total_bytes: u64,
	high: ChunkedRam,
}

// SAFETY: `flat_ptr` points solely to the heap/mmap backing owned by `self.flat`,
// which is never reallocated, resized, or aliased after `Ram` construction.
unsafe impl Send for Ram {}
unsafe impl Sync for Ram {}

/// Where restore_with_ram gets guest memory from.
pub enum RamBacking {
	/// A flat image of exactly ramSize bytes (holes read as zero), mapped privately.
	#[cfg(not(target_arch = "wasm32"))]
	MapPrivate(std::path::PathBuf),
	/// Memory the caller already filled.
	Owned(Vec<u8>),
}

#[cfg(target_os = "linux")]
const MFD_CLOEXEC: std::ffi::c_uint = 0x0001;

#[cfg(target_os = "linux")]
unsafe extern "C" {
	fn memfd_create(name: *const std::ffi::c_char, flags: std::ffi::c_uint) -> std::ffi::c_int;
}

/// Allocates a zero-initialized anonymous shared mapping backed by a Linux `memfd`
/// (`memfd_create` + `ftruncate` + `mmap(PROT_READ | PROT_WRITE, MAP_SHARED)`).
/// Returns `None` if `len == 0` or if any step fails so callers fall back to `alloc_zeroed`.
#[cfg(target_os = "linux")]
fn alloc_memfd_shared(len: usize) -> Option<(memmap2::MmapMut, std::fs::File)> {
	use std::os::unix::io::FromRawFd;

	if len == 0 || len > isize::MAX as usize {
		return None;
	}
	let name = c"vibeos-guest-ram";
	// SAFETY: `name` is a valid NUL-terminated static C string and `MFD_CLOEXEC` is a valid flag.
	let fd = unsafe { memfd_create(name.as_ptr(), MFD_CLOEXEC) };
	if fd < 0 {
		return None;
	}
	// SAFETY: `memfd_create` returned a freshly owned, open file descriptor.
	let file = unsafe { std::fs::File::from_raw_fd(fd) };
	if file.set_len(len as u64).is_err() {
		return None;
	}
	// SAFETY: `file` is an anonymous memfd owned exclusively by this `Ram` instance and sized to
	// `len` bytes. `MmapOptions::map_mut` maps it with `PROT_READ | PROT_WRITE` and `MAP_SHARED`.
	let mmap = unsafe { memmap2::MmapOptions::new().len(len).map_mut(&file) }.ok()?;
	Some((mmap, file))
}

/// Allocates a zeroed `Vec<u8>` via `alloc_zeroed` (`calloc`) so untouched pages stay
/// demand-paged by the host OS instead of faulting physical RSS upfront.
fn alloc_zeroed_vec(len: usize) -> Result<Vec<u8>, String> {
	if len == 0 {
		return Ok(Vec::new());
	}
	if len > isize::MAX as usize {
		return Err(format!("guest RAM flat allocation {} bytes exceeds address space", len));
	}
	let layout = std::alloc::Layout::from_size_align(len, 1)
		.map_err(|_| format!("invalid guest RAM layout for {} bytes", len))?;
	// SAFETY: `len > 0` and `layout` is valid with alignment 1, matching `Vec<u8>`.
	let ptr = unsafe { std::alloc::alloc_zeroed(layout) };
	if ptr.is_null() {
		return Err(format!("failed to allocate {} bytes of guest RAM", len));
	}
	// SAFETY: `ptr` was allocated with the global allocator using `Layout::array::<u8>(len)`.
	Ok(unsafe { Vec::from_raw_parts(ptr, len, len) })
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
	#[inline]
	fn from_flat(mut flat: FlatRam, total_bytes: u64) -> Ram {
		let (flat_ptr, flat_len) = match &mut flat {
			FlatRam::Owned(v) => (v.as_mut_ptr(), v.len()),
			#[cfg(not(target_arch = "wasm32"))]
			FlatRam::Mapped(m) => (m.as_mut_ptr(), m.len()),
			#[cfg(target_os = "linux")]
			FlatRam::Memfd { mmap, .. } => (mmap.as_mut_ptr(), mmap.len()),
		};
		Ram { flat, flat_ptr, flat_len, total_bytes, high: ChunkedRam::default() }
	}

	/// Returns the Linux `memfd` file descriptor backing contiguous flat RAM when mapped
	/// `MAP_SHARED`, allowing callers such as `FastmemArena` to alias guest RAM zero-copy.
	/// Returns `None` on non-Linux targets or when flat RAM uses a `Vec<u8>` or `MAP_PRIVATE`.
	#[cfg(unix)]
	#[inline]
	pub fn backing_fd(&self) -> Option<std::os::unix::io::RawFd> {
		self.flat.backing_fd()
	}

	/// Raw read pointer to the contiguous flat RAM buffer (branchless).
	#[inline]
	pub fn flat_ptr(&self) -> *const u8 {
		self.flat_ptr
	}

	/// Raw write pointer to the contiguous flat RAM buffer (branchless).
	#[inline]
	pub fn flat_mut_ptr(&mut self) -> *mut u8 {
		self.flat_ptr
	}

	/// Byte length of the contiguous flat RAM buffer (branchless).
	#[inline]
	pub fn flat_len(&self) -> usize {
		self.flat_len
	}

	/// Allocates zeroed guest RAM of `size` bytes. On wasm32 (or when `size` exceeds the
	/// platform flat cap), bytes above the flat cap are backed lazily by `ChunkedRam`.
	pub fn zeroed(size: usize) -> Ram {
		let total = size as u64;
		let flat_len = (total.min(PCI_HOLE_START) as usize).min(default_flat_ram_cap());
		Self::from_flat(FlatRam::zeroed(flat_len), total)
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
		let flat = FlatRam::try_zeroed(flat_len)?;
		Ok(Self::from_flat(flat, total))
	}

	pub fn open(b: RamBacking, size: usize) -> Result<Ram, String> {
		match b {
			RamBacking::Owned(v) => {
				if v.len() != size {
					return Err(format!("RAM image is {} bytes, snapshot wants {}", v.len(), size));
				}
				Ok(Self::from_flat(FlatRam::Owned(v), size as u64))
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
				Ok(Self::from_flat(FlatRam::Mapped(m), size as u64))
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

	/// Returns the first 4 KiB page index `>= start_page` inside low RAM that lies either
	/// in the flat slice or in an already-allocated 4 MiB `ChunkedRam` block, skipping
	/// unallocated sparse chunks in O(1) per chunk.
	pub fn next_nonzero_page(&self, start_page: usize) -> usize {
		let max_page = (self.low_ram_end() >> 12) as usize;
		if start_page >= max_page {
			return max_page;
		}
		let flat_pages = self.flat_len >> 12;
		if start_page < flat_pages {
			return start_page;
		}
		let pages_per_chunk = RAM_CHUNK_SIZE >> 12;
		let mut p = start_page;
		while p < max_page {
			let chunk_idx = (p as u64) >> (RAM_CHUNK_SHIFT - 12);
			if chunk_idx >= MAX_CHUNK_INDEX as u64 || (chunk_idx as usize) >= self.high.chunks.len() {
				return max_page;
			}
			if self.high.chunks[chunk_idx as usize].is_some() {
				return p;
			}
			let next = ((chunk_idx as usize) + 1) * pages_per_chunk;
			p = next.min(max_page);
		}
		max_page
	}

	/// Reclaims all-zero or fully balloon-inflated 4 MiB sparse chunks from `ChunkedRam`.
	pub fn reclaim_sparse_chunks(
		&mut self,
		balloon: &mut crate::virtio_balloon::BalloonController,
	) -> crate::virtio_balloon::ReclaimStats {
		if self.high.allocated == 0 {
			return crate::virtio_balloon::ReclaimStats::default();
		}
		let stats = balloon.reclaim_boxed_chunks(&mut self.high.chunks, 0, RAM_CHUNK_SIZE);
		self.high.allocated = stats.active_chunks;
		stats
	}

	/// True when guest RAM extends beyond the contiguous flat slice into `ChunkedRam`.
	#[inline]
	pub fn has_chunked(&self) -> bool {
		self.total_bytes > self.flat_len as u64
	}

	/// Returns a direct host pointer to the 4 KiB page containing physical address `pa` inside
	/// flat or already-allocated chunked RAM. Returns `None` if `pa` is outside RAM or inside an
	/// unallocated (all-zero) sparse chunk.
	pub fn page_ptr_ro(&self, pa: u64) -> Option<*const u8> {
		let page_pa = pa & !0xFFF;
		if !self.contains_range(page_pa, 4096) {
			return None;
		}
		let flat_end = self.len() as u64;
		if page_pa + 4096 <= flat_end {
			return Some(unsafe { self.as_ptr().add(page_pa as usize) });
		}
		let raw_idx = page_pa >> RAM_CHUNK_SHIFT;
		let chunk_off = (page_pa & RAM_CHUNK_MASK) as usize;
		if raw_idx >= MAX_CHUNK_INDEX as u64 {
			return None;
		}
		let chunk = self.high.chunks.get(raw_idx as usize)?.as_deref()?;
		if chunk_off + 4096 > chunk.len() {
			return None;
		}
		Some(unsafe { chunk.as_ptr().add(chunk_off) })
	}

	/// Returns a writable host pointer to the 4 KiB page containing physical address `pa` inside
	/// flat or chunked RAM, lazily allocating the backing 4 MiB chunk if `alloc_if_missing` is true.
	pub fn page_ptr_mut(&mut self, pa: u64, alloc_if_missing: bool) -> Option<*mut u8> {
		let page_pa = pa & !0xFFF;
		if !self.contains_range(page_pa, 4096) {
			return None;
		}
		let flat_end = self.len() as u64;
		if page_pa + 4096 <= flat_end {
			return Some(unsafe { self.as_mut_ptr().add(page_pa as usize) });
		}
		let raw_idx = page_pa >> RAM_CHUNK_SHIFT;
		let chunk_off = (page_pa & RAM_CHUNK_MASK) as usize;
		if raw_idx >= MAX_CHUNK_INDEX as u64 {
			return None;
		}
		let chunk_idx = raw_idx as usize;
		if self.high.chunks.get(chunk_idx).and_then(|c| c.as_ref()).is_none() {
			if !alloc_if_missing {
				return None;
			}
			let mut buf = Vec::new();
			if buf.try_reserve_exact(RAM_CHUNK_SIZE).is_err() {
				return None;
			}
			buf.resize(RAM_CHUNK_SIZE, 0);
			if chunk_idx >= self.high.chunks.len() {
				let grow = (chunk_idx + 1) - self.high.chunks.len();
				if self.high.chunks.try_reserve(grow).is_err() {
					return None;
				}
				self.high.chunks.resize_with(chunk_idx + 1, || None);
			}
			self.high.chunks[chunk_idx] = Some(buf.into_boxed_slice());
			self.high.allocated += 1;
		}
		let chunk = self.high.chunks.get_mut(chunk_idx)?.as_deref_mut()?;
		if chunk_off + 4096 > chunk.len() {
			return None;
		}
		Some(unsafe { chunk.as_mut_ptr().add(chunk_off) })
	}

	/// Visits every non-zero `page_size`-byte page stored in `ChunkedRam` in ascending page order.
	pub fn for_each_nonzero_chunk_page<'a, F: FnMut(u32, &'a [u8])>(&'a self, page_size: usize, f: F) {
		self.high.for_each_nonzero_page(page_size, f);
	}

	/// Splits `&mut Ram` into its disjoint flat slice and optional `HighRamView` for `ChunkedRam`.
	#[inline]
	pub(crate) fn split_flat_and_high_mut(&mut self) -> (&mut [u8], Option<HighRamView>) {
		let total_bytes = self.total_bytes;
		let flat_end = self.flat_len as u64;
		// SAFETY: `self.flat_ptr` and `self.flat_len` describe the exclusive owned flat buffer,
		// which is disjoint from `self.high`.
		let flat = unsafe { std::slice::from_raw_parts_mut(self.flat_ptr, self.flat_len) };
		if total_bytes <= flat_end {
			return (flat, None);
		}
		let view = HighRamView {
			high: &mut self.high as *mut ChunkedRam,
			flat_end,
			low_ram_end: total_bytes.min(PCI_HOLE_START),
			high_ram_end: HIGH_RAM_BASE + total_bytes.saturating_sub(PCI_HOLE_START),
		};
		(flat, Some(view))
	}
}

impl Deref for Ram {
	type Target = [u8];
	#[inline]
	fn deref(&self) -> &[u8] {
		// SAFETY: `self.flat_ptr` and `self.flat_len` describe the valid owned flat buffer.
		unsafe { std::slice::from_raw_parts(self.flat_ptr, self.flat_len) }
	}
}

impl DerefMut for Ram {
	#[inline]
	fn deref_mut(&mut self) -> &mut [u8] {
		// SAFETY: `self.flat_ptr` and `self.flat_len` describe the exclusive owned flat buffer.
		unsafe { std::slice::from_raw_parts_mut(self.flat_ptr, self.flat_len) }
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

	#[test]
	fn wasm_flat_cap_keeps_large_guests_sparse_and_roundtrips_1024m_and_2048m() {
		assert_eq!(MAX_FLAT_RAM_WASM, 128 * 1024 * 1024);

		for &ram_mib in &[1024u64, 2048u64] {
			let total = ram_mib << 20;
			// Simulate wasm32 flat cap (128 MiB) or smaller (4 MiB) for fast sparse testing
			let flat_cap = 4 << 20;
			let mut ram = Ram::try_zeroed_with_flat_cap(total, flat_cap).expect("alloc sparse RAM");
			assert_eq!(ram.total_size(), total);
			assert_eq!(ram.len(), flat_cap);
			assert!(ram.has_chunked());
			assert_eq!(ram.allocated_chunk_count(), 0);

			// Write a pattern in flat RAM and another near the top of 1024M / 2048M chunked RAM
			let low_pa = 0x20_0000u64;
			let high_pa = total - 0x2000;
			assert!(ram.write_phys(low_pa, b"LOW_FLAT"));
			assert!(ram.write_phys(high_pa, b"HIGH_SPARSE"));
			assert_eq!(ram.allocated_chunk_count(), 1, "only the single touched 4 MiB chunk should allocate");

			// Verify PhysMem DMA access above the flat cap works transparently via HighRamGuard
			{
				let (flat, high) = ram.split_flat_and_high_mut();
				let _guard = crate::device::HighRamGuard::enter(high);
				let mut mem = crate::device::PhysMem { ram: flat };
				let mut dma_buf = [0u8; 11];
				mem.read(high_pa as u32, &mut dma_buf);
				assert_eq!(&dma_buf, b"HIGH_SPARSE");
				mem.write((high_pa + 16) as u32, b"DMA_OK");
				let mut check = [0u8; 6];
				mem.read((high_pa + 16) as u32, &mut check);
				assert_eq!(&check, b"DMA_OK");
			}

			// Verify snapshot::serialize_ram preserves BOTH flat and chunked pages
			let meta = serde_json::json!({ "version": 1, "memory": { "ramSize": total } });
			let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
			let vds = crate::snapshot::serialize_ram(&meta, &ram, &[], &planes).expect("serialize_ram");
			let snap = crate::snapshot::parse(&vds).expect("parse");
			assert_eq!(snap.ram.len(), 2, "expected 1 flat page + 1 chunked page");

			// Restore into a fresh sparse Ram and verify bytes match with zero OOM/OOB
			let mut restored = Ram::try_zeroed_with_flat_cap(total, flat_cap).expect("alloc restored");
			for (idx, data) in &snap.ram {
				let pa = (*idx as u64) * (crate::snapshot::PAGE as u64);
				assert!(restored.contains_range(pa, data.len()), "page {} must be in range", idx);
				assert!(restored.write_phys(pa, data));
			}
			let mut r_low = [0u8; 8];
			let mut r_high = [0u8; 11];
			let mut r_dma = [0u8; 6];
			assert!(restored.read_phys(low_pa, &mut r_low));
			assert!(restored.read_phys(high_pa, &mut r_high));
			assert!(restored.read_phys(high_pa + 16, &mut r_dma));
			assert_eq!(&r_low, b"LOW_FLAT");
			assert_eq!(&r_high, b"HIGH_SPARSE");
			assert_eq!(&r_dma, b"DMA_OK");
			assert_eq!(restored.allocated_chunk_count(), 1);
		}
	}

	#[cfg(target_os = "linux")]
	#[test]
	fn memfd_shared_backing_aliases_zero_copy() {
		use std::os::unix::io::BorrowedFd;

		let size = 4 * 1024 * 1024usize;
		let mut ram = Ram::try_zeroed_with_flat_cap(size as u64, size).expect("alloc memfd RAM");
		let fd = ram.backing_fd().expect("Linux flat RAM should be backed by memfd");
		assert!(fd >= 0);

		// Verify a second MAP_SHARED mapping of the same memfd aliases guest RAM zero-copy.
		let cloned_fd = unsafe { BorrowedFd::borrow_raw(fd) }
			.try_clone_to_owned()
			.expect("dup memfd");
		let alias_file = std::fs::File::from(cloned_fd);
		let mut alias = unsafe { memmap2::MmapOptions::new().len(size).map_mut(&alias_file) }
			.expect("map shared alias");

		ram.write_phys(0x1000, b"HOST_TO_ALIAS");
		assert_eq!(&alias[0x1000..0x100D], b"HOST_TO_ALIAS");

		alias[0x2000..0x200D].copy_from_slice(b"ALIAS_TO_HOST");
		let mut out = [0u8; 13];
		assert!(ram.read_phys(0x2000, &mut out));
		assert_eq!(&out, b"ALIAS_TO_HOST");

		// Ram::zeroed also uses memfd on Linux.
		let zram = Ram::zeroed(MIN_RAM_SIZE as usize);
		assert!(zram.backing_fd().is_some());

		// Caller-owned Vec backing reports no memfd.
		let owned = Ram::open(RamBacking::Owned(vec![0u8; 4096]), 4096).expect("open owned");
		assert_eq!(owned.backing_fd(), None);
	}
}
