//! Live dynamic display resize for real-mode 4bpp planar VGA Windows guests
//! (Windows 3.0 `VGA.DRV`, and optionally Windows 2.03 / 1.01).
//!
//! In 16-color planar VGA (`0xA000:0000`, 64 KiB per plane = 65,536 bytes), any resolution
//! `(W, H)` with `W % 16 == 0`, `stride = W / 8 <= 126` (fits signed imm8 in `sub cx, imm8`),
//! and `stride * H <= 64512` (leaving 1024 bytes at the end of the 64 KiB plane for `VGA.DRV`'s
//! two cursor save buffers) fits in the exact same 0xA000 aperture with zero bank switching.
//!
//! For any requested viewport `(req_w, req_h)`, we pick the largest `(W, H)` matching the
//! exact aspect ratio within the 64 KiB planar budget (for example `1280x694` -> `960x520`,
//! `120 * 520 = 62,400 <= 64,512`, aspect 1.846 vs 1.844).

use std::collections::HashMap;

use vibe_cpu::{Bus, Cpu, CS, DS, ES, SS};

use crate::machine::Hw;
use crate::ram::Ram;

/// Callback IDs for `FE 38 id` traps owned by `Win30DisplayResizer`.
pub const CB_WIN30_RESIZE: u8 = 0xC5;
pub const CB_WIN30_RESIZE_RET: u8 = 0xC6;

const TRAP_ENTRY: [u8; 3] = [0xFE, 0x38, CB_WIN30_RESIZE];
const TRAP_RET: [u8; 3] = [0xFE, 0x38, CB_WIN30_RESIZE_RET];

const RSP: usize = 4;

/// Maximum visible planar VRAM bytes, leaving 1024 bytes (`0x400`) inside the 64 KiB `0xA000`
/// plane for `VGA.DRV`'s two cursor save buffers (`0xA0 + 9 * 64 = 0x2E0` bytes).
const MAX_PLANAR_BYTES: u32 = 64_512;
/// Maximum planar width in pixels (`126 * 8 = 1008`, keeping `stride <= 126 <= 127` so
/// `sub cx, imm8` (`83 E9 XX`) in `VGA.DRV` never overflows signed int8).
const MAX_PLANAR_WIDTH: u32 = 1008;
const MIN_PLANAR_WIDTH: u32 = 640;
const MIN_PLANAR_HEIGHT: u32 = 400;
const MAX_PLANAR_HEIGHT: u32 = 768;

const WS_MINIMIZE: u32 = 0x2000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_MAXIMIZE: u32 = 0x0100_0000;

const IN_FLIGHT_TIMEOUT_INSTRS: u64 = 2_000_000_000;

/// Maps an arbitrary requested viewport `(req_w, req_h)` to an aspect-matched 4bpp planar VGA
/// resolution `(W, H)` where `W % 16 == 0`, `H % 2 == 0`, `W <= 1008`, and `(W / 8) * H <= 64512`.
pub fn fit_planar_vga_size(req_w: u32, req_h: u32) -> (u32, u32) {
	let rw = req_w.max(MIN_PLANAR_WIDTH) as f64;
	let rh = req_h.max(MIN_PLANAR_HEIGHT) as f64;
	let area = (rw / 8.0) * rh;
	let scale_w = (MAX_PLANAR_WIDTH as f64 / rw).min(1.0);
	let scale_h = (MAX_PLANAR_HEIGHT as f64 / rh).min(1.0);
	let scale_area = if area > MAX_PLANAR_BYTES as f64 {
		(MAX_PLANAR_BYTES as f64 / area).sqrt()
	} else {
		1.0
	};
	let scale = scale_w.min(scale_h).min(scale_area);

	let mut w = (((rw * scale) / 16.0).round() as u32 * 16).clamp(MIN_PLANAR_WIDTH, MAX_PLANAR_WIDTH);
	let aspect = rh / rw;
	let mut h = (((w as f64 * aspect) / 2.0).round() as u32 * 2).clamp(MIN_PLANAR_HEIGHT, MAX_PLANAR_HEIGHT);

	// Step down width (preserving aspect) if rounding pushed stride * h slightly over budget.
	while (w / 8) * h > MAX_PLANAR_BYTES && w > MIN_PLANAR_WIDTH {
		w -= 16;
		h = (((w as f64 * aspect) / 2.0).round() as u32 * 2).clamp(MIN_PLANAR_HEIGHT, MAX_PLANAR_HEIGHT);
	}
	while (w / 8) * h > MAX_PLANAR_BYTES && h > MIN_PLANAR_HEIGHT {
		h -= 2;
	}
	(w, h)
}

#[derive(Clone, Debug)]
struct RealNeModule {
	seg: u16,
	base: u64,
	auto_ds: u16,
	/// Raw segment table handles (1-based index -> `segs[idx - 1]`).
	segs: Vec<(u16, u16, u16)>, // (handle, flags, file_len)
}

#[derive(Clone, Debug)]
struct EntryHook {
	phys: [u64; 3],
	orig: [u8; 3],
	armed: bool,
}

#[derive(Clone, Debug)]
struct Win16CallSpec {
	sel: u16,
	off: u16,
	args: Vec<u16>,
}

#[derive(Clone, Debug)]
struct SavedRealState {
	gpr: [u64; 16],
	rip: u64,
	rflags: u64,
	cs: u16,
	ds: u16,
	es: u16,
	ss: u16,
	expected_ret_sp: u16,
}

#[derive(Clone, Debug)]
struct RealResizeBatch {
	hooks: Vec<EntryHook>,
	ret_sel: u16,
	ret_off: u16,
	ret_phys: [u64; 3],
	ret_orig: [u8; 3],
	ret_armed: bool,
	calls: Vec<Win16CallSpec>,
	saved: Option<SavedRealState>,
	in_flight_instrs: u64,
	polls: u32,
	aborted: bool,
}

#[derive(Default)]
pub struct Win30DisplayResizer {
	batch: Option<RealResizeBatch>,
	pending_resize: Option<(u32, u32)>,
	active_planar_size: Option<(u16, u16)>,
	cached_disp_base: Option<u64>,
	cached_d6_pinned: bool,
	cached_d7_pinned: bool,
	cached_d8_pinned: bool,
	sync_seg_cooldown: u32,
	pub log: Vec<String>,
}

impl Win30DisplayResizer {
	pub fn is_active(&self) -> bool {
		self.batch.as_ref().is_some_and(|b| !b.aborted)
	}

	pub fn has_active_planar_size(&self) -> bool {
		self.active_planar_size.is_some()
	}

	/// Scrubs all armed entry hooks and return traps before writing a snapshot.
	pub fn disarm_all(&mut self, hw: &mut Hw) {
		self.disarm(hw);
	}

	/// Returns true when at least one real-mode resize entry hook or return trap is armed.
	pub fn has_active_traps(&self) -> bool {
		self.batch.as_ref().is_some_and(|b| b.ret_armed || b.hooks.iter().any(|h| h.armed))
	}

	/// Restores original bytes for every armed real-mode resize hook and return trap inside `mem`
	/// without mutating live state (used when serializing VDS1 snapshots).
	pub fn unpatch_all_into(&self, mem: &mut dyn crate::hle64::GuestPhysMem64) {
		fn restore_if_match(mem: &mut dyn crate::hle64::GuestPhysMem64, phys: &[u64; 3], trap: &[u8; 3], orig: &[u8; 3]) {
			let mut cur = [0u8; 3];
			let ok = (0..3).all(|k| mem.read_phys_bytes(phys[k], &mut cur[k..k + 1]));
			if ok && &cur == trap {
				for k in 0..3 {
					let _ = mem.write_phys_bytes(phys[k], &orig[k..k + 1]);
				}
			}
		}
		if let Some(batch) = self.batch.as_ref() {
			for h in &batch.hooks {
				if h.armed {
					restore_if_match(mem, &h.phys, &TRAP_ENTRY, &h.orig);
				}
			}
			if batch.ret_armed {
				restore_if_match(mem, &batch.ret_phys, &TRAP_RET, &batch.ret_orig);
			}
		}
	}

	pub fn reset(&mut self, hw: &mut Hw) {
		self.disarm_all(hw);
		self.batch = None;
		self.pending_resize = None;
		self.active_planar_size = None;
		self.cached_disp_base = None;
		self.cached_d6_pinned = false;
		self.cached_d7_pinned = false;
		self.cached_d8_pinned = false;
		self.sync_seg_cooldown = 0;
	}

	fn note(&mut self, msg: String) {
		if self.log.len() >= 64 {
			self.log.remove(0);
		}
		self.log.push(msg);
	}

	/// Adopts a pre-resized real-mode Windows 3.0 planar VGA snapshot (e.g. un-rebaked
	/// 944x532 win30.vds.br) on restore so VGA.DRV latch scratch bytes (0xBFF8..0xBFFF)
	/// are relocated and lazily loaded seg 6/7/8 get patched to the active stride.
	pub fn on_restore(&mut self, cpu: &Cpu, hw: &mut Hw) {
		if cpu.sys.protected() || hw.svga.is_enabled() || !hw.vga.is_planar_mode() {
			return;
		}
		let w = hw.vga.width as u16;
		let h = hw.vga.height as u16;
		if (w <= 640 && h <= 480) || (w % 8) != 0 {
			return;
		}
		let Some(mod_disp) = find_real_ne_module(&hw.ram, "DISPLAY") else { return };
		if mod_disp.segs.len() < 10 {
			return;
		}
		let disp1_seg = mod_disp.segs[0].0;
		if disp1_seg < 0x0500 {
			return;
		}
		let Some((hmap, smap)) = build_global_heap_maps(&hw.ram, disp1_seg) else { return };
		let resolve_seg = |idx1: usize| -> Option<(u16, u32)> {
			let &(handle, _flags, flen) = mod_disp.segs.get(idx1.checked_sub(1)?)?;
			if handle == 0 {
				return None;
			}
			let seg = if let Some(&s) = hmap.get(&handle) {
				s
			} else if handle >= 0x0500 {
				handle
			} else {
				return None;
			};
			let size = smap.get(&seg).copied().unwrap_or(flen as u32);
			Some((seg, size))
		};
		let target_stride = w / 8;
		let mut relocated = 0u32;
		for idx1 in 1..=mod_disp.segs.len() {
			if let Some((seg, sz)) = resolve_seg(idx1) {
				relocated += relocate_win30_latch_scratch(hw, (seg as u64) << 4, sz);
			}
		}
		if relocated > 0 {
			clear_stale_win30_latch_dash(hw, w, h);
		}
		let mut d4_pinned = false;
		if let Some((seg, sz)) = resolve_seg(4) {
			let base = (seg as u64) << 4;
			if sz >= 0x10 && read_phys_u16(&hw.ram, base) == Some(0xA000) {
				write_phys_u16(hw, base + 2, w);
				write_phys_u16(hw, base + 4, h);
				write_phys_u16(hw, base + 6, target_stride);
				d4_pinned = true;
			}
		}
		let mut d5_pinned = false;
		if let Some((seg, sz)) = resolve_seg(5) {
			let base = (seg as u64) << 4;
			if sz >= 0xC0
				&& read_phys_u8(&hw.ram, base + 0x71) == Some(0xBE)
				&& read_phys_u8(&hw.ram, base + 0xA8) == Some(0x3D)
				&& read_phys_u8(&hw.ram, base + 0xAD) == Some(0xBF)
				&& read_phys_u8(&hw.ram, base + 0xB7) == Some(0xBA)
			{
				write_phys_u16(hw, base + 0x72, w.saturating_sub(1));
				write_phys_u16(hw, base + 0xA9, h);
				write_phys_u16(hw, base + 0xAE, target_stride);
				write_phys_u16(hw, base + 0xB8, w);
				d5_pinned = true;
			}
		}
		let d6_pinned = resolve_seg(6).is_some_and(|(seg, sz)| patch_win30_seg6(hw, (seg as u64) << 4, sz, w, h, target_stride));
		let d7_pinned = resolve_seg(7).is_some_and(|(seg, sz)| patch_win30_seg7(hw, (seg as u64) << 4, sz, target_stride));
		let d8_pinned = resolve_seg(8).is_some_and(|(seg, sz)| patch_win30_seg8(hw, (seg as u64) << 4, sz, target_stride));
		let mut d9_pinned = false;
		if let Some((seg, sz)) = resolve_seg(9) {
			let base = (seg as u64) << 4;
			if sz >= 0x13D0
				&& read_phys_u8(&hw.ram, base + 0x0F90) == Some(0xC7)
				&& read_phys_u8(&hw.ram, base + 0x13B7) == Some(0xC7)
				&& read_phys_u8(&hw.ram, base + 0x13BC) == Some(0xC7)
			{
				write_phys_u16(hw, base + 0x0F93, target_stride);
				write_phys_u16(hw, base + 0x13BA, target_stride);
				write_phys_u16(hw, base + 0x13BF, target_stride);
				d9_pinned = true;
			}
		}
		for (idx1, ok) in [(4usize, d4_pinned), (5, d5_pinned), (6, d6_pinned), (7, d7_pinned), (8, d8_pinned), (9, d9_pinned)] {
			if ok {
				clear_win30_seg_discardable(hw, mod_disp.base, idx1);
			}
		}
		self.active_planar_size = Some((w, h));
		self.cached_disp_base = Some(mod_disp.base);
		self.cached_d6_pinned = d6_pinned;
		self.cached_d7_pinned = d7_pinned;
		self.cached_d8_pinned = d8_pinned;
		self.sync_seg_cooldown = 0;
	}

	/// Attempts a live dynamic planar VGA resize on a running Real-Mode Windows 3.0 guest.
	/// Returns `Some((actual_w, actual_h))` if recognized and handled, or `None` otherwise.
	pub fn request(&mut self, cpu: &Cpu, hw: &mut Hw, req_w: u32, req_h: u32) -> Option<(u32, u32)> {
		if cpu.sys.protected() || hw.svga.is_enabled() || !hw.vga.is_planar_mode() {
			return None;
		}
		let (new_w_u32, new_h_u32) = fit_planar_vga_size(req_w, req_h);
		let new_w = new_w_u32 as u16;
		let new_h = new_h_u32 as u16;
		let old_w = hw.vga.width as u16;
		let old_h = hw.vga.height as u16;
		if old_w == new_w && old_h == new_h {
			self.pending_resize = None;
			if self.active_planar_size.is_none() {
				self.on_restore(cpu, hw);
			}
			return Some((new_w_u32, new_h_u32));
		}

		// Never clobber an in-flight Win16 call stack; queue the latest size and replay on return.
		// If the in-flight batch already timed out (aborted), return None rather than queuing a
		// pending resize that on_ret_trap will discard.
		if let Some(b) = self.batch.as_ref() {
			if b.saved.is_some() {
				if b.aborted {
					return None;
				}
				self.pending_resize = Some((req_w, req_h));
				return Some((new_w_u32, new_h_u32));
			}
		}
		self.disarm(hw);
		self.batch = None;

		let mod_disp = find_real_ne_module(&hw.ram, "DISPLAY")?;
		let mod_gdi = find_real_ne_module(&hw.ram, "GDI")?;
		let mod_user = find_real_ne_module(&hw.ram, "USER")?;

		// Windows 3.0 VGA.DRV has 10 segments (autoDs=10); Windows 2.03 VGA.DRV has 8 segments (autoDs=8).
		if mod_disp.auto_ds < 1 || mod_gdi.auto_ds < 1 || mod_user.auto_ds < 2 {
			return None;
		}
		if mod_disp.segs.len() == 8 {
			return self.request_win203(hw, &mod_disp, &mod_gdi, &mod_user, old_w, old_h, new_w, new_h);
		}
		if mod_disp.segs.len() < 10 {
			return None;
		}

		// Resolve fixed seg 1 of DISPLAY first so we can walk the global heap arena chain.
		let disp1_seg = mod_disp.segs[0].0;
		let disp3_seg = mod_disp.segs[2].0;
		if disp1_seg < 0x0500 || disp3_seg < 0x0500 {
			return None;
		}
		let (hmap, smap) = build_global_heap_maps(&hw.ram, disp1_seg)?;

		let resolve_seg = |m: &RealNeModule, idx1: usize| -> Option<(u16, u32)> {
			let &(handle, _flags, flen) = m.segs.get(idx1.checked_sub(1)?)?;
			if handle == 0 {
				return None;
			}
			let seg = if let Some(&s) = hmap.get(&handle) {
				s
			} else if handle >= 0x0500 {
				handle
			} else {
				return None;
			};
			let size = smap.get(&seg).copied().unwrap_or(flen as u32);
			Some((seg, size))
		};

		let (d1_seg, d1_sz) = resolve_seg(&mod_disp, 1)?;
		let (d3_seg, d3_sz) = resolve_seg(&mod_disp, 3)?;
		let d4 = resolve_seg(&mod_disp, 4);
		let d5 = resolve_seg(&mod_disp, 5);
		let d6 = resolve_seg(&mod_disp, 6);
		let d7 = resolve_seg(&mod_disp, 7);
		let d8 = resolve_seg(&mod_disp, 8);
		let d9 = resolve_seg(&mod_disp, 9);
		let (gdi_ds_seg, gdi_ds_sz) = resolve_seg(&mod_gdi, mod_gdi.auto_ds as usize)?;
		let (user_fix_seg, user_fix_sz) = resolve_seg(&mod_user, mod_user.auto_ds as usize - 1)?;
		let (user_ds_seg, user_ds_sz) = resolve_seg(&mod_user, mod_user.auto_ds as usize)?;

		let d1_base = (d1_seg as u64) << 4;
		let d3_base = (d3_seg as u64) << 4;
		let gdi_ds_base = (gdi_ds_seg as u64) << 4;
		let user_fix_base = (user_fix_seg as u64) << 4;
		let user_ds_base = (user_ds_seg as u64) << 4;

		// Verify Win3.0 VGA.DRV instruction signatures before patching any code bytes.
		if d1_sz < 0x1400
			|| d3_sz < 0x1F20
			|| read_phys_u16(&hw.ram, d1_base) != Some(0xA000)
			|| read_phys_u8(&hw.ram, d1_base + 0x0129) != Some(0xBF)
			|| read_phys_u8(&hw.ram, d1_base + 0x013A) != Some(0xB8)
			|| read_phys_u8(&hw.ram, d1_base + 0x02E5) != Some(0xB8)
			|| read_phys_u8(&hw.ram, d1_base + 0x0321) != Some(0x83)
			|| read_phys_u8(&hw.ram, d1_base + 0x0322) != Some(0xE9)
			|| read_phys_u8(&hw.ram, d1_base + 0x034C) != Some(0x81)
			|| read_phys_u8(&hw.ram, d1_base + 0x034D) != Some(0xE9)
			|| read_phys_u8(&hw.ram, d1_base + 0x0430) != Some(0x96)
			|| read_phys_u8(&hw.ram, d3_base + 0x05EF) != Some(0x81)
			|| read_phys_u8(&hw.ram, d3_base + 0x05F0) != Some(0xC7)
			|| read_phys_u8(&hw.ram, d3_base + 0x07D5) != Some(0x2D)
			|| read_phys_u8(&hw.ram, d3_base + 0x0829) != Some(0xB8)
		{
			return None;
		}

		let sys_met_off = find_sys_metrics_off(&hw.ram, user_ds_base, user_ds_sz, old_w, old_h)?;
		let hwnd_desktop = find_win30_desktop_hwnd(&hw.ram, user_ds_base, user_ds_sz, old_w, old_h)?;

		let old_stride = old_w / 8;
		let new_stride = new_w / 8;
		let save_base = new_stride.checked_mul(new_h)?;
		let save_base2 = save_base.checked_add(0x00A0)?;

		// 1. Patch VGA.DRV seg 1 (_TEXT): physical_device, cursor save buffers, stride & height clamps, map_xy.
		write_phys_u16(hw, d1_base + 0x0002, new_w);
		write_phys_u16(hw, d1_base + 0x0006, new_stride);
		for off in [0x012Au64, 0x025A, 0x0294] {
			write_phys_u16(hw, d1_base + off, save_base);
		}
		for off in [0x02DFu64, 0x02E9, 0x03B3] {
			write_phys_u16(hw, d1_base + off, save_base2);
		}
		write_phys_u16(hw, d1_base + 0x013B, new_stride.saturating_sub(5));
		write_phys_u16(hw, d1_base + 0x02E6, new_stride.saturating_sub(9));
		write_phys_u16(hw, d1_base + 0x039C, new_stride.saturating_sub(9));
		write_phys_u8(hw, d1_base + 0x0323, new_stride as u8);
		write_phys_u16(hw, d1_base + 0x034E, new_h);

		// Relocate VGA.DRV's hardcoded latch-scratch bytes (0xBFFC/0xBFF8) to 0xFFFC/0xFFF8
		// so modes larger than 48 KiB (e.g. 944x532, 928x552, 800x600) do not render stray
		// 8-pixel black/white horizontal dashes inside visible planar VRAM.
		// 0xFEE0..0xFFFF is unused above MAX_PLANAR_BYTES (0xFC00) + cursor saves (0x02E0).
		for idx1 in 1..=mod_disp.segs.len() {
			if let Some((seg, sz)) = resolve_seg(&mod_disp, idx1) {
				relocate_win30_latch_scratch(hw, (seg as u64) << 4, sz);
			}
		}

		// Patch map_xy (0x0430..0x0448, 24 bytes): si = (ax >> 3) + si * new_stride (preserving dx).
		let [slo, shi] = new_stride.to_le_bytes();
		let map_xy_code: [u8; 24] = [
			0x96, // xchg si, ax
			0xD1, 0xFE, // sar si, 1
			0xD1, 0xFE, // sar si, 1
			0xD1, 0xFE, // sar si, 1
			0x52, // push dx
			0xBA, slo, shi, // mov dx, new_stride
			0xF7, 0xEA, // imul dx
			0x5A, // pop dx
			0x03, 0xF0, // add si, ax
			0xC3, // ret
			0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90,
		];
		hw.write(d1_base + 0x0430, &map_xy_code);

		write_phys_u16(hw, d1_base + 0x08D3, new_h);
		write_phys_u16(hw, d1_base + 0x08D9, new_h);
		for off in [
			0x10B7u64, 0x1130, 0x11C6, 0x11DA, 0x1203, 0x1219, 0x1249, 0x1268, 0x128B, 0x12BA,
			0x12D5, 0x12F7, 0x1319, 0x132B, 0x1353,
		] {
			write_phys_u16(hw, d1_base + off, new_stride);
		}
		// PatBlt 8x8 brush inner loop: `mov bx, 7 * stride` (`bb 30 02` at 0x126C).
		write_phys_u16(hw, d1_base + 0x126D, new_stride.saturating_mul(7));

		// 2. Patch VGA.DRV seg 3 (BitBlt / StrBlt).
		for off in [
			0x05F1u64, 0x060E, 0x082A, 0x140E, 0x1429, 0x17AD, 0x17B6, 0x17BF, 0x17C8, 0x17D1,
			0x17DA, 0x17E3, 0x17EC, 0x1831, 0x183E, 0x184B, 0x1858, 0x1865, 0x1872, 0x187F, 0x188C,
			0x1A04, 0x1AE7, 0x1E5A, 0x1E8C, 0x1ECF, 0x1F11,
		] {
			write_phys_u16(hw, d3_base + off, new_stride);
		}
		write_phys_u16(hw, d3_base + 0x07D6, new_w);
		write_phys_u16(hw, d3_base + 0x07DC, new_w);
		for off in [0x1415u64, 0x1ADD, 0x1D94, 0x1DBE, 0x1DF9, 0x1E33] {
			write_phys_u16(hw, d3_base + off, new_stride.saturating_sub(1));
		}

		// 3. Patch VGA.DRV movable/load-on-call segments 4, 5, 7, 8, 9 if loaded in conventional RAM.
		// Segments 7 (+0xC7: mov ax, stride; mul [bp+0Eh]) and 8 (+0x16D: mov ax, stride; mul cx)
		// are loaded on demand by Ellipse/Output callers (e.g. REVERSI.EXE) and default to stride 80.
		let mut d4_pinned = false;
		if let Some((seg, sz)) = d4 {
			let base = (seg as u64) << 4;
			if sz >= 0x10 && read_phys_u16(&hw.ram, base) == Some(0xA000) {
				write_phys_u16(hw, base + 2, new_w);
				write_phys_u16(hw, base + 4, new_h);
				write_phys_u16(hw, base + 6, new_stride);
				d4_pinned = true;
			}
		}
		let mut d5_pinned = false;
		if let Some((seg, sz)) = d5 {
			let base = (seg as u64) << 4;
			if sz >= 0xC0
				&& read_phys_u8(&hw.ram, base + 0x71) == Some(0xBE)
				&& read_phys_u8(&hw.ram, base + 0xA8) == Some(0x3D)
				&& read_phys_u8(&hw.ram, base + 0xAD) == Some(0xBF)
				&& read_phys_u8(&hw.ram, base + 0xB7) == Some(0xBA)
			{
				write_phys_u16(hw, base + 0x72, new_w.saturating_sub(1));
				write_phys_u16(hw, base + 0xA9, new_h);
				write_phys_u16(hw, base + 0xAE, new_stride);
				write_phys_u16(hw, base + 0xB8, new_w);
				d5_pinned = true;
			}
		}
		let d6_pinned = d6.is_some_and(|(seg, sz)| patch_win30_seg6(hw, (seg as u64) << 4, sz, new_w, new_h, new_stride));
		let d7_pinned = d7.is_some_and(|(seg, sz)| patch_win30_seg7(hw, (seg as u64) << 4, sz, new_stride));
		let d8_pinned = d8.is_some_and(|(seg, sz)| patch_win30_seg8(hw, (seg as u64) << 4, sz, new_stride));
		let mut d9_pinned = false;
		if let Some((seg, sz)) = d9 {
			let base = (seg as u64) << 4;
			if sz >= 0x13D0
				&& read_phys_u8(&hw.ram, base + 0x0F90) == Some(0xC7)
				&& read_phys_u8(&hw.ram, base + 0x13B7) == Some(0xC7)
				&& read_phys_u8(&hw.ram, base + 0x13BC) == Some(0xC7)
			{
				write_phys_u16(hw, base + 0x0F93, new_stride);
				write_phys_u16(hw, base + 0x13BA, new_stride);
				write_phys_u16(hw, base + 0x13BF, new_stride);
				d9_pinned = true;
			}
		}
		// Clear SEG_DISCARDABLE (0x1000) only on segments actually loaded and patched so
		// unloaded LOADONCALL segments are not locked before patch_win30_seg* runs.
		for (idx1, ok) in [(4usize, d4_pinned), (5, d5_pinned), (6, d6_pinned), (7, d7_pinned), (8, d8_pinned), (9, d9_pinned)] {
			if ok {
				clear_win30_seg_discardable(hw, mod_disp.base, idx1);
			}
		}
		self.cached_disp_base = Some(mod_disp.base);
		self.cached_d6_pinned = d6_pinned;
		self.cached_d7_pinned = d7_pinned;
		self.cached_d8_pinned = d8_pinned;
		self.sync_seg_cooldown = 0;

		// 4. Patch live screen PDEVICEs in conventional RAM (bmType=0xA000, bmWidth=old_w, bmHeight=old_h, bmWidthBytes=old_stride).
		let mut pa = 0x10000u64;
		while pa + 14 <= 0xA0000 {
			if read_phys_u16(&hw.ram, pa) == Some(0xA000)
				&& read_phys_u16(&hw.ram, pa + 2) == Some(old_w)
				&& read_phys_u16(&hw.ram, pa + 4) == Some(old_h)
				&& read_phys_u16(&hw.ram, pa + 6) == Some(old_stride)
			{
				write_phys_u16(hw, pa + 2, new_w);
				write_phys_u16(hw, pa + 4, new_h);
				write_phys_u16(hw, pa + 6, new_stride);
			}
			pa += 2;
		}

		// 5. Patch GDI DGROUP (GDIINFO + screen HRGN / DC visrgns).
		let mut off = 0u32;
		while off + 4 <= gdi_ds_sz {
			let a = gdi_ds_base + off as u64;
			if read_phys_u16(&hw.ram, a) == Some(old_w) && read_phys_u16(&hw.ram, a + 2) == Some(old_h) {
				write_phys_u16(hw, a, new_w);
				write_phys_u16(hw, a + 2, new_h);
			}
			off += 2;
		}
		let mut off = 4u32;
		while off + 2 <= gdi_ds_sz {
			let a = gdi_ds_base + off as u64;
			if read_phys_u16(&hw.ram, a - 4) == Some(old_h)
				&& read_phys_u16(&hw.ram, a - 2) == Some(0)
				&& read_phys_u16(&hw.ram, a) == Some(old_w)
			{
				write_phys_u16(hw, a - 4, new_h);
				write_phys_u16(hw, a, new_w);
			}
			off += 2;
		}

		// 6. Patch USER fixed segment (SEG43: rcCursorClip + rcScreen next to ptCursor).
		let mut off = 0u32;
		while off + 4 <= user_fix_sz {
			let a = user_fix_base + off as u64;
			if read_phys_u16(&hw.ram, a) == Some(old_w) && read_phys_u16(&hw.ram, a + 2) == Some(old_h) {
				write_phys_u16(hw, a, new_w);
				write_phys_u16(hw, a + 2, new_h);
			}
			off += 1;
		}
		// Clamp ptCursor immediately preceding rcCursorClip (10-byte WIN16_USER_PREFIX + x, y)
		// so shrinking width/height never leaves ptCursor outside [0, new_w-1] x [0, new_h-1],
		// which causes guest_mouse_sync to fall back to (-127,-127) PS/2 homing packets.
		if user_fix_sz >= 32 {
			const PREFIX: [u8; 10] = [0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
			let mut p = 10u32;
			while p + 16 <= user_fix_sz {
				let pa = user_fix_base + p as u64;
				let mut hdr = [0u8; 10];
				if hw.ram.read_phys(pa - 10, &mut hdr) && hdr == PREFIX {
					let cx = read_phys_u16(&hw.ram, pa).unwrap_or(0) as i16;
					let cy = read_phys_u16(&hw.ram, pa + 2).unwrap_or(0) as i16;
					let nx = cx.clamp(0, new_w.saturating_sub(1) as i16);
					let ny = cy.clamp(0, new_h.saturating_sub(1) as i16);
					if nx != cx {
						write_phys_u16(hw, pa, nx as u16);
					}
					if ny != cy {
						write_phys_u16(hw, pa + 2, ny as u16);
					}
					break;
				}
				p += 1;
			}
		}

		// 7. Patch USER DGROUP (rgwSysMet, rcScreen, rgptMinMax, Desktop WND).
		let cy_caption = read_phys_u16(&hw.ram, user_ds_base + sys_met_off as u64 + 8).unwrap_or(20);
		write_phys_u16(hw, user_ds_base + sys_met_off as u64, new_w); // SM_CXSCREEN
		write_phys_u16(hw, user_ds_base + sys_met_off as u64 + 2, new_h); // SM_CYSCREEN
		write_phys_u16(hw, user_ds_base + sys_met_off as u64 + 32, new_w); // SM_CXFULLSCREEN
		write_phys_u16(
			hw,
			user_ds_base + sys_met_off as u64 + 34,
			new_h.saturating_sub(cy_caption),
		); // SM_CYFULLSCREEN

		let global_end = user_ds_sz.saturating_sub(4).min(hwnd_desktop as u32);
		patch_user_dgroup_screen_globals(
			hw,
			user_ds_base,
			sys_met_off + 88,
			global_end,
			old_w,
			old_h,
			new_w,
			new_h,
		);

		let desk_pa = user_ds_base + hwnd_desktop as u64;
		write_phys_u16(hw, desk_pa + 0x1A, new_w); // rcWindow.right
		write_phys_u16(hw, desk_pa + 0x1C, new_h); // rcWindow.bottom
		write_phys_u16(hw, desk_pa + 0x22, new_w); // rcClient.right
		write_phys_u16(hw, desk_pa + 0x24, new_h); // rcClient.bottom

		// 8. Reprogram VGA hardware registers and clear the 4 planar 64 KiB planes.
		reprogram_planar_vga(hw, new_w_u32, new_h_u32);

		// 9. Collect ALL visible top-level HWNDs under Desktop (maximized, full-screen, or oversized)
		// and queue Win16 MoveWindow + ArrangeIconicWindows + InvalidateRect + UpdateWindow calls.
		let mut move_specs: Vec<(u16, i16, i16, u16, u16, bool)> = Vec::new();
		let mut visible_windows: Vec<u16> = Vec::new();
		let mut hwnd = read_phys_u16(&hw.ram, desk_pa + 0x02).unwrap_or(0);
		for _ in 0..64 {
			if hwnd == 0 || (hwnd as u32) + 0x34 > user_ds_sz {
				break;
			}
			let a = user_ds_base + hwnd as u64;
			let style_lo = read_phys_u16(&hw.ram, a + 0x2E).unwrap_or(0) as u32;
			let style_hi = read_phys_u16(&hw.ram, a + 0x30).unwrap_or(0) as u32;
			let style = style_lo | (style_hi << 16);
			if (style & WS_VISIBLE) != 0 {
				visible_windows.push(hwnd);
				if (style & WS_MAXIMIZE) != 0 {
					move_specs.push((hwnd, -4, -4, new_w + 8, new_h + 8, true));
				} else if (style & WS_MINIMIZE) == 0 {
					let left = read_phys_u16(&hw.ram, a + 0x16).unwrap_or(0) as i16;
					let top = read_phys_u16(&hw.ram, a + 0x18).unwrap_or(0) as i16;
					let right = read_phys_u16(&hw.ram, a + 0x1A).unwrap_or(0) as i16;
					let bottom = read_phys_u16(&hw.ram, a + 0x1C).unwrap_or(0) as i16;
					let win_w = right.saturating_sub(left);
					let win_h = bottom.saturating_sub(top);
					if left <= 0 && top <= 0 && right >= old_w as i16 && bottom >= old_h as i16 {
						if left < 0 || top < 0 {
							move_specs.push((hwnd, -4, -4, new_w + 8, new_h + 8, true));
						} else {
							move_specs.push((hwnd, 0, 0, new_w, new_h, true));
						}
					} else if right > new_w as i16 || bottom > new_h as i16 || left < 0 || top < 0 {
						let cw = (win_w.max(64)).min(new_w as i16);
						let ch = (win_h.max(48)).min(new_h as i16);
						let cx = left.clamp(0, (new_w as i16).saturating_sub(cw));
						let cy = top.clamp(0, (new_h as i16).saturating_sub(ch));
						move_specs.push((hwnd, cx, cy, cw as u16, ch as u16, false));
					}
				}
			}
			hwnd = read_phys_u16(&hw.ram, a).unwrap_or(0);
		}

		let fn_wait = resolve_real_ordinal(&hw.ram, &mod_user, &hmap, 112);
		let fn_peek = resolve_real_ordinal(&hw.ram, &mod_user, &hmap, 109);
		let fn_get = resolve_real_ordinal(&hw.ram, &mod_user, &hmap, 108);
		let fn_move = resolve_real_ordinal(&hw.ram, &mod_user, &hmap, 56);
		let fn_inval = resolve_real_ordinal(&hw.ram, &mod_user, &hmap, 125);
		let fn_update = resolve_real_ordinal(&hw.ram, &mod_user, &hmap, 124);
		let fn_arrange = resolve_real_ordinal(&hw.ram, &mod_user, &hmap, 170);

		let mut calls = Vec::new();
		if let Some((msel, moff)) = fn_move {
			for &(h, x, y, w, ht, arrange_children) in &move_specs {
				calls.push(Win16CallSpec {
					sel: msel,
					off: moff,
					args: vec![h, x as u16, y as u16, w, ht, 0],
				});
				if arrange_children {
					let child = read_phys_u16(&hw.ram, user_ds_base + h as u64 + 0x02).unwrap_or(0);
					if child != 0 {
						// Clamp open MDI child panes to the updated MDICLIENT width/height before
						// ArrangeIconicWindows so shrinking (e.g. 944x532 -> 928x552) does not
						// trigger WS_HSCROLL/WS_VSCROLL over minimized group icon labels.
						if (child as u32) + 0x34 <= user_ds_sz {
							let ca = user_ds_base + child as u64;
							let mc_l = read_phys_u16(&hw.ram, ca + 0x1E).unwrap_or(0) as i16;
							let mc_t = read_phys_u16(&hw.ram, ca + 0x20).unwrap_or(0) as i16;
							let mc_r = read_phys_u16(&hw.ram, ca + 0x22).unwrap_or(0) as i16;
							let mc_b = read_phys_u16(&hw.ram, ca + 0x24).unwrap_or(0) as i16;
							let new_mc_w = (mc_r.saturating_sub(mc_l) + (new_w as i16).saturating_sub(old_w as i16)).max(64);
							let new_mc_h = (mc_b.saturating_sub(mc_t) + (new_h as i16).saturating_sub(old_h as i16)).max(48);
							let mut gc = read_phys_u16(&hw.ram, ca + 0x02).unwrap_or(0);
							for _ in 0..16 {
								if gc == 0 || (gc as u32) + 0x34 > user_ds_sz {
									break;
								}
								let ga = user_ds_base + gc as u64;
								let g_style_lo = read_phys_u16(&hw.ram, ga + 0x2E).unwrap_or(0) as u32;
								let g_style_hi = read_phys_u16(&hw.ram, ga + 0x30).unwrap_or(0) as u32;
								let g_style = g_style_lo | (g_style_hi << 16);
								if (g_style & WS_VISIBLE) != 0 && (g_style & WS_MINIMIZE) == 0 && (g_style & WS_MAXIMIZE) == 0 {
									let gl = (read_phys_u16(&hw.ram, ga + 0x16).unwrap_or(0) as i16).saturating_sub(mc_l);
									let gt = (read_phys_u16(&hw.ram, ga + 0x18).unwrap_or(0) as i16).saturating_sub(mc_t);
									let gr = (read_phys_u16(&hw.ram, ga + 0x1A).unwrap_or(0) as i16).saturating_sub(mc_l);
									let gb = (read_phys_u16(&hw.ram, ga + 0x1C).unwrap_or(0) as i16).saturating_sub(mc_t);
									if gr > new_mc_w || gb > new_mc_h || gl < 0 || gt < 0 {
										let gw = gr.saturating_sub(gl).max(64);
										let gh = gb.saturating_sub(gt).max(48);
										let cw = gw.min(new_mc_w);
										let ch = gh.min(new_mc_h);
										let cx = gl.clamp(0, new_mc_w.saturating_sub(cw));
										let cy = gt.clamp(0, new_mc_h.saturating_sub(ch));
										calls.push(Win16CallSpec {
											sel: msel,
											off: moff,
											args: vec![gc, cx as u16, cy as u16, cw as u16, ch as u16, 0],
										});
									}
								}
								gc = read_phys_u16(&hw.ram, ga).unwrap_or(0);
							}
						}
						if let Some((asel, aoff)) = fn_arrange {
							calls.push(Win16CallSpec { sel: asel, off: aoff, args: vec![child] });
						}
						// Skip redundant InvalidateRect/UpdateWindow on child and MDI panes:
						// the trailing InvalidateRect(0, 0, 0, 1) + UpdateWindow pass repaints
						// the entire desktop and child hierarchy once in planar VGA.
					}
				}
			}
		}
		if let Some((asel, aoff)) = fn_arrange {
			calls.push(Win16CallSpec { sel: asel, off: aoff, args: vec![hwnd_desktop] });
		}
		if let Some((isel, ioff)) = fn_inval {
			calls.push(Win16CallSpec { sel: isel, off: ioff, args: vec![0, 0, 0, 1] });
		}
		if let Some((usel, uoff)) = fn_update {
			calls.push(Win16CallSpec { sel: usel, off: uoff, args: vec![hwnd_desktop] });
			for &h in &visible_windows {
				calls.push(Win16CallSpec { sel: usel, off: uoff, args: vec![h] });
			}
		}

		let mut hooks = Vec::new();
		let mut ret_target: Option<(u16, u16, [u64; 3], [u8; 3])> = None;
		for (seg, off) in [fn_wait, fn_peek, fn_get].into_iter().flatten() {
			let pa0 = ((seg as u64) << 4) + (off as u64);
			let phys = [pa0, pa0 + 1, pa0 + 2];
			let mut orig = [0u8; 3];
			if !hw.ram.read_phys(pa0, &mut orig) {
				continue;
			}
			if ret_target.is_none() {
				ret_target = Some((seg, off, phys, orig));
			}
			write_phys_3(hw, &phys, &TRAP_ENTRY);
			hooks.push(EntryHook { phys, orig, armed: true });
		}

		if !calls.is_empty() && !hooks.is_empty() {
			if let Some((ret_sel, ret_off, ret_phys, ret_orig)) = ret_target {
				self.batch = Some(RealResizeBatch {
					hooks,
					ret_sel,
					ret_off,
					ret_phys,
					ret_orig,
					ret_armed: false,
					calls,
					saved: None,
					in_flight_instrs: 0,
					polls: 0,
					aborted: false,
				});
			}
		}

		self.active_planar_size = Some((new_w, new_h));
		self.note(format!(
			"Win3.0 resized {old_w}x{old_h} -> {new_w}x{new_h} (stride={new_stride}, save_base=0x{save_base:04X}, {} moved / {} visible windows)",
			move_specs.len(),
			visible_windows.len()
		));
		Some((new_w_u32, new_h_u32))
	}

	/// Live dynamic planar VGA resize for Real-Mode Windows 2.03 (`VGA.DRV`, 8 segments).
	#[allow(clippy::too_many_arguments)]
	fn request_win203(
		&mut self,
		hw: &mut Hw,
		mod_disp: &RealNeModule,
		mod_gdi: &RealNeModule,
		mod_user: &RealNeModule,
		old_w: u16,
		old_h: u16,
		new_w: u16,
		new_h: u16,
	) -> Option<(u32, u32)> {
		let disp1_seg = mod_disp.segs[0].0;
		if disp1_seg < 0x0500 {
			return None;
		}
		let (hmap, smap) = build_global_heap_maps(&hw.ram, disp1_seg)?;

		let resolve_seg = |m: &RealNeModule, idx1: usize| -> Option<(u16, u32)> {
			let &(handle, _flags, flen) = m.segs.get(idx1.checked_sub(1)?)?;
			if handle == 0 {
				return None;
			}
			let seg = if let Some(&s) = hmap.get(&handle) {
				s
			} else if handle >= 0x0500 {
				handle
			} else {
				return None;
			};
			let size = smap.get(&seg).copied().unwrap_or(flen as u32);
			Some((seg, size))
		};

		let (d1_seg, d1_sz) = resolve_seg(mod_disp, 1)?;
		let d2 = resolve_seg(mod_disp, 2);
		let d3 = resolve_seg(mod_disp, 3);
		let (gdi_ds_seg, gdi_ds_sz) = resolve_seg(mod_gdi, mod_gdi.auto_ds as usize)?;
		let (user1_seg, user1_sz) = resolve_seg(mod_user, 1)?;
		let (user_ds_seg, user_ds_sz) = resolve_seg(mod_user, mod_user.auto_ds as usize)?;

		let d1_base = (d1_seg as u64) << 4;
		let gdi_ds_base = (gdi_ds_seg as u64) << 4;
		let user1_base = (user1_seg as u64) << 4;
		let user_ds_base = (user_ds_seg as u64) << 4;

		// Verify Win2.03 VGA.DRV instruction signatures before patching any code bytes.
		if d1_sz < 0x3580
			|| read_phys_u8(&hw.ram, d1_base + 0x00A9) != Some(0xBF)
			|| read_phys_u8(&hw.ram, d1_base + 0x00BA) != Some(0xB8)
			|| read_phys_u8(&hw.ram, d1_base + 0x0265) != Some(0xB8)
			|| read_phys_u8(&hw.ram, d1_base + 0x02A1) != Some(0x83)
			|| read_phys_u8(&hw.ram, d1_base + 0x02A2) != Some(0xE9)
			|| read_phys_u8(&hw.ram, d1_base + 0x02CC) != Some(0x81)
			|| read_phys_u8(&hw.ram, d1_base + 0x02CD) != Some(0xE9)
			|| read_phys_u8(&hw.ram, d1_base + 0x03B0) != Some(0x96)
			|| read_phys_u8(&hw.ram, d1_base + 0x100D) != Some(0xBB)
			|| read_phys_u8(&hw.ram, d1_base + 0x1E46) != Some(0x2D)
			|| read_phys_u8(&hw.ram, d1_base + 0x1E98) != Some(0xB8)
		{
			return None;
		}

		let sys_met_off = find_sys_metrics_off(&hw.ram, user_ds_base, user_ds_sz, old_w, old_h)?;
		let hwnd_desktop = find_win203_desktop_hwnd(&hw.ram, user_ds_base, user_ds_sz, old_w, old_h)?;

		let old_stride = old_w / 8;
		let new_stride = new_w / 8;
		let save_base = new_stride.checked_mul(new_h)?;
		let save_base2 = save_base.checked_add(0x00A0)?;

		// Relocate VGA.DRV hardcoded latch-scratch bytes (0xBFF8/0xBFFA..0xBFFF) to 0xFFF8..0xFFFF
		// so resized planar modes > 48 KiB (e.g. 800x600, 944x532, 1008x512) do not paint stray
		// black/blue horizontal dashes inside visible VRAM.
		for idx1 in 1..=mod_disp.segs.len() {
			if let Some((seg, sz)) = resolve_seg(&mod_disp, idx1) {
				relocate_win203_latch_scratch(hw, (seg as u64) << 4, sz);
			}
		}

		// 1. Patch Win2.03 VGA.DRV seg 1 (combined _TEXT + BitBlt + ExtTextOut).
		for off in [0x00AAu64, 0x01DA, 0x0214] {
			write_phys_u16(hw, d1_base + off, save_base);
		}
		for off in [0x025Fu64, 0x0269, 0x0333] {
			write_phys_u16(hw, d1_base + off, save_base2);
		}
		write_phys_u16(hw, d1_base + 0x00BB, new_stride.saturating_sub(5));
		write_phys_u16(hw, d1_base + 0x0266, new_stride.saturating_sub(9));
		write_phys_u16(hw, d1_base + 0x031C, new_stride.saturating_sub(9));
		write_phys_u8(hw, d1_base + 0x02A3, new_stride as u8);
		write_phys_u16(hw, d1_base + 0x02CE, new_h);

		// Patch map_xy (0x03B0..0x03C8, 24 bytes).
		let [slo, shi] = new_stride.to_le_bytes();
		let map_xy_code: [u8; 24] = [
			0x96, 0xD1, 0xFE, 0xD1, 0xFE, 0xD1, 0xFE, 0x52, 0xBA, slo, shi, 0xF7, 0xEA, 0x5A,
			0x03, 0xF0, 0xC3, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90,
		];
		hw.write(d1_base + 0x03B0, &map_xy_code);

		write_phys_u16(hw, d1_base + 0x084D, new_h);
		write_phys_u16(hw, d1_base + 0x0853, new_h);
		for off in [
			0x0E5Eu64, 0x0ED7, 0x0F6A, 0x0F7E, 0x0FA4, 0x0FBA, 0x0FEA, 0x1009, 0x102C, 0x105B,
			0x1076, 0x1098, 0x1C62, 0x1C7F, 0x1E99, 0x2A73, 0x2A8E, 0x2E11, 0x2E1A, 0x2E23,
			0x2E2C, 0x2E35, 0x2E3E, 0x2E47, 0x2E50, 0x2E95, 0x2EA2, 0x2EAF, 0x2EBC, 0x2EC9,
			0x2ED6, 0x2EE3, 0x2EF0, 0x3068, 0x314B, 0x34BE, 0x34F0, 0x3533, 0x3575,
		] {
			write_phys_u16(hw, d1_base + off, new_stride);
		}
		write_phys_u16(hw, d1_base + 0x100E, new_stride.saturating_mul(7));
		write_phys_u16(hw, d1_base + 0x1E47, new_w);
		write_phys_u16(hw, d1_base + 0x1E4D, new_w);
		for off in [0x2A7Au64, 0x3141, 0x33F8, 0x3422, 0x345D, 0x3497] {
			write_phys_u16(hw, d1_base + off, new_stride.saturating_sub(1));
		}

		// 2. Patch Win2.03 DISPLAY seg 2 (physical_device + GDIINFO) & seg 3 (ScanLR / Pixel) if loaded.
		if let Some((seg, sz)) = d2 {
			let base = (seg as u64) << 4;
			if sz >= 0x30 && read_phys_u16(&hw.ram, base) == Some(0xA000) {
				write_phys_u16(hw, base + 2, new_w);
				write_phys_u16(hw, base + 4, new_h);
				write_phys_u16(hw, base + 6, new_stride);
			}
		}
		if let Some((seg, sz)) = d3 {
			let base = (seg as u64) << 4;
			if sz >= 0xA0
				&& read_phys_u8(&hw.ram, base + 0x51) == Some(0xBE)
				&& read_phys_u8(&hw.ram, base + 0x88) == Some(0x3D)
				&& read_phys_u8(&hw.ram, base + 0x8D) == Some(0xBF)
				&& read_phys_u8(&hw.ram, base + 0x97) == Some(0xBA)
			{
				write_phys_u16(hw, base + 0x52, new_w.saturating_sub(1));
				write_phys_u16(hw, base + 0x89, new_h);
				write_phys_u16(hw, base + 0x8E, new_stride);
				write_phys_u16(hw, base + 0x98, new_w);
			}
		}

		// 3. Patch live screen PDEVICEs in conventional RAM.
		let mut pa = 0x10000u64;
		while pa + 14 <= 0xA0000 {
			if read_phys_u16(&hw.ram, pa) == Some(0xA000)
				&& read_phys_u16(&hw.ram, pa + 2) == Some(old_w)
				&& read_phys_u16(&hw.ram, pa + 4) == Some(old_h)
				&& read_phys_u16(&hw.ram, pa + 6) == Some(old_stride)
			{
				write_phys_u16(hw, pa + 2, new_w);
				write_phys_u16(hw, pa + 4, new_h);
				write_phys_u16(hw, pa + 6, new_stride);
			}
			pa += 2;
		}

		// 4. Patch GDI DGROUP (GDIINFO + screen HRGN / DC visrgns).
		let mut off = 0u32;
		while off + 4 <= gdi_ds_sz {
			let a = gdi_ds_base + off as u64;
			if read_phys_u16(&hw.ram, a) == Some(old_w) && read_phys_u16(&hw.ram, a + 2) == Some(old_h) {
				write_phys_u16(hw, a, new_w);
				write_phys_u16(hw, a + 2, new_h);
			}
			off += 2;
		}
		let mut off = 4u32;
		while off + 2 <= gdi_ds_sz {
			let a = gdi_ds_base + off as u64;
			if read_phys_u16(&hw.ram, a - 4) == Some(old_h)
				&& read_phys_u16(&hw.ram, a - 2) == Some(0)
				&& read_phys_u16(&hw.ram, a) == Some(old_w)
			{
				write_phys_u16(hw, a - 4, new_h);
				write_phys_u16(hw, a, new_w);
			}
			off += 2;
		}

		// 5. Patch USER seg 1 (rcCursorClip + rcScreen next to ptCursor).
		let mut off = 0u32;
		while off + 4 <= user1_sz {
			let a = user1_base + off as u64;
			if read_phys_u16(&hw.ram, a) == Some(old_w) && read_phys_u16(&hw.ram, a + 2) == Some(old_h) {
				write_phys_u16(hw, a, new_w);
				write_phys_u16(hw, a + 2, new_h);
			}
			off += 1;
		}

		// 6. Patch USER DGROUP (rgwSysMet, rcScreen, Desktop WND).
		let cy_caption = read_phys_u16(&hw.ram, user_ds_base + sys_met_off as u64 + 8).unwrap_or(21);
		write_phys_u16(hw, user_ds_base + sys_met_off as u64, new_w);
		write_phys_u16(hw, user_ds_base + sys_met_off as u64 + 2, new_h);
		write_phys_u16(hw, user_ds_base + sys_met_off as u64 + 32, new_w);
		write_phys_u16(
			hw,
			user_ds_base + sys_met_off as u64 + 34,
			new_h.saturating_sub(cy_caption),
		);

		let global_end = user_ds_sz.saturating_sub(4).min(hwnd_desktop as u32);
		patch_user_dgroup_screen_globals(
			hw,
			user_ds_base,
			sys_met_off + 64,
			global_end,
			old_w,
			old_h,
			new_w,
			new_h,
		);

		let desk_pa = user_ds_base + hwnd_desktop as u64;
		write_phys_u16(hw, desk_pa + 0x1A, new_w);
		write_phys_u16(hw, desk_pa + 0x1C, new_h);
		write_phys_u16(hw, desk_pa + 0x22, new_w);
		write_phys_u16(hw, desk_pa + 0x24, new_h);

		// 7. Reprogram VGA hardware registers and clear planar VRAM.
		reprogram_planar_vga(hw, new_w as u32, new_h as u32);

		// 8. Queue USER!MoveWindow (for ALL visible maximized/full-screen/oversized top-level windows)
		// + InvalidateRect + UpdateWindow(hwndDesktop) + UpdateWindow for all visible windows.
		let mut move_specs: Vec<(u16, i16, i16, u16, u16)> = Vec::new();
		let mut visible_windows: Vec<u16> = Vec::new();
		let mut hwnd = read_phys_u16(&hw.ram, desk_pa + 0x02).unwrap_or(0);
		for _ in 0..64 {
			if hwnd == 0 || (hwnd as u32) + 0x30 > user_ds_sz {
				break;
			}
			let a = user_ds_base + hwnd as u64;
			let style_lo = read_phys_u16(&hw.ram, a + 0x28).unwrap_or(0) as u32;
			let style_hi = read_phys_u16(&hw.ram, a + 0x2A).unwrap_or(0) as u32;
			let style = style_lo | (style_hi << 16);
			if (style & WS_VISIBLE) != 0 {
				visible_windows.push(hwnd);
				if (style & WS_MAXIMIZE) != 0 {
					move_specs.push((hwnd, -4, -4, new_w + 8, new_h + 8));
				} else if (style & WS_MINIMIZE) == 0 {
					let left = read_phys_u16(&hw.ram, a + 0x16).unwrap_or(0) as i16;
					let top = read_phys_u16(&hw.ram, a + 0x18).unwrap_or(0) as i16;
					let right = read_phys_u16(&hw.ram, a + 0x1A).unwrap_or(0) as i16;
					let bottom = read_phys_u16(&hw.ram, a + 0x1C).unwrap_or(0) as i16;
					let win_w = right.saturating_sub(left);
					let win_h = bottom.saturating_sub(top);
					if win_w >= (old_w as i16).saturating_sub(16) && win_h >= (old_h as i16).saturating_sub(16) {
						if left >= -8 && left < 0 && top >= -8 && top < 0 && right >= (old_w as i16) - 4 && bottom >= (old_h as i16) - 4 {
							move_specs.push((hwnd, -4, -4, new_w + 8, new_h + 8));
						} else {
							move_specs.push((hwnd, 0, 0, new_w, new_h));
						}
					} else if (0..=8).contains(&left)
						&& (0..=8).contains(&top)
						&& win_w >= (old_w as i16).saturating_sub(16)
						&& win_h >= (old_h as i16).saturating_sub(72)
					{
						// Windows 2.03 MS-DOS Executive boots at (2, 2, 638, 423); expand it to fill
						// the full resized screen (0, 0, new_w, new_h) with no cyan desktop gap.
						move_specs.push((hwnd, 0, 0, new_w, new_h));
					} else if right > new_w as i16 || bottom > new_h as i16 || left < 0 || top < 0 {
						let cw = win_w.clamp(120.min(new_w as i16), new_w as i16);
						let ch = win_h.clamp(80.min(new_h as i16), new_h as i16);
						let cx = left.clamp(0, (new_w as i16).saturating_sub(cw));
						let cy = top.clamp(0, (new_h as i16).saturating_sub(ch));
						move_specs.push((hwnd, cx, cy, cw as u16, ch as u16));
					}
				} else {
					let left = read_phys_u16(&hw.ram, a + 0x16).unwrap_or(0) as i16;
					let top = read_phys_u16(&hw.ram, a + 0x18).unwrap_or(0) as i16;
					let right = read_phys_u16(&hw.ram, a + 0x1A).unwrap_or(0) as i16;
					let bottom = read_phys_u16(&hw.ram, a + 0x1C).unwrap_or(0) as i16;
					let win_w = right.saturating_sub(left);
					let win_h = bottom.saturating_sub(top);
					if win_w > 0 && win_h > 0 {
						let dy = (new_h as i16).saturating_sub(old_h as i16);
						let bottom_margin = (old_h as i16).saturating_sub(bottom).max(0);
						let max_y = (new_h as i16).saturating_sub(win_h).saturating_sub(bottom_margin).max(0);
						let nx = left.clamp(0, (new_w as i16).saturating_sub(win_w).max(0));
						let ny = top.saturating_add(dy).clamp(0, max_y);
						move_specs.push((hwnd, nx, ny, win_w as u16, win_h as u16));
					}
				}
			}
			hwnd = read_phys_u16(&hw.ram, a).unwrap_or(0);
		}

		let fn_wait = resolve_real_ordinal(&hw.ram, mod_user, &hmap, 112);
		let fn_peek = resolve_real_ordinal(&hw.ram, mod_user, &hmap, 109);
		let fn_get = resolve_real_ordinal(&hw.ram, mod_user, &hmap, 108);
		let fn_move = resolve_real_ordinal(&hw.ram, mod_user, &hmap, 56);
		let fn_inval = resolve_real_ordinal(&hw.ram, mod_user, &hmap, 125);
		let fn_update = resolve_real_ordinal(&hw.ram, mod_user, &hmap, 124);

		let mut calls = Vec::new();
		if let Some((msel, moff)) = fn_move {
			for &(h, x, y, w, ht) in &move_specs {
				calls.push(Win16CallSpec {
					sel: msel,
					off: moff,
					args: vec![h, x as u16, y as u16, w, ht, 0],
				});
			}
		}
		if let Some((isel, ioff)) = fn_inval {
			calls.push(Win16CallSpec { sel: isel, off: ioff, args: vec![0, 0, 0, 1] });
		}
		if let Some((usel, uoff)) = fn_update {
			calls.push(Win16CallSpec { sel: usel, off: uoff, args: vec![hwnd_desktop] });
			for &h in &visible_windows {
				calls.push(Win16CallSpec { sel: usel, off: uoff, args: vec![h] });
			}
		}

		let mut hooks = Vec::new();
		let mut ret_target: Option<(u16, u16, [u64; 3], [u8; 3])> = None;
		for (seg, off) in [fn_wait, fn_peek, fn_get].into_iter().flatten() {
			let pa0 = ((seg as u64) << 4) + (off as u64);
			let phys = [pa0, pa0 + 1, pa0 + 2];
			let mut orig = [0u8; 3];
			if !hw.ram.read_phys(pa0, &mut orig) {
				continue;
			}
			if ret_target.is_none() {
				ret_target = Some((seg, off, phys, orig));
			}
			write_phys_3(hw, &phys, &TRAP_ENTRY);
			hooks.push(EntryHook { phys, orig, armed: true });
		}

		if !calls.is_empty() && !hooks.is_empty() {
			if let Some((ret_sel, ret_off, ret_phys, ret_orig)) = ret_target {
				self.batch = Some(RealResizeBatch {
					hooks,
					ret_sel,
					ret_off,
					ret_phys,
					ret_orig,
					ret_armed: false,
					calls,
					saved: None,
					in_flight_instrs: 0,
					polls: 0,
					aborted: false,
				});
			}
		}

		self.active_planar_size = Some((new_w, new_h));
		self.note(format!(
			"Win2.03 resized {old_w}x{old_h} -> {new_w}x{new_h} (stride={new_stride}, save_base=0x{save_base:04X}, {} moved / {} visible windows)",
			move_specs.len(),
			visible_windows.len()
		));
		Some((new_w as u32, new_h as u32))
	}

	pub fn poll(&mut self, cpu: &Cpu, hw: &mut Hw, executed: u64) {
		let mut timed_out_entry = false;
		let mut timed_out_in_flight: Option<u64> = None;
		let mut need_wake = false;
		if let Some(batch) = self.batch.as_mut() {
			if batch.aborted {
				// Keep TRAP_RET armed and batch intact so the guest can still restore cleanly
				// if it eventually returns from the timed-out call.
				return;
			}
			if batch.saved.is_some() {
				batch.in_flight_instrs = batch.in_flight_instrs.saturating_add(executed);
				if batch.in_flight_instrs >= IN_FLIGHT_TIMEOUT_INSTRS {
					batch.aborted = true;
					batch.calls.clear();
					timed_out_in_flight = Some(batch.in_flight_instrs);
				}
			} else {
				batch.polls = batch.polls.saturating_add(1);
				if batch.polls > 600 {
					timed_out_entry = true;
				} else if batch.polls % 8 == 1 && hw.chip.kbd_queue_len().0 == 0 {
					need_wake = true;
				}
			}
		}
		if let Some(instrs) = timed_out_in_flight {
			self.pending_resize = None;
			self.note(format!(
				"Win3.0/2.03 resize batch timed out after {instrs} instructions; marking aborted (keeping TRAP_RET armed)"
			));
			return;
		}
		if timed_out_entry {
			// No call is in flight yet (saved is None), so the guest stack does not point to
			// TRAP_RET. Safe to disarm entry hooks and drop the batch.
			self.disarm(hw);
			self.batch = None;
			if let Some((pw, ph)) = self.pending_resize.take() {
				let _ = self.request(cpu, hw, pw, ph);
			}
			return;
		}
		if need_wake {
			hw.chip.push_scancode(0x9D);
			hw.service();
		}
	}

	pub fn callback(&mut self, cpu: &mut Cpu, hw: &mut Hw, id: u8) -> bool {
		if id == CB_WIN30_RESIZE {
			return self.on_entry_trap(cpu, hw);
		}
		if id == CB_WIN30_RESIZE_RET {
			return self.on_ret_trap(cpu, hw);
		}
		false
	}

	fn disarm(&mut self, hw: &mut Hw) {
		if let Some(batch) = self.batch.as_mut() {
			for h in &mut batch.hooks {
				if h.armed {
					if bytes_are(&hw.ram, &h.phys, &TRAP_ENTRY) {
						write_phys_3(hw, &h.phys, &h.orig);
					}
					h.armed = false;
				}
			}
			if batch.ret_armed {
				if bytes_are(&hw.ram, &batch.ret_phys, &TRAP_RET) {
					write_phys_3(hw, &batch.ret_phys, &batch.ret_orig);
				}
				batch.ret_armed = false;
			}
		}
	}

	fn dispatch_next_call(cpu: &mut Cpu, hw: &mut Hw, batch: &mut RealResizeBatch) -> bool {
		if batch.calls.is_empty() {
			return false;
		}
		let call = batch.calls.remove(0);
		let ss_base = cpu.seg[SS].base;
		let orig_sp = (cpu.gpr[RSP] & 0xFFFF) as u16;
		if let Some(saved) = batch.saved.as_mut() {
			saved.expected_ret_sp = orig_sp;
		}
		let mut sp = orig_sp;
		for &arg in &call.args {
			sp = sp.wrapping_sub(2);
			write_phys_u16(hw, ss_base + sp as u64, arg);
		}
		sp = sp.wrapping_sub(2);
		write_phys_u16(hw, ss_base + sp as u64, batch.ret_sel);
		sp = sp.wrapping_sub(2);
		write_phys_u16(hw, ss_base + sp as u64, batch.ret_off);
		cpu.gpr[RSP] = (cpu.gpr[RSP] & !0xFFFF) | (sp as u64);
		if !cpu.load_segment(hw, CS, call.sel) {
			return false;
		}
		cpu.rip = call.off as u64;
		true
	}

	fn on_entry_trap(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		let trap_ip = cpu.rip.wrapping_sub(3) & 0xFFFF;
		self.disarm(hw);
		cpu.rip = trap_ip;

		let Some(mut batch) = self.batch.take() else {
			return true;
		};
		if (cpu.gpr[RSP] & 0xFFFF) < 0x200 || batch.calls.is_empty() {
			self.pending_resize = None;
			return true;
		}
		batch.saved = Some(SavedRealState {
			gpr: cpu.gpr,
			rip: trap_ip,
			rflags: cpu.rflags,
			cs: cpu.seg[CS].selector,
			ds: cpu.seg[DS].selector,
			es: cpu.seg[ES].selector,
			ss: cpu.seg[SS].selector,
			expected_ret_sp: (cpu.gpr[RSP] & 0xFFFF) as u16,
		});
		batch.in_flight_instrs = 0;

		write_phys_3(hw, &batch.ret_phys, &TRAP_RET);
		batch.ret_armed = true;

		if !Self::dispatch_next_call(cpu, hw, &mut batch) {
			write_phys_3(hw, &batch.ret_phys, &batch.ret_orig);
			if let Some(saved) = batch.saved {
				cpu.gpr = saved.gpr;
				cpu.rip = saved.rip;
				cpu.rflags = saved.rflags;
				let _ = cpu.load_segment(hw, CS, saved.cs);
				let _ = cpu.load_segment(hw, DS, saved.ds);
				let _ = cpu.load_segment(hw, ES, saved.es);
			}
			self.pending_resize = None;
			return true;
		}
		self.batch = Some(batch);
		true
	}

	fn on_ret_trap(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		let Some(mut batch) = self.batch.take() else {
			return false;
		};
		// Guard against cooperative task switches hitting TRAP_RET on a different stack;
		// check aborted first so a timed-out batch disarms TRAP_RET and bails cleanly.
		if !batch.aborted {
			if let Some(saved) = batch.saved.as_ref() {
				let cur_ss = cpu.seg[SS].selector;
				let cur_sp = (cpu.gpr[RSP] & 0xFFFF) as u16;
				if cur_ss != saved.ss || cur_sp != saved.expected_ret_sp {
					// Put batch back and keep TRAP_RET armed so the owning guest task still completes
					// or restores cleanly instead of leaking patched bytes.
					cpu.rip = cpu.rip.wrapping_sub(3) & 0xFFFF;
					self.batch = Some(batch);
					return true;
				}
			}
		}
		batch.in_flight_instrs = 0;
		if !batch.aborted && !batch.calls.is_empty() && Self::dispatch_next_call(cpu, hw, &mut batch) {
			self.batch = Some(batch);
			return true;
		}
		if batch.ret_armed {
			if bytes_are(&hw.ram, &batch.ret_phys, &TRAP_RET) {
				write_phys_3(hw, &batch.ret_phys, &batch.ret_orig);
			}
			batch.ret_armed = false;
		}
		if let Some(saved) = batch.saved {
			cpu.gpr = saved.gpr;
			cpu.rip = saved.rip;
			cpu.rflags = saved.rflags;
			let _ = cpu.load_segment(hw, CS, saved.cs);
			let _ = cpu.load_segment(hw, DS, saved.ds);
			let _ = cpu.load_segment(hw, ES, saved.es);
		}
		if batch.aborted {
			self.note("timed-out Win3.0/2.03 resize batch hit TRAP_RET; restoring registers and disarming".to_string());
		} else if let Some((pw, ph)) = self.pending_resize.take() {
			let _ = self.request(cpu, hw, pw, ph);
		}
		true
	}

	/// Restores resized planar VGA CRTC dimensions after a BIOS INT 10h mode reset (for example
	/// exiting MS-DOS Prompt back into Windows 3.0 / 2.03).
	pub fn on_bios_callback(&mut self, cpu: &Cpu, hw: &mut Hw) {
		let Some((target_w, target_h)) = self.active_planar_size else {
			return;
		};
		if cpu.sys.protected() || hw.svga.is_enabled() || !hw.vga.is_planar_mode() {
			return;
		}
		if !(self.cached_d6_pinned && self.cached_d7_pinned && self.cached_d8_pinned) {
			self.try_pin_win30_lazy_segs(hw, target_w, target_h);
		}
		if planar_crtc_matches(hw, target_w, target_h) {
			return;
		}
		if let Some(mod_disp) = find_real_ne_module(&hw.ram, "DISPLAY") {
			let disp1_seg = mod_disp.segs.first().map(|s| s.0).unwrap_or(0);
			if disp1_seg >= 0x0500 {
				if let Some((hmap, smap)) = build_global_heap_maps(&hw.ram, disp1_seg) {
					let resolve_seg = |idx1: usize| -> Option<(u16, u32)> {
						let &(handle, _flags, flen) = mod_disp.segs.get(idx1.checked_sub(1)?)?;
						if handle == 0 {
							return None;
						}
						let seg = if let Some(&s) = hmap.get(&handle) {
							s
						} else if handle >= 0x0500 {
							handle
						} else {
							return None;
						};
						let size = smap.get(&seg).copied().unwrap_or(flen as u32);
						Some((seg, size))
					};
					if let Some((d1_seg, d1_sz)) = resolve_seg(1) {
						let d1_base = (d1_seg as u64) << 4;
						// If Windows reloaded VGA.DRV seg 1 at the BIOS dimensions, rerun full resize.
						if mod_disp.segs.len() >= 10
							&& d1_sz >= 0x1400
							&& read_phys_u16(&hw.ram, d1_base) == Some(0xA000)
							&& read_phys_u16(&hw.ram, d1_base + 2) == Some(hw.vga.width as u16)
						{
							let _ = self.request(cpu, hw, target_w as u32, target_h as u32);
							return;
						}
					}
					let target_stride = target_w / 8;
					if mod_disp.segs.len() >= 10 {
						let mut d4_pinned = false;
						if let Some((seg, sz)) = resolve_seg(4) {
							let base = (seg as u64) << 4;
							if sz >= 0x10 && read_phys_u16(&hw.ram, base) == Some(0xA000) {
								write_phys_u16(hw, base + 2, target_w);
								write_phys_u16(hw, base + 4, target_h);
								write_phys_u16(hw, base + 6, target_stride);
								relocate_win30_latch_scratch(hw, base, sz);
								d4_pinned = true;
							}
						}
						let mut d5_pinned = false;
						if let Some((seg, sz)) = resolve_seg(5) {
							let base = (seg as u64) << 4;
							if sz >= 0xC0
								&& read_phys_u8(&hw.ram, base + 0x71) == Some(0xBE)
								&& read_phys_u8(&hw.ram, base + 0xA8) == Some(0x3D)
								&& read_phys_u8(&hw.ram, base + 0xAD) == Some(0xBF)
								&& read_phys_u8(&hw.ram, base + 0xB7) == Some(0xBA)
							{
								write_phys_u16(hw, base + 0x72, target_w.saturating_sub(1));
								write_phys_u16(hw, base + 0xA9, target_h);
								write_phys_u16(hw, base + 0xAE, target_stride);
								write_phys_u16(hw, base + 0xB8, target_w);
								relocate_win30_latch_scratch(hw, base, sz);
								d5_pinned = true;
							}
						}
						let d6_pinned = resolve_seg(6).is_some_and(|(seg, sz)| {
							let base = (seg as u64) << 4;
							let ok = patch_win30_seg6(hw, base, sz, target_w, target_h, target_stride);
							if ok { relocate_win30_latch_scratch(hw, base, sz); }
							ok
						});
						let d7_pinned = resolve_seg(7).is_some_and(|(seg, sz)| {
							let base = (seg as u64) << 4;
							let ok = patch_win30_seg7(hw, base, sz, target_stride);
							if ok { relocate_win30_latch_scratch(hw, base, sz); }
							ok
						});
						let d8_pinned = resolve_seg(8).is_some_and(|(seg, sz)| {
							let base = (seg as u64) << 4;
							let ok = patch_win30_seg8(hw, base, sz, target_stride);
							if ok { relocate_win30_latch_scratch(hw, base, sz); }
							ok
						});
						self.cached_disp_base = Some(mod_disp.base);
						self.cached_d6_pinned = d6_pinned;
						self.cached_d7_pinned = d7_pinned;
						self.cached_d8_pinned = d8_pinned;
						self.sync_seg_cooldown = 0;
						let mut d9_pinned = false;
						if let Some((seg, sz)) = resolve_seg(9) {
							let base = (seg as u64) << 4;
							if sz >= 0x13D0
								&& read_phys_u8(&hw.ram, base + 0x0F90) == Some(0xC7)
								&& read_phys_u8(&hw.ram, base + 0x13B7) == Some(0xC7)
								&& read_phys_u8(&hw.ram, base + 0x13BC) == Some(0xC7)
							{
								write_phys_u16(hw, base + 0x0F93, target_stride);
								write_phys_u16(hw, base + 0x13BA, target_stride);
								write_phys_u16(hw, base + 0x13BF, target_stride);
								relocate_win30_latch_scratch(hw, base, sz);
								d9_pinned = true;
							}
						}
						for (idx1, ok) in [(4usize, d4_pinned), (5, d5_pinned), (6, d6_pinned), (7, d7_pinned), (8, d8_pinned), (9, d9_pinned)] {
							if ok {
								clear_win30_seg_discardable(hw, mod_disp.base, idx1);
							}
						}
					} else if mod_disp.segs.len() == 8 {
						if let Some((seg, sz)) = resolve_seg(2) {
							let base = (seg as u64) << 4;
							if sz >= 0x30 && read_phys_u16(&hw.ram, base) == Some(0xA000) {
								write_phys_u16(hw, base + 2, target_w);
								write_phys_u16(hw, base + 4, target_h);
								write_phys_u16(hw, base + 6, target_stride);
							}
						}
						if let Some((seg, sz)) = resolve_seg(3) {
							let base = (seg as u64) << 4;
							if sz >= 0xA0
								&& read_phys_u8(&hw.ram, base + 0x51) == Some(0xBE)
								&& read_phys_u8(&hw.ram, base + 0x88) == Some(0x3D)
								&& read_phys_u8(&hw.ram, base + 0x8D) == Some(0xBF)
								&& read_phys_u8(&hw.ram, base + 0x97) == Some(0xBA)
							{
								write_phys_u16(hw, base + 0x52, target_w.saturating_sub(1));
								write_phys_u16(hw, base + 0x89, target_h);
								write_phys_u16(hw, base + 0x8E, target_stride);
								write_phys_u16(hw, base + 0x98, target_w);
							}
						}
					}
				}
			}
		}
		reprogram_planar_vga(hw, target_w as u32, target_h as u32);
	}

	/// Keeps CRTC timing aligned with the resized planar VGA resolution if VGA.DRV writes CRTC
	/// registers directly when resuming from a DOS box. Preserves VRAM contents.
	pub fn sync_planar_mode(&mut self, cpu: &Cpu, hw: &mut Hw) {
		let Some((target_w, target_h)) = self.active_planar_size else {
			return;
		};
		if cpu.sys.protected() || hw.svga.is_enabled() || !hw.vga.is_planar_mode() {
			return;
		}
		if !(self.cached_d6_pinned && self.cached_d7_pinned && self.cached_d8_pinned) {
			if self.sync_seg_cooldown > 0 {
				self.sync_seg_cooldown -= 1;
			} else {
				// Check on every slice while seg 6/7/8 are still unpinned so Clock/Paintbrush/Reversi
				// cannot draw 60 frames with unpatched stride=80 before cooldown expires.
				self.sync_seg_cooldown = 0;
				self.try_pin_win30_lazy_segs(hw, target_w, target_h);
			}
		}
		if planar_crtc_matches(hw, target_w, target_h) {
			return;
		}
		reprogram_planar_vga_regs(hw, target_w as u32, target_h as u32);
	}

	/// Patches lazily loaded Win3.0 VGA.DRV segments 6/7/8 immediately after INT 13h reads
	/// (via on_bios_callback) or during sync_planar_mode polling.
	fn try_pin_win30_lazy_segs(&mut self, hw: &mut Hw, target_w: u16, target_h: u16) {
		let disp_base = self.cached_disp_base.or_else(|| {
			let m = find_real_ne_module(&hw.ram, "DISPLAY")?;
			(m.segs.len() >= 10).then_some(m.base)
		});
		let Some(ne_base) = disp_base else { return };
		self.cached_disp_base = Some(ne_base);
		let seg_cnt = read_phys_u16(&hw.ram, ne_base + 0x1C).unwrap_or(0) as usize;
		if seg_cnt < 10 {
			self.cached_disp_base = None;
			return;
		}
		let Some(seg_tab_off) = read_phys_u16(&hw.ram, ne_base + 0x22) else { return };
		// Skip heap allocation and arena walk on every slice until an unpinned LOADONCALL
		// segment (6, 7, or 8) has SEG_LOADED (0x0004) set in the 10-byte NE segment table.
		let seg_loaded = |idx1: usize| -> bool {
			let ent = ne_base + seg_tab_off as u64 + ((idx1 - 1) as u64) * 10;
			(read_phys_u16(&hw.ram, ent + 4).unwrap_or(0) & 0x0004) != 0
		};
		let any_newly_loaded = (!self.cached_d6_pinned && seg_loaded(6))
			|| (!self.cached_d7_pinned && seg_loaded(7))
			|| (!self.cached_d8_pinned && seg_loaded(8));
		if !any_newly_loaded {
			return;
		}
		let seg1_hdl = read_phys_u16(&hw.ram, ne_base + seg_tab_off as u64 + 8).unwrap_or(0);
		if seg1_hdl < 0x0500 {
			return;
		}
		let Some((hmap, smap)) = build_global_heap_maps(&hw.ram, seg1_hdl) else { return };
		let target_stride = target_w / 8;
		let (seg6_info, seg7_info, seg8_info) = {
			let resolve_idx = |idx1: usize| -> Option<(u16, u32)> {
				let ent = ne_base + seg_tab_off as u64 + ((idx1 - 1) as u64) * 10;
				let flen = read_phys_u16(&hw.ram, ent + 2).unwrap_or(0) as u32;
				let hdl = read_phys_u16(&hw.ram, ent + 8).unwrap_or(0);
				if hdl == 0 {
					return None;
				}
				let seg = if let Some(&s) = hmap.get(&hdl) {
					s
				} else if hdl >= 0x0500 {
					hdl
				} else {
					return None;
				};
				let sz = smap.get(&seg).copied().unwrap_or(flen);
				Some((seg, sz))
			};
			(resolve_idx(6), resolve_idx(7), resolve_idx(8))
		};
		if !self.cached_d6_pinned {
			if let Some((seg, sz)) = seg6_info {
				let base = (seg as u64) << 4;
				if patch_win30_seg6(hw, base, sz, target_w, target_h, target_stride) {
					relocate_win30_latch_scratch(hw, base, sz);
					clear_win30_seg_discardable(hw, ne_base, 6);
					self.cached_d6_pinned = true;
				}
			}
		}
		if !self.cached_d7_pinned {
			if let Some((seg, sz)) = seg7_info {
				let base = (seg as u64) << 4;
				if patch_win30_seg7(hw, base, sz, target_stride) {
					relocate_win30_latch_scratch(hw, base, sz);
					clear_win30_seg_discardable(hw, ne_base, 7);
					self.cached_d7_pinned = true;
				}
			}
		}
		if !self.cached_d8_pinned {
			if let Some((seg, sz)) = seg8_info {
				let base = (seg as u64) << 4;
				if patch_win30_seg8(hw, base, sz, target_stride) {
					relocate_win30_latch_scratch(hw, base, sz);
					clear_win30_seg_discardable(hw, ne_base, 8);
					self.cached_d8_pinned = true;
				}
			}
		}
	}
}

fn planar_crtc_matches(hw: &Hw, target_w: u16, target_h: u16) -> bool {
	let want_stride = (target_w >> 3) as u32;
	let want_vde = (target_h as u32).saturating_sub(1);
	let want_cr01 = want_stride.saturating_sub(1) as u8;
	let want_cr13 = (want_stride >> 1) as u8;
	let want_cr12 = (want_vde & 0xFF) as u8;
	let want_ov_bits = (if want_vde & 0x100 != 0 { 0x02 } else { 0 })
		| (if want_vde & 0x200 != 0 { 0x40 } else { 0 });
	hw.vga.width as u16 == target_w
		&& hw.vga.height as u16 == target_h
		&& hw.vga.crtc_regs[0x01] == want_cr01
		&& hw.vga.crtc_regs[0x13] == want_cr13
		&& hw.vga.crtc_regs[0x12] == want_cr12
		&& (hw.vga.crtc_regs[0x07] & 0x42) == want_ov_bits
}

/// Scans `USER.EXE` DGROUP globals (excluding `rgwSysMet` and `WND` structs) and updates all
/// cached screen dimensions, including `(old_h, old_w)` used for popup menu clamping, `rcWork`,
/// `OEMINFO` `(old_w @ +0, old_h @ +10)`, and `rgptMinMax` maximized size.
#[allow(clippy::too_many_arguments)]
fn patch_user_dgroup_screen_globals(
	hw: &mut Hw,
	user_ds_base: u64,
	start_off: u32,
	global_end: u32,
	old_w: u16,
	old_h: u16,
	new_w: u16,
	new_h: u16,
) {
	let mut writes: Vec<(u64, u16)> = Vec::new();
	let mut off = start_off;
	while off <= global_end {
		let a = user_ds_base + off as u64;
		let v0 = read_phys_u16(&hw.ram, a).unwrap_or(0);
		let v1 = read_phys_u16(&hw.ram, a + 2).unwrap_or(0);
		if v0 == old_w && v1 == old_h {
			writes.push((a, new_w));
			writes.push((a + 2, new_h));
		} else if v0 == old_w.wrapping_add(8) && v1 == old_h.wrapping_add(8) {
			writes.push((a, new_w.wrapping_add(8)));
			writes.push((a + 2, new_h.wrapping_add(8)));
		} else if v0 == old_w.wrapping_add(12) && v1 == old_h.wrapping_add(12) {
			writes.push((a, new_w.wrapping_add(12)));
			writes.push((a + 2, new_h.wrapping_add(12)));
		} else if (v0 == old_h && v1 == old_w)
			|| (v0 == 480
				&& v1 == 640
				&& off + 10 <= global_end
				&& read_phys_u16(&hw.ram, a + 4) == Some(0)
				&& read_phys_u16(&hw.ram, a + 6) == Some(0)
				&& read_phys_u16(&hw.ram, a + 8) == Some(640)
				&& read_phys_u16(&hw.ram, a + 10).is_some_and(|y| (432..=480).contains(&y)))
		{
			// Rebaked legacy snapshots can leave boot-time (480, 640, 0, 0, 640, y) in USER DGROUP
			// after resizing, so match that exact rcWork signature in addition to (old_h, old_w).
			let (base_w, base_h) = if v0 == old_h && v1 == old_w {
				(old_w, old_h)
			} else {
				(640, 480)
			};
			// Win 3.0 (+0x07FE/+0x0800) and Win 2.03 (+0x06E0/+0x06E2) store (cyScreen, cxScreen)
			// immediately ahead of rcSysMenu / rcWork (0, 0, base_w, base_h - delta).
			writes.push((a, new_h));
			writes.push((a + 2, new_w));
			if off + 10 <= global_end
				&& read_phys_u16(&hw.ram, a + 4) == Some(0)
				&& read_phys_u16(&hw.ram, a + 6) == Some(0)
				&& read_phys_u16(&hw.ram, a + 8) == Some(base_w)
			{
				let y = read_phys_u16(&hw.ram, a + 10).unwrap_or(0);
				if y >= base_h.saturating_sub(48) && y <= base_h {
					let delta = base_h - y;
					writes.push((a + 8, new_w));
					writes.push((a + 10, new_h.saturating_sub(delta)));
				}
			}
		} else if (v0 == old_w
			&& v1 != old_h
			&& off + 10 <= global_end
			&& read_phys_u16(&hw.ram, a + 10) == Some(old_h))
			|| (off == 0x0A10
				&& v0 == 640
				&& v1 != 480
				&& off + 10 <= global_end
				&& read_phys_u16(&hw.ram, a + 10) == Some(480))
		{
			// OEMINFO / display metric block with cxScreen at +0 and cyScreen at +10.
			// Match boot-time (640, 480) at Win 3.0 +0x0A10 when rebaked legacy snapshots leave it stale.
			writes.push((a, new_w));
			writes.push((a + 10, new_h));
		} else if v0 == old_w.wrapping_add(8)
			&& v1 >= old_h.saturating_sub(24)
			&& v1 < old_h
			&& off + 4 <= global_end
			&& read_phys_u16(&hw.ram, a + 4) == Some(0xFFFC)
		{
			// rgptMinMax maximized work size (old_w + 8, old_h - delta, -4).
			let delta = old_h - v1;
			writes.push((a, new_w.wrapping_add(8)));
			writes.push((a + 2, new_h.saturating_sub(delta)));
		}
		off += 2;
	}
	for (addr, val) in writes {
		write_phys_u16(hw, addr, val);
	}
}

fn reprogram_planar_vga_regs(hw: &mut Hw, new_w: u32, new_h: u32) {
	let stride = new_w >> 3;
	let vde = new_h.saturating_sub(1);
	hw.vga.width = new_w;
	hw.vga.height = new_h;
	hw.vga.crtc_regs[0x01] = (stride.saturating_sub(1)) as u8;
	hw.vga.crtc_regs[0x13] = (stride >> 1) as u8;
	hw.vga.crtc_regs[0x12] = (vde & 0xFF) as u8;
	// Update vertical display end high bits (bit 8 -> CRTC[0x07] bit 1, bit 9 -> CRTC[0x07] bit 6)
	// and keep line compare at 0x3FF so split screen never triggers.
	let mut ov = hw.vga.crtc_regs[0x07] & !0x42;
	if vde & 0x100 != 0 {
		ov |= 0x02;
	}
	if vde & 0x200 != 0 {
		ov |= 0x40;
	}
	ov |= 0x10; // line compare bit 8 = 1
	hw.vga.crtc_regs[0x07] = ov;
	hw.vga.crtc_regs[0x09] |= 0x40; // line compare bit 9 = 1
	hw.vga.crtc_regs[0x18] = 0xFF; // line compare bits 0..7 = 0xFF
	hw.vga.dirty = true;
	hw.vga.full_dirty = true;
}

fn reprogram_planar_vga(hw: &mut Hw, new_w: u32, new_h: u32) {
	let old_stride = (hw.vga.width >> 3) as usize;
	let old_h = hw.vga.height as usize;
	reprogram_planar_vga_regs(hw, new_w, new_h);
	let new_stride = (new_w >> 3) as usize;
	let new_h_us = new_h as usize;
	let old_end = old_stride.saturating_mul(old_h);
	let new_end = new_stride.saturating_mul(new_h_us);
	for plane in &mut hw.vga.planes {
		let plen = plane.len();
		if old_stride == 0 || old_h == 0 || new_stride != old_stride {
			let start = old_end.min(new_end).min(plen);
			let end = new_end.max(old_end).min(plen);
			if start < end {
				plane[start..end].fill(0);
			}
			continue;
		}
		if new_h_us > old_h {
			let start = old_end.min(plen);
			let end = new_end.min(plen);
			if start < end {
				plane[start..end].fill(0);
			}
		}
	}
}

/// Patches Windows 3.0 VGA.DRV hardcoded EGA/VGA latch-scratch memory operands
/// (0xA000:0xBFFC and 0xA000:0xBFF8) to 0xA000:0xFFFC and 0xA000:0xFFF8.
/// Patches Win3.0 VGA.DRV seg 7 (+0xC7: `mov ax, stride; mul [bp+0Eh]`) and returns true
/// when the signature matched (whether newly patched or already matching `stride`).
/// Patches Win3.0 VGA.DRV seg 6 (DO_POLYLINES): 0xE4 `mov di, h-1`, 0xE7 `mov si, w-1`,
/// and 0x1DA `mov word [bp-0x18], stride`.
fn patch_win30_seg6(hw: &mut Hw, base: u64, sz: u32, new_w: u16, new_h: u16, stride: u16) -> bool {
	if sz >= 0x1E0
		&& read_phys_u8(&hw.ram, base + 0xE4) == Some(0xBF)
		&& read_phys_u8(&hw.ram, base + 0xE7) == Some(0xBE)
		&& read_phys_u8(&hw.ram, base + 0x1DA) == Some(0xC7)
		&& read_phys_u8(&hw.ram, base + 0x1DB) == Some(0x46)
		&& read_phys_u8(&hw.ram, base + 0x1DC) == Some(0xE8)
	{
		let h_m1 = new_h.saturating_sub(1);
		let w_m1 = new_w.saturating_sub(1);
		if read_phys_u16(&hw.ram, base + 0xE5) != Some(h_m1) {
			write_phys_u16(hw, base + 0xE5, h_m1);
		}
		if read_phys_u16(&hw.ram, base + 0xE8) != Some(w_m1) {
			write_phys_u16(hw, base + 0xE8, w_m1);
		}
		if read_phys_u16(&hw.ram, base + 0x1DD) != Some(stride) {
			write_phys_u16(hw, base + 0x1DD, stride);
		}
		return true;
	}
	false
}

fn patch_win30_seg7(hw: &mut Hw, base: u64, sz: u32, stride: u16) -> bool {
	if sz >= 0xCE
		&& read_phys_u8(&hw.ram, base + 0xC7) == Some(0xB8)
		&& read_phys_u8(&hw.ram, base + 0xCA) == Some(0xF7)
		&& read_phys_u8(&hw.ram, base + 0xCB) == Some(0x66)
		&& read_phys_u8(&hw.ram, base + 0xCC) == Some(0x0E)
	{
		if read_phys_u16(&hw.ram, base + 0xC8) != Some(stride) {
			write_phys_u16(hw, base + 0xC8, stride);
		}
		return true;
	}
	false
}

/// Patches Win3.0 VGA.DRV seg 8 (+0x16D: `mov ax, stride; mul cx`) and returns true
/// when the signature matched (whether newly patched or already matching `stride`).
fn patch_win30_seg8(hw: &mut Hw, base: u64, sz: u32, stride: u16) -> bool {
	if sz >= 0x172
		&& read_phys_u8(&hw.ram, base + 0x16D) == Some(0xB8)
		&& read_phys_u8(&hw.ram, base + 0x170) == Some(0xF7)
		&& read_phys_u8(&hw.ram, base + 0x171) == Some(0xE1)
	{
		if read_phys_u16(&hw.ram, base + 0x16E) != Some(stride) {
			write_phys_u16(hw, base + 0x16E, stride);
		}
		return true;
	}
	false
}

/// Clears SEG_DISCARDABLE (bit 0x1000) in Win3.0 in-memory 10-byte NE segment table
/// so KERNEL never discards a patched VGA.DRV segment back to disk.
fn clear_win30_seg_discardable(hw: &mut Hw, ne_base: u64, idx1: usize) {
	let Some(seg_tab_off) = read_phys_u16(&hw.ram, ne_base + 0x22) else { return };
	let flags_pa = ne_base + seg_tab_off as u64 + ((idx1.saturating_sub(1)) as u64) * 10 + 4;
	let Some(flags) = read_phys_u16(&hw.ram, flags_pa) else { return };
	if (flags & 0x1000) != 0 {
		write_phys_u16(hw, flags_pa, flags & !0x1000);
	}
}

fn relocate_win30_latch_scratch(hw: &mut Hw, seg_base: u64, seg_sz: u32) -> u32 {
	let len = seg_sz.min(0x1_0000) as usize;
	if len < 4 {
		return 0;
	}
	let mut buf = vec![0u8; len];
	if !hw.ram.read_phys(seg_base, &mut buf) {
		return 0;
	}
	let mut count = 0u32;
	let mut i = 0usize;
	while i + 4 <= len {
		let b = &buf[i..i + 4];
		let is_vram_scratch = matches!(
			b,
			// 0xBFF8 (latch scratch)
			[0x88, 0x3E, 0xF8, 0xBF]
				| [0x26, 0xA0, 0xF8, 0xBF]
				| [0x26, 0xA2, 0xF8, 0xBF]
				// 0xBFF9 (EGA/VGA saved flags byte, shared between seg 1 and seg 4)
				| [0x26, 0xA0, 0xF9, 0xBF]
				| [0x26, 0xA2, 0xF9, 0xBF]
				| [0x80, 0x0E, 0xF9, 0xBF]
				| [0x88, 0x0E, 0xF9, 0xBF]
				// 0xBFFA (word), 0xBFFC, 0xBFFD, 0xBFFE, 0xBFFF (save/restore plane scratch)
				| [0x89, 0x1E, 0xFA, 0xBF]
				| [0x88, 0x26, 0xFC, 0xBF]
				| [0x8A, 0x26, 0xFC, 0xBF]
				| [0xC6, 0x06, 0xFC, 0xBF]
				| [0x26, 0xA0, 0xFD, 0xBF]
				| [0x88, 0x26, 0xFD, 0xBF]
				| [0x88, 0x3E, 0xFE, 0xBF]
				| [0x88, 0x1E, 0xFE, 0xBF]
				| [0x26, 0xA0, 0xFF, 0xBF]
				| [0x26, 0xA2, 0xFF, 0xBF]
		);
		if is_vram_scratch {
			// Overwrite only the high byte (0xBF -> 0xFF) of the disp16 operand.
			write_phys_u8(hw, seg_base + (i as u64) + 3, 0xFF);
			count += 1;
			i += 4;
			continue;
		}
		i += 1;
	}
	count
}

/// Clears a baked single-byte VGA.DRV latch-scratch dash at 0xA000:0xBFFC when all four
/// planes match above and below at `0xBFFC +/- stride` and at least one plane differs at `0xBFFC`.
fn clear_stale_win30_latch_dash(hw: &mut Hw, w: u16, h: u16) -> bool {
	let stride = (w / 8) as usize;
	let visible = stride.saturating_mul(h as usize);
	let off = 0xBFFCusize;
	if stride == 0 || off < stride || off + stride >= visible {
		return false;
	}
	let mut any_diff = false;
	let mut fill = [0u8; 4];
	for (p, plane) in hw.vga.planes.iter().enumerate() {
		if off + stride >= plane.len() {
			return false;
		}
		let above = plane[off - stride];
		let below = plane[off + stride];
		if above != below {
			return false;
		}
		if plane[off] != above {
			any_diff = true;
		}
		fill[p] = above;
	}
	if !any_diff {
		return false;
	}
	for (p, plane) in hw.vga.planes.iter_mut().enumerate() {
		plane[off] = fill[p];
	}
	hw.vga.dirty = true;
	true
}

/// Relocates Win2.03 VGA.DRV latch-scratch and shadow-register accesses in segment 0xA000
/// (0xBFF8..0xBFFF) to 0xFFF8..0xFFFF, above MAX_PLANAR_BYTES (0xFC00) + cursor saves.
fn relocate_win203_latch_scratch(hw: &mut Hw, seg_base: u64, seg_sz: u32) {
	let len = seg_sz.min(0x1_0000) as usize;
	if len < 4 {
		return;
	}
	let mut buf = vec![0u8; len];
	if !hw.ram.read_phys(seg_base, &mut buf) {
		return;
	}
	let mut i = 0usize;
	while i + 4 <= len {
		let b = &buf[i..i + 4];
		let hit = matches!(
			b,
			// 0xBFF8
			[0x88, 0x3E, 0xF8, 0xBF]
				| [0x26, 0xA0, 0xF8, 0xBF]
				| [0x26, 0xA2, 0xF8, 0xBF]
				// 0xBFF9 (EGA/VGA saved flags byte in DISPLAY seg 1 +0x363D and seg 2 +0x00BF)
				| [0x26, 0xA0, 0xF9, 0xBF]
				| [0x26, 0xA2, 0xF9, 0xBF]
				| [0x80, 0x0E, 0xF9, 0xBF]
				| [0x88, 0x0E, 0xF9, 0xBF]
				// 0xBFFA (word)
				| [0x26, 0xA3, 0xFA, 0xBF]
				| [0x26, 0xA1, 0xFA, 0xBF]
				| [0x89, 0x1E, 0xFA, 0xBF]
				// 0xBFFC
				| [0x88, 0x26, 0xFC, 0xBF]
				| [0x8A, 0x26, 0xFC, 0xBF]
				| [0xC6, 0x06, 0xFC, 0xBF]
				// 0xBFFD
				| [0x88, 0x26, 0xFD, 0xBF]
				| [0x26, 0xA0, 0xFD, 0xBF]
				// 0xBFFE
				| [0x86, 0x26, 0xFE, 0xBF]
				| [0x32, 0x26, 0xFE, 0xBF]
				| [0x88, 0x3E, 0xFE, 0xBF]
				| [0x8A, 0x0E, 0xFE, 0xBF]
				| [0x88, 0x1E, 0xFE, 0xBF]
				// 0xBFFF
				| [0x26, 0xA2, 0xFF, 0xBF]
				| [0x26, 0xA0, 0xFF, 0xBF]
		);
		if hit {
			// Overwrite only the high byte (0xBF -> 0xFF) of the disp16 operand.
			write_phys_u8(hw, seg_base + (i as u64) + 3, 0xFF);
			i += 4;
			continue;
		}
		i += 1;
	}
}

fn read_phys_u8(ram: &Ram, pa: u64) -> Option<u8> {
	let mut b = [0u8; 1];
	ram.read_phys(pa, &mut b).then_some(b[0])
}

fn read_phys_u16(ram: &Ram, pa: u64) -> Option<u16> {
	let mut b = [0u8; 2];
	ram.read_phys(pa, &mut b).then(|| u16::from_le_bytes(b))
}

fn write_phys_u8(hw: &mut Hw, pa: u64, v: u8) {
	hw.write(pa, &[v]);
}

fn write_phys_u16(hw: &mut Hw, pa: u64, v: u16) {
	hw.write(pa, &v.to_le_bytes());
}

fn write_phys_3(hw: &mut Hw, phys: &[u64; 3], bytes: &[u8; 3]) {
	for i in 0..3 {
		hw.write(phys[i], &[bytes[i]]);
	}
}

fn bytes_are(ram: &Ram, phys: &[u64; 3], expected: &[u8; 3]) -> bool {
	for i in 0..3 {
		if read_phys_u8(ram, phys[i]) != Some(expected[i]) {
			return false;
		}
	}
	true
}

fn find_real_ne_module(ram: &Ram, name: &str) -> Option<RealNeModule> {
	let upper = name.as_bytes();
	let mut pa = 0x0500u64;
	while pa + 0x40 <= 0xA0000 {
		if read_phys_u8(ram, pa) == Some(b'N') && read_phys_u8(ram, pa + 1) == Some(b'E') {
			let res_off = read_phys_u16(ram, pa + 0x26).unwrap_or(0) as u64;
			let seg_cnt = read_phys_u16(ram, pa + 0x1C).unwrap_or(0) as usize;
			let seg_tab = read_phys_u16(ram, pa + 0x22).unwrap_or(0) as u64;
			let auto_ds = read_phys_u16(ram, pa + 0x0E).unwrap_or(0);
			if (1..=128).contains(&seg_cnt) && (0x40..0x4000).contains(&res_off) {
				let nlen = read_phys_u8(ram, pa + res_off).unwrap_or(0) as usize;
				if nlen == upper.len() {
					let mut ok = true;
					for j in 0..nlen {
						let ch = read_phys_u8(ram, pa + res_off + 1 + j as u64)
							.unwrap_or(0)
							.to_ascii_uppercase();
						if ch != upper[j].to_ascii_uppercase() {
							ok = false;
							break;
						}
					}
					if ok && seg_tab + (seg_cnt as u64) * 10 <= 0x4000 {
						let mut segs = Vec::with_capacity(seg_cnt);
						for s in 0..seg_cnt {
							let e = pa + seg_tab + (s as u64) * 10;
							let flen = read_phys_u16(ram, e + 2).unwrap_or(0);
							let flags = read_phys_u16(ram, e + 4).unwrap_or(0);
							let handle = read_phys_u16(ram, e + 8).unwrap_or(0);
							segs.push((handle, flags, flen));
						}
						return Some(RealNeModule {
							seg: (pa >> 4) as u16,
							base: pa,
							auto_ds,
							segs,
						});
					}
				}
			}
		}
		pa += 16;
	}
	None
}

/// Walks the Windows 3.0 Real-Mode global heap doubly-linked arena list starting from any known
/// fixed segment (`seed_seg`) and returns `(handle -> seg, seg -> byte_size)`.
fn build_global_heap_maps(ram: &Ram, seed_seg: u16) -> Option<(HashMap<u16, u16>, HashMap<u16, u32>)> {
	let mut cur = seed_seg.checked_sub(1)?;
	let sig0 = read_phys_u8(ram, (cur as u64) << 4)?;
	if sig0 != b'M' && sig0 != b'Z' {
		return None;
	}
	// Walk backwards to head of global heap.
	for _ in 0..4096 {
		let prev = read_phys_u16(ram, ((cur as u64) << 4) + 6).unwrap_or(0);
		if prev == 0 || prev == cur || prev >= 0xA000 {
			break;
		}
		let ps = read_phys_u8(ram, (prev as u64) << 4).unwrap_or(0);
		if ps != b'M' && ps != b'Z' {
			break;
		}
		cur = prev;
	}
	// Walk forward to collect handle -> segment and segment -> byte_size.
	let mut hmap = HashMap::new();
	let mut smap = HashMap::new();
	let mut visited = std::collections::HashSet::new();
	while visited.insert(cur) && visited.len() < 4096 {
		let a = (cur as u64) << 4;
		let sig = read_phys_u8(ram, a).unwrap_or(0);
		let paras = read_phys_u16(ram, a + 3).unwrap_or(0) as u32;
		let nxt = read_phys_u16(ram, a + 8).unwrap_or(0);
		let handle = read_phys_u16(ram, a + 10).unwrap_or(0);
		let data_seg = cur.wrapping_add(1);
		smap.insert(data_seg, paras << 4);
		if handle != 0 {
			hmap.insert(handle, data_seg);
		}
		if sig == b'Z' || nxt == 0 || nxt == cur || nxt >= 0xA000 {
			break;
		}
		cur = nxt;
	}
	Some((hmap, smap))
}

fn find_sys_metrics_off(ram: &Ram, user_ds_base: u64, user_ds_sz: u32, old_w: u16, old_h: u16) -> Option<u32> {
	let mut off = 0x20u32;
	while off + 40 <= user_ds_sz {
		let a = user_ds_base + off as u64;
		if read_phys_u16(ram, a) == Some(old_w) && read_phys_u16(ram, a + 2) == Some(old_h) {
			let cx_vscroll = read_phys_u16(ram, a + 4).unwrap_or(0);
			let cy_hscroll = read_phys_u16(ram, a + 6).unwrap_or(0);
			let cy_caption = read_phys_u16(ram, a + 8).unwrap_or(0);
			let cx_border = read_phys_u16(ram, a + 10).unwrap_or(0);
			if (12..=24).contains(&cx_vscroll)
				&& cy_hscroll == cx_vscroll
				&& (16..=32).contains(&cy_caption)
				&& (1..=2).contains(&cx_border)
			{
				return Some(off);
			}
		}
		off += 2;
	}
	None
}

fn find_win203_desktop_hwnd(ram: &Ram, user_ds_base: u64, user_ds_sz: u32, old_w: u16, old_h: u16) -> Option<u16> {
	// Win2.03 WND: +0x00 hwndNext=0, +0x02 hwndChild!=0, +0x16 rcWindow=[0,0,old_w,old_h],
	// +0x1E rcClient=[0,0,old_w,old_h], +0x28 dwStyle=0x96000000 (WS_POPUP|WS_VISIBLE|...).
	let mut off = 0x200u32;
	while off + 0x30 <= user_ds_sz {
		let b = user_ds_base + off as u64;
		if read_phys_u16(ram, b) == Some(0)
			&& read_phys_u16(ram, b + 0x16) == Some(0)
			&& read_phys_u16(ram, b + 0x18) == Some(0)
			&& read_phys_u16(ram, b + 0x1A) == Some(old_w)
			&& read_phys_u16(ram, b + 0x1C) == Some(old_h)
			&& read_phys_u16(ram, b + 0x1E) == Some(0)
			&& read_phys_u16(ram, b + 0x20) == Some(0)
			&& read_phys_u16(ram, b + 0x22) == Some(old_w)
			&& read_phys_u16(ram, b + 0x24) == Some(old_h)
		{
			let child = read_phys_u16(ram, b + 2).unwrap_or(0);
			if child != 0 && (child as u32) < user_ds_sz {
				return Some(off as u16);
			}
		}
		off += 2;
	}
	None
}

fn find_win30_desktop_hwnd(ram: &Ram, user_ds_base: u64, user_ds_sz: u32, old_w: u16, old_h: u16) -> Option<u16> {
	// Win3.0 WND: +0x00 hwndNext=0, +0x02 hwndChild!=0, +0x08 hwndSelf==off,
	// +0x16 rcWindow=[0,0,old_w,old_h], +0x1E rcClient=[0,0,old_w,old_h].
	let mut off = 0x200u32;
	while off + 0x34 <= user_ds_sz {
		let b = user_ds_base + off as u64;
		if read_phys_u16(ram, b) == Some(0)
			&& read_phys_u16(ram, b + 0x08) == Some(off as u16)
			&& read_phys_u16(ram, b + 0x16) == Some(0)
			&& read_phys_u16(ram, b + 0x18) == Some(0)
			&& read_phys_u16(ram, b + 0x1A) == Some(old_w)
			&& read_phys_u16(ram, b + 0x1C) == Some(old_h)
			&& read_phys_u16(ram, b + 0x1E) == Some(0)
			&& read_phys_u16(ram, b + 0x20) == Some(0)
			&& read_phys_u16(ram, b + 0x22) == Some(old_w)
			&& read_phys_u16(ram, b + 0x24) == Some(old_h)
		{
			let child = read_phys_u16(ram, b + 2).unwrap_or(0);
			if child != 0 && (child as u32) < user_ds_sz {
				return Some(off as u16);
			}
		}
		off += 2;
	}
	None
}

/// Resolves an ordinal in a Windows 3.0 Real-Mode NE entry table (`NE+0x04`).
/// Fixed bundles have 3-byte entries `(flags, off16)`.
/// Movable bundles (`ind == 0xFF`) have 11-byte thunk entries `(flags, 5-byte LRU, 5-byte JMP FAR / INT 3F)`.
fn resolve_real_ordinal(
	ram: &Ram,
	module: &RealNeModule,
	hmap: &HashMap<u16, u16>,
	target_ord: u16,
) -> Option<(u16, u16)> {
	let mut pos = read_phys_u16(ram, module.base + 0x04)? as u64;
	let mut ord: u16 = 1;
	for _ in 0..2048 {
		let cnt = read_phys_u8(ram, module.base + pos)? as u16;
		if cnt == 0 {
			break;
		}
		let ind = read_phys_u8(ram, module.base + pos + 1)?;
		pos += 2;
		if ind == 0 {
			ord = ord.wrapping_add(cnt);
		} else if ind == 0xFF {
			for _ in 0..cnt {
				if ord == target_ord {
					// Return the module's live thunk address (`mod_seg : pos + 1`) so it works
					// even if KERNEL moves or reloads the target segment.
					let op = read_phys_u8(ram, module.base + pos + 6)?;
					if op == 0xEA {
						let off = read_phys_u16(ram, module.base + pos + 7)?;
						let seg = read_phys_u16(ram, module.base + pos + 9)?;
						return Some((seg, off));
					}
					return Some((module.seg, (pos + 1) as u16));
				}
				ord = ord.wrapping_add(1);
				pos += 11;
			}
		} else {
			let seg_idx = ind as usize;
			for _ in 0..cnt {
				if ord == target_ord {
					let off = read_phys_u16(ram, module.base + pos + 1)?;
					let &(handle, _, _) = module.segs.get(seg_idx.checked_sub(1)?)?;
					let seg = if let Some(&s) = hmap.get(&handle) {
						s
					} else if handle >= 0x0500 {
						handle
					} else {
						return None;
					};
					return (seg != 0).then_some((seg, off));
				}
				ord = ord.wrapping_add(1);
				pos += 3;
			}
		}
	}
	None
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::machine::Machine;
	use std::path::Path;

	#[test]
	fn fit_planar_vga_size_exact_aspect() {
		assert_eq!(fit_planar_vga_size(640, 480), (640, 480));
		let (w, h) = fit_planar_vga_size(1280, 694);
		assert_eq!(w % 16, 0);
		assert_eq!(h % 2, 0);
		assert!(w <= MAX_PLANAR_WIDTH);
		assert!((w / 8) * h <= MAX_PLANAR_BYTES);
		assert_eq!((w, h), (960, 520));

		let (w2, h2) = fit_planar_vga_size(1600, 900);
		assert_eq!(w2 % 16, 0);
		assert_eq!(h2 % 2, 0);
		assert!((w2 / 8) * h2 <= MAX_PLANAR_BYTES);
		assert_eq!((w2, h2), (944, 532));
	}

	#[test]
	fn win30_live_resize_and_restore() {
		let snap_path = Path::new(env!("CARGO_MANIFEST_DIR"))
			.join("../../../public/vibedos-states/win30.vds.br");
		if !snap_path.exists() {
			return;
		}
		let compressed = std::fs::read(&snap_path).expect("read win30.vds.br");
		let mut raw = Vec::new();
		let mut reader = brotli_decompressor::Decompressor::new(compressed.as_slice(), 4096);
		std::io::Read::read_to_end(&mut reader, &mut raw).expect("decompress win30.vds.br");
		let mut m = Machine::restore(&raw, Default::default()).expect("restore win30");

		assert!(
			(m.board.hw.vga.width, m.board.hw.vga.height) == (640, 480)
				|| (m.board.hw.vga.width, m.board.hw.vga.height) == (944, 532),
			"unexpected initial win30 snapshot size: {}x{}",
			m.board.hw.vga.width,
			m.board.hw.vga.height
		);

		// Resize to 1280x694 -> 960x520
		let (w1, h1) = m.request_display_resize(1280, 694);
		assert_eq!((w1, h1), (960, 520));
		for _ in 0..40 {
			m.run_instructions(200_000);
			if !m.board.win30_display_resize.is_active() {
				break;
			}
		}
		assert!(!m.board.win30_display_resize.is_active(), "win30 resize batch did not finish");
		// Let WM_PAINT finish
		for _ in 0..15 {
			m.run_instructions(200_000);
		}
		let mut fb = Vec::new();
		let (rw, rh) = m.render(&mut fb);
		assert_eq!((rw, rh), (960, 520));
		// Verify right-edge pixels are non-black (Progman repainted edge-to-edge!)
		let mut non_black_right = 0usize;
		for y in 40..480 {
			for x in 800..955 {
				let px = fb[y * (rw as usize) + x];
				if (px & 0x00FF_FFFF) != 0 {
					non_black_right += 1;
				}
			}
		}
		assert!(non_black_right > 10_000, "right edge not repainted: {non_black_right}");

		// Save PNG if BRAIN_OUT_DIR is set
		if let Ok(out_dir) = std::env::var("WIN30_RESIZE_PNG_DIR") {
			save_rgba_png(&Path::new(&out_dir).join("win30_resized_960x520.png"), rw, rh, &fb);
		}

		// Resize to 1600x900 -> 944x530
		let (w2, h2) = m.request_display_resize(1600, 900);
		assert_eq!((w2, h2), (944, 532));
		for _ in 0..40 {
			m.run_instructions(200_000);
			if !m.board.win30_display_resize.is_active() {
				break;
			}
		}
		for _ in 0..15 {
			m.run_instructions(200_000);
		}
		let (rw2, rh2) = m.render(&mut fb);
		assert_eq!((rw2, rh2), (944, 532));
		if let Ok(out_dir) = std::env::var("WIN30_RESIZE_PNG_DIR") {
			save_rgba_png(&Path::new(&out_dir).join("win30_resized_944x532.png"), rw2, rh2, &fb);
		}

		// Resize back to 640x480
		let (w3, h3) = m.request_display_resize(640, 480);
		assert_eq!((w3, h3), (640, 480));
		for _ in 0..40 {
			m.run_instructions(200_000);
			if !m.board.win30_display_resize.is_active() {
				break;
			}
		}
		for _ in 0..15 {
			m.run_instructions(200_000);
		}
		let (rw3, rh3) = m.render(&mut fb);
		assert_eq!((rw3, rh3), (640, 480));
		if let Ok(out_dir) = std::env::var("WIN30_RESIZE_PNG_DIR") {
			save_rgba_png(&Path::new(&out_dir).join("win30_resized_640x480.png"), rw3, rh3, &fb);
		}
	}

	#[test]
	fn win203_live_resize_and_restore() {
		let snap_path = Path::new(env!("CARGO_MANIFEST_DIR"))
			.join("../../../public/vibedos-states/win203.vds.br");
		if !snap_path.exists() {
			return;
		}
		let compressed = std::fs::read(&snap_path).expect("read win203.vds.br");
		let mut raw = Vec::new();
		let mut reader = brotli_decompressor::Decompressor::new(compressed.as_slice(), 4096);
		std::io::Read::read_to_end(&mut reader, &mut raw).expect("decompress win203.vds.br");
		let mut m = Machine::restore(&raw, Default::default()).expect("restore win203");

		assert!(
			(m.board.hw.vga.width, m.board.hw.vga.height) == (640, 480)
				|| (m.board.hw.vga.width, m.board.hw.vga.height) == (944, 532),
			"unexpected initial win30 snapshot size: {}x{}",
			m.board.hw.vga.width,
			m.board.hw.vga.height
		);

		let (w1, h1) = m.request_display_resize(1280, 720);
		assert_eq!((w1, h1), (944, 532));
		for _ in 0..40 {
			m.run_instructions(200_000);
			if !m.board.win30_display_resize.is_active() {
				break;
			}
		}
		assert!(!m.board.win30_display_resize.is_active(), "win203 resize batch did not finish");
		for _ in 0..15 {
			m.run_instructions(200_000);
		}
		let mut fb = Vec::new();
		let (rw, rh) = m.render(&mut fb);
		assert_eq!((rw, rh), (944, 532));
		if let Ok(out_dir) = std::env::var("WIN30_RESIZE_PNG_DIR") {
			save_rgba_png(&Path::new(&out_dir).join("win203_resized_944x532.png"), rw, rh, &fb);
		}
		// Verify MS-DOS Executive fills the full height and width with no cyan desktop gap.
		let is_cyan_bg = |px: u32| -> bool {
			let r = px & 0xFF;
			let g = (px >> 8) & 0xFF;
			let b = (px >> 16) & 0xFF;
			r < 120 && g > 200 && b > 200
		};
		let mut cyan_bottom = 0usize;
		for y in (rh as usize - 56)..(rh as usize - 6) {
			for x in 10..(rw as usize - 10) {
				if is_cyan_bg(fb[y * (rw as usize) + x]) {
					cyan_bottom += 1;
				}
			}
		}
		assert_eq!(cyan_bottom, 0, "cyan desktop background exposed at bottom of Win 2.03");
		let mut cyan_sides = 0usize;
		for y in 40..(rh as usize - 6) {
			if is_cyan_bg(fb[y * (rw as usize) + 1]) {
				cyan_sides += 1;
			}
			if is_cyan_bg(fb[y * (rw as usize) + (rw as usize - 2)]) {
				cyan_sides += 1;
			}
		}
		assert_eq!(cyan_sides, 0, "cyan desktop background exposed on left/right edges of Win 2.03");

		let (w_wide, h_wide) = m.request_display_resize(1280, 694);
		assert_eq!((w_wide, h_wide), (960, 520));
		for _ in 0..40 {
			m.run_instructions(200_000);
			if !m.board.win30_display_resize.is_active() {
				break;
			}
		}
		assert!(!m.board.win30_display_resize.is_active(), "win203 960x520 resize batch did not finish");
		for _ in 0..15 {
			m.run_instructions(200_000);
		}
		let (rw_wide, rh_wide) = m.render(&mut fb);
		assert_eq!((rw_wide, rh_wide), (960, 520));
		if let Ok(out_dir) = std::env::var("WIN30_RESIZE_PNG_DIR") {
			save_rgba_png(&Path::new(&out_dir).join("win203_resized_960x520.png"), rw_wide, rh_wide, &fb);
		}

		let (w2, h2) = m.request_display_resize(640, 480);
		assert_eq!((w2, h2), (640, 480));
		for _ in 0..40 {
			m.run_instructions(200_000);
			if !m.board.win30_display_resize.is_active() {
				break;
			}
		}
		for _ in 0..15 {
			m.run_instructions(200_000);
		}
		let (rw2, rh2) = m.render(&mut fb);
		assert_eq!((rw2, rh2), (640, 480));
	}

	#[test]
	fn win30_dgroup_cy_cx_screen_patched_and_dos_exit_preserves_resized_planar_mode() {
		let snap_path = Path::new(env!("CARGO_MANIFEST_DIR"))
			.join("../../../public/vibedos-states/win30.vds.br");
		if !snap_path.exists() {
			return;
		}
		let compressed = std::fs::read(&snap_path).expect("read win30.vds.br");
		let mut raw = Vec::new();
		let mut reader = brotli_decompressor::Decompressor::new(compressed.as_slice(), 4096);
		std::io::Read::read_to_end(&mut reader, &mut raw).expect("decompress win30.vds.br");
		let mut m = Machine::restore(&raw, Default::default()).expect("restore win30");

		let (w1, h1) = m.request_display_resize(1400, 702);
		assert_eq!((w1, h1), (1008, 506));
		for _ in 0..40 {
			m.run_instructions(200_000);
			if !m.board.win30_display_resize.is_active() {
				break;
			}
		}
		assert!(!m.board.win30_display_resize.is_active());

		let mod_disp = find_real_ne_module(&m.board.hw.ram, "DISPLAY").expect("DISPLAY");
		let mod_user = find_real_ne_module(&m.board.hw.ram, "USER").expect("USER");
		let (hmap, _smap) = build_global_heap_maps(&m.board.hw.ram, mod_disp.segs[0].0).expect("heap");
		let user_ds_h = mod_user.segs[mod_user.auto_ds as usize - 1].0;
		let user_ds_seg = hmap.get(&user_ds_h).copied().unwrap_or(user_ds_h);
		let user_ds_base = (user_ds_seg as u64) << 4;

		// Win 3.0 USER DGROUP (cyScreen, cxScreen) at +0x07FE/+0x0800 and OEMINFO at +0x0A10/+0x0A1A.
		assert_eq!(read_phys_u16(&m.board.hw.ram, user_ds_base + 0x07FE), Some(506));
		assert_eq!(read_phys_u16(&m.board.hw.ram, user_ds_base + 0x0800), Some(1008));
		assert_eq!(read_phys_u16(&m.board.hw.ram, user_ds_base + 0x0806), Some(1008));
		assert_eq!(read_phys_u16(&m.board.hw.ram, user_ds_base + 0x0A10), Some(1008));
		assert_eq!(read_phys_u16(&m.board.hw.ram, user_ds_base + 0x0A1A), Some(506));

		// Simulate BIOS INT 10h AL=12h resetting planar VGA back to 640x480 on DOS Prompt exit.
		reprogram_planar_vga(&mut m.board.hw, 640, 480);
		assert_eq!((m.board.hw.vga.width, m.board.hw.vga.height), (640, 480));
		m.board.win30_display_resize.on_bios_callback(&m.cpu, &mut m.board.hw);
		assert_eq!(m.board.hw.vga.width, 1008);
		assert_eq!(m.board.hw.vga.height, 506);
		assert_eq!(m.board.hw.vga.crtc_regs[0x13], 63);

		// Also verify sync_planar_mode restores CRTC regs without clearing VRAM.
		reprogram_planar_vga_regs(&mut m.board.hw, 640, 480);
		m.board.win30_display_resize.sync_planar_mode(&m.cpu, &mut m.board.hw);
		assert_eq!(m.board.hw.vga.width, 1008);
		assert_eq!(m.board.hw.vga.height, 506);
		assert_eq!(m.board.hw.vga.crtc_regs[0x13], 63);

		// Simulate WINOLDAP restoring 640x480 CRTC registers directly via I/O ports while
		// hw.vga.width/height remain 1008x506.
		m.board.hw.vga.crtc_regs[0x01] = 79;
		m.board.hw.vga.crtc_regs[0x13] = 40;
		m.board.hw.vga.crtc_regs[0x12] = 223;
		m.board.hw.vga.crtc_regs[0x07] = 62;
		m.board.win30_display_resize.sync_planar_mode(&m.cpu, &mut m.board.hw);
		assert_eq!(m.board.hw.vga.crtc_regs[0x01], 125);
		assert_eq!(m.board.hw.vga.crtc_regs[0x13], 63);
		assert_eq!(m.board.hw.vga.crtc_regs[0x12], 249);
	}

	fn save_rgba_png(path: &Path, w: u32, h: u32, pixels: &[u32]) {
		let mut bytes = Vec::with_capacity(pixels.len() * 4);
		for &px in pixels {
			bytes.extend_from_slice(&px.to_le_bytes());
		}
		let file = std::fs::File::create(path).expect("create png");
		let mut enc = png::Encoder::new(std::io::BufWriter::new(file), w, h);
		enc.set_color(png::ColorType::Rgba);
		enc.set_depth(png::BitDepth::Eight);
		let mut writer = enc.write_header().expect("png header");
		writer.write_image_data(&bytes).expect("png data");
	}

	#[test]
	fn rapid_back_to_back_resize_coalesces_pending_and_rejects_aborted() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		m.cpu.sys.cr0 = 0; // real mode
		m.board.hw.svga.enable = 0;
		m.board.hw.vga.set_mode(&mut m.board.hw.ram, 0x12); // 640x480 planar VGA
		m.board.hw.vga.width = 960;
		m.board.hw.vga.height = 520;

		let mut resizer = Win30DisplayResizer::default();
		resizer.batch = Some(RealResizeBatch {
			hooks: Vec::new(),
			ret_sel: 0x1000,
			ret_off: 0x0100,
			ret_phys: [0, 0, 0],
			ret_orig: [0x90, 0x90, 0x90],
			ret_armed: false,
			calls: Vec::new(),
			saved: Some(SavedRealState {
				gpr: [0; 16],
				rip: 0x0200,
				rflags: 0,
				cs: 0x1000,
				ds: 0x1000,
				es: 0x1000,
				ss: 0x1000,
				expected_ret_sp: 0x1000,
			}),
			in_flight_instrs: 0,
			polls: 0,
			aborted: false,
		});

		// Rapid burst while batch is in-flight keeps only the newest target.
		assert!(resizer.request(&m.cpu, &mut m.board.hw, 1024, 768).is_some());
		assert!(resizer.request(&m.cpu, &mut m.board.hw, 800, 600).is_some());
		assert!(resizer.request(&m.cpu, &mut m.board.hw, 1152, 864).is_some());
		assert!(resizer.request(&m.cpu, &mut m.board.hw, 640, 480).is_some());
		assert_eq!(resizer.pending_resize, Some((640, 480)));

		// Returning to the current planar VGA size clears the stale pending resize.
		assert_eq!(resizer.request(&m.cpu, &mut m.board.hw, 960, 520), Some((960, 520)));
		assert_eq!(resizer.pending_resize, None);

		// Aborted in-flight batch must return None instead of queuing a dropped pending resize.
		resizer.batch.as_mut().unwrap().aborted = true;
		assert_eq!(resizer.request(&m.cpu, &mut m.board.hw, 800, 600), None);
		assert_eq!(resizer.pending_resize, None);
	}

	#[test]
	fn relocate_and_clear_stale_latch_dash_preserves_border_bytes() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		let seg_base = 0x20000u64;
		m.board.hw.write(seg_base, &[0x88, 0x26, 0xFC, 0xBF, 0x26, 0xA0, 0xF8, 0xBF]);
		assert_eq!(relocate_win30_latch_scratch(&mut m.board.hw, seg_base, 16), 2);
		assert_eq!(read_phys_u8(&m.board.hw.ram, seg_base + 3), Some(0xFF));
		assert_eq!(read_phys_u8(&m.board.hw.ram, seg_base + 7), Some(0xFF));
		assert_eq!(relocate_win30_latch_scratch(&mut m.board.hw, seg_base, 16), 0);

		let stride = 118usize;
		let off = 0xBFFCusize;
		for plane in &mut m.board.hw.vga.planes {
			plane[off - stride] = 0xFF;
			plane[off + stride] = 0xFF;
			plane[off - 2] = 0xF6;
			plane[off - 1] = 0x6F;
			plane[off] = 0x00;
		}
		assert!(clear_stale_win30_latch_dash(&mut m.board.hw, 944, 532));
		for plane in &m.board.hw.vga.planes {
			assert_eq!(plane[off], 0xFF);
			assert_eq!(plane[off - 2], 0xF6);
			assert_eq!(plane[off - 1], 0x6F);
		}
		assert!(!clear_stale_win30_latch_dash(&mut m.board.hw, 944, 532));
	}
}
