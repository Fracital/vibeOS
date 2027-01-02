//! The vibeDOS RS engine for the browser: a C ABI over vibe_dev::Machine, built as a
//! wasm32-unknown-unknown cdylib and driven by src/dom/vibebox/vibeRustEngine.ts.
//!
//! The page imports two functions into the module's "env" namespace, vibe_host_now_ms
//! (performance.now) and vibe_host_wall_ms (Date.now), because std has no clock on this target.
//!
//! Lifecycle: vibe_create_machine, then vibe_attach_disk for each image the snapshot expects,
//! then vibe_restore_snapshot with the brotli-decoded VDS1 bytes. Byte buffers cross the boundary
//! through vibe_alloc and vibe_free. After that the page calls vibe_run once per frame and
//! vibe_send_key / vibe_send_mouse for input.
//!
//! Display: vibe_display_present lists the 64x64 tiles that changed in the header at
//! vibe_display_header (layout in vibe_dev::display), vibe_display_convert_batch converts up
//! to 64 listed tiles into the atlas in parallel, and the page draws each tile from there. No
//! full RGBA frame is built on this path; vibe_get_framebuffer remains for screenshots.
//!
//! Two builds come from this crate (tooling/build-vibe-core-wasm.sh):
//!
//! - vibe-core.wasm: plain wasm32, exports its memory, one thread. vibe_pool_init returns -1.
//! - vibe-core-mt.wasm: atomics and shared memory (nightly, -Z build-std). It imports
//!   env.memory (a shared WebAssembly.Memory) and env.vibe_spawn_worker(handle). The page
//!   calls vibe_pool_init(n) before vibe_create_machine; rayon then asks for n Workers through
//!   vibe_spawn_worker, each of which instantiates the module on the same memory and calls
//!   vibe_pool_worker(handle). See vibe_dev::pool for the stack and TLS setup.

#[cfg(feature = "native-win")]
pub mod native_win;
#[cfg(feature = "native-win")]
pub use native_win::*;

pub mod jit_emit;

use std::cell::RefCell;

use vibe_dev::Machine;
use vibe_dev::clock::Instant;
use vibe_dev::disk::{Disk, MemSource, SectorSource};
use vibe_dev::display::Display;
use vibe_dev::guest_mouse_sync::{GuestKernelMouseSync, SyncAction};
use vibe_dev::guest_windows::{self, Root};
use vibe_dev::machine::MachineConfig;
use vibe_dev::modern_mouse_sync::{ModernMouseSync, ModernSyncAction};

pub const MIC_BUF_CAP: usize = 16384;
const LEGACY_SCAN_RAM_LIMIT: u64 = 1024 * 1024 * 1024;
const ROOT_SCAN_BACKOFF: std::time::Duration = std::time::Duration::from_secs(15);

pub struct Host {
	ram_mb: u32,
	cpu_count: u32,
	disks: Vec<(u8, Vec<u8>)>,
	chunked: Vec<(u8, ChunkedSource)>,
	hosted: Vec<HostSource>,
	machine: Option<Machine>,
	display: Display,
	fb: Vec<u32>,
	fb_mode: u8,
	fb_svga_layout: [u32; 6],
	fb_vga_mode: u8,
	fb_vga_w: u32,
	fb_vga_h: u32,
	fb_vga_is_text: bool,
	display_dirty_invalidated: bool,
	display_mode: u8,
	display_svga_layout: [u32; 6],
	display_vga_mode: u8,
	display_vga_is_text: bool,
	width: u32,
	height: u32,
	error: String,
	text: String,
	windows_root: Option<Root>,
	windows_json: String,
	last_root_scan: Option<Instant>,
	last_clock_insns: u64,
	host_dom_cursor_active: bool,
	rust_cursor_suppression_enabled: bool,
	cursor_json: String,
	cursor_bitmap: Option<vibe_dev::mouse::GuestCursorBitmap>,
	last_mouse: Option<(i32, i32)>,
	last_buttons: u8,
	guest_mouse_sync: GuestKernelMouseSync,
	modern_mouse_sync: ModernMouseSync,
	mic_buf: Vec<i16>,
	host_launches: std::collections::VecDeque<String>,
	hwnd_syncs: std::collections::VecDeque<vibe_dev::machine::GuestHwndSyncEvent>,
	jit: jit_emit::JitContext,
}

thread_local! {
	// a wasm32 panic traps the instance; the hook keeps the message so the page can show it
	static PANIC: RefCell<String> = const { RefCell::new(String::new()) };
}

fn install_panic_hook() {
	static ONCE: std::sync::Once = std::sync::Once::new();
	ONCE.call_once(|| {
		std::panic::set_hook(Box::new(|info| {
			let msg = info.to_string();
			#[cfg(test)]
			eprintln!("{msg}");
			PANIC.with(|p| *p.borrow_mut() = msg);
		}));
	});
}

unsafe fn host<'a>(h: *mut Host) -> Option<&'a mut Host> {
	unsafe { h.as_mut() }
}

#[unsafe(no_mangle)]
pub extern "C" fn vibe_alloc(len: usize) -> *mut u8 {
	let mut v = Vec::<u8>::with_capacity(len.max(1));
	let p = v.as_mut_ptr();
	std::mem::forget(v);
	p
}

/// # Safety
/// `ptr` and `len` must come from one vibe_alloc call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_free(ptr: *mut u8, len: usize) {
	if !ptr.is_null() {
		drop(unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) });
	}
}

/// `ram_mb` and `cpu_count` are the VM settings; the snapshot's own RAM size and CPU state win on
/// restore, and only the boot processor runs (vibe-dev has no AP model yet).
#[unsafe(no_mangle)]
pub extern "C" fn vibe_create_machine(ram_mb: u32, cpu_count: u32) -> *mut Host {
	install_panic_hook();
	Box::into_raw(Box::new(Host {
		ram_mb,
		cpu_count,
		disks: Vec::new(),
		chunked: Vec::new(),
		hosted: Vec::new(),
		machine: None,
		display: Display::new(),
		fb: Vec::new(),
		fb_mode: 0,
		fb_svga_layout: [0; 6],
		fb_vga_mode: 0,
		fb_vga_w: 0,
		fb_vga_h: 0,
		fb_vga_is_text: false,
		display_dirty_invalidated: true,
		display_mode: 0,
		display_svga_layout: [0; 6],
		display_vga_mode: 0,
		display_vga_is_text: false,
		width: 0,
		height: 0,
		error: String::new(),
		text: String::new(),
		windows_root: None,
		windows_json: String::new(),
		last_root_scan: None,
		last_clock_insns: 0,
		host_dom_cursor_active: true,
		rust_cursor_suppression_enabled: false,
		cursor_json: String::new(),
		cursor_bitmap: None,
		last_mouse: None,
		last_buttons: 0,
		guest_mouse_sync: GuestKernelMouseSync::default(),
		modern_mouse_sync: ModernMouseSync::new(),
		mic_buf: vec![0i16; MIC_BUF_CAP],
		host_launches: std::collections::VecDeque::new(),
		hwnd_syncs: std::collections::VecDeque::new(),
		jit: jit_emit::JitContext::default(),
	}))
}

/// An allocation with a given alignment, for pool Worker stacks (16) and TLS blocks
/// (`__tls_align`). Never freed: pool threads live as long as the module.
#[unsafe(no_mangle)]
pub extern "C" fn vibe_alloc_aligned(size: usize, align: usize) -> *mut u8 {
	match std::alloc::Layout::from_size_align(size.max(1), align.max(1)) {
		Ok(l) => unsafe { std::alloc::alloc(l) },
		Err(_) => std::ptr::null_mut(),
	}
}

#[cfg(all(target_arch = "wasm32", target_feature = "atomics"))]
#[link(wasm_import_module = "env")]
unsafe extern "C" {
	fn vibe_spawn_worker(handle: u32);
}

#[cfg(all(target_arch = "wasm32", target_feature = "atomics"))]
extern "C" fn spawn_worker(handle: u32) {
	unsafe { vibe_spawn_worker(handle) }
}

/// Starts rayon's pool with `threads` Web Workers (threaded build only). Call once, before
/// vibe_create_machine: any parallel work before it builds a one-thread pool that cannot be
/// replaced. Returns 0, or -1 on a build without atomics or when the pool already exists.
#[unsafe(no_mangle)]
pub extern "C" fn vibe_pool_init(threads: u32) -> i32 {
	install_panic_hook();
	#[cfg(all(target_arch = "wasm32", target_feature = "atomics"))]
	{
		match vibe_dev::pool::init_wasm(threads as usize, spawn_worker) {
			Ok(()) => 0,
			Err(_) => -1,
		}
	}
	#[cfg(not(all(target_arch = "wasm32", target_feature = "atomics")))]
	{
		let _ = threads;
		-1
	}
}

/// Runs one pool thread on the calling Worker until the pool shuts down.
///
/// # Safety
/// `handle` comes from env.vibe_spawn_worker and is passed here exactly once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_pool_worker(handle: u32) {
	install_panic_hook();
	unsafe { vibe_dev::pool::worker_entry(handle) }
}

/// Threads in rayon's pool: 1 on the plain build or before vibe_pool_init.
#[unsafe(no_mangle)]
pub extern "C" fn vibe_pool_threads() -> u32 {
	vibe_dev::pool::threads() as u32
}

/// 1 on the threaded build (shared memory, vibe_pool_init works), else 0.
#[unsafe(no_mangle)]
pub extern "C" fn vibe_is_threaded() -> u32 {
	cfg!(all(target_arch = "wasm32", target_feature = "atomics")) as u32
}

/// # Safety
/// `h` must come from vibe_create_machine and not be used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_destroy_machine(h: *mut Host) {
	if !h.is_null() {
		drop(unsafe { Box::from_raw(h) });
	}
}

/// Attaches a disk image as BIOS drive `drive` (0x00 floppy A:, 0x80 first hard disk); the bytes
/// are copied, so the caller frees its buffer afterwards. Call before vibe_restore_snapshot.
///
/// # Safety
/// `h` from vibe_create_machine; `data` points at `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_attach_disk(h: *mut Host, drive: u32, data: *const u8, len: usize) -> i32 {
	let Some(h) = (unsafe { host(h) }) else { return -1 };
	if data.is_null() {
		return -1;
	}
	let bytes = unsafe { std::slice::from_raw_parts(data, len) }.to_vec();
	h.disks.retain(|d| d.0 != drive as u8);
	h.chunked.retain(|d| d.0 != drive as u8);
	h.hosted.retain(|d| d.drive != drive as u8);
	h.disks.push((drive as u8, bytes));
	0
}

/// Bytes per chunk of a disk attached with vibe_disk_begin.
pub const DISK_CHUNK: usize = 16 << 20;

/// A disk image in [`DISK_CHUNK`] pieces. One Vec cannot hold XP's 2.7 GB disk on wasm32
/// (isize::MAX is 2 GiB), and chunks the page never filled stay unallocated and read as zeros,
/// which keeps the free space of a mostly empty image out of the 4 GiB address space.
struct ChunkedSource {
	size: u64,
	chunks: Vec<Option<Box<[u8]>>>,
}

impl SectorSource for ChunkedSource {
	fn size_bytes(&self) -> u64 {
		self.size
	}
	fn read_at(&mut self, off: u64, buf: &mut [u8]) {
		let mut done = 0usize;
		while done < buf.len() {
			let pos = off + done as u64;
			let idx = (pos / DISK_CHUNK as u64) as usize;
			let within = (pos % DISK_CHUNK as u64) as usize;
			let n = (DISK_CHUNK - within).min(buf.len() - done);
			let dst = &mut buf[done..done + n];
			match self.chunks.get(idx).and_then(|c| c.as_deref()) {
				Some(c) if within < c.len() => {
					let m = n.min(c.len() - within);
					dst[..m].copy_from_slice(&c[within..within + m]);
					dst[m..].fill(0);
				}
				_ => dst.fill(0),
			}
			done += n;
		}
	}
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
unsafe extern "C" {
	/// Fills `len` bytes at `ptr` from byte `off` of the page's disk `drive`; 0 on success.
	fn vibe_host_disk_read(drive: u32, off: f64, ptr: *mut u8, len: u32) -> i32;
}

/// A disk the page serves sector by sector: the machine Worker reads it from a streamed extent
/// map (src/dos/catalogExtentBlockDevice.ts), fetching packs on first touch. Hard disks of 1 to
/// 20 GB start without downloading or holding the whole image.
struct HostSource {
	drive: u8,
	size: u64,
}

impl SectorSource for HostSource {
	fn size_bytes(&self) -> u64 {
		self.size
	}
	fn read_at(&mut self, off: u64, buf: &mut [u8]) {
		let end = (off.saturating_add(buf.len() as u64)).min(self.size);
		let n = end.saturating_sub(off) as usize;
		buf[n..].fill(0);
		if n == 0 {
			return;
		}
		#[cfg(target_arch = "wasm32")]
		{
			if unsafe { vibe_host_disk_read(self.drive as u32, off as f64, buf.as_mut_ptr(), n as u32) } != 0 {
				buf[..n].fill(0);
			}
		}
		#[cfg(not(target_arch = "wasm32"))]
		{
			let _ = self.drive;
			buf[..n].fill(0);
		}
	}
}

/// Attaches disk `drive` of `size` bytes whose sectors the page supplies on demand through
/// env.vibe_host_disk_read. Call before vibe_restore_snapshot.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_disk_attach_host(h: *mut Host, drive: u32, size: f64) -> i32 {
	let Some(h) = (unsafe { host(h) }) else { return -1 };
	if !(size >= 0.0) {
		return -1;
	}
	h.disks.retain(|d| d.0 != drive as u8);
	h.chunked.retain(|d| d.0 != drive as u8);
	h.hosted.retain(|d| d.drive != drive as u8);
	h.hosted.push(HostSource { drive: drive as u8, size: size as u64 });
	0
}

/// Starts disk `drive` (as vibe_attach_disk) of `size` bytes, all zeros until chunks are filled
/// with vibe_disk_chunk. Call before vibe_restore_snapshot. Returns the chunk count, -1 on error.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_disk_begin(h: *mut Host, drive: u32, size: f64) -> i32 {
	let Some(h) = (unsafe { host(h) }) else { return -1 };
	if !(size >= 0.0) {
		return -1;
	}
	let size = size as u64;
	let n = size.div_ceil(DISK_CHUNK as u64) as usize;
	h.disks.retain(|d| d.0 != drive as u8);
	h.chunked.retain(|d| d.0 != drive as u8);
	h.hosted.retain(|d| d.drive != drive as u8);
	h.chunked.push((drive as u8, ChunkedSource { size, chunks: (0..n).map(|_| None).collect() }));
	n as i32
}

/// Allocates chunk `index` of a disk from vibe_disk_begin and returns where the page writes
/// its bytes (DISK_CHUNK, or the remainder for the last chunk); null on error or out of memory.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_disk_chunk(h: *mut Host, drive: u32, index: u32) -> *mut u8 {
	let Some(h) = (unsafe { host(h) }) else { return std::ptr::null_mut() };
	let Some((_, src)) = h.chunked.iter_mut().find(|d| d.0 == drive as u8) else { return std::ptr::null_mut() };
	let start = index as u64 * DISK_CHUNK as u64;
	if start >= src.size {
		return std::ptr::null_mut();
	}
	let len = (src.size - start).min(DISK_CHUNK as u64) as usize;
	let mut v = Vec::new();
	if v.try_reserve_exact(len).is_err() {
		return std::ptr::null_mut();
	}
	v.resize(len, 0u8);
	let chunk = src.chunks[index as usize].insert(v.into_boxed_slice());
	chunk.as_mut_ptr()
}

/// Restores a VDS1 snapshot (already brotli-decoded). Returns 0, or -1 with the reason in
/// vibe_last_error.
///
/// # Safety
/// `h` from vibe_create_machine; `data` points at `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_restore_snapshot(h: *mut Host, data: *const u8, len: usize) -> i32 {
	let Some(h) = (unsafe { host(h) }) else { return -1 };
	if data.is_null() {
		h.error = "no snapshot data".into();
		return -1;
	}
	let vds = unsafe { std::slice::from_raw_parts(data, len) };
	let mut cfg = MachineConfig::default();
	for (drive, bytes) in h.disks.drain(..) {
		cfg.disks.push((drive, Disk::new(Box::new(MemSource(bytes)), drive, false)));
	}
	for (drive, src) in h.chunked.drain(..) {
		cfg.disks.push((drive, Disk::new(Box::new(src), drive, false)));
	}
	for src in h.hosted.drain(..) {
		let drive = src.drive;
		cfg.disks.push((drive, Disk::new(Box::new(src), drive, false)));
	}
	match Machine::restore(vds, cfg) {
		Ok(mut m) => {
			let is_wince = vibe_dev::display_resize::is_wince_guest(&m.board.hw);
			m.mouse_engine.router.set_wince_mode(is_wince);
			h.guest_mouse_sync.set_disabled(is_wince);
			if is_wince {
				m.board.hw.chip.align_wince_aux_phase_if_needed();
			}
			m.set_host_dom_cursor_active(h.host_dom_cursor_active, None);
			// Compute initial screen dimensions without allocating or rendering a full RGBA
			// framebuffer: the tile display path (vibe_display_present / convert_batch) reads
			// directly from VRAM/VGA, and vibe_get_framebuffer renders h.fb on demand.
			let (w, hh) = if m.board.hw.vga.is_s3_mmio_enabled() {
				(m.board.hw.s3.width.max(1), m.board.hw.s3.height.max(1))
			} else if m.board.hw.svga.is_enabled() {
				if m.board.hw.vga.dac_dirty && m.board.hw.svga.bpp == 8 {
					m.board.hw.svga.load_vga_dac(&m.board.hw.vga.dac);
				}
				(m.board.hw.svga.xres, m.board.hw.svga.yres)
			} else {
				let hw = &mut m.board.hw;
				hw.vga.prepare(&hw.ram, 0.0)
			};
			h.fb.clear();
			h.fb_mode = 0;
			h.fb_svga_layout = [0; 6];
			h.fb_vga_mode = 0;
			h.fb_vga_w = 0;
			h.fb_vga_h = 0;
			h.fb_vga_is_text = false;
			h.display_dirty_invalidated = true;
			h.display_mode = 0;
			h.display_svga_layout = [0; 6];
			h.display_vga_mode = 0;
			h.display_vga_is_text = false;
			h.width = w;
			h.height = hh;
			h.guest_mouse_sync.reset();
			h.modern_mouse_sync.reset();
			if h.host_dom_cursor_active && w > 0 && hh > 0 {
				if !is_wince {
					m.mouse_engine.router.set_last_pos((w / 2) as f64, (hh / 2) as f64);
				}
				if h.rust_cursor_suppression_enabled {
					let skip_legacy = is_wince || m.cpu.sys.long_mode() || m.board.hw.ram.total_size() >= LEGACY_SCAN_RAM_LIMIT;
					let mut win16_done = false;
					if !skip_legacy && h.guest_mouse_sync.detect(&m.board.hw.ram, w, hh) {
						if let Some(target) = h.guest_mouse_sync.target() {
							if target.kind == vibe_dev::guest_mouse_sync::GuestKernelMouseKind::Win16User {
								m.poll_win16_cursor(target.addr);
								if m.mouse_engine.win16_cursor.is_blanked() {
									m.nudge_erase_baked_cursor();
								}
								win16_done = true;
							}
						}
					}
					if !win16_done {
						let _ = m.suppress_cursors_immediately(None);
					}
				}
			}
			// Keep VGA/SVGA marked full-dirty and invalidate tile hashes so the first
			// vibe_display_present / vibe_get_framebuffer always paints the restored screen.
			m.board.hw.vga.dirty = true;
			m.board.hw.vga.dac_dirty = true;
			m.board.hw.svga.dirty = true;
			m.board.hw.svga.dirty_y0 = 0;
			m.board.hw.svga.dirty_y1 = m.board.hw.svga.yres;
			m.board.hw.svga.display_dirty = true;
			m.board.hw.svga.display_dirty_y0 = 0;
			m.board.hw.svga.display_dirty_y1 = m.board.hw.svga.yres;
			m.board.hw.code_writes.clear();
			m.board.hw.code_pages.clear();
			h.machine = Some(m);
			h.display.invalidate();
			h.windows_root = None;
			h.windows_json.clear();
			h.last_root_scan = None;
			h.last_clock_insns = 0;
			h.cursor_json.clear();
			h.last_mouse = None;
			h.last_buttons = 0;
			h.jit.clear_code_pages();
			h.text.clear();
			h.error.clear();
			0
		}
		Err(e) => {
			h.error = format!("restore: {e} (VM set to {} MB, {} CPUs)", h.ram_mb, h.cpu_count);
			-1
		}
	}
}

/// Serializes the running machine into a VDS1 snapshot buffer allocated with `vibe_alloc`.
/// Writes the byte length to `out_len_ptr` and returns the buffer pointer (free with `vibe_free`),
/// or null on error with details in `vibe_last_error`.
///
/// # Safety
/// `h` from vibe_create_machine; `out_len_ptr` is null or points to a writable `u32`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_save_snapshot(h: *mut Host, out_len_ptr: *mut u32) -> *mut u8 {
	if !out_len_ptr.is_null() {
		unsafe { *out_len_ptr = 0 };
	}
	let Some(h) = (unsafe { host(h) }) else { return std::ptr::null_mut() };
	let Some(m) = h.machine.as_ref() else {
		h.error = "save: no machine loaded".into();
		return std::ptr::null_mut();
	};
	let mut bytes = match m.save() {
		Ok(b) => b,
		Err(e) => {
			h.error = format!("save: {e}");
			return std::ptr::null_mut();
		}
	};
	if bytes.is_empty() {
		h.error = "save: empty snapshot".into();
		return std::ptr::null_mut();
	}
	// Transfer ownership of the exact snapshot buffer to the caller (zero extra copy).
	// vibe_free reconstructs Vec::from_raw_parts(ptr, 0, len.max(1)), which matches Box<[u8]>.
	bytes.shrink_to_fit();
	let mut boxed = bytes.into_boxed_slice();
	let len = boxed.len();
	let ptr = boxed.as_mut_ptr();
	std::mem::forget(boxed);
	if !out_len_ptr.is_null() {
		unsafe { *out_len_ptr = len as u32 };
	}
	h.error.clear();
	ptr
}

/// Runs the guest on host time for up to `max_insns` instructions or `budget_ms` milliseconds,
/// returning early when it halts with nothing pending. Returns the instructions executed.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_run_ms(h: *mut Host, max_insns: u32, budget_ms: f64) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_mut() else { return 0 };
	if max_insns == 0 {
		return 0;
	}
	let clamped_ms = if budget_ms.is_finite() { budget_ms.clamp(0.0, 60_000.0) } else { 0.0 };
	if clamped_ms == 0.0 {
		return 0;
	}
	// Avoid two vibe_host_now_ms() crossings and two advance_time() calls on tiny JIT
	// warmup/post-exit steps; the next full call catches up wall time from pit_time.
	if max_insns <= 512
		&& !m.cpu.sys.halted
		&& !m.board.hw.powered_off
		&& m.total_instructions.wrapping_sub(h.last_clock_insns) < 4096
	{
		return m.run_slice_realtime(max_insns as u64) as u32;
	}
	h.last_clock_insns = m.total_instructions;
	m.run_frame_for(max_insns as u64, std::time::Duration::from_secs_f64(clamped_ms / 1000.0)) as u32
}

/// Like `vibe_run_ms`, then steps up to 32 extra instructions in protected mode until a
/// non-sequential RIP transfer (`delta <= 0 || delta > 15`). Aligns JIT warmup exits onto
/// basic-block and loop headers (e.g. WinCE 6.00 11-insn loop `0x8024e90b..1f`, where
/// `1024 mod 11 == 1` otherwise scatters hot counts across every instruction offset).
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_run_ms_aligned(h: *mut Host, max_insns: u32, budget_ms: f64) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_mut() else { return 0 };
	if max_insns == 0 {
		return 0;
	}
	let clamped_ms = if budget_ms.is_finite() { budget_ms.clamp(0.0, 60_000.0) } else { 0.0 };
	if clamped_ms == 0.0 {
		return 0;
	}
	h.last_clock_insns = m.total_instructions;
	let mut ran = m.run_frame_for(max_insns as u64, std::time::Duration::from_secs_f64(clamped_ms / 1000.0)) as u32;
	if ran == max_insns && !m.cpu.sys.halted && !m.board.hw.powered_off && m.cpu.sys.protected() {
		let mut prev_rip = m.cpu.rip;
		for _ in 0..32u32 {
			if m.cpu.sys.halted || m.board.hw.powered_off {
				break;
			}
			let s = m.run_slice_realtime(1) as u32;
			if s == 0 {
				break;
			}
			ran = ran.wrapping_add(s);
			let next_rip = m.cpu.rip;
			let delta = next_rip.wrapping_sub(prev_rip) as i64;
			if delta <= 0 || delta > 15 {
				break;
			}
			prev_rip = next_rip;
		}
	}
	ran
}

/// vibe_run_ms with a 12 ms budget, about three quarters of a 60 Hz frame.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_run(h: *mut Host, max_insns: u32) -> u32 {
	unsafe { vibe_run_ms(h, max_insns, 12.0) }
}

/// 1 when the guest CPU is halted (idle at HLT), else 0.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_is_halted(h: *mut Host) -> u32 {
	unsafe { host(h) }.and_then(|h| h.machine.as_ref()).map(|m| m.cpu.sys.halted as u32).unwrap_or(0)
}

/// Total guest instructions since restore, as f64 so JS reads it without BigInt.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_total_instructions(h: *mut Host) -> f64 {
	unsafe { host(h) }.and_then(|h| h.machine.as_ref()).map(|m| m.total_instructions as f64).unwrap_or(0.0)
}

/// Renders the visible screen and returns a pointer to width * height R, G, B, A pixels, valid
/// until the next call. Width and height come from vibe_get_screen_width / _height.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_get_framebuffer(h: *mut Host) -> *const u8 {
	let Some(h) = (unsafe { host(h) }) else { return std::ptr::null() };
	let Some(m) = h.machine.as_mut() else { return std::ptr::null() };
	if !h.fb.is_empty() {
		let hw = &mut m.board.hw;
		if !hw.vga.is_s3_mmio_enabled() {
			if hw.svga.is_active_for_render() {
				if h.fb_mode == 2
					&& !hw.svga.dirty
					&& !(hw.vga.dac_dirty && hw.svga.active_bpp() == 8)
				{
					let layout = hw.svga.layout_key();
					if layout == h.fb_svga_layout
						&& h.fb.len() == (layout[0] as usize).saturating_mul(layout[1] as usize)
					{
						hw.svga.tick_mode_switch_hold();
						m.board.win32k.begin_gpu_frame();
						return h.fb.as_ptr() as *const u8;
					}
				}
			} else if h.fb_mode == 1
				&& !h.fb_vga_is_text
				&& !hw.vga.is_text_mode()
				&& !hw.vga.dirty
				&& !hw.vga.full_dirty
				&& !hw.vga.dac_dirty
				&& hw.vga.mode == h.fb_vga_mode
				&& hw.vga.width == h.fb_vga_w
				&& hw.vga.height == h.fb_vga_h
				&& h.fb.len() == (h.fb_vga_w as usize).saturating_mul(h.fb_vga_h as usize)
				&& !hw.vga.prepare_if_dirty(&hw.ram, 0.0)
			{
				m.board.win32k.begin_gpu_frame();
				return h.fb.as_ptr() as *const u8;
			}
		}
	}
	let (w, hh) = m.render(&mut h.fb);
	h.width = w;
	h.height = hh;
	let hw = &m.board.hw;
	if hw.vga.is_s3_mmio_enabled() {
		h.fb_mode = 3;
	} else if hw.svga.is_active_for_render() {
		h.fb_mode = 2;
		h.fb_svga_layout = hw.svga.layout_key();
	} else {
		h.fb_mode = 1;
		h.fb_vga_mode = hw.vga.mode;
		h.fb_vga_w = w;
		h.fb_vga_h = hh;
		h.fb_vga_is_text = hw.vga.is_text_mode();
	}
	h.fb.as_ptr() as *const u8
}

/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_get_screen_width(h: *mut Host) -> u32 {
	unsafe { host(h) }.map(|h| h.width).unwrap_or(0)
}

/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_get_screen_height(h: *mut Host) -> u32 {
	unsafe { host(h) }.map(|h| h.height).unwrap_or(0)
}

/// Address of the display's tile header (vibe_dev::display::TileHeader); it never moves for
/// the life of the machine handle.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_display_header(h: *mut Host) -> u32 {
	unsafe { host(h) }.map(|h| h.display.header_addr() as u32).unwrap_or(0)
}

/// Lists the tiles that changed since the page last stored `seq` to `consumed` in the header
/// and returns how many; 0 before a snapshot is restored.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_display_present(h: *mut Host) -> u32 {
	use std::sync::atomic::Ordering;
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_mut() else { return 0 };
	if !h.display_dirty_invalidated {
		let hdr = h.display.header();
		if hdr.tile_count == 0
			&& hdr.width > 0
			&& hdr.height > 0
			&& hdr.seq.load(Ordering::Relaxed) == hdr.consumed.load(Ordering::Acquire)
		{
			let elapsed_ms = m.elapsed().as_secs_f64() * 1000.0;
			let hw = &mut m.board.hw;
			if !hw.vga.is_s3_mmio_enabled() {
				if hw.svga.is_enabled() {
					if h.display_mode == 2
						&& !hw.svga.display_dirty
						&& !(hw.vga.dac_dirty && hw.svga.active_bpp() == 8)
						&& hw.svga.layout_key() == h.display_svga_layout
					{
						return 0;
					}
				} else if !hw.svga.is_active_for_render()
					&& h.display_mode == 1
					&& !hw.vga.dirty
					&& !hw.vga.full_dirty
					&& !hw.vga.dac_dirty
					&& hw.vga.mode == h.display_vga_mode
					&& hw.vga.width == hdr.width
					&& hw.vga.height == hdr.height
					&& !hw.vga.prepare_if_dirty(&hw.ram, elapsed_ms)
				{
					return 0;
				}
			}
		}
	}
	let count = h.display.present(m) as u32;
	if count > 0 {
		// Display::present() consumes hw.vga.dirty via prepare_if_dirty() / take_full_dirty(),
		// so force vibe_get_framebuffer() to bypass both h.fb_mode and Vga::render_cache
		// (which matches on out.len() == w * h) without re-dirtying hw.vga.
		h.fb_mode = 0;
		h.fb.clear();
	}
	let hdr = h.display.header();
	if hdr.width > 0 && hdr.height > 0 {
		h.width = hdr.width;
		h.height = hdr.height;
	}
	h.display_dirty_invalidated = false;
	let hw = &m.board.hw;
	if hw.vga.is_s3_mmio_enabled() {
		h.display_mode = 3;
	} else if hw.svga.is_active_for_render() {
		h.display_mode = 2;
		h.display_svga_layout = hw.svga.layout_key();
	} else {
		h.display_mode = 1;
		h.display_vga_mode = hw.vga.mode;
		h.display_vga_is_text = hw.vga.is_text_mode();
	}
	count
}

/// Converts listed tiles [first, first + count) (at most 64) into the atlas in parallel and
/// returns how many it converted.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_display_convert_batch(h: *mut Host, first: u32, count: u32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_ref() else { return 0 };
	h.display.convert_batch(m, first as usize, count as usize) as u32
}

/// Converts one tile into the scratch buffer and returns (w << 16) | h, 0 outside the frame.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_display_convert_tile(h: *mut Host, tx: u32, ty: u32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_ref() else { return 0 };
	let (w, hh) = h.display.convert_tile(m, tx, ty);
	(w << 16) | hh
}

/// The next vibe_display_present lists every tile (a new canvas, a lost context).
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_display_invalidate(h: *mut Host) {
	if let Some(h) = unsafe { host(h) } {
		h.display.invalidate();
		h.display_dirty_invalidated = true;
	}
}

fn screen_dimensions(m: &Machine) -> (u32, u32) {
	let hw = &m.board.hw;
	if hw.vga.is_s3_mmio_enabled() {
		(hw.s3.width.max(1), hw.s3.height.max(1))
	} else if hw.svga.is_enabled() {
		(hw.svga.xres.max(1), hw.svga.yres.max(1))
	} else if !hw.vga.is_text_mode() && hw.vga.width > 0 && hw.vga.height > 0 {
		(hw.vga.width as u32, hw.vga.height as u32)
	} else {
		hw.vga.text_pixel_size()
	}
}

fn write_json_str(out: &mut String, s: &str) {
	out.push('"');
	let bytes = s.as_bytes();
	let mut start = 0usize;
	for (i, &b) in bytes.iter().enumerate() {
		if b == b'"' || b == b'\\' || b < 0x20 {
			if start < i {
				out.push_str(&s[start..i]);
			}
			match b {
				b'"' => out.push_str("\\\""),
				b'\\' => out.push_str("\\\\"),
				0x08 => out.push_str("\\b"),
				0x0C => out.push_str("\\f"),
				b'\n' => out.push_str("\\n"),
				b'\r' => out.push_str("\\r"),
				b'\t' => out.push_str("\\t"),
				_ => {
					use std::fmt::Write;
					let _ = write!(out, "\\u{:04x}", b);
				}
			}
			start = i + 1;
		}
	}
	if start < bytes.len() {
		out.push_str(&s[start..]);
	}
	out.push('"');
}

fn should_skip_legacy_window_scan(m: &Machine) -> bool {
	!m.cpu.sys.protected()
		|| (!m.board.hw.svga.is_enabled() && !m.board.hw.vga.is_s3_mmio_enabled() && m.board.hw.vga.is_text_mode())
		|| m.cpu.sys.long_mode()
		|| m.board.hw.ram.total_size() >= LEGACY_SCAN_RAM_LIMIT
}

/// Reads the guest's top-level window list from guest RAM (vibe_dev::guest_windows) and returns
/// its length in bytes as JSON, `{"era":"nt5.1","windows":[...]}` with the fields of
/// GuestWindowInfo (src/dos/guestWindowSync.ts), at vibe_guest_windows_json. Returns 0 when no
/// list is found, which is normal for DOS, Windows 1.x to 3.0 and the 8.1+ eras. Finding the
/// list the first time scans RAM (30 to 600 ms), so the page calls this every few seconds until
/// it succeeds; after that a call validates the cached root and walks the list (microseconds).
/// With `scan` 0 only a cached root is used.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_guest_windows(h: *mut Host, scan: u32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_mut() else { return 0 };
	if should_skip_legacy_window_scan(m) {
		h.windows_root = None;
		h.windows_json.clear();
		return 0;
	}
	let (hdr_w, hdr_h) = (h.display.header().width as i32, h.display.header().height as i32);
	let (w, hh) = if hdr_w > 0 && hdr_h > 0 {
		(hdr_w, hdr_h)
	} else {
		let (sw, sh) = screen_dimensions(m);
		(sw as i32, sh as i32)
	};
	if let Some(root) = h.windows_root
		&& (root.width != w || root.height != hh || !guest_windows::validate(&m.board.hw.ram, &root))
	{
		h.windows_root = None;
		h.last_root_scan = None;
	}
	if h.windows_root.is_none() && scan != 0 {
		h.last_root_scan = Some(Instant::now());
		if let Some(root) = guest_windows::detect(&m.board.hw.ram, w, hh, false) {
			h.windows_root = Some(root);
			m.set_host_dom_cursor_active(h.host_dom_cursor_active, h.windows_root.as_ref());
		}
	}
	let Some(root) = h.windows_root else {
		h.windows_json.clear();
		return 0;
	};
	// None means the list was caught mid-update: keep the last one
	if let Some(list) = guest_windows::enumerate(&m.board.hw.ram, &root, guest_windows::Options::default()) {
		// Reuse h.windows_json capacity directly to avoid per-poll serde_json::Value/Map allocations.
		use std::fmt::Write;
		h.windows_json.clear();
		h.windows_json.push_str("{\"era\":");
		write_json_str(&mut h.windows_json, root.era.name());
		h.windows_json.push_str(",\"windows\":[");
		for (i, wi) in list.iter().enumerate() {
			if i > 0 {
				h.windows_json.push(',');
			}
			let _ = write!(
				h.windows_json,
				"{{\"hwnd\":{},\"parent\":{},\"owner\":{},\"x\":{},\"y\":{},\"width\":{},\"height\":{},\"clientX\":{},\"clientY\":{},\"clientWidth\":{},\"clientHeight\":{},\"zOrder\":{},\"depth\":{},\"visible\":{},\"minimized\":{},\"maximized\":{},\"popup\":{},\"child\":{},\"active\":{},\"style\":{},\"exStyle\":{},\"title\":",
				wi.hwnd,
				wi.parent,
				wi.owner,
				wi.x,
				wi.y,
				wi.width,
				wi.height,
				wi.client_x,
				wi.client_y,
				wi.client_width,
				wi.client_height,
				wi.z_order,
				wi.depth,
				wi.visible,
				wi.minimized,
				wi.maximized,
				wi.popup,
				wi.child,
				wi.active,
				wi.style,
				wi.ex_style,
			);
			write_json_str(&mut h.windows_json, &wi.title);
			h.windows_json.push_str(",\"className\":");
			write_json_str(&mut h.windows_json, &wi.class_name);
			h.windows_json.push('}');
		}
		h.windows_json.push_str("]}");
	}
	h.windows_json.len() as u32
}

/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_guest_windows_json(h: *mut Host) -> *const u8 {
	unsafe { host(h) }.map(|h| h.windows_json.as_ptr()).unwrap_or(std::ptr::null())
}

/// A set 1 key: `scancode` is the make code, with 0xE000 or'ed in for extended keys (arrows,
/// right Ctrl, keypad Enter). `pressed` 0 sends the break code.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_send_key(h: *mut Host, scancode: u32, pressed: u32) {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return };
	if scancode & 0xFF00 == 0xE000 {
		m.key(0xE0);
	}
	let code = (scancode & 0x7F) as u8;
	m.key(if pressed != 0 { code } else { code | 0x80 });
}

/// Relative mouse motion routed through the unified Rust mouse engine: `x` right and `y` down
/// are relative counts since the last call, `buttons` bit 0 left, 1 right, 2 middle.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_send_mouse(h: *mut Host, x: i32, y: i32, buttons: u32) {
	let Some(h) = (unsafe { host(h) }) else { return };
	host_mouse_move_rel(h, x as f64, y as f64, buttons as u8);
}

/// Sets whether the host DOM cursor is active (1: suppress SVGA hw cursor and guest cursors)
/// or inactive (0: raw capture / Pointer Lock, restore guest cursor bitmaps and SVGA hw cursor).
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_set_host_dom_cursor_active(h: *mut Host, active: u32) {
	let Some(h) = (unsafe { host(h) }) else { return };
	h.host_dom_cursor_active = active != 0;
	let root = h.windows_root;
	let win16_target = h.guest_mouse_sync.target().filter(|t| {
		t.kind == vibe_dev::guest_mouse_sync::GuestKernelMouseKind::Win16User
	}).map(|t| t.addr);
	if let Some(m) = h.machine.as_mut() {
		if h.rust_cursor_suppression_enabled || m.mouse_engine.router.wince_mode() || (!h.host_dom_cursor_active && m.is_guest_cursor_suppressed()) {
			m.set_host_dom_cursor_active(h.host_dom_cursor_active, root.as_ref());
		} else {
			m.mouse_engine.router.host_dom_cursor_active = h.host_dom_cursor_active;
			m.board.hw.svga.set_host_dom_cursor_active(h.host_dom_cursor_active);
			m.board.bios.host_dom_cursor_active = h.host_dom_cursor_active;
		}
		if h.host_dom_cursor_active {
			if let Some(addr) = win16_target {
				let _ = m.sync_win16_display_cursor(addr);
			}
		}
	}
}

/// Enables (1) or disables (0, default) Rust-side guest RAM cursor blanking/suppression while
/// keeping SVGA hardware cursor suppression active. Used by browser workers when JS owns
/// cursor decoding and blanking for Win16/9x or NT4/2k so Rust and JS never double-blank RAM,
/// and left off by default so WinCE/ReactOS/NT3.x/DOS skip the synchronous restore RAM scan.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_set_rust_cursor_suppression(h: *mut Host, enabled: u32) {
	let Some(h) = (unsafe { host(h) }) else { return };
	h.rust_cursor_suppression_enabled = enabled != 0;
}

/// Enables (1) or disables (0) WinCE PS/2 2x-accel compensation and GPE cursor suppression mode.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_set_wince_mode(h: *mut Host, enabled: u32) {
	let Some(h) = (unsafe { host(h) }) else { return };
	if let Some(m) = h.machine.as_mut() {
		m.mouse_engine.router.set_wince_mode(enabled != 0);
	}
}

fn host_mouse_move_abs(h: &mut Host, x: f64, y: f64, buttons: u8) -> u32 {
	let Some(m) = h.machine.as_mut() else { return 0 };
	let (sw, sh) = screen_dimensions(m);
	let tx = x.clamp(0.0, (sw - 1) as f64);
	let ty = y.clamp(0.0, (sh - 1) as f64);
	let cx = (tx.round() as i32).clamp(0, (sw - 1) as i32);
	let cy = (ty.round() as i32).clamp(0, (sh - 1) as i32);
	let btn = buttons & 7;
	let prev_buttons = h.last_buttons;
	let moved = h.last_mouse != Some((cx, cy));
	let btn_changed = btn != prev_buttons;
	h.last_mouse = Some((cx, cy));
	h.last_buttons = btn;

	let is_wince = vibe_dev::display_resize::is_wince_guest(&m.board.hw);
	m.mouse_engine.router.set_wince_mode(is_wince);
	h.guest_mouse_sync.set_disabled(is_wince);

	let transport = m.mouse_transport();
	if transport.is_absolute() {
		if h.host_dom_cursor_active && !m.host_dom_cursor_active() {
			m.set_host_dom_cursor_active(true, h.windows_root.as_ref());
		}
		return m.mouse_move_abs(tx, ty, btn) as u32;
	}

	if !is_wince && (m.board.hw.svga.is_enabled() || m.board.hw.vga.is_s3_mmio_enabled() || !m.board.hw.vga.is_text_mode()) {
		let pair_hint = m.mouse_engine.modern_cursor.pair_pa().map(|pa| {
			(pa, m.mouse_engine.modern_cursor.ptr_bytes())
		});
		let modern_action = {
			let hw = &mut m.board.hw;
			h.modern_mouse_sync.sync_move_ram(
				&mut hw.ram,
				&mut hw.irq,
				hw.now_ns,
				&mut hw.usb_tablet,
				&mut hw.vmm_dev,
				cx as f64,
				cy as f64,
				sw,
				sh,
				btn,
				0.0,
				pair_hint,
			)
		};
		match modern_action {
			ModernSyncAction::VmmDevAbsolute { .. } => {
				if h.host_dom_cursor_active && !m.host_dom_cursor_active() {
					m.set_host_dom_cursor_active(true, h.windows_root.as_ref());
				}
				if btn_changed && m.board.hw.chip.aux_reporting() {
					m.board.hw.chip.push_mouse(0, 0, btn);
				}
				m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
				m.board.hw.service();
				m.cpu.sys.halted = false;
				return m.mouse_transport() as u32;
			}
			ModernSyncAction::UsbTabletAbsolute { .. } => {
				if h.host_dom_cursor_active && !m.host_dom_cursor_active() {
					m.set_host_dom_cursor_active(true, h.windows_root.as_ref());
				}
				m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
				m.board.hw.tick_usb_frame();
				m.board.hw.service();
				m.cpu.sys.halted = false;
				return m.mouse_transport() as u32;
			}
			ModernSyncAction::DirectRamWithNudge { dx, dy } => {
				if h.host_dom_cursor_active && !m.host_dom_cursor_active() {
					m.set_host_dom_cursor_active(true, h.windows_root.as_ref());
				}
				if dx != 0 || dy != 0 || btn_changed {
					// Send a single packet with the final button state so Win9x/WinME never drops a back-to-back button edge.
					m.mouse_move_rel(dx as f64, dy as f64, btn);
				}
				m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
				return m.mouse_transport() as u32;
			}
			ModernSyncAction::Fallback => {}
		}

		#[cfg(target_arch = "wasm32")]
		{
			h.guest_mouse_sync.set_clock_ms(vibe_dev::clock::wall_ms());
		}
		// Avoid scanning 1-2 GiB (or wasm32 128 MiB flat RAM of >=1 GiB / 64-bit guests) in guest_mouse_sync.
		let skip_legacy_sync = m.cpu.sys.long_mode()
			|| m.board.hw.ram.total_size() >= LEGACY_SCAN_RAM_LIMIT;
		if !skip_legacy_sync {
			match h.guest_mouse_sync.apply(&mut m.board.hw.ram, cx, cy, sw, sh) {
				SyncAction::SyncedWithNudge { dx, dy } => {
					if h.host_dom_cursor_active && !m.host_dom_cursor_active() {
						m.set_host_dom_cursor_active(true, h.windows_root.as_ref());
					}
					if dx != 0 || dy != 0 || btn_changed {
						// Send a single packet with the final button state so Win9x/WinME never drops a back-to-back button edge.
						m.mouse_move_rel(dx as f64, dy as f64, btn);
					}
					m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					return m.mouse_transport() as u32;
				}
				SyncAction::Fallback => {}
			}
		}
	}

	if moved && btn_changed {
		// Split motion and button edge on relative/fallback transports so direct clicks never drag windows.
		m.mouse_move_abs(tx, ty, prev_buttons);
		m.mouse_move_abs(tx, ty, btn) as u32
	} else {
		m.mouse_move_abs(tx, ty, btn) as u32
	}
}

fn host_mouse_move_rel(h: &mut Host, dx: f64, dy: f64, buttons: u8) -> u32 {
	let Some(m) = h.machine.as_mut() else { return 0 };
	let btn = buttons & 7;
	let prev_buttons = h.last_buttons;
	let btn_changed = btn != prev_buttons;
	h.last_buttons = btn;
	if (dx != 0.0 || dy != 0.0) && btn_changed {
		m.mouse_move_rel(dx, dy, prev_buttons);
		m.mouse_button(btn) as u32
	} else if dx == 0.0 && dy == 0.0 && btn_changed {
		m.mouse_button(btn) as u32
	} else {
		m.mouse_move_rel(dx, dy, btn) as u32
	}
}

/// Unified absolute pointer move in guest pixels `(x, y)` with button mask `buttons` (bits 0..2).
/// Returns the active `MouseTransport` code (0=None, 1=Win32kHle, 2=VBoxVmmDev, 3=VmMouse,
/// 4=UsbTablet, 5=Ps2Aux, 6=SerialMouse, 7=InPortMouse, 8=Int33).
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mouse_move_abs(h: *mut Host, x: f64, y: f64, buttons: u32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	host_mouse_move_abs(h, x, y, buttons as u8)
}

/// Unified relative mouse move `(dx, dy)` (right/down positive) with button mask `buttons`.
/// Returns the active `MouseTransport` code.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mouse_move_rel(h: *mut Host, dx: f64, dy: f64, buttons: u32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	host_mouse_move_rel(h, dx, dy, buttons as u8)
}

/// Updates the Rust mouse router's tracked guest pointer position `(x, y)` without emitting a
/// hardware packet (used when kernel-RAM sync drives PS/2 nudges so cursor suppression knows the
/// live pointer coordinates).
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mouse_set_pos(h: *mut Host, x: f64, y: f64) {
	let Some(h) = (unsafe { host(h) }) else { return };
	h.last_mouse = Some((x.round() as i32, y.round() as i32));
	if let Some(m) = h.machine.as_mut() {
		m.mouse_engine.router.set_last_pos(x, y);
	}
}

/// Unified mouse button state change (bits 0..2) without movement.
/// Returns the active `MouseTransport` code.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mouse_button(h: *mut Host, buttons: u32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let btn = (buttons as u8) & 7;
	h.last_buttons = btn;
	let Some(m) = h.machine.as_mut() else { return 0 };
	m.mouse_button(btn) as u32
}

fn host_mouse_wheel(h: &mut Host, notches: i32) -> u32 {
	let Some(m) = h.machine.as_mut() else { return 0 };
	m.mouse_wheel(notches) as u32
}

/// Unified mouse wheel notches (`notches` > 0 scrolls down toward the user).
/// Returns 1 when delivered to the active transport, 0 otherwise.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mouse_wheel(h: *mut Host, notches: i32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	host_mouse_wheel(h, notches)
}

/// Neutralizes `DISPLAY.DRV` cursor drawing for Win16/Win9x while JS decodes `CURSORSHAPE`.
/// Returns 1 when `DISPLAY.DRV` cursor drawing is neutralized, 0 otherwise.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_sync_win16_display_cursor(h: *mut Host) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_mut() else { return 0 };
	if h.host_dom_cursor_active && !m.host_dom_cursor_active() {
		m.set_host_dom_cursor_active(true, h.windows_root.as_ref());
	}
	if !m.board.hw.svga.is_enabled() && !m.board.hw.vga.is_s3_mmio_enabled() && m.board.hw.vga.is_text_mode() {
		return 0;
	}
	let (sw, sh) = screen_dimensions(m);
	if h.guest_mouse_sync.target().is_none() {
		let _ = h.guest_mouse_sync.detect(&m.board.hw.ram, sw, sh);
	}
	let Some(target) = h.guest_mouse_sync.target() else { return 0 };
	if target.kind != vibe_dev::guest_mouse_sync::GuestKernelMouseKind::Win16User {
		return 0;
	}
	m.sync_win16_display_cursor(target.addr) as u32
}

/// Returns the active `MouseTransport` code chosen by priority.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mouse_transport(h: *mut Host) -> u32 {
	unsafe { host(h) }.and_then(|h| h.machine.as_ref()).map(|m| m.mouse_transport() as u32).unwrap_or(0)
}

/// Advances native Rust guest cursor suppression (modern Windows CURSOR+ACON blanking and legacy
/// NT queue cursor hiding). Returns the byte length of `vibe_cursor_json` when a modern cursor
/// shape is known, or 0 otherwise.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_poll_cursor_suppression(h: *mut Host) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	if !h.rust_cursor_suppression_enabled {
		h.cursor_json.clear();
		return 0;
	}
	let Some(m) = h.machine.as_mut() else { return 0 };
	if h.host_dom_cursor_active && !m.host_dom_cursor_active() {
		m.set_host_dom_cursor_active(true, h.windows_root.as_ref());
	}
	if !m.board.hw.svga.is_enabled() && !m.board.hw.vga.is_s3_mmio_enabled() && m.board.hw.vga.is_text_mode() {
		h.cursor_json.clear();
		return 0;
	}
	let (sw, sh) = screen_dimensions(m);
	let skip_legacy = m.cpu.sys.long_mode() || m.board.hw.ram.total_size() >= LEGACY_SCAN_RAM_LIMIT;
	if !skip_legacy {
		if h.guest_mouse_sync.target().is_none() {
			let _ = h.guest_mouse_sync.detect(&m.board.hw.ram, sw, sh);
		}
		if let Some(target) = h.guest_mouse_sync.target() {
			if target.kind == vibe_dev::guest_mouse_sync::GuestKernelMouseKind::Win16User {
				m.poll_win16_cursor(target.addr);
				h.cursor_json.clear();
				return 0;
			}
		}
	}
	if !m.cpu.sys.protected() || !m.cpu.sys.paging() {
		h.cursor_json.clear();
		return 0;
	}
	let (w_i32, h_i32) = (sw as i32, sh as i32);
	if m.cpu.sys.long_mode() || m.board.hw.ram.total_size() >= LEGACY_SCAN_RAM_LIMIT {
		h.windows_root = None;
	} else {
		if let Some(root) = h.windows_root {
			if root.width != w_i32 || root.height != h_i32 || !guest_windows::validate(&m.board.hw.ram, &root) {
				h.windows_root = None;
				h.last_root_scan = None;
			}
		}
		if h.windows_root.is_none() {
			let now = Instant::now();
			if h.last_root_scan.is_none_or(|t| now.saturating_duration_since(t) >= ROOT_SCAN_BACKOFF) {
				h.last_root_scan = Some(now);
				if let Some(root) = guest_windows::detect(&m.board.hw.ram, w_i32, h_i32, false) {
					h.windows_root = Some(root);
					m.set_host_dom_cursor_active(h.host_dom_cursor_active, h.windows_root.as_ref());
				}
			}
		}
	}
	let root = h.windows_root;
	if let Some(shape) = m.poll_cursor_suppression(root.as_ref()) {
		// Reuse h.cursor_json capacity directly to avoid per-frame serde_json::Value/String allocations.
		use std::fmt::Write;
		h.cursor_json.clear();
		let _ = write!(h.cursor_json, "{{\"resourceId\":{},\"name\":", shape.resource_id);
		match shape.name {
			Some(name) => write_json_str(&mut h.cursor_json, name),
			None => h.cursor_json.push_str("null"),
		}
		let _ = write!(
			h.cursor_json,
			",\"hidden\":{},\"animated\":{}}}",
			shape.hidden, shape.animated
		);
		h.cursor_json.len() as u32
	} else {
		h.cursor_json.clear();
		0
	}
}

/// Pointer to the JSON produced by `vibe_poll_cursor_suppression`.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_cursor_json(h: *mut Host) -> *const u8 {
	unsafe { host(h) }.map(|h| h.cursor_json.as_ptr()).unwrap_or(std::ptr::null())
}

/// Refreshes the cached straight-alpha RGBA cursor bitmap from `MouseEngine::active_cursor_bitmap()`
/// and returns its monotonic sequence number (or 0 if no cursor bitmap is active).
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_cursor_bitmap_seq(h: *mut Host) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let bm = h.machine.as_ref().and_then(|m| m.active_cursor_bitmap());
	let seq = bm.as_ref().map(|b| b.seq as u32).unwrap_or(0);
	h.cursor_bitmap = bm;
	seq
}

/// Width in pixels of the cached cursor bitmap from the last `vibe_cursor_bitmap_seq` call.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_cursor_bitmap_width(h: *mut Host) -> u32 {
	unsafe { host(h) }.and_then(|h| h.cursor_bitmap.as_ref()).map(|b| b.width).unwrap_or(0)
}

/// Height in pixels of the cached cursor bitmap from the last `vibe_cursor_bitmap_seq` call.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_cursor_bitmap_height(h: *mut Host) -> u32 {
	unsafe { host(h) }.and_then(|h| h.cursor_bitmap.as_ref()).map(|b| b.height).unwrap_or(0)
}

/// X hotspot offset of the cached cursor bitmap from the last `vibe_cursor_bitmap_seq` call.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_cursor_bitmap_hot_x(h: *mut Host) -> i32 {
	unsafe { host(h) }.and_then(|h| h.cursor_bitmap.as_ref()).map(|b| b.hot_x).unwrap_or(0)
}

/// Y hotspot offset of the cached cursor bitmap from the last `vibe_cursor_bitmap_seq` call.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_cursor_bitmap_hot_y(h: *mut Host) -> i32 {
	unsafe { host(h) }.and_then(|h| h.cursor_bitmap.as_ref()).map(|b| b.hot_y).unwrap_or(0)
}

/// Pointer to the straight-alpha RGBA pixel buffer cached by `vibe_cursor_bitmap_seq`.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_cursor_bitmap_ptr(h: *mut Host) -> *const u8 {
	unsafe { host(h) }
		.and_then(|h| h.cursor_bitmap.as_ref())
		.map(|b| b.rgba.as_ptr())
		.unwrap_or(std::ptr::null())
}

/// Byte length of the straight-alpha RGBA pixel buffer cached by `vibe_cursor_bitmap_seq`.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_cursor_bitmap_len(h: *mut Host) -> u32 {
	unsafe { host(h) }
		.and_then(|h| h.cursor_bitmap.as_ref())
		.map(|b| b.rgba.len() as u32)
		.unwrap_or(0)
}

/// Returns 1 when any guest cursor suppressor has actively blanked or hidden the guest software
/// cursor (or the guest is in text mode where no software pointer is painted), else 0.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_is_guest_cursor_suppressed(h: *mut Host) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_ref() else { return 0 };
	let suppressed = m.is_guest_cursor_suppressed()
		|| (m.board.hw.vga.is_s3_mmio_enabled() && h.host_dom_cursor_active)
		|| (!m.board.hw.svga.is_enabled() && !m.board.hw.vga.is_s3_mmio_enabled() && m.board.hw.vga.is_text_mode());
	if suppressed { 1 } else { 0 }
}

/// 1 when any guest mouse transport (PS/2 AUX, SerialMouse, InPort, USB Tablet, VBoxVmmDev,
/// win32k HRT) is active and listening, else 0.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mouse_reporting(h: *mut Host) -> u32 {
	unsafe { host(h) }
		.and_then(|h| h.machine.as_ref())
		.map(|m| {
			let tr = m.mouse_transport();
			(!matches!(tr, vibe_dev::mouse::MouseTransport::None | vibe_dev::mouse::MouseTransport::Int33)) as u32
		})
		.unwrap_or(0)
}

/// Address of guest physical RAM in this module's memory (contiguous), for the page's readers
/// and writers of guest kernel state (src/dos/guestMouseSync.ts, guestCursorState.ts) that run
/// on a Uint8Array view of it; 0 before a restore. The view must be rebuilt when memory grows.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_ram_ptr(h: *mut Host) -> u32 {
	unsafe { host(h) }.and_then(|h| h.machine.as_ref()).map(|m| m.board.hw.ram.as_ptr() as usize as u32).unwrap_or(0)
}

/// Guest RAM size in bytes (f64: 4 GiB does not fit an i32).
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_ram_len(h: *mut Host) -> f64 {
	unsafe { host(h) }.and_then(|h| h.machine.as_ref()).map(|m| m.board.hw.ram.len() as f64).unwrap_or(0.0)
}

/// Total configured guest RAM size in bytes (flat + sparse `ChunkedRam`), for threshold checks
/// such as `LEGACY_SCAN_RAM_LIMIT`. Keep `vibe_ram_len` as the flat slice length for `Uint8Array` views.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_ram_total_len(h: *mut Host) -> f64 {
	unsafe { host(h) }.and_then(|h| h.machine.as_ref()).map(|m| m.board.hw.ram.total_size() as f64).unwrap_or(0.0)
}

/// One CPU register the cursor readers need: 0 CR0, 1 CR3, 2 CR4, 3 EIP (low 32 bits of RIP),
/// 4 LDTR base. Returned as f64 so values above 2^31 stay positive in JS.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_cpu_reg(h: *mut Host, which: u32) -> f64 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_ref()) else { return 0.0 };
	let sys = &m.cpu.sys;
	(match which {
		0 => sys.cr0,
		1 => sys.cr3,
		2 => sys.cr4,
		3 => m.cpu.rip & 0xFFFF_FFFF,
		4 => sys.ldtr.base & 0xFFFF_FFFF,
		_ => 0,
	}) as f64
}

/// Takes the CPU out of HLT so input queued or written to guest RAM is handled this slice.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_wake(h: *mut Host) {
	if let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) {
		m.cpu.sys.halted = false;
	}
}

/// The PS/2 mouse protocol the 8042 speaks: 0 (3-byte packets) or 3 (IntelliMouse, 4-byte packets
/// with a wheel byte). `id` 0 or 3 sets it, anything else only reads it.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mouse_protocol(h: *mut Host, id: u32) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return 0 };
	if id == 0 || id == 3 {
		m.board.hw.chip.set_aux_device_id(id as u8);
	}
	m.board.hw.chip.aux_device_id() as u32
}

/// Input state for diagnostics: bits 0-7 bytes in the 8042 queue, 8-15 of them from the mouse,
/// 16-23 the slave 8259's IMR, 24-31 the 8042 command byte.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_input_state(h: *mut Host) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_ref()) else { return 0 };
	let chip = &m.board.hw.chip;
	let (all, aux) = chip.kbd_queue_len();
	(all.min(255) as u32) | ((aux.min(255) as u32) << 8) | ((chip.pic[1].imr as u32) << 16) | ((chip.kbd_command as u32) << 24)
}

/// More input diagnostics: bits 0-7 master 8259 IMR, 8-15 master IRR, 16-23 slave IRR, 24-31
/// slave ISR; and in vibe_input_state3 the master ISR (0-7) and whether the CPU has IF set (8).
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_input_state2(h: *mut Host) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_ref()) else { return 0 };
	let p = &m.board.hw.chip.pic;
	(p[0].imr as u32) | ((p[0].irr as u32) << 8) | ((p[1].irr as u32) << 16) | ((p[1].isr as u32) << 24)
}

/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_input_state3(h: *mut Host) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_ref()) else { return 0 };
	(m.board.hw.chip.pic[0].isr as u32) | ((((m.cpu.rflags >> 9) & 1) as u32) << 8)
}

/// Sets the host display size the guest's EDID, dynamic VBE modes (0x160, 0x161), and VMMDev
/// report, matching the TS engine's requestDisplayResize; returns (w << 16) | h as aligned.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_request_display_resize(h: *mut Host, width: u32, height: u32) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return 0 };
	let (w, hh) = m.request_display_resize(width, height);
	(w << 16) | hh
}

/// Returns 1 while a live SVGA or planar VGA display resize batch is in flight, else 0.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_is_display_resize_active(h: *mut Host) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_ref()) else { return 0 };
	(m.board.display_resize.is_active() || m.board.win30_display_resize.is_active()) as u32
}

/// Drains one queued guest-to-host app launch ID (from port 0x51A or CPUID 0x40000099) into
/// `out_ptr[..max_len]` as UTF-8 bytes and returns the byte count (0 when the queue is empty).
///
/// # Safety
/// `h` from vibe_create_machine; `out_ptr` valid for `max_len` bytes when `max_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_take_host_launch(h: *mut Host, out_ptr: *mut u8, max_len: u32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(app_id) = h.host_launches.pop_front() else {
		return 0;
	};
	if out_ptr.is_null() || max_len == 0 {
		return 0;
	}
	let bytes = app_id.as_bytes();
	let n = bytes.len().min(max_len as usize);
	unsafe {
		std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_ptr, n);
	}
	n as u32
}

/// Drains one queued real guest HWND sync/destroy event (written to port 0x51C) into
/// `out_ptr[..16]` as a 16-byte little-endian packet:
/// `[magic=0x56, ver=1, opcode, flags, hwnd:u32, client_x:i16, client_y:i16, client_w:u16, client_h:u16]`.
/// Returns 16 when a packet was written, or 0 when the queue is empty or `max_len < 16`.
///
/// # Safety
/// `h` from vibe_create_machine; `out_ptr` valid for `max_len` bytes when `max_len >= 16`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_take_hwnd_sync(h: *mut Host, out_ptr: *mut u8, max_len: u32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	if let Some(m) = h.machine.as_mut() {
		if m.board.hw.has_pending_hwnd_sync() {
			for ev in m.board.hw.take_hwnd_syncs() {
				h.hwnd_syncs.push_back(ev);
			}
		}
	}
	if out_ptr.is_null() || max_len < 16 {
		return 0;
	}
	let Some(ev) = h.hwnd_syncs.pop_front() else {
		return 0;
	};
	let mut pkt = [0u8; 16];
	pkt[0] = 0x56;
	pkt[1] = 1;
	pkt[2] = ev.opcode;
	pkt[3] = ev.flags;
	pkt[4..8].copy_from_slice(&ev.hwnd.to_le_bytes());
	pkt[8..10].copy_from_slice(&ev.client_x.to_le_bytes());
	pkt[10..12].copy_from_slice(&ev.client_y.to_le_bytes());
	pkt[12..14].copy_from_slice(&ev.client_w.to_le_bytes());
	pkt[14..16].copy_from_slice(&ev.client_h.to_le_bytes());
	unsafe {
		std::ptr::copy_nonoverlapping(pkt.as_ptr(), out_ptr, 16);
	}
	16
}

/// Mouse wheel notches through the unified mouse engine, `notches` > 0 scrolling down
/// (toward the user). Returns 0 when the active transport does not support wheel input.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_send_wheel(h: *mut Host, notches: i32, _buttons: u32) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	host_mouse_wheel(h, notches)
}

/// The text screen as ASCII lines when the guest is in a text mode (empty otherwise); returns a
/// pointer to vibe_text_len bytes, valid until the next call.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_text_screen(h: *mut Host) -> *const u8 {
	let Some(h) = (unsafe { host(h) }) else { return std::ptr::null() };
	match h.machine.as_ref() {
		Some(m) if m.board.hw.vga.is_text_mode() && !m.board.hw.svga.is_enabled() && !m.board.hw.vga.is_s3_mmio_enabled() => {
			h.text = m.text_screen();
		}
		_ => h.text.clear(),
	}
	h.text.as_ptr()
}

/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_text_len(h: *mut Host) -> usize {
	unsafe { host(h) }.map(|h| h.text.len()).unwrap_or(0)
}

/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_last_error(h: *mut Host) -> *const u8 {
	unsafe { host(h) }.map(|h| h.error.as_ptr()).unwrap_or(std::ptr::null())
}

/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_last_error_len(h: *mut Host) -> usize {
	unsafe { host(h) }.map(|h| h.error.len()).unwrap_or(0)
}

/// The message of the last Rust panic (the instance traps right after it), or an empty string.
#[unsafe(no_mangle)]
pub extern "C" fn vibe_panic_message() -> *const u8 {
	PANIC.with(|p| p.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn vibe_panic_message_len() -> usize {
	PANIC.with(|p| p.borrow().len())
}

// ---- win32k.sys HRT (vibe-dev win32k_hle.rs): the per-VM guest kernel HRT setting ----

thread_local! {
	static WIN32K_BUF: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn win32k_buf(bytes: Vec<u8>) -> u32 {
	let len = bytes.len() as u32;
	WIN32K_BUF.with(|b| *b.borrow_mut() = bytes);
	len
}

/// Turns the win32k traps on (1) or off (0, the guest's own bytes go back).
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_win32k_enable(h: *mut Host, on: u32) {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return };
	m.board.win32k.set_enabled(&mut m.board.hw, on != 0);
}

/// Kill switch per group: 0 pointer (EngSetPointerShape, EngMovePointer), 1 raw input
/// (ProcessMouseInput, ProcessKeyboardInput), 2 GDI blits.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_win32k_set_group(h: *mut Host, group: u32, on: u32) {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return };
	let g = match group {
		0 => vibe_dev::win32k_hle::Group::Cursor,
		1 => vibe_dev::win32k_hle::Group::Input,
		_ => vibe_dev::win32k_hle::Group::Gdi,
	};
	m.board.win32k.set_group_enabled(&mut m.board.hw, g, on != 0);
}

/// Differential mode: drawing traps run the guest code too and compare its bytes with theirs.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_win32k_set_diff(h: *mut Host, on: u32) {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return };
	m.board.win32k.diff = on != 0;
}

/// The traps as JSON (`{"enabled","diff","base","traps":[{name,group,enabled,installed,active,
/// calls,declines,va,diffChecks,diffMismatches}]}`); returns its length, the bytes at
/// vibe_win32k_buffer.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_win32k_status(h: *mut Host) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_ref()) else { return 0 };
	win32k_buf(m.board.win32k.status_json().into_bytes())
}

/// The pointer win32k shows while its software pointer is trapped: 32 header bytes (u32 visible,
/// i32 x, i32 y, u32 serial, u32 width, u32 height, i32 hotX, i32 hotY, little endian) and
/// width * height * 4 bytes of straight RGBA. Width is 0 when no shape is to be drawn (hidden,
/// blank, or the guest's sprite shows it). Returns the length, the bytes at vibe_win32k_buffer.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_win32k_cursor(h: *mut Host) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_ref()) else { return 0 };
	let w = &m.board.win32k;
	let c = w.cursor();
	let shape = c.shape.as_ref().filter(|s| c.visible && !s.empty && w.is_pointer_trapped());
	// Reuse WIN32K_BUF capacity directly to avoid per-call Vec allocation for cursor RGBA frames.
	WIN32K_BUF.with(|b| {
		let mut out = b.borrow_mut();
		out.clear();
		out.reserve(32 + shape.map(|s| s.rgba.len()).unwrap_or(0));
		for v in [c.visible as u32, c.x as u32, c.y as u32, c.serial] {
			out.extend_from_slice(&v.to_le_bytes());
		}
		match shape {
			Some(s) => {
				for v in [s.width, s.height, s.hot_x as u32, s.hot_y as u32] {
					out.extend_from_slice(&v.to_le_bytes());
				}
				out.extend_from_slice(&s.rgba);
			}
			None => out.extend_from_slice(&[0u8; 16]),
		}
		out.len() as u32
	})
}

/// Address of the bytes vibe_win32k_status and vibe_win32k_cursor produced.
#[unsafe(no_mangle)]
pub extern "C" fn vibe_win32k_buffer() -> *const u8 {
	WIN32K_BUF.with(|b| b.borrow().as_ptr())
}

/// The pointer at (x, y) with `buttons` (bit 0 left, 1 right, 2 middle) and a wheel delta in
/// WHEEL_DELTA units, through win32k's raw input. 0 when that path is not armed; the page then
/// sends PS/2 motion with vibe_send_mouse.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_win32k_mouse(h: *mut Host, x: i32, y: i32, buttons: u32, wheel: i32) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return 0 };
	m.mouse_abs(x, y, buttons as u8, wheel) as u32
}

/// Scratch buffer (MIC_BUF_CAP i16 samples) into which the worker copies mono Int16 PCM before
/// calling vibe_push_mic_pcm.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mic_buf_ptr(h: *mut Host) -> *mut i16 {
	unsafe { host(h) }.map(|h| h.mic_buf.as_mut_ptr()).unwrap_or(std::ptr::null_mut())
}

/// Feeds `samples` mono signed 16-bit PCM frames (previously written at vibe_mic_buf_ptr) at
/// `sample_rate` Hz into the guest SB16 ADC ring buffer.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_push_mic_pcm(h: *mut Host, samples: u32, sample_rate: u32) {
	let Some(h) = (unsafe { host(h) }) else { return };
	let n = (samples as usize).min(h.mic_buf.len());
	if n == 0 {
		return;
	}
	if let Some(m) = h.machine.as_mut() {
		m.push_mic_pcm(&h.mic_buf[..n], sample_rate);
	}
}

/// 1 while the guest has an active unpaused SB16 ADC DMA recording transfer, else 0.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_is_audio_recording(h: *mut Host) -> u32 {
	unsafe { host(h) }.and_then(|h| h.machine.as_ref()).map(|m| m.is_audio_recording() as u32).unwrap_or(0)
}

/// Mixes up to 16384 stereo frames of SB16 DMA/DAC, OPL3 FM, and PC speaker audio into
/// `out_ptr` (`frames * 2` interleaved `f32` samples) at `sample_rate` Hz and returns the
/// frame count rendered.
///
/// # Safety
/// `h` from vibe_create_machine; `out_ptr` is valid for at least `min(frames, 16384) * 2` floats.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mix_audio_samples(h: *mut Host, out_ptr: *mut f32, frames: u32, sample_rate: f64) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return 0 };
	if out_ptr.is_null() || frames == 0 {
		return 0;
	}
	let clamped = (frames as usize).min(16_384);
	let samples = m.mix_audio_samples(clamped, sample_rate);
	let copy_frames = (samples.len() / 2).min(clamped);
	if copy_frames > 0 {
		unsafe { std::ptr::copy_nonoverlapping(samples.as_ptr(), out_ptr, copy_frames * 2) };
	}
	copy_frames as u32
}

/// Companion to `vibe_mix_audio_samples` that preserves its ABI while reporting whether any mixed
/// sample is non-zero and finite. Returns `(frames << 1) | non_zero`.
///
/// # Safety
/// `h` from vibe_create_machine; `out_ptr` is valid for at least `min(frames, 16384) * 2` floats.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_mix_audio_samples_nonzero(
	h: *mut Host,
	out_ptr: *mut f32,
	frames: u32,
	sample_rate: f64,
) -> u32 {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return 0 };
	if out_ptr.is_null() || frames == 0 {
		return 0;
	}
	let clamped = (frames as usize).min(16_384);
	let samples = m.mix_audio_samples(clamped, sample_rate);
	let copy_frames = (samples.len() / 2).min(clamped);
	if copy_frames == 0 {
		return 0;
	}
	let count = copy_frames * 2;
	let slice = &samples[..count];
	let non_zero = slice.iter().any(|&s| s != 0.0 && s.is_finite());
	if non_zero {
		unsafe { std::ptr::copy_nonoverlapping(slice.as_ptr(), out_ptr, count) };
	}
	((copy_frames as u32) << 1) | (non_zero as u32)
}

/// Pops the oldest transmitted Ethernet frame from the guest NIC into `out_ptr`.
/// Returns the frame length on success, `0` when no frame is queued, `-1` if `h` is invalid or
/// no machine is loaded, or `-frame_len` if `out_ptr` is null or `max_len` is too small (leaving
/// the frame queued so the caller can allocate and retry).
///
/// # Safety
/// `h` from vibe_create_machine; when non-null, `out_ptr` points to `max_len` writable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_net_poll_tx(h: *mut Host, out_ptr: *mut u8, max_len: usize) -> i32 {
	let Some(h) = (unsafe { host(h) }) else { return -1 };
	let Some(m) = h.machine.as_mut() else { return -1 };
	let next_len = if let Some(f) = m.board.hw.e1000.tx_frames.first() {
		f.len()
	} else if let Some(f) = m.board.hw.ne2000.tx_frames.first() {
		f.len()
	} else {
		return 0;
	};
	if out_ptr.is_null() || max_len < next_len {
		return -(next_len as i32);
	}
	let Some(frame) = m.poll_net_tx() else {
		return 0;
	};
	unsafe {
		std::ptr::copy_nonoverlapping(frame.as_ptr(), out_ptr, frame.len());
	}
	frame.len() as i32
}

/// Pushes an inbound Ethernet frame into the active guest NIC (E1000 or NE2000).
/// Returns `1` if accepted, `0` if dropped (ring full or RX disabled), or `-1` on invalid input.
///
/// # Safety
/// `h` from vibe_create_machine; `data` points to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_net_push_rx(h: *mut Host, data: *const u8, len: usize) -> i32 {
	let Some(h) = (unsafe { host(h) }) else { return -1 };
	if data.is_null() || len == 0 {
		return -1;
	}
	let Some(m) = h.machine.as_mut() else { return -1 };
	let frame = unsafe { std::slice::from_raw_parts(data, len) };
	i32::from(m.push_net_rx(frame))
}

// ---------------------------------------------------------------------------
// DevTools Profiler & Debugger C ABI (zero overhead when disabled)
// ---------------------------------------------------------------------------

/// Enables or disables the low-overhead sampling profiler.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_set_enabled(h: *mut Host, enabled: u32) {
	if let Some(h) = unsafe { host(h) } {
		if let Some(m) = h.machine.as_mut() {
			m.profiler.set_enabled(enabled != 0);
		}
	}
}

/// Starts or stops timeline recording inside the profiler.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_set_recording(h: *mut Host, recording: u32) {
	if let Some(h) = unsafe { host(h) } {
		if let Some(m) = h.machine.as_mut() {
			m.profiler.set_recording(recording != 0);
		}
	}
}

/// Clears all recorded PC samples, timeline entries, and HRT counters.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_reset(h: *mut Host) {
	if let Some(h) = unsafe { host(h) } {
		if let Some(m) = h.machine.as_mut() {
			m.profiler.reset();
		}
	}
}

/// Scans guest physical RAM for PE/NE modules and export symbols.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_scan_modules(h: *mut Host) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_mut() else { return 0 };
	m.profiler.scan_guest_modules(&mut m.board) as u32
}

/// Returns JSON for the Performance timeline and Heat Map tabs in `h.text`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_get_profile_json(h: *mut Host, out_len: *mut u32) -> *const u8 {
	let Some(h) = (unsafe { host(h) }) else { return std::ptr::null() };
	let Some(m) = h.machine.as_mut() else { return std::ptr::null() };
	h.text = m.profiler.profile_json(&m.cpu, &mut m.board, m.total_instructions);
	if !out_len.is_null() {
		unsafe { *out_len = h.text.len() as u32 };
	}
	h.text.as_ptr()
}

/// Returns JSON for the Debugger tab (registers, flags, disassembly, hex dump, stack, breakpoints).
/// Pass `mem_addr = u64::MAX` to default the hex dump to CS:EIP.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_get_debugger_json(
	h: *mut Host,
	mem_addr: u64,
	out_len: *mut u32,
) -> *const u8 {
	let Some(h) = (unsafe { host(h) }) else { return std::ptr::null() };
	let Some(m) = h.machine.as_mut() else { return std::ptr::null() };
	let addr = if mem_addr == u64::MAX { None } else { Some(mem_addr) };
	h.text = m.profiler.debugger_json(&mut m.cpu, &mut m.board, m.total_instructions, addr);
	if !out_len.is_null() {
		unsafe { *out_len = h.text.len() as u32 };
	}
	h.text.as_ptr()
}

/// Adds a linear PC breakpoint.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_bp_add(h: *mut Host, addr: u32) {
	if let Some(h) = unsafe { host(h) } {
		if let Some(m) = h.machine.as_mut() {
			m.profiler.add_breakpoint(addr as u64);
		}
	}
}

/// Removes a linear PC breakpoint.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_bp_remove(h: *mut Host, addr: u32) {
	if let Some(h) = unsafe { host(h) } {
		if let Some(m) = h.machine.as_mut() {
			m.profiler.remove_breakpoint(addr as u64);
		}
	}
}

/// Clears all breakpoints.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_bp_clear(h: *mut Host) {
	if let Some(h) = unsafe { host(h) } {
		if let Some(m) = h.machine.as_mut() {
			m.profiler.clear_breakpoints();
		}
	}
}

/// Records a host VGA/SVGA frame presentation duration in milliseconds.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_record_present_ms(h: *mut Host, ms: f64) {
	if let Some(h) = unsafe { host(h) } {
		if let Some(m) = h.machine.as_mut() {
			m.profiler.record_vga_present_ms(ms);
		}
	}
}

/// Pauses or resumes the profiler's debugger pause flag.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_set_paused(h: *mut Host, paused: u32) {
	if let Some(h) = unsafe { host(h) } {
		if let Some(m) = h.machine.as_mut() {
			m.profiler.paused = paused != 0;
			if paused == 0 {
				m.profiler.hit_breakpoint = None;
			}
		}
	}
}

/// Returns 1 if the debugger is paused (manually or by hitting a breakpoint).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_profiler_is_paused(h: *mut Host) -> u32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_ref() else { return 0 };
	u32::from(m.profiler.paused)
}

// ================================================================================================
// Shared-memory x86-to-WASM Dynamic Block JIT C ABI
// ================================================================================================

/// Returns the linear-memory pointer to `Host.jit.state` (`JitState`), refreshed for direct
/// sharing with dynamically compiled `WebAssembly.Module` block batches.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_state_ptr(h: *mut Host) -> *mut jit_emit::JitState {
	let Some(h) = (unsafe { host(h) }) else { return std::ptr::null_mut() };
	h.jit.refresh_ptrs();
	&mut h.jit.state
}

/// Copies segment bases and limits into `JitState` for PM16, V86, and 16-bit real mode;
/// zeroes ES/CS/SS/DS bases for flat 32-bit protected mode.
fn sync_in_seg_bases(
	state: &mut jit_emit::JitState,
	cpu: &vibe_cpu::Cpu,
	pm16: bool,
	v86: bool,
	protected: bool,
) {
	if pm16 || v86 || !protected {
		state.es_base = cpu.seg[0].base as u32;
		state.cs_base = cpu.seg[1].base as u32;
		state.ss_base = cpu.seg[2].base as u32;
		state.ds_base = cpu.seg[3].base as u32;
		for i in 0..4 {
			state.seg_limit[i] = if pm16 { cpu.seg[i].limit } else { u32::MAX };
		}
		state.ss_sel = cpu.seg[2].selector as u32;
	} else {
		state.cs_base = 0;
		state.ds_base = 0;
		state.ss_base = 0;
		state.es_base = 0;
		state.ss_sel = 0;
	}
}

/// Snapshots guest CPU registers and memory pointers into `Host.jit.state`.
/// Returns 1 if the CPU is currently in a JIT-eligible mode (32-bit flat protected mode,
/// PM16, paged V86, or 16-bit real mode), 0 otherwise (2 when remapped pages are pending).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_sync_in(h: *mut Host) -> i32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_ref() else { return 0 };
	if m.cpu.sys.inhibit || ((m.cpu.rflags & 0x200) != 0 && m.board.hw.chip.has_pending_irq()) {
		h.jit.state.mode_flags = 0;
		return 0;
	}
	let v86 = (m.cpu.rflags & 0x20000) != 0;
	let paging = m.cpu.sys.paging();
	if m.cpu.sys.halted
		|| m.cpu.sys.long_mode()
		|| (m.cpu.rflags & 0x100) != 0
		|| (v86 && !paging)
		|| m.board.hw.powered_off
		|| m.board.hw.reset_requested
	{
		h.jit.state.mode_flags = 0;
		return 0;
	}
	let protected = m.cpu.sys.protected();
	let is32 = m.cpu.mode.bitness() == 32;
	// Paged (winme) and unpaged (win31, requires A20) 16-bit protected mode.
	// Requires CPL=3, 16-bit CS/SS (!big), base <= u32::MAX, present (0x80), and expand-up.
	let pm16 = protected
		&& !is32
		&& !v86
		&& !m.cpu.seg[1].big
		&& !m.cpu.seg[2].big
		&& (paging || m.board.hw.chip.a20)
		&& m.cpu.sys.cpl == 3
		&& (0..4).all(|i| {
			let attr = m.cpu.sys.seg_attr[i];
			m.cpu.seg[i].base <= u32::MAX as u64
				&& (attr & 0x80) != 0
				&& (attr & 0x1C) != 0x14
		});
	// Allow 16-bit real mode once straddling unpaged SMC writes and MODE_A20 keying are fixed,
	// but reject unreal/big-real mode where CR0.PE==0 with 32-bit CS/SS or CS.base != CS.sel << 4.
	let real16 = !protected
		&& !is32
		&& !v86
		&& !paging
		&& !m.cpu.seg[1].big
		&& !m.cpu.seg[2].big
		&& m.cpu.seg[1].base == ((m.cpu.seg[1].selector as u64) << 4);
	if (!protected && !real16) || (v86 && is32) || (protected && !is32 && !pm16 && !(v86 && paging)) {
		h.jit.state.mode_flags = 0;
		return 0;
	}
	if is32 && (m.cpu.seg[1].base != 0 || m.cpu.seg[2].base != 0 || m.cpu.seg[3].base != 0 || m.cpu.seg[0].base != 0) {
		h.jit.state.mode_flags = 0;
		return 0;
	}
	let cr3 = m.cpu.sys.cr3 as u32;
	// Reuse the software TLB across JIT slices while vibe-cpu's tlb_flush_seq, CR3, and
	// paging/CPL/WP/PGE mode bits are unchanged. Keep CR4.PGE == 0 guests on full flush_tlb().
	let pge = (m.cpu.sys.cr4 & 0x80) != 0;
	let pae = (m.cpu.sys.cr4 & 0x20) != 0;
	let tlb_seq = m.cpu.sys.tlb_flush_seq();
	let global_seq = m.cpu.sys.global_flush_seq();
	let tlb_mode = (paging as u32)
		| ((pae as u32) << 1)
		| (((m.cpu.sys.cpl == 3) as u32) << 2)
		| ((((m.cpu.sys.cr0 & 0x10000) != 0) as u32) << 3)
		| ((pge as u32) << 4);
	// Only paging/PAE/WP/PGE changes require a full flush; CPL==3 flips (bit 2) reuse a
	// separate (cr3, tlb_mode) bank while tlb_flush_seq and global_flush_seq are unchanged.
	let mode_geom_changed = h.jit.last_tlb_mode == 0xFFFF_FFFF || ((tlb_mode ^ h.jit.last_tlb_mode) & !0x4) != 0;
	if tlb_seq != h.jit.last_tlb_flush_seq || global_seq != h.jit.last_global_flush_seq || mode_geom_changed {
		if paging {
			// Catch WinCE slot-0 unmaps/unparks caused by MOV CR3 executed in vibe-cpu interpreter;
			// without this, DDI.DLL (0x77b000/0x778000) stays stale-parked and recompiles in a loop.
			h.jit.collect_remapped_pages_for_cr3(&m.board.hw.ram, cr3);
		}
		if pge && global_seq == h.jit.last_global_flush_seq && tlb_mode == h.jit.last_tlb_mode {
			h.jit.flush_tlb_nonglobal();
		} else if tlb_mode == h.jit.last_tlb_mode {
			h.jit.flush_tlb_same_cr3(&m.board.hw.ram, cr3, paging, pae);
		} else {
			h.jit.flush_tlb();
		}
		h.jit.last_tlb_flush_seq = tlb_seq;
		h.jit.last_global_flush_seq = global_seq;
		h.jit.last_cr3 = cr3;
		h.jit.last_tlb_mode = tlb_mode;
	} else if cr3 != h.jit.last_cr3 || tlb_mode != h.jit.last_tlb_mode {
		h.jit.switch_tlb_bank(cr3, tlb_mode);
	}
	h.jit.refresh_ptrs();
	for i in 0..8 {
		h.jit.state.gpr[i] = m.cpu.gpr[i] as u32;
	}
	h.jit.state.eip = m.cpu.rip as u32;
	h.jit.state.eflags = m.cpu.rflags as u32;
	h.jit.state.executed = 0;
	h.jit.state.exit_reason = jit_emit::EXIT_BUDGET;
	h.jit.state.miss_va = 0;
	h.jit.state.irq_pending = (m.board.hw.chip.has_pending_irq()
		|| (m.board.hw.lapic.is_enabled() && m.board.hw.lapic.irr.iter().any(|&w| w != 0))) as u32;
	h.jit.state.ram_base = m.board.hw.ram.as_ptr() as u32;
	h.jit.state.ram_len = m.board.hw.ram.len() as u32;
	h.jit.state.cr0 = m.cpu.sys.cr0 as u32;
	h.jit.state.cr2 = m.cpu.sys.cr2 as u32;
	h.jit.state.cr3 = cr3;
	sync_in_seg_bases(&mut h.jit.state, &m.cpu, pm16, v86, protected);
	h.jit.state.v86_seg_dirty = 0;
	h.jit.state.fs_base = m.cpu.seg[4].base as u32;
	h.jit.state.gs_base = m.cpu.seg[5].base as u32;
	h.jit.state.fs_sel = m.cpu.seg[4].selector as u32;
	h.jit.state.gs_sel = m.cpu.seg[5].selector as u32;
	h.jit.state.cs_sel = m.cpu.seg[1].selector as u32;
	h.jit.state.es_sel = m.cpu.seg[0].selector as u32;
	h.jit.state.ds_sel = m.cpu.seg[3].selector as u32;
	for i in 0..8 {
		let v = m.cpu.fpu.xmm[i];
		h.jit.state.xmm[i] = [
			v as u32,
			(v >> 32) as u32,
			(v >> 64) as u32,
			(v >> 96) as u32,
		];
	}
	// Refresh GDT physical page watch set on GDTR, CR3, or TLB flush changes and evict any
	// pre-existing writable TLB slots so WinCE 4.20 GDT rewrites (0x80bd7140) always trap.
	// Skip in real mode so default GDTR base 0 never write-protects the IVT/BDA page.
	if protected {
		let gdtr_base = m.cpu.sys.gdtr.base;
		let gdtr_limit = m.cpu.sys.gdtr.limit;
		let pae = (m.cpu.sys.cr4 & 0x20) != 0;
		if gdtr_base != h.jit.gdt_base_cached
			|| gdtr_limit != h.jit.gdt_limit_cached as u32
			|| cr3 != h.jit.gdt_cr3_cached
			|| tlb_seq != h.jit.gdt_tlb_seq_cached
		{
			h.jit.gdt_pages.clear();
			h.jit.invalidate_seg_cache();
			h.jit.gdt_base_cached = gdtr_base;
			h.jit.gdt_limit_cached = gdtr_limit as u16;
			h.jit.gdt_cr3_cached = cr3;
			h.jit.gdt_tlb_seq_cached = tlb_seq;
			let mut va = gdtr_base as u32 & !0xFFF;
			let end_va = (gdtr_base as u32).saturating_add(gdtr_limit as u32) & !0xFFF;
			loop {
				if let Some((phys, _)) = jit_emit::JitContext::translate_page_ro(&m.board.hw.ram, cr3, va, paging, pae, false, false) {
					h.jit.protect_gdt_page(&m.board.hw.ram, phys);
				}
				if va >= end_va || va == 0xFFFF_F000 { break; }
				va = va.wrapping_add(0x1000);
			}
		}
		let read_gdt_desc = |sel: u16| -> Option<u64> {
			if (sel & 4) != 0 || (sel & !7) == 0 || (sel & !7) as u32 + 7 > gdtr_limit as u32 { return None; }
			let lin = (gdtr_base as u32).wrapping_add((sel & !7) as u32);
			let mut b = [0u8; 8];
			for i in 0..8u32 {
				let a = lin.wrapping_add(i);
				let (phys, _) = jit_emit::JitContext::translate_page_ro(&m.board.hw.ram, cr3, a, paging, pae, false, false)?;
				if !m.board.hw.ram.read_phys((phys as u64) + ((a & 0xFFF) as u64), &mut b[i as usize..=i as usize]) { return None; }
			}
			Some(u64::from_le_bytes(b))
		};
		let desc_base_of = |d: u64| -> u64 {
			((d >> 16) & 0xFFFF) | (((d >> 32) & 0xFF) << 16) | (((d >> 56) & 0xFF) << 24)
		};
		let desc_limit_of = |d: u64| -> u32 {
			let raw = ((d & 0xFFFF) | (((d >> 48) & 0xF) << 16)) as u32;
			if (d & (1u64 << 55)) != 0 { (raw << 12) | 0xFFF } else { raw }
		};
		let desc_attr_of = |d: u64| -> u16 {
			(((d >> 40) & 0xFF) | (((d >> 52) & 0xF) << 8)) as u16
		};
		if !h.jit.gdt_thrash_pages.is_empty() {
			h.jit.invalidate_seg_cache();
		} else {
			let fs_sel = m.cpu.seg[4].selector;
			if let Some(d) = read_gdt_desc(fs_sel) {
				if desc_base_of(d) == m.cpu.seg[4].base
					&& desc_limit_of(d) == m.cpu.seg[4].limit
					&& (desc_attr_of(d) & 0x0FFE) == (m.cpu.sys.seg_attr[4] & 0x0FFE)
				{
					if h.jit.fs_cur.valid && h.jit.fs_cur.sel != fs_sel {
						h.jit.fs_alt = h.jit.fs_cur;
					}
					h.jit.fs_cur = jit_emit::CachedSegDesc {
						sel: fs_sel, base: m.cpu.seg[4].base, limit: m.cpu.seg[4].limit,
						attr: m.cpu.sys.seg_attr[4], desc: d, valid: true,
					};
				} else {
					// GDT slot was rewritten in-place before `pop fs` reloaded `seg[4].base` (WinCE 4.20 0x80bd7140).
					h.jit.fs_cur.valid = false;
				}
			} else {
				h.jit.fs_cur.valid = false;
			}
			if h.jit.fs_alt.valid
				&& (read_gdt_desc(h.jit.fs_alt.sel) != Some(h.jit.fs_alt.desc)
					|| (((h.jit.fs_alt.desc >> 45) & 3) as u8) < m.cpu.sys.cpl)
			{
				h.jit.fs_alt.valid = false;
			}
			h.jit.state.fs_cur_valid = h.jit.fs_cur.valid as u32;
			h.jit.state.fs_alt_sel = h.jit.fs_alt.sel as u32;
			h.jit.state.fs_alt_base = h.jit.fs_alt.base as u32;
			h.jit.state.fs_alt_valid = h.jit.fs_alt.valid as u32;
			let gs_sel = m.cpu.seg[5].selector;
			if let Some(d) = read_gdt_desc(gs_sel) {
				if desc_base_of(d) == m.cpu.seg[5].base
					&& desc_limit_of(d) == m.cpu.seg[5].limit
					&& (desc_attr_of(d) & 0x0FFE) == (m.cpu.sys.seg_attr[5] & 0x0FFE)
				{
					if h.jit.gs_cur.valid && h.jit.gs_cur.sel != gs_sel {
						h.jit.gs_alt = h.jit.gs_cur;
					}
					h.jit.gs_cur = jit_emit::CachedSegDesc {
						sel: gs_sel, base: m.cpu.seg[5].base, limit: m.cpu.seg[5].limit,
						attr: m.cpu.sys.seg_attr[5], desc: d, valid: true,
					};
				} else {
					h.jit.gs_cur.valid = false;
				}
			} else {
				h.jit.gs_cur.valid = false;
			}
			if h.jit.gs_alt.valid
				&& (read_gdt_desc(h.jit.gs_alt.sel) != Some(h.jit.gs_alt.desc)
					|| (((h.jit.gs_alt.desc >> 45) & 3) as u8) < m.cpu.sys.cpl)
			{
				h.jit.gs_alt.valid = false;
			}
			h.jit.state.gs_cur_valid = h.jit.gs_cur.valid as u32;
			h.jit.state.gs_alt_sel = h.jit.gs_alt.sel as u32;
			h.jit.state.gs_alt_base = h.jit.gs_alt.base as u32;
			h.jit.state.gs_alt_valid = h.jit.gs_alt.valid as u32;
		}
		h.jit.state.fs_gs_dirty = 0;
		// Allow CPL-0 -> CPL-3 (NT CS=0x1B/SS=0x23) and CPL-0 -> CPL-1 (WinCE CS=0x19/SS=0x21)
		// IRETD fast paths only when GDT entries 0x18 and 0x20 are present, non-conforming 32-bit,
		// G=1, L=0, matching DPL, flat 4 GiB descriptors.
		let is_flat_ring = |sel: u16, want_code: bool, want_dpl: u16| -> bool {
			let Some(d) = read_gdt_desc(sel) else { return false };
			let attr = desc_attr_of(d);
			let ty_ok = if want_code {
				(attr & 0x1C) == 0x18 && (attr & 0x02) != 0
			} else {
				(attr & 0x1E) == 0x12
			};
			desc_base_of(d) == 0 && desc_limit_of(d) == 0xFFFF_FFFF
				&& (attr & 0x0E00) == 0x0C00 && (attr & 0x80) != 0
				&& ((attr >> 5) & 3) == want_dpl && ty_ok
		};
		let r0_iret_base = m.cpu.sys.cpl == 0 && !m.cpu.sys.long_mode() && paging && m.cpu.seg[1].selector == 0x0008;
		h.jit.state.r3_iret_ok = if r0_iret_base && is_flat_ring(0x001B, true, 3) && is_flat_ring(0x0023, false, 3) { 1 } else { 0 };
		// Bit 0: CPL-0 -> CPL-1 IRETD/RETF (0x19/0x21). Bit 1: WinCE CPL-1 -> CPL-3 RETF (0x3B/0x43).
		let r1_to_r3_retf_ok = m.cpu.sys.cpl == 1 && !m.cpu.sys.long_mode() && paging
			&& m.cpu.seg[1].selector == 0x0019
			&& is_flat_ring(0x003B, true, 3) && is_flat_ring(0x0043, false, 3);
		h.jit.state.r1_iret_ok =
			if r0_iret_base && is_flat_ring(0x0019, true, 1) && is_flat_ring(0x0021, false, 1) { 1 } else { 0 }
			| if r1_to_r3_retf_ok { 2 } else { 0 };
	} else {
		h.jit.invalidate_seg_cache();
		h.jit.state.fs_cur_valid = 0;
		h.jit.state.fs_alt_valid = 0;
		h.jit.state.gs_cur_valid = 0;
		h.jit.state.gs_alt_valid = 0;
		h.jit.state.fs_gs_dirty = 0;
		h.jit.state.r3_iret_ok = 0;
		h.jit.state.r1_iret_ok = 0;
	}
	h.jit.state.wait_ok = if (m.cpu.sys.cr0 & 0x0A) != 0x0A
		&& !((m.cpu.fpu.sw & 0x80) != 0 && (m.cpu.sys.cr0 & 0x20) != 0)
	{ 1 } else { 0 };
	let mm_allowed = ((m.cpu.sys.cr0 & 0x0C) == 0) as u32;
	h.jit.state.mm_allowed = mm_allowed;
	h.jit.state.mm_dirty = 0;
	h.jit.state.mm_emms = 0;
	if mm_allowed != 0 {
		for i in 0..8 { h.jit.state.mm[i] = m.cpu.fpu.st[i].m; }
	}
	let mut flags = jit_emit::MODE_ELIGIBLE;
	if is32 {
		flags |= jit_emit::MODE_IS32;
	}
	if pm16 {
		flags |= jit_emit::MODE_PM16;
	}
	if paging {
		flags |= jit_emit::MODE_PAGING;
	}
	if (m.cpu.sys.cr4 & 0x20) != 0 {
		flags |= jit_emit::MODE_PAE;
	}
	if m.cpu.sys.cpl == 0 {
		flags |= jit_emit::MODE_PRIV;
	}
	if m.cpu.sys.cpl == 3 {
		flags |= jit_emit::MODE_USER;
	}
	let iopl = ((m.cpu.rflags >> 12) & 3) as u8;
	if m.cpu.sys.cpl == 0 || (m.cpu.sys.cpl < 3 && m.cpu.sys.cpl <= iopl) {
		flags |= jit_emit::MODE_IOPL_OK;
	}
	if v86 {
		flags |= jit_emit::MODE_V86;
	} else if (m.cpu.sys.cr0 & 0x0C) == 0 && (m.cpu.sys.cr4 & 0x200) != 0 {
		flags |= jit_emit::MODE_SSE_OK;
	}
	if m.board.hw.chip.a20 {
		flags |= jit_emit::MODE_A20;
	}
	h.jit.state.code_epoch = m.board.hw.code_writes.len() as u32;
	h.jit.state.mode_flags = flags;
	if h.jit.has_pending_remapped() { 2 } else { 1 }
}

/// Commits guest CPU registers and executed instruction count from `Host.jit.state` back into
/// `Machine.cpu`. Preserves all system EFLAGS bits not modified by the JIT.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_sync_out(h: *mut Host) {
	let Some(h) = (unsafe { host(h) }) else { return };
	let Some(m) = h.machine.as_mut() else { return };
	let allow_if_write = (h.jit.state.mode_flags & (jit_emit::MODE_PRIV | jit_emit::MODE_IOPL_OK)) != 0;
	let eflags_mask: u64 = if allow_if_write { 0x0CD5 | 0x0200 } else { 0x0CD5 };
	for i in 0..8 {
		m.cpu.gpr[i] = h.jit.state.gpr[i] as u64;
	}
	for i in 0..8 {
		let x = h.jit.state.xmm[i];
		m.cpu.fpu.xmm[i] = (x[0] as u128)
			| ((x[1] as u128) << 32)
			| ((x[2] as u128) << 64)
			| ((x[3] as u128) << 96);
	}
	m.cpu.rip = if (h.jit.state.mode_flags & jit_emit::MODE_IS32) != 0 {
		h.jit.state.eip as u64
	} else {
		(h.jit.state.eip & 0xFFFF) as u64
	};
	if h.jit.state.exit_reason == jit_emit::EXIT_BUDGET && h.jit.state.miss_va == 1 {
		m.cpu.sys.inhibit = true;
		h.jit.state.miss_va = 0;
	}
	if (h.jit.state.mode_flags & jit_emit::MODE_V86) != 0 || !m.cpu.sys.protected() {
		let vdirty = h.jit.state.v86_seg_dirty;
		if (vdirty & 1) != 0 {
			let sel = (h.jit.state.es_sel & 0xFFFF) as u16;
			m.cpu.seg[0].selector = sel;
			m.cpu.seg[0].base = (sel as u64) << 4;
		}
		if (vdirty & 2) != 0 {
			let sel = (h.jit.state.ds_sel & 0xFFFF) as u16;
			m.cpu.seg[3].selector = sel;
			m.cpu.seg[3].base = (sel as u64) << 4;
		}
		h.jit.state.v86_seg_dirty = 0;
	}
	if (h.jit.state.fs_gs_dirty & 1) != 0 && h.jit.state.fs_sel as u16 == h.jit.fs_alt.sel && h.jit.fs_alt.valid {
		std::mem::swap(&mut h.jit.fs_cur, &mut h.jit.fs_alt);
		m.cpu.seg[4].selector = h.jit.fs_cur.sel;
		m.cpu.seg[4].base = h.jit.fs_cur.base;
		m.cpu.seg[4].limit = h.jit.fs_cur.limit;
		m.cpu.sys.seg_attr[4] = h.jit.fs_cur.attr;
	}
	if (h.jit.state.fs_gs_dirty & 2) != 0 && h.jit.state.gs_sel as u16 == h.jit.gs_alt.sel && h.jit.gs_alt.valid {
		std::mem::swap(&mut h.jit.gs_cur, &mut h.jit.gs_alt);
		m.cpu.seg[5].selector = h.jit.gs_cur.sel;
		m.cpu.seg[5].base = h.jit.gs_cur.base;
		m.cpu.seg[5].limit = h.jit.gs_cur.limit;
		m.cpu.sys.seg_attr[5] = h.jit.gs_cur.attr;
	}
	h.jit.state.fs_gs_dirty = 0;
	// Run miss_va == 2 strictly AFTER fs_gs_dirty commit above so FS=0x3B (DPL=3) and GS are
	// already live in m.cpu.sys.seg_attr before the outer-return DPL < 3 data-seg nulling loop.
	let iret_target_ring = if h.jit.state.exit_reason == jit_emit::EXIT_BUDGET {
		match h.jit.state.miss_va {
			2 => Some((0u8, 3u8, 0x001Bu16, 0x0023u16, true)),
			3 => Some((0u8, 1u8, 0x0019u16, 0x0021u16, true)),
			4 => Some((1u8, 3u8, 0x003Bu16, 0x0043u16, false)),
			_ => None,
		}
	} else {
		None
	};
	let iret_r3 = iret_target_ring.is_some();
	if let Some((from_cpl, target_cpl, target_cs, target_ss, apply_eflags)) = iret_target_ring {
		h.jit.state.miss_va = 0;
		let mode_ok = if from_cpl == 0 {
			(h.jit.state.mode_flags & jit_emit::MODE_PRIV) != 0
		} else {
			(h.jit.state.mode_flags & (jit_emit::MODE_PRIV | jit_emit::MODE_USER)) == 0
		};
		if m.cpu.sys.cpl == from_cpl && mode_ok {
			if apply_eflags {
				// CPL-0 IRETD updates IOPL (bits 12..13) matching vibe-cpu sysint.rs:621-624.
				let rx_eflags_mask: u64 = 0x0CD5 | 0x0200 | 0x3000 | 0x0025_0000; // arith + IF + IOPL + RF/AC/ID
				m.cpu.rflags = (m.cpu.rflags & !rx_eflags_mask) | ((h.jit.state.eflags as u64) & rx_eflags_mask) | 2;
			}
			// Set cpl BEFORE load_segment(CS, ...): sysexec.rs:413 masks CS RPL to current cpl
			// (`(sel & !3) | cpl`), so calling load_segment(CS) at the old cpl would clear RPL bits.
			m.cpu.sys.cpl = target_cpl;
			let _ = m.cpu.load_segment(&mut m.board.hw, 1, target_cs);
			let _ = m.cpu.load_segment(&mut m.board.hw, 2, target_ss);
			m.cpu.update_mode();
			for s in [0usize, 3, 4, 5] {
				let attr = m.cpu.sys.seg_attr[s];
				let dpl = ((attr >> 5) & 3) as u8;
				let conforming_code = (attr & 0x1C) == 0x1C;
				if (attr & 0x10) != 0 && !conforming_code && dpl < target_cpl {
					m.cpu.seg[s].selector = 0;
					m.cpu.seg[s].base = 0;
					m.cpu.seg[s].limit = 0;
					m.cpu.sys.seg_attr[s] = 0;
				}
			}
			h.jit.flush_tlb();
			h.jit.last_tlb_mode = 0xFFFF_FFFF;
		}
	}
	if h.jit.state.mm_dirty != 0 {
		for i in 0..8 {
			m.cpu.fpu.st[i].m = h.jit.state.mm[i];
			m.cpu.fpu.st[i].se = 0xFFFF;
		}
		m.cpu.fpu.top = 0;
		m.cpu.fpu.tag = 0;
		h.jit.state.mm_dirty = 0;
	}
	if h.jit.state.mm_emms != 0 {
		m.cpu.fpu.tag = 0xFFFF;
		h.jit.state.mm_emms = 0;
	}
	if !iret_r3 {
		m.cpu.rflags = (m.cpu.rflags & !eflags_mask) | ((h.jit.state.eflags as u64) & eflags_mask);
	}
	let exec = h.jit.state.executed as u64;
	if exec > 0 {
		m.total_instructions = m.total_instructions.saturating_add(exec);
		let prev = ((h.jit.state.jit_insns_total_hi as u64) << 32) | (h.jit.state.jit_insns_total_lo as u64);
		let next = prev.wrapping_add(exec);
		h.jit.state.jit_insns_total_lo = next as u32;
		h.jit.state.jit_insns_total_hi = (next >> 32) as u32;
		h.jit.state.executed = 0;
	}
	// Flush dirty state for any SVGA LFB pages mapped writable into the JIT TLB.
	let (vram_written, dirty_pages) = h.jit.take_vram_dirty();
	if vram_written {
		let svga = &mut m.board.hw.svga;
		if dirty_pages.is_empty() || dirty_pages.len() >= 2048 {
			svga.mark_full_dirty();
		} else {
			let flat_len = svga.vram.len();
			for off in dirty_pages {
				let o = off as usize;
				if o < flat_len {
					let len = (flat_len - o).min(4096);
					svga.mark_dirty_range(o, len);
				}
			}
		}
	}
}

/// Called directly by compiled JIT blocks on a software TLB miss (`env.tlb_miss(va, is_write)`).
/// Returns 1 if the page was resolved to plain RAM or flat SVGA LFB VRAM and cached in the TLB,
/// 0 to bail to `vibe-cpu`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_fill_tlb(h: *mut Host, va: u32, is_write: u32) -> i32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_mut() else { return 0 };
	let flags = h.jit.state.mode_flags;
	let paging = (flags & jit_emit::MODE_PAGING) != 0;
	let pae = (flags & jit_emit::MODE_PAE) != 0;
	let user = (flags & jit_emit::MODE_USER) != 0;
	let pge = (m.cpu.sys.cr4 & 0x80) != 0;
	let cr3 = h.jit.state.cr3;
	let hw = &mut m.board.hw;
	let lfb = if hw.vga.is_s3_mmio_enabled() {
		let base = hw.vga.s3_lfb_base();
		let len = hw.svga.vram.len().min(vibe_dev::s3_trio64::S3_VRAM_BYTES) as u32;
		if base != 0 && len >= 4096 {
			Some((base, len, hw.svga.vram.as_mut_ptr()))
		} else {
			None
		}
	} else if hw.svga.is_enabled() && (hw.svga.enable & vibe_dev::svga::DISPI_LFB_ENABLED) != 0 {
		let base = hw.svga.lfb_base;
		let len = hw.svga.vram.len().min(u32::MAX as usize) as u32;
		if base != 0 && len >= 4096 {
			Some((base, len, hw.svga.vram.as_mut_ptr()))
		} else {
			None
		}
	} else {
		None
	};
	h.jit.fill_tlb_pge(&mut hw.ram, cr3, va, paging, pae, is_write != 0, user, lfb, pge)
}

/// Called directly by compiled JIT blocks on CPL0 `IN AL/AX/EAX, DX` (`env.io_in(port, width)`).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_io_in(h: *mut Host, port: u32, width: u32) -> u32 {
	use vibe_cpu::Bus;
	let Some(h) = (unsafe { host(h) }) else { return u32::MAX };
	let Some(m) = h.machine.as_mut() else { return u32::MAX };
	let size = width.clamp(1, 4) as u8;
	let val = m.board.io_read(port as u16, size);
	if size == 1 && (port as u16) == 0x60 {
		// Reading i8042 data may re-arm IRQ1/IRQ12 when another byte waits in kbd_queue.
		let irq_ready = m.board.hw.chip.has_pending_irq()
			|| (m.board.hw.lapic.is_enabled() && m.board.hw.lapic.irr.iter().any(|&w| w != 0));
		h.jit.state.irq_pending = irq_ready as u32;
	}
	val
}

/// Called directly by compiled JIT blocks on CPL0 `OUT DX, AL/AX/EAX` (`env.io_out(port, val, width)`).
/// Returns bit 0 if the write may have altered interrupt/halt/video state or NMI is pending,
/// and bit 1 if an IRQ is ready (gated on live `L_EFLAGS.IF` by the caller).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_io_out(h: *mut Host, port: u32, val: u32, width: u32) -> i32 {
	use vibe_cpu::Bus;
	let Some(h) = (unsafe { host(h) }) else { return 1 };
	let Some(m) = h.machine.as_mut() else { return 1 };
	let size = width.clamp(1, 4) as u8;
	let p = port as u16;
	let was_pic_imr = size == 1 && matches!(p, 0x21 | 0xA1) && !m.board.hw.chip.pic[(p >> 7) as usize].in_icw();
	m.board.io_write(p, size, val);
	// Single-byte PIC EOI (non-specific 0x20 or specific 0x60..=0x67) and IMR writes
	// (0x21/0xA1 outside ICW1-4 init) only need an exit when an IRQ or NMI is waiting.
	let is_pic_eoi = size == 1 && matches!(p, 0x20 | 0xA0) && (val == 0x20 || (val & 0xF8) == 0x60);
	let state_changed = if is_pic_eoi || was_pic_imr {
		false
	} else {
		matches!(p, 0x20..=0x21 | 0xA0..=0xA1 | 0x40..=0x43 | 0x60 | 0x64 | 0x92 | 0xCF9 | 0x0510..=0x051B)
	};
	// Use masked pending checks (matching vibe_jit_sync_in) so masked 8259 IRR bits in IOAPIC
	// mode (Win7/Vista+) do not force every OUT DX instruction to bail out permanently.
	let irq_ready = m.board.hw.chip.has_pending_irq()
		|| (m.board.hw.lapic.is_enabled() && m.board.hw.lapic.irr.iter().any(|&w| w != 0));
	// Keep irq_pending current for a following POPFD/STI inside the same JIT slice.
	h.jit.state.irq_pending = irq_ready as u32;
	((state_changed || m.board.hw.bsp_nmi) as i32) | ((irq_ready as i32) << 1)
}

/// Flushes non-global TLB entries in both `vibe-cpu` and `Host.jit` when a compiled CPL0 block
/// executes a same-value `MOV CR3, r32` (WinCE/NT TLB flush) without exiting the batch.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_flush_tlb(h: *mut Host) {
	let Some(h) = (unsafe { host(h) }) else { return };
	let Some(m) = h.machine.as_mut() else { return };
	let pge = (m.cpu.sys.cr4 & 0x80) != 0;
	let paging = m.cpu.sys.paging();
	let tlb_mode = (paging as u32)
		| ((((m.cpu.sys.cr4 & 0x20) != 0) as u32) << 1)
		| (((m.cpu.sys.cpl == 3) as u32) << 2)
		| ((((m.cpu.sys.cr0 & 0x10000) != 0) as u32) << 3)
		| ((pge as u32) << 4);
	m.cpu.sys.flush_tlb_nonglobal();
	h.jit.collect_remapped_pages_for_cr3(&m.board.hw.ram, m.cpu.sys.cr3 as u32);
	let cr3 = m.cpu.sys.cr3 as u32;
	let pae = (m.cpu.sys.cr4 & 0x20) != 0;
	let global_seq = m.cpu.sys.global_flush_seq();
	if pge && global_seq == h.jit.last_global_flush_seq && tlb_mode == h.jit.last_tlb_mode {
		h.jit.flush_tlb_nonglobal();
	} else if tlb_mode == h.jit.last_tlb_mode {
		h.jit.flush_tlb_same_cr3(&m.board.hw.ram, cr3, paging, pae);
	} else {
		h.jit.flush_tlb();
	}
	h.jit.gdt_pages.clear();
	h.jit.invalidate_seg_cache();
	h.jit.gdt_tlb_seq_cached = 0;
	h.jit.gdt_cr3_cached = 0xFFFF_FFFF;
	h.jit.last_tlb_flush_seq = m.cpu.sys.tlb_flush_seq();
	h.jit.last_global_flush_seq = global_seq;
	h.jit.last_cr3 = m.cpu.sys.cr3 as u32;
	h.jit.last_tlb_mode = tlb_mode;
}

/// Drains tagged physical code pages whose VA->PA translation changed during a same-CR3 `MOV CR3` flush.
/// Low 2 bits encode the action: `0` = real remap (evict), `1` = temporarily unmapped (park), `2` = remapped to same PA (unpark).
/// Returns `0xFFFF_FFFF` on tracking overflow so the host falls back to `invalidateCr3(cr3)`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_take_remapped_pages(h: *mut Host, out_ptr: *mut u32, max_count: u32) -> u32 {
	if out_ptr.is_null() || max_count == 0 {
		return 0;
	}
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let out = unsafe { std::slice::from_raw_parts_mut(out_ptr, max_count as usize) };
	h.jit.take_remapped_pages(out)
}

/// Loads ES/DS/FS/GS through `vibe_cpu::Cpu::load_segment` so hidden descriptor caches reload
/// on every `MOV Sreg, r16` / `POP Sreg` miss (safe for in-place GDT edits such as WinCE 4.20
/// `0x80bd7140`). Returns 0 (leaving CPU state and CR2 intact) on faults, null ES/DS, or
/// non-flat ES/DS.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_load_seg(h: *mut Host, sreg: u32, selector: u32) -> i32 {
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_mut() else { return 0 };
	if !matches!(sreg, 0 | 3 | 4 | 5) {
		return 0;
	}
	let sel = selector as u16;
	let idx = sreg as usize;
	let is_rm_or_v86 = !m.cpu.sys.protected() || (h.jit.state.mode_flags & jit_emit::MODE_V86) != 0;
	// In protected mode, bail before mutating ES/DS on null selectors so subsequent memory ops raise #GP(0).
	// In real mode / V86, selectors 0x0000..=0x0003 are valid paragraph segments (IVT/BDA).
	if !is_rm_or_v86 && matches!(idx, 0 | 3) && (sel & !3) == 0 {
		return 0;
	}
	let saved_seg = m.cpu.seg[idx];
	let saved_attr = m.cpu.sys.seg_attr[idx];
	let saved_cr2 = m.cpu.sys.cr2;
	if !m.cpu.load_segment(&mut m.board, idx, sel) {
		m.cpu.seg[idx] = saved_seg;
		m.cpu.sys.seg_attr[idx] = saved_attr;
		m.cpu.sys.cr2 = saved_cr2;
		m.cpu.refresh_flat_segs();
		return 0;
	}
	let pm16 = (h.jit.state.mode_flags & jit_emit::MODE_PM16) != 0;
	let seg_ok = if pm16 {
		let attr = m.cpu.sys.seg_attr[idx];
		m.cpu.seg[idx].base <= u32::MAX as u64
			&& (attr & 0x80) != 0
			&& (attr & 0x1C) != 0x14
	} else if is_rm_or_v86 {
		m.cpu.seg[idx].base == ((sel as u64) << 4)
	} else {
		m.cpu.seg[idx].base == 0 && m.cpu.seg[idx].limit == 0xFFFF_FFFF
	};
	if matches!(idx, 0 | 3) && !seg_ok {
		m.cpu.seg[idx] = saved_seg;
		m.cpu.sys.seg_attr[idx] = saved_attr;
		m.cpu.sys.cr2 = saved_cr2;
		m.cpu.refresh_flat_segs();
		return 0;
	}
	if idx == 0 {
		h.jit.state.es_sel = m.cpu.seg[0].selector as u32;
		if pm16 || is_rm_or_v86 {
			h.jit.state.es_base = m.cpu.seg[0].base as u32;
			if pm16 {
				h.jit.state.seg_limit[0] = m.cpu.seg[0].limit;
			}
			h.jit.state.v86_seg_dirty &= !1;
		}
	} else if idx == 3 {
		h.jit.state.ds_sel = m.cpu.seg[3].selector as u32;
		if pm16 || is_rm_or_v86 {
			h.jit.state.ds_base = m.cpu.seg[3].base as u32;
			if pm16 {
				h.jit.state.seg_limit[3] = m.cpu.seg[3].limit;
			}
			h.jit.state.v86_seg_dirty &= !2;
		}
	} else if idx == 4 {
		h.jit.state.fs_sel = m.cpu.seg[4].selector as u32;
		h.jit.state.fs_base = m.cpu.seg[4].base as u32;
		h.jit.fs_cur.valid = false;
		h.jit.fs_alt.valid = false;
		h.jit.state.fs_cur_valid = 0;
		h.jit.state.fs_alt_valid = 0;
		h.jit.state.fs_gs_dirty &= !1;
	} else if idx == 5 {
		h.jit.state.gs_sel = m.cpu.seg[5].selector as u32;
		h.jit.state.gs_base = m.cpu.seg[5].base as u32;
		h.jit.gs_cur.valid = false;
		h.jit.gs_alt.valid = false;
		h.jit.state.gs_cur_valid = 0;
		h.jit.state.gs_alt_valid = 0;
		h.jit.state.fs_gs_dirty &= !2;
	}
	1
}

/// Compiles a batch of hot x86 basic blocks starting from `seeds_ptr[0..seed_count]` into a
/// single WebAssembly module importing `env.memory` and `env.tlb_miss`.
/// Metadata describing compiled `(eip, block_id)` pairs and protected physical code pages is
/// stored in `vibe_jit_meta_ptr` / `vibe_jit_meta_len`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_compile_batch(
	h: *mut Host,
	seeds_ptr: *const u32,
	seed_count: u32,
	out_len_ptr: *mut u32,
) -> *mut u8 {
	unsafe { vibe_jit_compile_batch_dedup(h, seeds_ptr, seed_count, std::ptr::null(), 0, out_len_ptr) }
}

/// Same as `vibe_jit_compile_batch`, skipping already-compiled or in-flight EIPs listed in
/// `skip_ptr[0..skip_count]` (capped at 512) during BFS expansion and respecting `smc_thrash_pages`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_compile_batch_dedup(
	h: *mut Host,
	seeds_ptr: *const u32,
	seed_count: u32,
	skip_ptr: *const u32,
	skip_count: u32,
	out_len_ptr: *mut u32,
) -> *mut u8 {
	if !out_len_ptr.is_null() {
		unsafe { *out_len_ptr = 0 };
	}
	let Some(h) = (unsafe { host(h) }) else { return std::ptr::null_mut() };
	let Some(m) = h.machine.as_mut() else { return std::ptr::null_mut() };
	if seeds_ptr.is_null() || seed_count == 0 {
		return std::ptr::null_mut();
	}
	let flags = h.jit.state.mode_flags;
	if (flags & jit_emit::MODE_ELIGIBLE) == 0 {
		return std::ptr::null_mut();
	}
	let is32 = (flags & jit_emit::MODE_IS32) != 0;
	let pm16 = (flags & jit_emit::MODE_PM16) != 0;
	let paging = (flags & jit_emit::MODE_PAGING) != 0;
	let pae = (flags & jit_emit::MODE_PAE) != 0;
	let user = (flags & jit_emit::MODE_USER) != 0;
	let cr3 = h.jit.state.cr3;
	let cs_base = h.jit.state.cs_base;
	let state_ptr = (&h.jit.state as *const jit_emit::JitState) as u32;
	let no_bfs = skip_ptr.is_null() && skip_count == jit_emit::COMPILE_FLAG_NO_BFS;
	let seeds = unsafe { std::slice::from_raw_parts(seeds_ptr, seed_count.min(jit_emit::MAX_BATCH_BLOCKS as u32) as usize) };
	let priv0 = (flags & jit_emit::MODE_PRIV) != 0;
	let sse_ok = (flags & jit_emit::MODE_SSE_OK) != 0;
	let iopl_ok = (flags & jit_emit::MODE_IOPL_OK) != 0;
	let skip_eips: &[u32] = if !skip_ptr.is_null() && skip_count > 0 {
		unsafe { std::slice::from_raw_parts(skip_ptr, skip_count.min(512) as usize) }
	} else {
		&[]
	};
	let v86 = (flags & jit_emit::MODE_V86) != 0;
	let a20 = (flags & jit_emit::MODE_A20) != 0;
	let shared_mem = cfg!(all(target_arch = "wasm32", target_feature = "atomics"));
	let maybe_batch = if v86 {
		jit_emit::compile_batch_v86_dedup_excluding(
			&m.board.hw.ram,
			cr3,
			seeds,
			skip_eips,
			pae,
			cs_base,
			state_ptr,
			shared_mem,
			&h.jit.smc_thrash_pages,
		)
	} else {
		let cs_limit = if pm16 { h.jit.state.seg_limit[1] } else { u32::MAX };
		jit_emit::compile_batch_dedup_excluding_nobfs_pm16_a20(
			&m.board.hw.ram,
			cr3,
			seeds,
			skip_eips,
			paging,
			pae,
			is32,
			pm16,
			a20,
			cs_base,
			cs_limit,
			user,
			priv0,
			sse_ok,
			iopl_ok,
			state_ptr,
			shared_mem,
			&h.jit.smc_thrash_pages,
			no_bfs,
		)
	};
	let Some(batch) = maybe_batch else {
		// Signal quarantined mixed code+data seeds (e.g. WinCE 6.00 IRQ0 trampoline 0x80dc3301)
		// via sentinel length 0xFFFF_FFFF so the JS host steps briefly back to clean JIT code
		// instead of burning INTERP_BAIL_INSNS (8192) inside the interpreter.
		if !out_len_ptr.is_null() && !h.jit.smc_thrash_pages.is_empty() {
			let all_thrash = seeds.iter().all(|&s| {
				let lin = jit_emit::linear_code_addr(cs_base, s, is32, pm16, paging, a20);
				jit_emit::JitContext::translate_page_ro(&m.board.hw.ram, cr3, lin, paging, pae, false, user)
					.is_some_and(|(pa, _)| h.jit.smc_thrash_pages.contains(&pa))
			});
			if all_thrash {
				unsafe { *out_len_ptr = u32::MAX };
			}
		}
		return std::ptr::null_mut();
	};
	for &(phys_page, off, byte) in &batch.code_bytes {
		h.jit.record_code_byte(phys_page, off, byte);
	}
	if paging {
		for &(va_page, pa_page) in &batch.code_va_pages {
			h.jit.record_code_va_page(cr3, pae, user, va_page, pa_page);
		}
	}
	for &page in &batch.code_pages {
		if !h.jit.smc_thrash_pages.contains(&page) {
			h.jit.protect_code_page(&m.board.hw.ram, page);
			m.board.hw.watch_code_page(page as u64);
		}
	}
	h.jit.last_batch_flags = batch.flags;
	h.jit.last_meta.clear();
	h.jit.last_meta.push(batch.entries.len() as u32);
	h.jit.last_meta.push(batch.code_pages.len() as u32);
	for &(eip, id) in &batch.entries {
		h.jit.last_meta.push(eip);
		h.jit.last_meta.push(id);
	}
	for &page in &batch.code_pages {
		h.jit.last_meta.push(page);
	}
	let len = batch.wasm.len();
	let ptr = vibe_alloc(len);
	if ptr.is_null() {
		return std::ptr::null_mut();
	}
	unsafe { std::ptr::copy_nonoverlapping(batch.wasm.as_ptr(), ptr, len) };
	if !out_len_ptr.is_null() {
		unsafe { *out_len_ptr = len as u32 };
	}
	ptr
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_meta_ptr(h: *mut Host) -> *const u32 {
	unsafe { host(h) }.map(|h| h.jit.last_meta.as_ptr()).unwrap_or(std::ptr::null())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_meta_len(h: *mut Host) -> u32 {
	unsafe { host(h) }.map(|h| h.jit.last_meta.len() as u32).unwrap_or(0)
}

/// Returns metadata flags for the last compiled batch (bit 0 = uses SSE).
/// Fails safe with bit 0 set when `h` is null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_last_batch_flags(h: *mut Host) -> u32 {
	unsafe { host(h) }.map(|h| h.jit.last_batch_flags).unwrap_or(jit_emit::BATCH_FLAG_USES_SSE)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_flush_code(h: *mut Host) {
	if let Some(h) = unsafe { host(h) } {
		h.jit.clear_code_pages();
		h.jit.state.code_epoch = 0;
		if let Some(m) = h.machine.as_mut() {
			m.board.hw.code_writes.clear();
			m.board.hw.code_pages.clear();
		}
	}
}

/// Drains up to `max_count` physical code pages dirtied by interpreter or DMA writes since the
/// last check, unprotects them in `Host.jit`, and writes their byte addresses to `out_ptr`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_take_dirty_pages(h: *mut Host, out_ptr: *mut u32, max_count: u32) -> u32 {
	if out_ptr.is_null() || max_count == 0 {
		return 0;
	}
	let Some(h) = (unsafe { host(h) }) else { return 0 };
	let Some(m) = h.machine.as_mut() else { return 0 };
	let total = m.board.hw.code_writes.len();
	let mut consumed = 0usize;
	let mut out_n = 0usize;
	let is_real16 = (h.jit.state.mode_flags
		& (jit_emit::MODE_IS32 | jit_emit::MODE_PM16 | jit_emit::MODE_V86 | jit_emit::MODE_PAGING))
		== 0
		&& (h.jit.state.mode_flags & jit_emit::MODE_ELIGIBLE) != 0;
	let data_only_limit = if is_real16 {
		jit_emit::SMC_DATA_ONLY_QUARANTINE_LIMIT_REAL16
	} else {
		jit_emit::SMC_DATA_ONLY_QUARANTINE_LIMIT
	};
	for i in 0..total {
		if out_n >= max_count as usize {
			break;
		}
		let pfn = m.board.hw.code_writes[i];
		let phys = pfn << 12;
		consumed = i + 1;
		if !h.jit.has_code_changed(&m.board.hw.ram, phys) {
			if !h.jit.note_data_only_smc_hit_with_limit(phys, data_only_limit) {
				// Mixed code+data page (e.g. XP 0x46e828 or real-mode DOS/Win1-3 segments):
				// re-arm without eviction. watch_code_page takes a physical byte address.
				m.board.hw.watch_code_page(phys as u64);
				continue;
			}
			// Repeated data-only traps (e.g. WinCE 6.00 KData PA 0x00dc3000): quarantined in
			// smc_thrash_pages; fall through to evict once and stop BFS from re-protecting it.
		}
		h.jit.record_dirty_code_page(&m.board.hw.ram, phys);
		unsafe { *out_ptr.add(out_n) = phys };
		out_n += 1;
	}
	m.board.hw.code_writes.drain(0..consumed);
	h.jit.state.code_epoch = m.board.hw.code_writes.len() as u32;
	out_n as u32
}

/// Removes `phys_page` from `Host.jit.code_pages` and `code_page_ptrs` after SMC invalidation or
/// batch eviction so reused heap/stack/lock pages stop trapping into `EXIT_SMC` permanently.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_jit_invalidate_page(h: *mut Host, phys_page: u32) {
	let Some(h) = (unsafe { host(h) }) else { return };
	if let Some(m) = h.machine.as_ref() {
		h.jit.invalidate_code_page(&m.board.hw.ram, phys_page);
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use vibe_dev::guest_windows::{Era, Paging};
	use vibe_dev::mouse::MouseTransport;

	fn drain_aux_bytes(m: &mut Machine) -> Vec<u8> {
		let mut out = Vec::new();
		while (m.board.hw.chip.in8(0x64) & 0x21) == 0x21 {
			out.push(m.board.hw.chip.in8(0x60));
		}
		out
	}

	fn build_test_vds(
		ram_bytes: usize,
		guest_time_ns: u64,
		tsc_cycles: u64,
		long_mode: bool,
		hpet_recovery_fixture: bool,
		vmmouse_abs: bool,
	) -> Vec<u8> {
		let ram = vec![0u8; ram_bytes];
		let vram = vec![0u8; 4 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let (cr0, cr4, efer) = if long_mode {
			(0x8000_0001u32, 0x20u32, 0xD00u32)
		} else {
			(0x8000_0001u32, 0u32, 0u32)
		};
		let mut meta = serde_json::json!({
			"version": 1,
			"machine": { "cpuCount": 1, "guestTimeNs": guest_time_ns },
			"cpu": {
				"regs": [0, 0, 0, 0, 0x7C00u32, 0, 0, 0],
				"eip": 0x7C00u32,
				"eflags": 0x202u32,
				"mmu": { "cr0": cr0, "cr2": 0, "cr3": 0, "cr4": cr4 },
				"gdtr": { "base": 0, "limit": 0xFFFF },
				"idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0],
				"msrs": [{ "index": 0xC000_0080u32, "value": efer }, { "index": 0x10u32, "value": tsc_cycles }],
				"halted": false,
				"irqInhibit": false,
				"apicId": 0,
				"cpuCount": 1,
				"cycles": tsc_cycles,
				"cpl": 0,
			},
			"memory": { "ramSize": ram_bytes, "a20Enabled": true },
			"vga": {},
			"svga": { "enableFlags": 0x41u32, "xres": 800u32, "yres": 600u32, "virtWidth": 800u32, "bpp": 32u32 },
			"pci": { "configAddress": 0, "devices": [] },
			"bios": {},
		});
		if vmmouse_abs {
			meta["vmmouse"] = serde_json::json!({ "enabled": true, "absolute": true, "status": 0 });
		}
		if hpet_recovery_fixture {
			meta["apic"] = serde_json::json!({ "apicBase": 0xFEE0_0900u32, "svr": 0x1FFu32, "lvtTimer": 0x10000u32 });
			meta["ioApic"] = serde_json::json!({ "redirLo": [0x10000u32, 0x10000u32, 0x0030u32] });
			meta["memory"]["picMaster"] = serde_json::json!({ "imr": 0xFFu32 });
			meta["memory"]["pit"] = serde_json::json!({ "channels": [{ "reload": 0x10000u32 }] });
			meta["hpet"] = serde_json::json!({
				"genConf": 0u64,
				"intStatus": 0u64,
				"mainCounter": 0u64,
				"timers": [
					{ "config": 0u64, "comparator": u64::MAX, "period": 0u64 },
					{ "config": 0u64, "comparator": u64::MAX, "period": 0u64 },
					{ "config": 0u64, "comparator": u64::MAX, "period": 0u64 },
				],
			});
		}
		vibe_dev::snapshot::serialize(&meta, &ram, &vram, &planes).unwrap()
	}

	unsafe fn make_restored_host(vds: &[u8]) -> *mut Host {
		let h = vibe_create_machine(64, 1);
		let rc = unsafe { vibe_restore_snapshot(h, vds.as_ptr(), vds.len()) };
		assert_eq!(rc, 0, "restore failed");
		h
	}

	#[test]
	fn vmmouse_transport_move_button_and_wheel_route_via_machine() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, true);
		let h = unsafe { make_restored_host(&vds) };
		let host_ref = unsafe { &mut *h };
		let m = host_ref.machine.as_mut().unwrap();
		m.board.hw.chip.set_aux_state(true, true, Some(true));
		assert!(m.board.hw.vmmouse.is_absolute_active());

		assert_eq!(unsafe { vibe_mouse_transport(h) }, MouseTransport::VmMouse as u32);
		assert_eq!(unsafe { vibe_mouse_move_abs(h, 400.0, 300.0, 1) }, MouseTransport::VmMouse as u32);
		let m = host_ref.machine.as_ref().unwrap();
		assert_eq!(m.board.hw.vmmouse.queue_len(), 4);
		assert_eq!(m.board.hw.chip.kbd_queue_len().1, 3);

		// Drain doorbell and test vibe_mouse_button and vibe_mouse_wheel on VmMouse.
		let _ = drain_aux_bytes(host_ref.machine.as_mut().unwrap());
		assert_eq!(unsafe { vibe_mouse_button(h, 0) }, MouseTransport::VmMouse as u32);
		assert_eq!(host_ref.machine.as_ref().unwrap().board.hw.vmmouse.queue_len(), 8);
		assert_eq!(unsafe { vibe_mouse_wheel(h, 2) }, 1);
		assert_eq!(host_ref.machine.as_ref().unwrap().board.hw.vmmouse.queue_len(), 12);

		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn direct_click_without_prior_hover_splits_motion_and_button_on_ps2() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = unsafe { make_restored_host(&vds) };
		let host_ref = unsafe { &mut *h };
		host_ref.machine.as_mut().unwrap().board.hw.chip.set_aux_state(true, true, Some(true));

		assert_eq!(unsafe { vibe_mouse_transport(h) }, MouseTransport::Ps2Aux as u32);
		// First click at (220, 140) with button 1 down and no prior hover.
		let _ = unsafe { vibe_mouse_move_abs(h, 220.0, 140.0, 1) };

		let bytes = drain_aux_bytes(host_ref.machine.as_mut().unwrap());
		assert!(bytes.len() >= 6 && bytes.len() % 3 == 0);
		let n = bytes.len();
		// Last 3-byte PS/2 packet must carry the button-down edge with zero dx/dy so win31/win95 never drags.
		assert_eq!(bytes[n - 3] & 7, 1);
		assert_eq!(bytes[n - 2], 0);
		assert_eq!(bytes[n - 1], 0);
		// Prior movement packets must keep buttons released (0).
		for pkt in bytes[..n - 3].chunks_exact(3) {
			assert_eq!(pkt[0] & 7, 0);
		}

		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn cursor_suppression_and_window_scan_gates_respect_era_and_64bit() {
		// 64-bit guest: vibe_guest_windows and vibe_poll_cursor_suppression skip 32-bit/legacy paths.
		let vds64 = build_test_vds(2 * 1024 * 1024, 0, 0, true, false, false);
		let h64 = unsafe { make_restored_host(&vds64) };
		let host64 = unsafe { &mut *h64 };
		host64.windows_root = Some(Root {
			era: Era::Nt51,
			desktop_phys: 0x1000,
			desktop_va: 0x8000_1000,
			paging: Paging::Flat,
			width: 800,
			height: 600,
			heap_base: 0,
			text_base: None,
			atom_base: None,
		});
		assert_eq!(unsafe { vibe_guest_windows(h64, 1) }, 0);
		assert!(host64.windows_root.is_none());

		// Also verify LegacyCursorSuppressor is skipped on 64-bit and on Nt61.
		let vds32 = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h32 = unsafe { make_restored_host(&vds32) };
		let host32 = unsafe { &mut *h32 };
		host32.windows_root = Some(Root {
			era: Era::Win9x,
			desktop_phys: 0x1000,
			desktop_va: 0x1000,
			paging: Paging::Flat,
			width: 800,
			height: 600,
			heap_base: 0,
			text_base: None,
			atom_base: None,
		});
		// Seed a fake Win7 CURS object in RAM; on Era::Win9x, ModernCursorSuppressor must be skipped.
		{
			let m = host32.machine.as_mut().unwrap();
			m.board.hw.ram[0x2000..0x2004].copy_from_slice(b"CURS");
		}
		assert_eq!(unsafe { vibe_poll_cursor_suppression(h32) }, 0);
		assert!(!host32.machine.as_ref().unwrap().mouse_engine.modern_cursor.is_located());

		// Also verify 64-bit skips guest_mouse_sync full RAM scan during vibe_mouse_move_abs.
		let _ = unsafe { vibe_mouse_move_abs(h64, 300.0, 200.0, 0) };
		assert!(!host64.guest_mouse_sync.is_active());

		unsafe {
			vibe_destroy_machine(h64);
			vibe_destroy_machine(h32);
		}
	}

	#[test]
	fn restore_preserves_100mhz_tsc_and_hpet_64hz_and_keys_route_cleanly() {
		let vds = build_test_vds(2 * 1024 * 1024, 160_000_000_000, 16_000_000_000, false, true, false);
		let h = unsafe { make_restored_host(&vds) };
		let host_ref = unsafe { &mut *h };
		let m = host_ref.machine.as_ref().unwrap();
		assert_eq!(m.board.hw.hv_ref_tsc.tsc_freq_hz, 100_000_000.0);
		assert!(m.board.hw.hpet.is_enabled());
		assert_eq!(m.board.hw.hpet.timers[0].period, 156_250);

		// vibe_run_ms must handle edge budgets without panicking.
		let _ = unsafe { vibe_run_ms(h, 100, f64::NAN) };
		let _ = unsafe { vibe_run_ms(h, 100, f64::INFINITY) };

		// Extended 0xE0 key + normal key route cleanly through Machine::key into 8042.
		unsafe { vibe_send_key(h, 0xE048, 1) };
		unsafe { vibe_send_key(h, 0x1E, 1) };
		let (all, aux) = host_ref.machine.as_ref().unwrap().board.hw.chip.kbd_queue_len();
		assert_eq!(all, 3);
		assert_eq!(aux, 0);

		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn disabling_rust_cursor_suppression_skips_ram_blanking_but_keeps_svga_hw_cursor_suppressed() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = vibe_create_machine(64, 1);
		unsafe { vibe_set_rust_cursor_suppression(h, 0) };
		assert_eq!(unsafe { vibe_restore_snapshot(h, vds.as_ptr(), vds.len()) }, 0);
		let host_ref = unsafe { &mut *h };
		assert!(!host_ref.rust_cursor_suppression_enabled);
		// Polling returns 0 and never activates Rust's modern cursor suppressor.
		assert_eq!(unsafe { vibe_poll_cursor_suppression(h) }, 0);
		assert!(!host_ref.machine.as_ref().unwrap().mouse_engine.modern_cursor.is_located());
		// Toggling host_dom_cursor_active still updates SVGA hw_cursor suppression.
		unsafe { vibe_set_host_dom_cursor_active(h, 0) };
		assert!(!host_ref.machine.as_ref().unwrap().host_dom_cursor_active());
		unsafe { vibe_set_host_dom_cursor_active(h, 1) };
		assert!(host_ref.machine.as_ref().unwrap().host_dom_cursor_active());
		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn save_snapshot_and_mix_audio_samples_roundtrip() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = unsafe { make_restored_host(&vds) };
		{
			let m = unsafe { &mut *h }.machine.as_mut().unwrap();
			m.cpu.gpr[0] = 0xCAFE_1234;
		}
		let mut out_len = 0u32;
		let ptr = unsafe { vibe_save_snapshot(h, &mut out_len) };
		assert!(!ptr.is_null());
		assert!(out_len > 4);
		let saved = unsafe { std::slice::from_raw_parts(ptr, out_len as usize) }.to_vec();
		assert_eq!(&saved[..4], b"VDS1");
		unsafe { vibe_free(ptr, out_len as usize) };

		let h2 = vibe_create_machine(64, 1);
		assert_eq!(unsafe { vibe_restore_snapshot(h2, saved.as_ptr(), saved.len()) }, 0);
		assert_eq!(unsafe { &*h2 }.machine.as_ref().unwrap().cpu.gpr[0], 0xCAFE_1234);

		// Verify vibe_mix_audio_samples clamps excessive frame counts cleanly.
		let mut pcm = vec![1.0f32; 16_384 * 2];
		let n = unsafe { vibe_mix_audio_samples(h2, pcm.as_mut_ptr(), 1_000_000, 44_100.0) };
		assert_eq!(n, 16_384);
		assert_eq!(pcm[0], 0.0);

		unsafe {
			vibe_destroy_machine(h2);
			vibe_destroy_machine(h);
		}
	}

	#[test]
	fn net_poll_tx_and_push_rx_abi_work() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = unsafe { make_restored_host(&vds) };
		let mut buf = [0u8; 64];
		assert_eq!(unsafe { vibe_net_poll_tx(h, buf.as_mut_ptr(), buf.len()) }, 0);

		let sample = vec![0xFFu8; 60];
		{
			let m = unsafe { &mut *h }.machine.as_mut().unwrap();
			m.board.hw.ne2000.tx_frames.push(sample.clone());
		}
		// Too-small buffer leaves frame queued and returns negative length.
		assert_eq!(unsafe { vibe_net_poll_tx(h, buf.as_mut_ptr(), 16) }, -60);
		assert_eq!(unsafe { vibe_net_poll_tx(h, buf.as_mut_ptr(), buf.len()) }, 60);
		assert_eq!(&buf[..60], &sample[..]);
		assert_eq!(unsafe { vibe_net_poll_tx(h, buf.as_mut_ptr(), buf.len()) }, 0);

		// Inbound frame with RX disabled returns 0 (dropped) without panicking.
		let rx = [0xAAu8; 60];
		assert_eq!(unsafe { vibe_net_push_rx(h, rx.as_ptr(), rx.len()) }, 0);
		assert_eq!(unsafe { vibe_net_push_rx(h, std::ptr::null(), 60) }, -1);

		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn take_hwnd_sync_encodes_16_byte_le_packet() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = unsafe { make_restored_host(&vds) };
		let mut buf = [0u8; 16];
		assert_eq!(unsafe { vibe_take_hwnd_sync(h, buf.as_mut_ptr(), 16) }, 0);

		let ev = vibe_dev::machine::GuestHwndSyncEvent {
			opcode: 1,
			flags: 0x03, // visible | focused
			hwnd: 0x0012_3456,
			client_x: -12,
			client_y: 48,
			client_w: 640,
			client_h: 480,
		};
		unsafe { &mut *h }.hwnd_syncs.push_back(ev);

		// Too-small buffer keeps event queued and returns 0.
		assert_eq!(unsafe { vibe_take_hwnd_sync(h, buf.as_mut_ptr(), 15) }, 0);
		assert_eq!(unsafe { vibe_take_hwnd_sync(h, buf.as_mut_ptr(), 16) }, 16);

		assert_eq!(buf[0], 0x56);
		assert_eq!(buf[1], 1);
		assert_eq!(buf[2], ev.opcode);
		assert_eq!(buf[3], ev.flags);
		assert_eq!(u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]), ev.hwnd);
		assert_eq!(i16::from_le_bytes([buf[8], buf[9]]), ev.client_x);
		assert_eq!(i16::from_le_bytes([buf[10], buf[11]]), ev.client_y);
		assert_eq!(u16::from_le_bytes([buf[12], buf[13]]), ev.client_w);
		assert_eq!(u16::from_le_bytes([buf[14], buf[15]]), ev.client_h);

		assert_eq!(unsafe { vibe_take_hwnd_sync(h, buf.as_mut_ptr(), 16) }, 0);
		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn clean_idle_fb_present_and_zero_budget_run_fast_path() {
		use std::sync::atomic::Ordering;
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = unsafe { make_restored_host(&vds) };

		// Zero budget / zero insns returns 0 immediately.
		assert_eq!(unsafe { vibe_run_ms(h, 0, 12.0) }, 0);
		assert_eq!(unsafe { vibe_run_ms(h, 1000, 0.0) }, 0);

		// First framebuffer render populates cache; second clean render hits fast path.
		let p1 = unsafe { vibe_get_framebuffer(h) };
		assert!(!p1.is_null());
		assert_eq!(unsafe { vibe_get_screen_width(h) }, 800);
		assert_eq!(unsafe { vibe_get_screen_height(h) }, 600);
		let host_ref = unsafe { &mut *h };
		assert_eq!(host_ref.fb_mode, 2);
		assert!(!host_ref.machine.as_ref().unwrap().board.hw.svga.dirty);
		let p2 = unsafe { vibe_get_framebuffer(h) };
		assert_eq!(p1, p2);

		// First present publishes restored tiles; acknowledge them, then second clean present
		// skips bumping seq and returns 0.
		let n1 = unsafe { vibe_display_present(h) };
		assert!(n1 > 0);
		{
			let hdr = host_ref.display.header();
			hdr.consumed.store(hdr.seq.load(Ordering::Relaxed), Ordering::Release);
		}
		assert_eq!(unsafe { vibe_display_present(h) }, 0);
		let seq_after_idle1 = {
			let hdr = host_ref.display.header();
			let s = hdr.seq.load(Ordering::Relaxed);
			hdr.consumed.store(s, Ordering::Release);
			s
		};
		assert_eq!(unsafe { vibe_display_present(h) }, 0);
		assert_eq!(host_ref.display.header().seq.load(Ordering::Relaxed), seq_after_idle1);

		// vibe_display_invalidate forces the next present to run again.
		unsafe { vibe_display_invalidate(h) };
		assert!(unsafe { &*h }.display_dirty_invalidated);

		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn real_mode_sync_in_seg_bases_preserves_segments() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = unsafe { make_restored_host(&vds) };
		let host_ref = unsafe { &mut *h };
		let m = host_ref.machine.as_mut().unwrap();
		m.cpu.sys.cr0 &= !1;
		m.cpu.seg[0].selector = 0x1000;
		m.cpu.seg[0].base = 0x10000;
		m.cpu.seg[1].selector = 0x2000;
		m.cpu.seg[1].base = 0x20000;
		m.cpu.seg[2].selector = 0x3000;
		m.cpu.seg[2].base = 0x30000;
		m.cpu.seg[3].selector = 0x4000;
		m.cpu.seg[3].base = 0x40000;
		for i in 0..4 {
			m.cpu.seg[i].limit = 0xFFFF;
		}
		let mut st = jit_emit::JitState::default();
		sync_in_seg_bases(&mut st, &m.cpu, false, false, false);
		assert_eq!(st.es_base, 0x10000);
		assert_eq!(st.cs_base, 0x20000);
		assert_eq!(st.ss_base, 0x30000);
		assert_eq!(st.ds_base, 0x40000);
		assert_eq!(st.ss_sel, 0x3000);
		assert_eq!(st.seg_limit, [u32::MAX; 4]);

		sync_in_seg_bases(&mut st, &m.cpu, false, false, true);
		assert_eq!(st.es_base, 0);
		assert_eq!(st.cs_base, 0);
		assert_eq!(st.ss_base, 0);
		assert_eq!(st.ds_base, 0);
		assert_eq!(st.ss_sel, 0);

		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn real_mode_sync_in_compiles_and_rejects_unreal_mode() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = unsafe { make_restored_host(&vds) };
		let code_seg: u16 = 0x1000;
		let code_base = (code_seg as u64) << 4;
		{
			let host_ref = unsafe { &mut *h };
			let m = host_ref.machine.as_mut().unwrap();
			m.cpu.sys.cr0 &= !0x8000_0001; // CR0.PG=0, CR0.PE=0
			m.cpu.rflags &= !0x20100; // VM=0, TF=0
			m.cpu.sys.halted = false;
			m.cpu.sys.inhibit = false;
			m.cpu.sys.cpl = 0;
			m.cpu.seg[0].selector = 0x0000;
			m.cpu.seg[0].base = 0x00000;
			m.cpu.seg[1].selector = code_seg;
			m.cpu.seg[1].base = code_base;
			m.cpu.seg[1].big = false;
			m.cpu.seg[2].selector = 0x2000;
			m.cpu.seg[2].base = 0x20000;
			m.cpu.seg[2].big = false;
			m.cpu.seg[3].selector = 0x3000;
			m.cpu.seg[3].base = 0x30000;
			m.cpu.rip = 0x0100;
			m.cpu.update_mode();
			m.board.hw.chip.a20 = false;
			// Write a small real-mode block: add ax, 1; inc cx; jmp short -5 (infinite loop).
			let addr = (code_base + 0x0100) as usize;
			m.board.hw.ram[addr..addr + 6].copy_from_slice(&[0x05, 0x01, 0x00, 0x41, 0xEB, 0xFA]);
		}

		// Standard 16-bit real mode with A20 off must sync in and emit a valid WASM module.
		assert_eq!(unsafe { vibe_jit_sync_in(h) }, 1);
		{
			let st = &unsafe { &*h }.jit.state;
			assert_ne!(st.mode_flags & jit_emit::MODE_ELIGIBLE, 0);
			assert_eq!(
				st.mode_flags
					& (jit_emit::MODE_IS32
						| jit_emit::MODE_PM16
						| jit_emit::MODE_V86
						| jit_emit::MODE_PAGING
						| jit_emit::MODE_A20),
				0
			);
			assert_eq!(st.cs_base, code_base as u32);
		}
		let seed = 0x0100u32;
		let mut out_len = 0u32;
		let ptr = unsafe { vibe_jit_compile_batch(h, &seed, 1, &mut out_len) };
		assert!(!ptr.is_null(), "real-mode compile must succeed");
		assert!(out_len > 8);
		let wasm = unsafe { std::slice::from_raw_parts(ptr, out_len as usize) };
		assert_eq!(&wasm[..4], b"\0asm");
		let meta_len = unsafe { vibe_jit_meta_len(h) };
		let meta_ptr = unsafe { vibe_jit_meta_ptr(h) };
		assert!(meta_len >= 2 && !meta_ptr.is_null());
		let meta = unsafe { std::slice::from_raw_parts(meta_ptr, meta_len as usize) };
		assert!(meta[0] > 0, "expected at least 1 compiled block entry");
		unsafe { vibe_free(ptr, out_len as usize) };

		// Flipping A20 on must set MODE_A20 in mode_flags.
		unsafe { &mut *h }.machine.as_mut().unwrap().board.hw.chip.a20 = true;
		assert_eq!(unsafe { vibe_jit_sync_in(h) }, 1);
		assert_ne!(unsafe { &*h }.jit.state.mode_flags & jit_emit::MODE_A20, 0);

		// Unreal mode (cs_base != cs_sel << 4) must bail cleanly.
		unsafe { &mut *h }.machine.as_mut().unwrap().cpu.seg[1].base = code_base + 0x10;
		assert_eq!(unsafe { vibe_jit_sync_in(h) }, 0);
		assert_eq!(unsafe { &*h }.jit.state.mode_flags, 0);

		// Big real mode (CS.big=1 while CR0.PE=0) must also bail cleanly.
		{
			let m = unsafe { &mut *h }.machine.as_mut().unwrap();
			m.cpu.seg[1].base = code_base;
			m.cpu.seg[1].big = true;
			m.cpu.update_mode();
		}
		assert_eq!(unsafe { vibe_jit_sync_in(h) }, 0);
		assert_eq!(unsafe { &*h }.jit.state.mode_flags, 0);

		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn real_mode_load_seg_accepts_nonzero_and_zero_es_ds() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = unsafe { make_restored_host(&vds) };
		{
			let host_ref = unsafe { &mut *h };
			let m = host_ref.machine.as_mut().unwrap();
			m.cpu.sys.cr0 &= !1;
			m.cpu.rflags &= !0x20000;
			m.cpu.update_mode();
			host_ref.jit.state.mode_flags = jit_emit::MODE_ELIGIBLE | jit_emit::MODE_A20;
			host_ref.jit.state.seg_limit = [u32::MAX; 4];
			host_ref.jit.state.v86_seg_dirty = 3;
		}
		assert_eq!(unsafe { vibe_jit_load_seg(h, 0, 0x1234) }, 1);
		assert_eq!(unsafe { vibe_jit_load_seg(h, 3, 0xABCD) }, 1);
		{
			let st = &unsafe { &*h }.jit.state;
			assert_eq!(st.es_sel, 0x1234);
			assert_eq!(st.es_base, 0x12340);
			assert_eq!(st.ds_sel, 0xABCD);
			assert_eq!(st.ds_base, 0xABCD0);
			assert_eq!(st.seg_limit[0], u32::MAX);
			assert_eq!(st.seg_limit[3], u32::MAX);
			assert_eq!(st.v86_seg_dirty, 0);
		}
		// Selectors 0x0000..=0x0003 are valid paragraph segments in real mode.
		assert_eq!(unsafe { vibe_jit_load_seg(h, 0, 0x0000) }, 1);
		assert_eq!(unsafe { vibe_jit_load_seg(h, 3, 0x0002) }, 1);
		{
			let st = &unsafe { &*h }.jit.state;
			assert_eq!(st.es_sel, 0x0000);
			assert_eq!(st.es_base, 0x00000);
			assert_eq!(st.ds_sel, 0x0002);
			assert_eq!(st.ds_base, 0x00020);
		}
		// Flat 32-bit protected mode must still reject null ES/DS selectors.
		{
			let host_ref = unsafe { &mut *h };
			let m = host_ref.machine.as_mut().unwrap();
			m.cpu.sys.cr0 |= 1;
			m.cpu.update_mode();
			host_ref.jit.state.mode_flags = jit_emit::MODE_ELIGIBLE | jit_emit::MODE_IS32;
		}
		assert_eq!(unsafe { vibe_jit_load_seg(h, 0, 0x0000) }, 0);
		assert_eq!(unsafe { vibe_jit_load_seg(h, 3, 0x0000) }, 0);

		unsafe { vibe_destroy_machine(h) };
	}

	#[test]
	fn real_mode_data_only_smc_avoids_early_quarantine() {
		let vds = build_test_vds(2 * 1024 * 1024, 0, 0, false, false, false);
		let h = unsafe { make_restored_host(&vds) };
		let phys = 0x15000u32;
		{
			let host_ref = unsafe { &mut *h };
			let m = host_ref.machine.as_mut().unwrap();
			m.board.hw.ram[phys as usize] = 0x90;
			host_ref.jit.state.mode_flags = jit_emit::MODE_ELIGIBLE;
			host_ref.jit.record_code_byte(phys, 0, 0x90);
			host_ref.jit.protect_code_page(&m.board.hw.ram, phys);
			m.board.hw.watch_code_page(phys as u64);
		}

		// Speculative EXIT_SMC traps in fill_tlb must not increment smc_page_hits or quarantine.
		for _ in 0..10 {
			let rc = unsafe { vibe_jit_fill_tlb(h, phys + 0x100, 1) };
			assert_eq!(rc, 0);
			assert_eq!(unsafe { &*h }.jit.state.exit_reason, jit_emit::EXIT_SMC);
		}
		{
			let host_ref = unsafe { &*h };
			assert!(host_ref.jit.smc_thrash_pages.is_empty());
			assert_eq!(host_ref.jit.smc_page_hits.get(&phys).copied().unwrap_or(0), 0);
		}

		// Real-mode data-only writes tolerate > 8 hits without evicting or quarantining.
		let mut out = [0u32; 8];
		{
			let host_ref = unsafe { &mut *h };
			let m = host_ref.machine.as_mut().unwrap();
			for _ in 0..20 {
				m.board.hw.code_writes.push(phys >> 12);
			}
		}
		assert_eq!(unsafe { vibe_jit_take_dirty_pages(h, out.as_mut_ptr(), 8) }, 0);
		assert!(unsafe { &*h }.jit.code_pages.contains(&phys));
		assert!(unsafe { &*h }.jit.smc_thrash_pages.is_empty());

		// A real code-byte change still immediately evicts and returns phys.
		unsafe { &mut *h }.machine.as_mut().unwrap().board.hw.ram[phys as usize] = 0xCC;
		unsafe { &mut *h }.machine.as_mut().unwrap().board.hw.code_writes.push(phys >> 12);
		assert_eq!(unsafe { vibe_jit_take_dirty_pages(h, out.as_mut_ptr(), 8) }, 1);
		assert_eq!(out[0], phys);
		assert!(!unsafe { &*h }.jit.code_pages.contains(&phys));

		// 32-bit mode keeps the tighter SMC_DATA_ONLY_QUARANTINE_LIMIT (8).
		{
			let host_ref = unsafe { &mut *h };
			let m = host_ref.machine.as_mut().unwrap();
			m.board.hw.ram[phys as usize] = 0x90;
			host_ref.jit.state.mode_flags = jit_emit::MODE_ELIGIBLE | jit_emit::MODE_IS32;
			host_ref.jit.record_code_byte(phys, 0, 0x90);
			host_ref.jit.protect_code_page(&m.board.hw.ram, phys);
			m.board.hw.watch_code_page(phys as u64);
			for _ in 0..jit_emit::SMC_DATA_ONLY_QUARANTINE_LIMIT {
				m.board.hw.code_writes.push(phys >> 12);
			}
		}
		assert_eq!(unsafe { vibe_jit_take_dirty_pages(h, out.as_mut_ptr(), 8) }, 1);
		assert_eq!(out[0], phys);
		assert!(unsafe { &*h }.jit.smc_thrash_pages.contains(&phys));

		unsafe { vibe_destroy_machine(h) };
	}
}
