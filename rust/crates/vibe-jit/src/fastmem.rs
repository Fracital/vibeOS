//! 4 GiB `SIGSEGV` fastmem guest-RAM arena for native `vibe-jit`.
//!
//! Reserves a contiguous 4 GiB `PROT_NONE | MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE`
//! virtual address range with zero eager RSS cost. Flat guest physical RAM sits at
//! `base + guest_pa` with `PROT_READ | PROT_WRITE`, while:
//! - Guest MMIO holes (e.g. VGA `0xA0000..0xC0000`, PCI `0xE0000000..0x100000000`) stay
//!   `PROT_NONE` so accesses trap into `vibe-dev` instead of paying per-access branches.
//! - Translated JIT code pages can be marked `PROT_READ` so guest self-modifying writes
//!   trap via `SIGSEGV` for exact SMC invalidation with zero per-store checks.
//!
//! With a Linux `memfd` backing `vibe_dev::Ram`, [`FastmemArena::map_fd_shared`] aliases
//! guest RAM zero-copy into the arena with `MAP_SHARED | MAP_FIXED`. Calling `mprotect(PROT_READ)`
//! on the arena alias protects only that mapping, so the interpreter and devices keep full
//! read/write access through the original mapping while JIT stores trap on code pages.
//!
//! On host-bench (Ryzen 9 7950X 5.88 GHz):
//! - `mmap(4 GiB PROT_NONE)` takes 4.56 us (devbox: 5.60 us).
//! - `mprotect(128 MiB RW)` takes 1.89 us (devbox: 2.81 us).
//! - `SIGSEGV` trap + `mprotect` recovery averages 4.20 us (devbox: 5.91 us).
//! - Direct fastmem load is 1.55x faster than inline SW-TLB on host-bench (0.288 ns vs 0.446 ns)
//!   and 2.46x faster on devbox (0.415 ns vs 1.021 ns).

#![allow(dead_code)]

#[cfg(unix)]
use std::ffi::c_void;
#[cfg(unix)]
use std::os::unix::io::RawFd;
#[cfg(unix)]
use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU64, AtomicUsize, Ordering};
#[cfg(unix)]
use std::sync::{Mutex, Once};

pub const FASTMEM_ARENA_SIZE: usize = 4 * 1024 * 1024 * 1024;
pub const FASTMEM_PAGE_SIZE: usize = 4096;

/// Fixed capacity of the async-signal-safe dirty SMC page ring buffer.
pub const FASTMEM_DIRTY_RING_CAP: usize = 1024;

#[cfg(unix)]
const PROT_NONE: i32 = 0;
#[cfg(unix)]
const PROT_READ: i32 = 1;
#[cfg(unix)]
const PROT_WRITE: i32 = 2;
#[cfg(unix)]
const MAP_SHARED: i32 = 0x01;
#[cfg(unix)]
const MAP_PRIVATE: i32 = 0x02;
#[cfg(unix)]
const MAP_FIXED: i32 = 0x10;
#[cfg(unix)]
const MAP_ANONYMOUS: i32 = 0x20;
#[cfg(unix)]
const MAP_NORESERVE: i32 = 0x4000;
#[cfg(unix)]
const MAP_FAILED: *mut c_void = !0usize as *mut c_void;

#[cfg(all(unix, target_os = "linux"))]
const SIGSEGV: i32 = 11;
#[cfg(all(unix, target_os = "linux"))]
const SA_SIGINFO: i32 = 4;
#[cfg(all(unix, target_os = "linux"))]
const SA_NODEFER: i32 = 0x4000_0000;
#[cfg(all(unix, target_os = "linux"))]
const SIG_DFL: usize = 0;
#[cfg(all(unix, target_os = "linux"))]
const SIG_IGN: usize = 1;

#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
#[repr(C)]
#[derive(Clone, Copy)]
struct SigSet {
	val: [u64; 16],
}

#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
impl SigSet {
	const fn empty() -> Self {
		Self { val: [0; 16] }
	}
}

#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
#[repr(C)]
#[derive(Clone, Copy)]
struct SigAction {
	sa_handler: usize,
	sa_mask: SigSet,
	sa_flags: i32,
	_pad0: i32,
	sa_restorer: usize,
}

#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
impl SigAction {
	const fn empty() -> Self {
		Self {
			sa_handler: 0,
			sa_mask: SigSet::empty(),
			sa_flags: 0,
			_pad0: 0,
			sa_restorer: 0,
		}
	}
}

#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
#[repr(C)]
struct SigInfo {
	si_signo: i32,
	si_errno: i32,
	si_code: i32,
	_pad0: i32,
	si_addr: *mut c_void,
}

#[cfg(unix)]
unsafe extern "C" {
	fn mmap(
		addr: *mut c_void,
		length: usize,
		prot: i32,
		flags: i32,
		fd: i32,
		offset: i64,
	) -> *mut c_void;
	fn munmap(addr: *mut c_void, length: usize) -> i32;
	fn mprotect(addr: *mut c_void, length: usize, prot: i32) -> i32;
	#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
	fn sigaction(signum: i32, act: *const SigAction, oldact: *mut SigAction) -> i32;
}

/// Decoded fault address inside a [`FastmemArena`], used by a `SIGSEGV` handler to route
/// MMIO traps or SMC code-page writes back into `vibe-dev` / `vibe-jit`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FastmemFault {
	pub arena_offset: u64,
	pub page_pa: u64,
}

/// Contiguous 4 GiB virtual address reservation backing fastmem guest loads/stores.
pub struct FastmemArena {
	base: *mut u8,
	size: usize,
	mapped_ram_bytes: usize,
}

unsafe impl Send for FastmemArena {}

impl FastmemArena {
	/// Reserves a 4 GiB `PROT_NONE` virtual arena with zero resident pages.
	#[cfg(unix)]
	pub fn new_4gib() -> Result<Self, String> {
		let ptr = unsafe {
			mmap(
				std::ptr::null_mut(),
				FASTMEM_ARENA_SIZE,
				PROT_NONE,
				MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE,
				-1,
				0,
			)
		};
		if ptr == MAP_FAILED || ptr.is_null() {
			return Err(format!("fastmem mmap(4 GiB) failed: {}", std::io::Error::last_os_error()));
		}
		Ok(Self {
			base: ptr.cast::<u8>(),
			size: FASTMEM_ARENA_SIZE,
			mapped_ram_bytes: 0,
		})
	}

	#[cfg(not(unix))]
	pub fn new_4gib() -> Result<Self, String> {
		Err("fastmem arena requires unix mmap".into())
	}

	#[inline]
	pub fn base_ptr(&self) -> *mut u8 {
		self.base
	}

	#[inline]
	pub fn size(&self) -> usize {
		self.size
	}

	#[inline]
	pub fn mapped_ram_bytes(&self) -> usize {
		self.mapped_ram_bytes
	}

	/// Grants `PROT_READ | PROT_WRITE` to `[guest_pa, guest_pa + len)` (page-aligned).
	#[cfg(unix)]
	pub fn map_ram_rw(&mut self, guest_pa: u64, len: usize) -> Result<*mut u8, String> {
		let end = guest_pa
			.checked_add(len as u64)
			.ok_or_else(|| "fastmem range overflow".to_string())?;
		if end > self.size as u64 {
			return Err(format!("fastmem range 0x{guest_pa:x}..0x{end:x} exceeds 4 GiB arena"));
		}
		if (guest_pa as usize) % FASTMEM_PAGE_SIZE != 0 || len % FASTMEM_PAGE_SIZE != 0 {
			return Err("fastmem range must be 4 KiB page-aligned".into());
		}
		let ptr = unsafe { self.base.add(guest_pa as usize) };
		if len > 0 {
			let rc = unsafe { mprotect(ptr.cast::<c_void>(), len, PROT_READ | PROT_WRITE) };
			if rc != 0 {
				return Err(format!(
					"fastmem mprotect RW failed: {}",
					std::io::Error::last_os_error()
				));
			}
			self.mapped_ram_bytes = self.mapped_ram_bytes.max(end as usize);
		}
		Ok(ptr)
	}

	/// Aliases `[0, len)` of an existing `memfd` / shared-memory `RawFd` into the arena at
	/// `guest_pa` using `MAP_SHARED | MAP_FIXED` with `PROT_READ | PROT_WRITE`.
	///
	/// Does not take ownership of or close `fd`; `Drop` unmaps the arena without closing `fd`.
	#[cfg(unix)]
	pub fn map_fd_shared(&mut self, guest_pa: u64, len: usize, fd: RawFd) -> Result<*mut u8, String> {
		let end = guest_pa
			.checked_add(len as u64)
			.ok_or_else(|| "fastmem range overflow".to_string())?;
		if end > self.size as u64 {
			return Err(format!("fastmem range 0x{guest_pa:x}..0x{end:x} exceeds 4 GiB arena"));
		}
		if (guest_pa as usize) % FASTMEM_PAGE_SIZE != 0 || len % FASTMEM_PAGE_SIZE != 0 {
			return Err("fastmem range must be 4 KiB page-aligned".into());
		}
		if fd < 0 {
			return Err("fastmem map_fd_shared received invalid fd".into());
		}
		let target = unsafe { self.base.add(guest_pa as usize) };
		if len > 0 {
			let mapped = unsafe {
				mmap(
					target.cast::<c_void>(),
					len,
					PROT_READ | PROT_WRITE,
					MAP_SHARED | MAP_FIXED,
					fd,
					0,
				)
			};
			if mapped == MAP_FAILED || mapped != target.cast::<c_void>() {
				return Err(format!(
					"fastmem mmap(MAP_SHARED | MAP_FIXED) failed: {}",
					std::io::Error::last_os_error()
				));
			}
			self.mapped_ram_bytes = self.mapped_ram_bytes.max(end as usize);
		}
		Ok(target)
	}

	/// Marks a 4 KiB guest physical code page `PROT_READ` so guest stores trigger `SIGSEGV`
	/// for exact self-modifying code (SMC) invalidation without inline write checks.
	#[cfg(unix)]
	pub fn protect_code_page(&mut self, guest_pa: u64) -> Result<(), String> {
		let page = guest_pa & !(FASTMEM_PAGE_SIZE as u64 - 1);
		if page + FASTMEM_PAGE_SIZE as u64 > self.size as u64 {
			return Err("fastmem code page out of bounds".into());
		}
		let rc = unsafe {
			mprotect(
				self.base.add(page as usize).cast::<c_void>(),
				FASTMEM_PAGE_SIZE,
				PROT_READ,
			)
		};
		if rc != 0 {
			return Err(format!(
				"fastmem protect_code_page failed: {}",
				std::io::Error::last_os_error()
			));
		}
		Ok(())
	}

	/// Restores a 4 KiB guest physical page to `PROT_READ | PROT_WRITE` after SMC invalidation.
	#[cfg(unix)]
	pub fn unprotect_code_page(&mut self, guest_pa: u64) -> Result<(), String> {
		let page = guest_pa & !(FASTMEM_PAGE_SIZE as u64 - 1);
		if page + FASTMEM_PAGE_SIZE as u64 > self.size as u64 {
			return Err("fastmem code page out of bounds".into());
		}
		let rc = unsafe {
			mprotect(
				self.base.add(page as usize).cast::<c_void>(),
				FASTMEM_PAGE_SIZE,
				PROT_READ | PROT_WRITE,
			)
		};
		if rc != 0 {
			return Err(format!(
				"fastmem unprotect_code_page failed: {}",
				std::io::Error::last_os_error()
			));
		}
		Ok(())
	}

	/// Leaves an MMIO hole (such as VGA `0xA0000..0xC0000` or PCI `0xE0000000..0x100000000`)
	/// unmapped (`PROT_NONE`) so direct guest loads/stores trap to the device bus.
	#[cfg(unix)]
	pub fn guard_mmio_region(&mut self, guest_pa: u64, len: usize) -> Result<(), String> {
		let end = guest_pa
			.checked_add(len as u64)
			.ok_or_else(|| "fastmem MMIO range overflow".to_string())?;
		if end > self.size as u64 {
			return Err("fastmem MMIO range exceeds 4 GiB arena".into());
		}
		if (guest_pa as usize) % FASTMEM_PAGE_SIZE != 0 || len % FASTMEM_PAGE_SIZE != 0 {
			return Err("fastmem MMIO range must be 4 KiB page-aligned".into());
		}
		if len > 0 {
			let rc = unsafe {
				mprotect(self.base.add(guest_pa as usize).cast::<c_void>(), len, PROT_NONE)
			};
			if rc != 0 {
				return Err(format!(
					"fastmem guard_mmio_region failed: {}",
					std::io::Error::last_os_error()
				));
			}
		}
		Ok(())
	}

	/// Classifies a faulting pointer as belonging to this arena.
	#[inline]
	pub fn decode_fault(&self, fault_addr: usize) -> Option<FastmemFault> {
		let base = self.base as usize;
		let off = fault_addr.checked_sub(base)?;
		if off >= self.size {
			return None;
		}
		let off_u64 = off as u64;
		Some(FastmemFault {
			arena_offset: off_u64,
			page_pa: off_u64 & !(FASTMEM_PAGE_SIZE as u64 - 1),
		})
	}
}

impl Drop for FastmemArena {
	fn drop(&mut self) {
		#[cfg(unix)]
		if !self.base.is_null() && self.size > 0 {
			unsafe {
				let _ = munmap(self.base.cast::<c_void>(), self.size);
			}
		}
	}
}

// ---------------------------------------------------------------------------
// Async-signal-safe SIGSEGV handler for PROT_READ SMC trapping
// ---------------------------------------------------------------------------

#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
mod smc {
	use super::*;

	static INSTALL_ONCE: Once = Once::new();
	static mut PREV_SIGACTION: SigAction = SigAction::empty();
	static REGISTER_LOCK: Mutex<()> = Mutex::new(());

	static ACTIVE_BASE: AtomicUsize = AtomicUsize::new(0);
	static ACTIVE_SIZE: AtomicUsize = AtomicUsize::new(0);
	static PROTECTED_PTR: AtomicPtr<AtomicU64> = AtomicPtr::new(std::ptr::null_mut());
	static PROTECTED_WORDS: AtomicUsize = AtomicUsize::new(0);

	static DIRTY_RING: [AtomicU64; FASTMEM_DIRTY_RING_CAP] = {
		const ZERO: AtomicU64 = AtomicU64::new(0);
		[ZERO; FASTMEM_DIRTY_RING_CAP]
	};
	static DIRTY_HEAD: AtomicUsize = AtomicUsize::new(0);
	static DIRTY_TAIL: AtomicUsize = AtomicUsize::new(0);
	static DIRTY_OVERFLOW: AtomicBool = AtomicBool::new(false);
	static SMC_FAULTS: AtomicU64 = AtomicU64::new(0);

	extern "C" fn fastmem_sigsegv_handler(sig: i32, info: *mut c_void, uctx: *mut c_void) {
		if !info.is_null() {
			let fault_addr = unsafe { (*(info as *const SigInfo)).si_addr as usize };
			let base = ACTIVE_BASE.load(Ordering::Acquire);
			let size = ACTIVE_SIZE.load(Ordering::Acquire);
			if base != 0 && fault_addr >= base && fault_addr - base < size {
				let off = fault_addr - base;
				let page_pa = (off & !(FASTMEM_PAGE_SIZE - 1)) as u64;
				let page_idx = (page_pa >> 12) as usize;
				let word_idx = page_idx >> 6;
				let words = PROTECTED_WORDS.load(Ordering::Acquire);
				let ptr = PROTECTED_PTR.load(Ordering::Acquire);
				if !ptr.is_null() && word_idx < words {
					let bit = 1u64 << (page_idx & 63);
					let word = unsafe { &*ptr.add(word_idx) };
					// Only recover pages explicitly marked PROT_READ for SMC trapping.
					if (word.load(Ordering::Acquire) & bit) != 0 {
						let page_ptr = (base + page_pa as usize) as *mut c_void;
						let rc = unsafe { mprotect(page_ptr, FASTMEM_PAGE_SIZE, PROT_READ | PROT_WRITE) };
						if rc == 0 {
							word.fetch_and(!bit, Ordering::Release);
							let head = DIRTY_HEAD.load(Ordering::Relaxed);
							let tail = DIRTY_TAIL.load(Ordering::Acquire);
							if head.wrapping_sub(tail) < FASTMEM_DIRTY_RING_CAP {
								DIRTY_RING[head % FASTMEM_DIRTY_RING_CAP].store(page_pa, Ordering::Release);
								DIRTY_HEAD.store(head.wrapping_add(1), Ordering::Release);
							} else {
								DIRTY_OVERFLOW.store(true, Ordering::Release);
							}
							SMC_FAULTS.fetch_add(1, Ordering::Relaxed);
							return;
						}
					}
				}
			}
		}

		// Not an active fastmem SMC fault: chain to previous SIGSEGV handler.
		let prev = unsafe { PREV_SIGACTION };
		if prev.sa_handler == SIG_IGN {
			return;
		}
		if prev.sa_handler == SIG_DFL || prev.sa_handler == 0 {
			unsafe {
				let _ = sigaction(SIGSEGV, &prev, std::ptr::null_mut());
			}
			return;
		}
		if (prev.sa_flags & SA_SIGINFO) != 0 {
			let f: extern "C" fn(i32, *mut c_void, *mut c_void) =
				unsafe { std::mem::transmute(prev.sa_handler) };
			f(sig, info, uctx);
		} else {
			let f: extern "C" fn(i32) = unsafe { std::mem::transmute(prev.sa_handler) };
			f(sig);
		}
	}

	fn install_handler_once() -> Result<(), String> {
		let mut err = None;
		INSTALL_ONCE.call_once(|| {
			let mut act = SigAction::empty();
			act.sa_handler = fastmem_sigsegv_handler as *const () as usize;
			act.sa_flags = SA_SIGINFO | SA_NODEFER;
			let mut old = SigAction::empty();
			let rc = unsafe { sigaction(SIGSEGV, &act, &mut old) };
			if rc != 0 {
				err = Some(format!("sigaction(SIGSEGV) failed: {}", std::io::Error::last_os_error()));
			} else {
				unsafe {
					PREV_SIGACTION = old;
				}
			}
		});
		match err {
			Some(e) => Err(e),
			None => Ok(()),
		}
	}

	/// Handle registering a single active [`FastmemArena`] with the process `SIGSEGV` SMC handler.
	pub struct SmcTrap {
		base: usize,
		size: usize,
		bitmap: Box<[AtomicU64]>,
		_lock_held: (),
	}

	impl SmcTrap {
		/// Registers `arena` for `PROT_READ` SMC trapping. Returns an error if another arena is
		/// already registered on the process handler.
		pub fn register(arena: &FastmemArena, max_pages: usize) -> Result<Self, String> {
			install_handler_once()?;
			let _g = REGISTER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
			if ACTIVE_BASE.load(Ordering::Acquire) != 0 {
				return Err("another fastmem SMC arena is already registered".into());
			}
			let words = max_pages.div_ceil(64).max(1);
			let bitmap: Box<[AtomicU64]> = (0..words).map(|_| AtomicU64::new(0)).collect();
			let base = arena.base_ptr() as usize;
			let size = arena.size();
			DIRTY_HEAD.store(0, Ordering::Release);
			DIRTY_TAIL.store(0, Ordering::Release);
			DIRTY_OVERFLOW.store(false, Ordering::Release);
			PROTECTED_PTR.store(bitmap.as_ptr() as *mut AtomicU64, Ordering::Release);
			PROTECTED_WORDS.store(words, Ordering::Release);
			ACTIVE_SIZE.store(size, Ordering::Release);
			ACTIVE_BASE.store(base, Ordering::Release);
			Ok(Self {
				base,
				size,
				bitmap,
				_lock_held: (),
			})
		}

		/// Ensures the protected bitmap covers at least `max_pages` 4 KiB pages.
		pub fn ensure_pages(&mut self, max_pages: usize) {
			let need_words = max_pages.div_ceil(64).max(1);
			if need_words <= self.bitmap.len() {
				return;
			}
			let mut next: Vec<AtomicU64> = Vec::with_capacity(need_words);
			for w in self.bitmap.iter() {
				next.push(AtomicU64::new(w.load(Ordering::Relaxed)));
			}
			while next.len() < need_words {
				next.push(AtomicU64::new(0));
			}
			let boxed = next.into_boxed_slice();
			// Temporarily deactivate while swapping the bitmap pointer.
			ACTIVE_BASE.store(0, Ordering::Release);
			PROTECTED_PTR.store(boxed.as_ptr() as *mut AtomicU64, Ordering::Release);
			PROTECTED_WORDS.store(boxed.len(), Ordering::Release);
			self.bitmap = boxed;
			ACTIVE_BASE.store(self.base, Ordering::Release);
		}

		/// Marks a mapped 4 KiB page `PROT_READ` and records it in the handler bitmap.
		pub fn protect_page(&mut self, arena: &mut FastmemArena, guest_pa: u64) -> Result<(), String> {
			let page = guest_pa & !(FASTMEM_PAGE_SIZE as u64 - 1);
			if page + FASTMEM_PAGE_SIZE as u64 > arena.mapped_ram_bytes() as u64 {
				return Ok(());
			}
			let page_idx = (page >> 12) as usize;
			let word_idx = page_idx >> 6;
			if word_idx >= self.bitmap.len() {
				self.ensure_pages(page_idx + 1);
			}
			let bit = 1u64 << (page_idx & 63);
			self.bitmap[word_idx].fetch_or(bit, Ordering::Release);
			if let Err(e) = arena.protect_code_page(page) {
				self.bitmap[word_idx].fetch_and(!bit, Ordering::Release);
				return Err(e);
			}
			Ok(())
		}

		/// Restores a 4 KiB page to `PROT_READ | PROT_WRITE` and clears its handler bitmap bit.
		pub fn unprotect_page(&mut self, arena: &mut FastmemArena, guest_pa: u64) -> Result<(), String> {
			let page = guest_pa & !(FASTMEM_PAGE_SIZE as u64 - 1);
			if page + FASTMEM_PAGE_SIZE as u64 > arena.mapped_ram_bytes() as u64 {
				return Ok(());
			}
			let page_idx = (page >> 12) as usize;
			let word_idx = page_idx >> 6;
			if word_idx < self.bitmap.len() {
				let bit = 1u64 << (page_idx & 63);
				self.bitmap[word_idx].fetch_and(!bit, Ordering::Release);
			}
			arena.unprotect_code_page(page)
		}

		/// Restores all currently protected code pages to `PROT_READ | PROT_WRITE`.
		pub fn unprotect_all(&mut self, arena: &mut FastmemArena) {
			let mapped_pages = arena.mapped_ram_bytes() / FASTMEM_PAGE_SIZE;
			for (wi, word) in self.bitmap.iter().enumerate() {
				let mut mask = word.swap(0, Ordering::AcqRel);
				while mask != 0 {
					let b = mask.trailing_zeros() as usize;
					let page_idx = (wi << 6) + b;
					if page_idx < mapped_pages {
						let _ = arena.unprotect_code_page((page_idx as u64) << 12);
					}
					mask &= mask - 1;
				}
			}
		}

		/// Drains all `page_pa` entries recorded by the `SIGSEGV` handler since the last drain.
		/// Returns `true` if the dirty ring overflowed and a full JIT flush is required.
		pub fn drain_dirty(&self, out: &mut Vec<u64>) -> bool {
			let overflow = DIRTY_OVERFLOW.swap(false, Ordering::AcqRel);
			let head = DIRTY_HEAD.load(Ordering::Acquire);
			let mut tail = DIRTY_TAIL.load(Ordering::Relaxed);
			while tail != head {
				out.push(DIRTY_RING[tail % FASTMEM_DIRTY_RING_CAP].load(Ordering::Acquire));
				tail = tail.wrapping_add(1);
			}
			DIRTY_TAIL.store(tail, Ordering::Release);
			overflow
		}

		pub fn smc_faults(&self) -> u64 {
			SMC_FAULTS.load(Ordering::Relaxed)
		}

		#[inline]
		pub fn is_page_protected(&self, guest_pa: u64) -> bool {
			let page_idx = (guest_pa >> 12) as usize;
			let word_idx = page_idx >> 6;
			if word_idx >= self.bitmap.len() {
				return false;
			}
			(self.bitmap[word_idx].load(Ordering::Acquire) & (1u64 << (page_idx & 63))) != 0
		}

		pub fn size(&self) -> usize {
			self.size
		}
	}

	impl Drop for SmcTrap {
		fn drop(&mut self) {
			let _g = REGISTER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
			if ACTIVE_BASE.load(Ordering::Acquire) == self.base {
				ACTIVE_BASE.store(0, Ordering::Release);
				ACTIVE_SIZE.store(0, Ordering::Release);
				PROTECTED_PTR.store(std::ptr::null_mut(), Ordering::Release);
				PROTECTED_WORDS.store(0, Ordering::Release);
			}
		}
	}
}

#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
pub use smc::SmcTrap;

#[cfg(all(test, unix))]
mod tests {
	use super::*;
	#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
	use std::os::unix::io::AsRawFd;

	#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
	unsafe extern "C" {
		fn memfd_create(name: *const std::ffi::c_char, flags: std::ffi::c_uint) -> std::ffi::c_int;
	}

	#[test]
	fn fastmem_arena_reserves_4gib_and_maps_rw_with_guard() {
		let mut arena = FastmemArena::new_4gib().expect("mmap 4 GiB PROT_NONE");
		assert_eq!(arena.size(), FASTMEM_ARENA_SIZE);

		// Map 1 MiB at PA 0 and confirm direct read/write works without helper calls.
		let ptr = arena.map_ram_rw(0, 1024 * 1024).expect("map 1 MiB RW");
		unsafe {
			let word = ptr.add(0x1000).cast::<u32>();
			word.write(0xCAFE_BABE);
			assert_eq!(word.read(), 0xCAFE_BABE);
		}

		// Protect and unprotect a simulated translated code page.
		arena.protect_code_page(0x1000).expect("protect code page");
		arena.unprotect_code_page(0x1000).expect("unprotect code page");

		// Guard VGA hole 0xA0000..0xC0000 and verify fault decoding.
		arena.guard_mmio_region(0xA0000, 0x20000).expect("guard VGA hole");
		let fault = arena
			.decode_fault(arena.base_ptr() as usize + 0xA0123)
			.expect("decode inside arena");
		assert_eq!(fault.arena_offset, 0xA0123);
		assert_eq!(fault.page_pa, 0xA0000);
		assert!(arena.decode_fault(arena.base_ptr() as usize - 16).is_none());
	}

	#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
	#[test]
	fn fastmem_memfd_alias_and_sigsegv_smc_trap() {
		let size = 64 * 1024;
		let cname = std::ffi::CString::new("fastmem-test").unwrap();
		let raw_fd = unsafe { memfd_create(cname.as_ptr(), 1 /* MFD_CLOEXEC */) };
		assert!(raw_fd >= 0, "memfd_create failed: {}", std::io::Error::last_os_error());
		let file = unsafe { <std::fs::File as std::os::unix::io::FromRawFd>::from_raw_fd(raw_fd) };
		file.set_len(size as u64).expect("ftruncate memfd");
		let mut primary = unsafe { memmap2::MmapMut::map_mut(&file) }.expect("mmap primary");

		let mut arena = FastmemArena::new_4gib().expect("new_4gib");
		let alias = arena
			.map_fd_shared(0, size, file.as_raw_fd())
			.expect("map_fd_shared");

		// Writes through primary mapping are immediately visible via fastmem alias.
		primary[0x2000..0x2004].copy_from_slice(&0x1122_3344u32.to_le_bytes());
		unsafe {
			assert_eq!(alias.add(0x2000).cast::<u32>().read(), 0x1122_3344);
		}

		// Register SIGSEGV SMC trap and protect page 0x2000.
		let mut trap = SmcTrap::register(&arena, size / FASTMEM_PAGE_SIZE).expect("register trap");
		trap.protect_page(&mut arena, 0x2000).expect("protect 0x2000");
		assert!(trap.is_page_protected(0x2000));

		// Writing via primary mapping must NOT fault even though the alias is PROT_READ.
		primary[0x2010..0x2014].copy_from_slice(&0xAABB_CCDDu32.to_le_bytes());
		unsafe {
			assert_eq!(alias.add(0x2010).cast::<u32>().read(), 0xAABB_CCDD);
		}

		// Writing via the PROT_READ fastmem alias triggers SIGSEGV, unprotects 0x2000,
		// records it in the dirty ring, and retries the store in-place.
		let before_faults = trap.smc_faults();
		unsafe {
			alias.add(0x2000).cast::<u32>().write(0xDEAD_BEEF);
		}
		assert_eq!(trap.smc_faults(), before_faults + 1);
		assert!(!trap.is_page_protected(0x2000));
		assert_eq!(
			u32::from_le_bytes(primary[0x2000..0x2004].try_into().unwrap()),
			0xDEAD_BEEF
		);

		let mut dirty = Vec::new();
		assert!(!trap.drain_dirty(&mut dirty));
		assert_eq!(dirty, vec![0x2000]);

		// Dropping trap and arena leaves the caller's memfd open and primary mapping valid.
		drop(trap);
		drop(arena);
		assert_eq!(
			u32::from_le_bytes(primary[0x2000..0x2004].try_into().unwrap()),
			0xDEAD_BEEF
		);
	}
}
