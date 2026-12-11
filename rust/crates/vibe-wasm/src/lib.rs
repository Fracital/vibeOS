//! The vibeDOS RS engine for the browser: a C ABI over vibe_dev::Machine, built as a
//! wasm32-unknown-unknown cdylib and driven by src/dom/vibebox/vibeRustEngine.ts.
//!
//! The page imports two functions into the module's "env" namespace, vibe_host_now_ms
//! (performance.now) and vibe_host_wall_ms (Date.now), because std has no clock on this target.
//!
//! Lifecycle: vibe_create_machine, then vibe_attach_disk for each image the snapshot expects,
//! then vibe_restore_snapshot with the brotli-decoded VDS1 bytes. Byte buffers cross the boundary
//! through vibe_alloc and vibe_free. After that the page calls vibe_run once per frame,
//! vibe_get_framebuffer for R, G, B, A pixels, and vibe_send_key / vibe_send_mouse for input.

use std::cell::RefCell;

use vibe_dev::clock::Instant;
use vibe_dev::disk::{Disk, MemSource};
use vibe_dev::machine::MachineConfig;
use vibe_dev::Machine;

pub struct Host {
	ram_mb: u32,
	cpu_count: u32,
	disks: Vec<(u8, Vec<u8>)>,
	machine: Option<Machine>,
	fb: Vec<u32>,
	width: u32,
	height: u32,
	error: String,
	text: String,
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
	Box::into_raw(Box::new(Host { ram_mb, cpu_count, disks: Vec::new(), machine: None, fb: Vec::new(), width: 0, height: 0, error: String::new(), text: String::new() }))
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
	h.disks.push((drive as u8, bytes));
	0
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
	match Machine::restore(vds, cfg) {
		Ok(m) => {
			h.machine = Some(m);
			h.error.clear();
			0
		}
		Err(e) => {
			h.error = format!("restore: {e} (VM set to {} MB, {} CPUs)", h.ram_mb, h.cpu_count);
			-1
		}
	}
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
	let deadline = Instant::now() + std::time::Duration::from_secs_f64(budget_ms.max(0.0) / 1000.0);
	m.run_frame(max_insns as u64, deadline).instructions as u32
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
	let (w, hh) = m.render(&mut h.fb);
	h.width = w;
	h.height = hh;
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

/// PS/2 mouse motion: `x` right and `y` down are relative counts since the last call, `buttons`
/// bit 0 left, 1 right, 2 middle.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_send_mouse(h: *mut Host, x: i32, y: i32, buttons: u32) {
	let Some(m) = (unsafe { host(h) }).and_then(|h| h.machine.as_mut()) else { return };
	m.mouse(x, y, buttons as u8);
}

/// The text screen as ASCII lines when the guest is in a text mode (empty otherwise); returns a
/// pointer to vibe_text_len bytes, valid until the next call.
///
/// # Safety
/// `h` from vibe_create_machine.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_text_screen(h: *mut Host) -> *const u8 {
	let Some(h) = (unsafe { host(h) }) else { return std::ptr::null() };
	h.text = match h.machine.as_ref() {
		Some(m) if m.board.hw.vga.is_text_mode() && !m.board.hw.svga.is_enabled() => m.text_screen(),
		_ => String::new(),
	};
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
