//! The engine interface vibebox drives: the Rust x86 engine (vibe-dev on vibe-cpu), the
//! 100% Rust zero-emulation Windows engine (native_win_engine.rs), and the legacy TypeScript
//! engine in V8 (legacy.rs) all implement it, so the window, steps, and dev tools work the same.

use std::time::{Duration, Instant};

use vibe_dev::guest_mouse_sync::{GuestKernelMouseSync, SyncAction};
use vibe_dev::guest_windows;
use vibe_dev::machine::Machine;
use vibe_dev::modern_mouse_sync::{ModernMouseSync, ModernSyncAction};
use vibe_dev::mouse::{ModernCursorShape, MouseTransport};

pub use crate::native_win_engine::NativeWinEngine;

#[derive(Clone, Copy, Debug, Default)]
pub struct RunStats {
	pub instructions: u64,
	pub elapsed: Duration,
	pub halted: bool,
}

/// Architectural state compared by --diff and printed at breakpoints: ip, then eax ecx edx ebx
/// esp ebp esi edi, then es cs ss ds fs gs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CpuState {
	pub ip: u64,
	pub regs: [u64; 8],
	pub sregs: [u16; 6],
}

impl std::fmt::Display for CpuState {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		const R: [&str; 8] = ["eax", "ecx", "edx", "ebx", "esp", "ebp", "esi", "edi"];
		const S: [&str; 6] = ["es", "cs", "ss", "ds", "fs", "gs"];
		write!(f, "ip {:08X}", self.ip)?;
		for (n, v) in R.iter().zip(self.regs) {
			write!(f, " {n} {v:08X}")?;
		}
		for (n, v) in S.iter().zip(self.sregs) {
			write!(f, " {n} {v:04X}")?;
		}
		Ok(())
	}
}

/// Lightweight execution and device probe read every 500 ms by the Profile Viewer.
#[derive(Clone, Debug, Default)]
pub struct EngineProfileProbe {
	pub rip: u64,
	pub cr3: u64,
	pub cpl: u8,
	pub is_protected: bool,
	pub is_64bit: bool,
	pub guest_ram_mb: f64,
	pub svga_enabled: bool,
	pub jit_enabled: bool,
	pub disk_ops: u64,
	pub disk_irq_pending: bool,
	pub net_ops: u64,
	pub audio_active: bool,
	/// Optional guest module/EXE consumers `(name, pid_or_tag, relative_weight)`.
	pub guest_modules: Vec<(String, String, f64)>,
}

pub trait Engine {
	fn name(&self) -> &'static str;
	/// Runs `n` instructions (a halted guest counts idle time as instructions, as both engines'
	/// run loops do).
	fn run(&mut self, n: u64) -> RunStats;
	fn run_until(&mut self, deadline: Instant) -> RunStats;
	/// A set 1 scancode byte from the host keyboard.
	fn key(&mut self, scancode: u8);
	/// Relative mouse motion, dx right and dy down; buttons bit 0 left, 1 right, 2 middle.
	fn mouse_rel(&mut self, dx: i32, dy: i32, buttons: u8);
	/// Absolute pointer position in guest screen pixels, for tablets and integration drivers.
	fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8);
	/// Vertical mouse wheel scroll notches (positive scrolls down toward the user).
	fn mouse_wheel(&mut self, _notches: i32) {}
	/// The visible screen as R, G, B, A bytes per pixel (one u32 each, little endian).
	fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32);
	/// Requests a live guest display resize; returns the aligned (width, height).
	fn request_display_resize(&mut self, width: u32, height: u32) -> (u32, u32) {
		(width, height)
	}
	/// Reboots the guest while preserving dirty disk writes.
	fn reboot(&mut self) -> Result<(), String> {
		Err("reboot not supported on this engine".into())
	}
	fn cpu_state(&mut self) -> CpuState;
	fn text_screen(&mut self) -> String;
	/// A VDS1 snapshot of the whole machine, when the engine can save one.
	fn save(&mut self) -> Option<Vec<u8>>;
	/// Replaces the machine state with a VDS1 snapshot from `save` (rewind, hot reload).
	fn load(&mut self, vds: &[u8]) -> Result<(), String>;
	/// Engine-specific numbers for the perf overlay (V8 heap, HRT call counts).
	fn extra_stats(&mut self) -> String {
		String::new()
	}
	/// Flushes batched executor counters before printing live summary lines.
	fn flush_stats(&mut self) {
	}
	/// Lightweight execution and subsystem probe for the VirtualBox Profile Viewer.
	fn profile_probe(&mut self) -> EngineProfileProbe {
		EngineProfileProbe::default()
	}
	/// Optional host CSS/GTK4 cursor name reflecting the current guest cursor shape.
	/// Never returns "none" while the host cursor owns the display.
	fn cursor_name(&self) -> Option<&'static str> {
		None
	}
	/// Optional raw straight-alpha RGBA guest cursor bitmap with hotspot and monotonic sequence.
	fn cursor_bitmap(&self) -> Option<vibe_dev::mouse::GuestCursorBitmap> {
		None
	}
	/// Tells the engine whether the host desktop cursor is active over the VM display so it
	/// suppresses guest-drawn cursors (avoiding a detached second cursor) or restores them.
	fn set_host_cursor_active(&mut self, _active: bool) {}
	/// Returns true once the guest software cursor is actively suppressed (or the guest is in
	/// text mode where no software pointer is painted), so the GTK4/web host cursor can appear
	/// without causing a duplicate cursor flash.
	fn is_guest_cursor_suppressed(&self) -> bool {
		true
	}
	/// Drains real guest HWND lifecycle and client-rect sync packets queued via port 0x51C.
	fn take_hwnd_syncs(&mut self) -> Vec<vibe_dev::machine::GuestHwndSyncEvent> {
		Vec::new()
	}
	/// Updates host-mirrored seamless mode state, windows, and shortcuts for ports 0x051D/0x051E.
	fn update_seamless_state(
		&mut self,
		_enabled: bool,
		_windows: Vec<vibe_dev::seamless_bridge::HostWindowEntry>,
		_shortcuts: Vec<vibe_dev::seamless_bridge::HostShortcutEntry>,
	) {}
	/// Drains Guest -> Host seamless commands queued via ports 0x051D/0x051E.
	fn take_seamless_cmds(&mut self) -> Vec<vibe_dev::seamless_bridge::SeamlessGuestCmd> {
		Vec::new()
	}
}

pub struct RustEngine {
	pub m: Machine,
	disk_bases: Vec<(u8, bool, u32, std::sync::Arc<std::sync::Mutex<vibe_dev::disk::DiskData>>)>,
	host_cursor_active: bool,
	legacy_root_scan_enabled: bool,
	last_mouse: Option<(i32, i32)>,
	last_buttons: u8,
	guest_mouse_sync: GuestKernelMouseSync,
	modern_mouse_sync: ModernMouseSync,
	windows_root: Option<guest_windows::Root>,
	last_root_scan: Option<Instant>,
	legacy_root_scan_misses: u32,
	last_cursor_poll: Option<Instant>,
	last_cursor_shape: Option<ModernCursorShape>,
	needs_cursor_erase_nudge: bool,
	/// True while an unblanked guest (e.g. ReactOS) still needs one delayed bottom-right park
	/// nudge after ~350 ms of execution so it actually processes the mouse IRQ after restore.
	delayed_park_pending: bool,
	/// Userspace SLIRP NAT + HTTP/HTTPS-bridging proxy (10.0.2.2:8080) connected to the active guest NIC.
	net: crate::net_backend::SlirpNatStack,
	aot_dir: Option<std::path::PathBuf>,
}

struct SharedDiskBase(std::sync::Arc<std::sync::Mutex<vibe_dev::disk::DiskData>>);

impl vibe_dev::disk::SectorSource for SharedDiskBase {
	fn size_bytes(&self) -> u64 {
		self.0.lock().unwrap_or_else(|e| e.into_inner()).source.size_bytes()
	}

	fn read_at(&mut self, off: u64, buf: &mut [u8]) {
		self.0.lock().unwrap_or_else(|e| e.into_inner()).source.read_at(off, buf);
	}
}

impl RustEngine {
	pub fn new(mut m: Machine) -> RustEngine {
		// Defer host cursor ownership and full-RAM cursor suppression until callers configure
		// preset flags (`set_legacy_root_scan_enabled`) and explicitly activate the host cursor
		// via `set_host_cursor_active(true)`. This avoids 3-6s startup stalls and keeps guest
		// cursor sprites visible in headless CLI PNGs.
		let (sw, sh) = if m.board.hw.svga.is_enabled() {
			(m.board.hw.svga.xres.max(1), m.board.hw.svga.yres.max(1))
		} else if !m.board.hw.vga.is_text_mode() && m.board.hw.vga.width > 0 && m.board.hw.vga.height > 0 {
			(m.board.hw.vga.width as u32, m.board.hw.vga.height as u32)
		} else {
			((m.board.hw.vga.text_cols as u32 * 8).max(640), (m.board.hw.vga.text_rows as u32 * 16).max(400))
		};
		let is_wince = vibe_dev::display_resize::is_wince_guest(&m.board.hw);
		// Only seed last_pos=(sw/2, sh/2) for absolute transports. Relative Ps2Aux
		// snapshots (such as winxp-x64) do not store the guest cursor position, so a
		// guessed center causes the first --abs click to send a wrong relative delta
		// instead of homing to (0, 0) first.
		if sw > 0 && sh > 0 && !is_wince && m.mouse_transport().is_absolute() {
			m.mouse_engine.router.set_last_pos((sw / 2) as f64, (sh / 2) as f64);
		}
		if is_wince {
			m.board.win32k.set_enabled(&mut m.board.hw, false);
			m.mouse_engine.router.set_wince_mode(true);
			m.board.hw.chip.align_wince_aux_phase_if_needed();
		}
		m.set_host_dom_cursor_active(false, None);
		let mut disk_bases: Vec<_> = m
			.board
			.hw
			.disks
			.iter()
			.map(|(&drv, d)| (drv, d.read_only, d.sector_size, std::sync::Arc::clone(&d.data)))
			.collect();
		disk_bases.sort_by_key(|(drv, _, _, _)| *drv);
		let net_mode = match std::env::var("VIBEBOX_NET").ok().as_deref() {
			Some(spec) => crate::net_backend::NetBackendMode::from_spec(spec),
			None => crate::net_backend::NetBackendMode::HostNat,
		};
		let mut guest_mouse_sync = GuestKernelMouseSync::default();
		guest_mouse_sync.set_disabled(is_wince);
		RustEngine {
			m,
			disk_bases,
			host_cursor_active: false,
			legacy_root_scan_enabled: true,
			last_mouse: None,
			last_buttons: 0,
			guest_mouse_sync,
			modern_mouse_sync: ModernMouseSync::new(),
			windows_root: None,
			last_root_scan: None,
			legacy_root_scan_misses: 0,
			last_cursor_poll: None,
			last_cursor_shape: None,
			needs_cursor_erase_nudge: false,
			delayed_park_pending: false,
			net: crate::net_backend::SlirpNatStack::new(net_mode),
			aot_dir: None,
		}
	}

	/// Stores the guest-isolated AOT cache root so `load()` preserves it across resets.
	pub fn set_aot_dir(&mut self, dir: Option<std::path::PathBuf>) {
		self.aot_dir = dir;
	}

	/// Pumps Ethernet frames between the active guest NIC (E1000/NE2000) and `SlirpNatStack`.
	pub fn pump_net(&mut self) {
		while let Some(frame) = self.m.poll_net_tx() {
			self.net.rx_guest_frame(&frame);
		}
		for reply in self.net.poll_tx_frames() {
			let _ = self.m.push_net_rx(&reply);
		}
	}

	/// Enables or disables the legacy `guest_windows::detect` RAM scan (useful for skipping
	/// known-unsupported 32-bit guests such as NT 3.1/3.51, WinCE, ReactOS, and BSD/Linux).
	pub fn set_legacy_root_scan_enabled(&mut self, enabled: bool) {
		self.legacy_root_scan_enabled = enabled;
		self.guest_mouse_sync.set_skip_full_scan(!enabled);
	}

	fn screen_dimensions(&self) -> (u32, u32) {
		let hw = &self.m.board.hw;
		if hw.svga.is_enabled() {
			(hw.svga.xres.max(1), hw.svga.yres.max(1))
		} else if !hw.vga.is_text_mode() && hw.vga.width > 0 && hw.vga.height > 0 {
			(hw.vga.width as u32, hw.vga.height as u32)
		} else {
			let w = (hw.vga.text_cols as u32 * 8).max(640);
			let h = (hw.vga.text_rows as u32 * 16).max(400);
			(w, h)
		}
	}

	/// Polls guest cursor suppression (modern CURSOR+ACON blanking and legacy NT queue hiding)
	/// so no second lagging guest cursor appears inside the VM framebuffer.
	fn poll_guest_cursor_suppression(&mut self) {
		if !self.host_cursor_active {
			return;
		}
		if !self.m.host_dom_cursor_active() {
			self.m.set_host_dom_cursor_active(true, self.windows_root.as_ref());
		}
		if !self.m.board.hw.svga.is_enabled() && self.m.board.hw.vga.is_text_mode() {
			return;
		}
		let (sw, sh) = self.screen_dimensions();
		if self.guest_mouse_sync.target().is_none() {
			let _ = self.guest_mouse_sync.detect(&self.m.board.hw.ram, sw, sh);
		}
		let was_suppressed = self.m.is_guest_cursor_suppressed();
		if let Some(target) = self.guest_mouse_sync.target() {
			if target.kind == vibe_dev::guest_mouse_sync::GuestKernelMouseKind::Win16User {
				self.m.poll_win16_cursor(target.addr);
				if !was_suppressed && self.m.is_guest_cursor_suppressed() {
					self.needs_cursor_erase_nudge = true;
				}
				if !self.m.cpu.sys.protected() {
					self.maybe_nudge_erase_baked_cursor(sw, sh);
					return;
				}
			}
		}
		if !self.m.cpu.sys.protected() || !self.m.cpu.sys.paging() {
			self.maybe_nudge_erase_baked_cursor(sw, sh);
			return;
		}
		let now = Instant::now();
		if self.last_cursor_poll.is_some_and(|t| now.duration_since(t) < Duration::from_millis(16)) {
			return;
		}

		let (w_i32, h_i32) = (sw as i32, sh as i32);
		if let Some(root) = self.windows_root {
			let resized = root.width != w_i32 || root.height != h_i32;
			if resized || !guest_windows::validate(&self.m.board.hw.ram, &root) {
				self.windows_root = None;
				// Defer rescanning on resize instead of running a synchronous full-RAM detect inside render().
				self.last_root_scan = if resized { Some(now) } else { None };
			}
		}
		// guest_windows::detect only knows 32-bit Win16/Win9x/NT4/2k/XP/Win7 layouts; skip on
		// known-unsupported guests (e.g. NT 3.51/3.1, WinCE, ReactOS, BSD/Linux), 64-bit, and >=1 GiB
		// modern guests (Win7/8.1/10/11 use ModernCursorSuppressor) to avoid 100ms-1.3s RAM
		// scans inside render(), and back off to 15s after a miss.
		let skip_legacy_root_scan = !self.legacy_root_scan_enabled
			|| self.m.cpu.sys.long_mode()
			|| self.m.mouse_engine.modern_cursor.is_located();
		let scan_backoff = if !self.m.is_guest_cursor_suppressed() && self.legacy_root_scan_misses < 3 {
			Duration::from_secs(2)
		} else {
			Duration::from_secs(15)
		};
		if !skip_legacy_root_scan
			&& self.windows_root.is_none()
			&& self.last_root_scan.map_or(true, |t| now.duration_since(t) >= scan_backoff)
		{
			self.last_root_scan = Some(Instant::now());
			if let Some(root) = guest_windows::detect(&self.m.board.hw.ram, w_i32, h_i32, false) {
				self.windows_root = Some(root);
				self.legacy_root_scan_misses = 0;
				self.m.set_host_dom_cursor_active(self.host_cursor_active, self.windows_root.as_ref());
			} else {
				self.legacy_root_scan_misses = self.legacy_root_scan_misses.saturating_add(1);
			}
		}
		let allow_cursor_suppress_poll = self.legacy_root_scan_enabled
			|| self.windows_root.is_some()
			|| self.m.mouse_engine.router.wince_mode()
			|| self.m.mouse_engine.winnt31_cursor.is_suppressed()
			|| self.m.mouse_engine.winnt35_cursor.is_suppressed()
			|| self.m.mouse_engine.modern_cursor.is_located()
			|| self.guest_mouse_sync.target().is_some_and(|t| {
				matches!(
					t.kind,
					vibe_dev::guest_mouse_sync::GuestKernelMouseKind::WinNt31Gpsi
						| vibe_dev::guest_mouse_sync::GuestKernelMouseKind::WinNt4User
				)
			});
		if allow_cursor_suppress_poll {
			let was_suppressed = self.m.is_guest_cursor_suppressed();
			if let Some(shape) = self.m.poll_cursor_suppression(self.windows_root.as_ref()) {
				if shape.name.is_some() || self.last_cursor_shape.is_none() {
					self.last_cursor_shape = Some(shape);
				}
			}
			if !was_suppressed && self.m.is_guest_cursor_suppressed() {
				self.needs_cursor_erase_nudge = true;
			}
		}
		self.maybe_nudge_erase_baked_cursor(sw, sh);
		self.last_cursor_poll = Some(Instant::now());
	}

	/// Nudges the guest pointer by 1 pixel once after snapshot restore/cursor blanking so
	/// DISPLAY.DRV / win32k erases any stale software cursor baked into the restored framebuffer.
	fn maybe_nudge_erase_baked_cursor(&mut self, sw: u32, sh: u32) {
		if !self.needs_cursor_erase_nudge || !self.host_cursor_active {
			return;
		}
		if !self.m.board.hw.svga.is_enabled() && self.m.board.hw.vga.is_text_mode() {
			return;
		}
		if self.last_mouse.is_some() {
			self.needs_cursor_erase_nudge = false;
			return;
		}
		// Only nudge when we have located a guest cursor structure or an active absolute
		// transport so we never flood unblanked Ps2Aux guests (such as WinCE) with homing bytes.
		let cursor_blanked = self.m.is_guest_cursor_suppressed();
		let has_guest_cursor = cursor_blanked || self.guest_mouse_sync.target().is_some();
		let transport = self.m.mouse_transport();
		let has_abs_transport = transport.is_absolute();
		if !cursor_blanked && !has_abs_transport {
			return;
		}
		if !has_guest_cursor && !has_abs_transport {
			return;
		}
		self.needs_cursor_erase_nudge = false;
		let saved_last = self.last_mouse;
		if cursor_blanked {
			self.m.nudge_erase_baked_cursor();
		} else {
			// Guest cursor sprite is not blanked (e.g. ReactOS): park at bottom-right
			// corner so no phantom arrow sits in the dead center of the desktop.
			self.mouse_abs((sw.saturating_sub(1)) as i32, (sh.saturating_sub(1)) as i32, 0);
		}
		self.last_mouse = saved_last;
	}
}

impl Engine for RustEngine {
	fn name(&self) -> &'static str {
		"rust"
	}

	fn run(&mut self, n: u64) -> RunStats {
		if self.needs_cursor_erase_nudge && self.host_cursor_active {
			self.poll_guest_cursor_suppression();
		}
		const NET_PUMP_SLICE: u64 = 5_000_000;
		let t0 = Instant::now();
		let mut remaining = n;
		let mut done = 0u64;
		let mut halted = false;
		while remaining > 0 {
			let step = remaining.min(NET_PUMP_SLICE);
			let s = self.m.run_instructions(step);
			self.pump_net();
			done = done.saturating_add(s.instructions);
			halted = s.halted;
			remaining = remaining.saturating_sub(step);
			if self.m.board.hw.reset_requested {
				if let Ok(()) = self.m.reboot_preserving_disks() {
					self.windows_root = None;
					self.last_root_scan = None;
					self.last_cursor_poll = None;
					self.last_cursor_shape = None;
					self.guest_mouse_sync.reset();
					self.modern_mouse_sync.reset();
					continue;
				}
				break;
			}
			if s.instructions == 0 {
				break;
			}
		}
		RunStats { instructions: done, elapsed: t0.elapsed(), halted }
	}

	fn run_until(&mut self, deadline: Instant) -> RunStats {
		if self.needs_cursor_erase_nudge && self.host_cursor_active {
			self.poll_guest_cursor_suppression();
		}
		const PARK_AFTER_INSTRUCTIONS: u64 = 10_000_000;
		let t0 = Instant::now();
		let mut total_instr = 0u64;
		loop {
			// Slice execution into <=16ms steps so SlirpNatStack / WispVlanHub responds to ARP/ICMP
			// promptly during long `vibebox run --ms` steps instead of waiting for the full deadline.
			let slice_deadline = deadline.min(Instant::now() + Duration::from_millis(16));
			let s = self.m.run_until(slice_deadline);
			self.pump_net();
			total_instr += s.instructions;
			if self.delayed_park_pending
				&& self.host_cursor_active
				&& self.last_mouse.is_none()
				&& self.m.total_instructions >= PARK_AFTER_INSTRUCTIONS
			{
				let has_windows_sync = self.guest_mouse_sync.target().is_some()
					|| self.m.mouse_engine.win16_cursor.is_blanked()
					|| self.m.mouse_engine.winnt35_cursor.is_suppressed()
					|| self.m.mouse_engine.modern_cursor.is_suppressed();
				if !has_windows_sync
					&& self.m.mouse_transport().is_absolute()
					&& (self.m.board.hw.svga.is_enabled() || !self.m.board.hw.vga.is_text_mode())
				{
					let (sw, sh) = self.screen_dimensions();
					let saved = self.last_mouse;
					self.mouse_abs((sw.saturating_sub(1)) as i32, (sh.saturating_sub(1)) as i32, 0);
					self.last_mouse = saved;
				}
				self.delayed_park_pending = false;
				if Instant::now() < deadline {
					continue;
				}
			}
			if self.m.board.hw.reset_requested {
				if let Ok(()) = self.m.reboot_preserving_disks() {
					self.windows_root = None;
					self.last_root_scan = None;
					self.last_cursor_poll = None;
					self.last_cursor_shape = None;
					self.guest_mouse_sync.reset();
					self.modern_mouse_sync.reset();
					if Instant::now() < deadline {
						continue;
					}
				}
			}
			if Instant::now() < deadline {
				continue;
			}
			return RunStats { instructions: total_instr, elapsed: t0.elapsed(), halted: s.halted };
		}
	}

	fn key(&mut self, scancode: u8) {
		self.m.key(scancode);
	}

	fn reboot(&mut self) -> Result<(), String> {
		self.m.reboot_preserving_disks()?;
		self.windows_root = None;
		self.last_root_scan = None;
		self.last_cursor_poll = None;
		self.last_cursor_shape = None;
		let is_wince = vibe_dev::display_resize::is_wince_guest(&self.m.board.hw);
		self.guest_mouse_sync.reset();
		self.guest_mouse_sync.set_disabled(is_wince);
		self.modern_mouse_sync.reset();
		self.needs_cursor_erase_nudge = self.host_cursor_active;
		self.delayed_park_pending = self.host_cursor_active;
		self.poll_guest_cursor_suppression();
		Ok(())
	}

	fn mouse_rel(&mut self, dx: i32, dy: i32, buttons: u8) {
		self.m.mouse(dx, dy, buttons);
	}

	// True absolute mouse path:
	// 1. Hardware/HRT absolute transports (Win32kHle, VBoxVmmDev, UsbTablet)
	// 2. Modern Windows direct gptCursorAsync RAM sync (+ rate-limited USB tablet reconnect)
	// 3. Win16/Win9x/NT/Win2k/WinXP direct ptCursor/gptCursorAsync RAM sync (+ XP ballistics linearization)
	// 4. Unified fallback router (PS/2 unaccelerated / Serial / InPort / INT 33h)
	fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8) {
		// Gate host-cursor suppression behind an active absolute transport or located
		// RAM cursor-sync target so relative PS/2 fallback (such as Vista while usbTablet
		// is halted) keeps the guest cursor visible.
		let activate_host_cursor = |this: &mut Self| {
			if this.host_cursor_active && !this.m.host_dom_cursor_active() {
				this.m.set_host_dom_cursor_active(true, this.windows_root.as_ref());
			}
			if this.host_cursor_active && this.last_cursor_poll.is_none() {
				this.poll_guest_cursor_suppression();
			}
		};
		let (sw, sh) = self.screen_dimensions();
		let cx = x.clamp(0, (sw - 1) as i32);
		let cy = y.clamp(0, (sh - 1) as i32);
		let btn = buttons & 7;
		let prev_buttons = self.last_buttons;
		let btn_changed = btn != prev_buttons;
		self.last_mouse = Some((cx, cy));
		self.last_buttons = btn;

		let transport = self.m.mouse_transport();
		if matches!(transport, MouseTransport::Win32kHle | MouseTransport::VBoxVmmDev | MouseTransport::VmMouse | MouseTransport::UsbTablet) {
			activate_host_cursor(self);
			self.m.mouse_move_abs(cx as f64, cy as f64, btn);
			return;
		}

		if !self.m.mouse_engine.router.wince_mode()
			&& (self.m.board.hw.svga.is_enabled() || !self.m.board.hw.vga.is_text_mode())
		{
			let pair_hint = self.m.mouse_engine.modern_cursor.pair_pa().map(|pa| {
				(pa, self.m.mouse_engine.modern_cursor.ptr_bytes())
			});
			let modern_action = {
				let hw = &mut self.m.board.hw;
				self.modern_mouse_sync.sync_move(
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
					activate_host_cursor(self);
					if btn_changed && self.m.board.hw.chip.aux_reporting() {
						self.m.board.hw.chip.push_mouse(0, 0, btn);
					}
					self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					self.m.board.hw.service();
					self.m.cpu.sys.halted = false;
					return;
				}
				ModernSyncAction::UsbTabletAbsolute { .. } => {
					activate_host_cursor(self);
					self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					self.m.board.hw.tick_usb_frame();
					self.m.board.hw.service();
					self.m.cpu.sys.halted = false;
					return;
				}
				ModernSyncAction::DirectRamWithNudge { dx, dy } => {
					activate_host_cursor(self);
					if dx != 0 || dy != 0 || btn_changed {
						// Send a single packet with the final button state so Win9x/WinME never drops a back-to-back button edge.
						self.m.mouse_move_rel(dx as f64, dy as f64, btn);
					}
					self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					return;
				}
				ModernSyncAction::Fallback => {}
			}

			let skip_legacy_sync = self.m.mouse_engine.router.wince_mode()
				|| self.m.cpu.sys.long_mode()
				|| (self.m.board.hw.ram.len() >= 1024 * 1024 * 1024
					&& !self.guest_mouse_sync.detect(&self.m.board.hw.ram, sw, sh));
			if !skip_legacy_sync {
				match self.guest_mouse_sync.apply(&mut self.m.board.hw.ram, cx, cy, sw, sh) {
					SyncAction::SyncedWithNudge { dx, dy } => {
						activate_host_cursor(self);
						if dx != 0 || dy != 0 || btn_changed {
							// Send a single packet with the final button state so Win9x/WinME never drops a back-to-back button edge.
							self.m.mouse_move_rel(dx as f64, dy as f64, btn);
						}
						self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
						return;
					}
					SyncAction::Fallback => {}
				}
			}
		}

		self.m.mouse_move_abs(cx as f64, cy as f64, btn);
	}

	fn mouse_wheel(&mut self, notches: i32) {
		self.m.mouse_wheel(notches);
	}

	fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		if self.host_cursor_active {
			self.poll_guest_cursor_suppression();
		}
		self.m.render(out)
	}

	fn cursor_name(&self) -> Option<&'static str> {
		let shape = self.last_cursor_shape.as_ref()?;
		match shape.name? {
			"arrow" => Some("default"),
			"ibeam" | "text" => Some("text"),
			"wait" => Some("wait"),
			"appstarting" | "progress" => Some("progress"),
			"cross" | "crosshair" => Some("crosshair"),
			"hand" | "pointer" => Some("pointer"),
			"no" | "not-allowed" => Some("not-allowed"),
			"sizeall" | "move" => Some("move"),
			"sizenwse" | "nwse-resize" => Some("nwse-resize"),
			"sizenesw" | "nesw-resize" => Some("nesw-resize"),
			"sizewe" | "ew-resize" => Some("ew-resize"),
			"sizens" | "ns-resize" => Some("ns-resize"),
			"help" => Some("help"),
			_ => Some("default"),
		}
	}

	fn cursor_bitmap(&self) -> Option<vibe_dev::mouse::GuestCursorBitmap> {
		self.m.active_cursor_bitmap()
	}

	fn set_host_cursor_active(&mut self, active: bool) {
		let turned_on = active && !self.host_cursor_active;
		self.host_cursor_active = active;
		self.m.set_host_dom_cursor_active(active, self.windows_root.as_ref());
		if turned_on {
			self.needs_cursor_erase_nudge = true;
			self.delayed_park_pending = true;
			self.last_cursor_poll = None;
		}
	}

	fn is_guest_cursor_suppressed(&self) -> bool {
		self.m.is_guest_cursor_suppressed()
			|| (!self.m.board.hw.svga.is_enabled() && self.m.board.hw.vga.is_text_mode())
	}

	fn request_display_resize(&mut self, width: u32, height: u32) -> (u32, u32) {
		let aligned = self.m.request_display_resize(width, height);
		if self.m.board.display_resize.is_active() {
			const SLICE_INSNS: u64 = 250_000;
			const MAX_RESIZE_INSNS: u64 = 60_000_000;
			const MAX_RESIZE_TIME: Duration = Duration::from_millis(2000);
			const WAKE_CTRL_BREAK: u8 = 0x9D;
			let deadline = Instant::now() + MAX_RESIZE_TIME;
			let mut executed = 0u64;
			let mut wake_sent = false;

			while self.m.board.display_resize.is_active()
				&& executed < MAX_RESIZE_INSNS
				&& Instant::now() < deadline
			{
				if !wake_sent {
					self.m.board.display_resize.refresh_hooks_if_mapped(&self.m.cpu, &mut self.m.board.hw);
					if self.m.board.display_resize.armed_entry_kvm_vas().is_some()
						&& self.m.board.hw.chip.kbd_queue_len().0 == 0
					{
						// Emit only Left Ctrl break (0x9D) once so an idle desktop wakes from
						// NtUserGetMessage without leaving a modifier key stuck down.
						self.m.board.hw.chip.push_scancode(WAKE_CTRL_BREAK);
						self.m.board.hw.service();
						self.m.cpu.sys.halted = false;
						wake_sent = true;
					}
				}
				let st = self.m.run_instructions(SLICE_INSNS);
				executed = executed.saturating_add(st.instructions.max(1));
			}

			if !self.m.board.display_resize.is_in_flight() {
				self.m.board.display_resize.disarm_all(&mut self.m.board.hw);
			}
			self.m.board.rust_replace.disable_and_disarm(&mut self.m.board.hw);
			self.m.board.win32k.set_enabled(&mut self.m.board.hw, false);
			let svga = &mut self.m.board.hw.svga;
			svga.dirty = true;
			svga.dirty_y0 = 0;
			svga.dirty_y1 = svga.yres;
		} else if self.m.board.win30_display_resize.is_active() {
			const WIN30_SLICE_INSNS: u64 = 250_000;
			const MAX_WIN30_RESIZE_INSNS: u64 = 60_000_000;
			const MAX_WIN30_RESIZE_TIME: Duration = Duration::from_millis(2000);
			let deadline = Instant::now() + MAX_WIN30_RESIZE_TIME;
			let mut executed = 0u64;
			while self.m.board.win30_display_resize.is_active()
				&& executed < MAX_WIN30_RESIZE_INSNS
				&& Instant::now() < deadline
			{
				let st = self.m.run_instructions(WIN30_SLICE_INSNS);
				executed = executed.saturating_add(st.instructions.max(1));
			}
			self.m.board.hw.vga.dirty = true;
			self.m.board.hw.vga.full_dirty = true;
		}
		aligned
	}

	fn cpu_state(&mut self) -> CpuState {
		let c = &self.m.cpu;
		let mut sregs = [0u16; 6];
		for (i, s) in sregs.iter_mut().enumerate() {
			*s = c.seg[i].selector;
		}
		CpuState { ip: c.rip, regs: std::array::from_fn(|i| c.gpr[i]), sregs }
	}

	fn text_screen(&mut self) -> String {
		if self.m.board.hw.vga.is_text_mode() && !self.m.board.hw.svga.is_enabled() { self.m.text_screen() } else { String::new() }
	}

	fn save(&mut self) -> Option<Vec<u8>> {
		self.m.save().ok()
	}

	fn load(&mut self, vds: &[u8]) -> Result<(), String> {
		let mut cfg = vibe_dev::machine::MachineConfig::default();
		cfg.unrestricted_resources = self.m.unrestricted_resources;
		cfg.host_worker_threads = Some(self.m.host_worker_threads);
		for &(drive, read_only, sector_size, ref data) in &self.disk_bases {
			let mut disk = vibe_dev::disk::Disk::new(
				Box::new(SharedDiskBase(std::sync::Arc::clone(data))),
				drive,
				read_only,
			);
			disk.sector_size = sector_size;
			cfg.disks.push((drive, disk));
		}
		for (&drive, disk) in &self.m.board.hw.disks {
			if !self.disk_bases.iter().any(|(d, _, _, _)| *d == drive) {
				let mut fresh = vibe_dev::disk::Disk::new(
					Box::new(SharedDiskBase(std::sync::Arc::clone(&disk.data))),
					drive,
					disk.read_only,
				);
				fresh.sector_size = disk.sector_size;
				cfg.disks.push((drive, fresh));
			}
		}
		let mut fresh = Machine::restore(vds, cfg)?;
		let is_wince = vibe_dev::display_resize::is_wince_guest(&fresh.board.hw);
		if is_wince {
			fresh.board.win32k.set_enabled(&mut fresh.board.hw, false);
			fresh.mouse_engine.router.set_wince_mode(true);
			fresh.board.hw.chip.align_wince_aux_phase_if_needed();
		}
		if self.m.executor.is_some() {
			let mut jc = vibe_jit::machine::Config::default();
			if jc.aot.is_some() && self.aot_dir.is_some() {
				jc.aot = self.aot_dir.clone();
			}
			fresh.executor = Some(Box::new(vibe_jit::machine::JitExecutor::with_config(jc)));
		}
		fresh.set_host_dom_cursor_active(self.host_cursor_active, None);
		if self.host_cursor_active && self.legacy_root_scan_enabled {
			let (sw, sh) = if fresh.board.hw.svga.is_enabled() {
				(fresh.board.hw.svga.xres.max(1), fresh.board.hw.svga.yres.max(1))
			} else if !fresh.board.hw.vga.is_text_mode() && fresh.board.hw.vga.width > 0 && fresh.board.hw.vga.height > 0 {
				(fresh.board.hw.vga.width as u32, fresh.board.hw.vga.height as u32)
			} else {
				((fresh.board.hw.vga.text_cols as u32 * 8).max(640), (fresh.board.hw.vga.text_rows as u32 * 16).max(400))
			};
			if sw > 0 && sh > 0 && !is_wince && fresh.mouse_transport().is_absolute() {
				fresh.mouse_engine.router.set_last_pos((sw / 2) as f64, (sh / 2) as f64);
			}
			let _ = fresh.suppress_cursors_immediately(None);
		}
		self.m = fresh;
		self.windows_root = None;
		self.last_root_scan = None;
		self.legacy_root_scan_misses = 0;
		self.last_cursor_poll = None;
		self.last_cursor_shape = None;
		self.last_mouse = None;
		self.last_buttons = 0;
		self.guest_mouse_sync.reset();
		self.modern_mouse_sync.reset();
		self.needs_cursor_erase_nudge = self.host_cursor_active;
		self.delayed_park_pending = self.host_cursor_active;
		if self.host_cursor_active {
			self.poll_guest_cursor_suppression();
		}
		Ok(())
	}

	fn flush_stats(&mut self) {
		if let Some(ex) = self.m.executor.as_mut() {
			ex.flush_stats();
		}
	}

	// Busy execution stats for --perf, plus win32k traps when VIBEBOX_WIN32K_HLE=1.
	fn extra_stats(&mut self) -> String {
		let busy_ms = self.m.busy_ns as f64 / 1e6;
		let busy_mips = if self.m.busy_ns > 0 {
			self.m.total_instructions as f64 / (self.m.busy_ns as f64 / 1e3)
		} else {
			0.0
		};
		let mut s = if self.m.busy_ns > 0 {
			format!(
				"executed instructions {}, busy {:.1} ms ({:.1} busy MIPS)",
				self.m.total_instructions, busy_ms, busy_mips
			)
		} else {
			String::new()
		};
		if self.m.board.win32k.enabled {
			if !s.is_empty() {
				s.push('\n');
			} else {
				s.push_str(&format!("executed instructions {}\n", self.m.total_instructions));
			}
			s.push_str(&self.m.board.win32k.describe());
			for l in self.m.board.win32k.log.drain(..) {
				s.push_str(&l);
				s.push('\n');
			}
		}
		s.trim_end().to_string()
	}

	fn profile_probe(&mut self) -> EngineProfileProbe {
		let c = &self.m.cpu;
		let hw = &self.m.board.hw;
		let overlay_sectors: u64 = hw.disks.values().map(|d| d.overlay_len() as u64).sum();
		let cow_sectors = hw.ide.cow_sector_count(0) as u64 + hw.ide.cow_sector_count(1) as u64;
		let mut guest_modules = Vec::new();
		if self.m.board.win32k.enabled {
			guest_modules.push(("win32k.sys".into(), "HRT trap".into(), 1.0));
		}
		EngineProfileProbe {
			rip: c.rip,
			cr3: c.sys.cr3,
			cpl: c.sys.cpl,
			is_protected: (c.sys.cr0 & 1) != 0,
			is_64bit: c.mode.bitness() == 64,
			guest_ram_mb: hw.ram.len() as f64 / 1e6,
			svga_enabled: hw.svga.is_enabled(),
			jit_enabled: self.m.executor.is_some(),
			disk_ops: overlay_sectors + cow_sectors,
			disk_irq_pending: hw.ide.is_irq_pending(),
			net_ops: 0,
			audio_active: false,
			guest_modules,
		}
	}

	fn take_hwnd_syncs(&mut self) -> Vec<vibe_dev::machine::GuestHwndSyncEvent> {
		self.m.board.hw.take_hwnd_syncs()
	}

	fn update_seamless_state(
		&mut self,
		enabled: bool,
		windows: Vec<vibe_dev::seamless_bridge::HostWindowEntry>,
		shortcuts: Vec<vibe_dev::seamless_bridge::HostShortcutEntry>,
	) {
		self.m.update_seamless_state(enabled, windows, shortcuts);
	}

	fn take_seamless_cmds(&mut self) -> Vec<vibe_dev::seamless_bridge::SeamlessGuestCmd> {
		self.m.take_seamless_cmds()
	}
}

/// Returns false for guests known not to use `guest_windows::detect` layouts (NT 3.1/3.51,
/// Windows CE, ReactOS, DOS/Win1-3.0, BSD/Linux) so `RustEngine::render` avoids a 100-400 ms RAM scan on frame 1.
pub fn supports_legacy_window_scan(title: &str, snapshot: &str, vext: Option<&str>) -> bool {
	let hay = format!(
		"{} {} {}",
		title.to_ascii_lowercase(),
		snapshot.to_ascii_lowercase(),
		vext.unwrap_or("").to_ascii_lowercase()
	);
	const UNSUPPORTED: &[&str] = &[
		"winnt31",
		"winnt35",
		"nt 3.1",
		"nt 3.5",
		"wince",
		"windows ce",
		"embedded compact",
		"reactos",
		"openbsd",
		"freebsd",
		"netbsd",
		"tinycore",
		"kolibri",
		"basiclinux",
		"elks",
		"msdos",
		"freedos",
		"drdos",
		"psychdos",
		"cpm386",
		"freegem",
		"86dos",
		"win101",
		"win203",
		"win30",
	];
	!UNSUPPORTED.iter().any(|tag| hay.contains(tag))
}

#[cfg(test)]
mod tests {
	#[test]
	fn supports_legacy_window_scan_skips_unsupported_guests_only() {
		assert!(!super::supports_legacy_window_scan("Windows NT 3.51", "https://pages.eli.gift/vibedos/states/winnt35.vds.br", Some("winnt351")));
		assert!(!super::supports_legacy_window_scan("Windows NT 3.1", "winnt31.vds.br", Some("winnt31")));
		assert!(!super::supports_legacy_window_scan("Windows CE 5.00", "wince500.vds.br", None));
		assert!(!super::supports_legacy_window_scan("Windows Embedded Compact 2013", "wince800.vds.br", None));
		assert!(!super::supports_legacy_window_scan("Embedded", "wince3.vds.br", None));
		assert!(!super::supports_legacy_window_scan("ReactOS", "reactos.vds.br", Some("reactos")));
		assert!(!super::supports_legacy_window_scan("OpenBSD", "openbsd.vds.br", Some("openbsd")));

		assert!(super::supports_legacy_window_scan("Windows NT 4.0", "winnt4.vds.br", Some("winnt4")));
		assert!(super::supports_legacy_window_scan("Windows 2000", "win2k.vds.br", Some("win2k")));
		assert!(super::supports_legacy_window_scan("Windows XP", "winxp.vds.br", Some("winxp")));
		assert!(super::supports_legacy_window_scan("Windows 98", "win98.vds.br", Some("win98")));
		assert!(super::supports_legacy_window_scan("Windows 3.1", "win31.vds.br", Some("win31")));
		assert!(super::supports_legacy_window_scan("custom.vds.br", "custom.vds.br", None));
	}

	#[test]
	fn key_chord_parser_handles_win_and_ctrl_shortcuts() {
		let (mods, main) = crate::parse_key_chord("Win+R").unwrap();
		assert_eq!(mods, vec![(0x5B, true)]);
		assert_eq!(main, (0x13, false, false));

		let (mods, main) = crate::parse_key_chord("Ctrl+Esc").unwrap();
		assert_eq!(mods, vec![(0x1D, false)]);
		assert_eq!(main, (0x01, false, false));

		let (mods, main) = crate::parse_key_chord("Alt+F4").unwrap();
		assert_eq!(mods, vec![(0x38, false)]);
		assert_eq!(main, (0x3E, false, false));

		assert!(crate::parse_key_chord("").is_err());
		assert!(crate::parse_key_chord("Bogus+a").is_err());
	}

	#[test]
	fn rust_engine_save_load_preserves_disks_and_cpu_state_preserves_64bit_gprs() {
		use super::{Engine, RustEngine};
		use vibe_dev::disk::{Disk, MemSource};
		use vibe_dev::machine::{ColdBootConfig, Machine};

		let mut disk_img = vec![0u8; 512 * 4];
		disk_img[0] = 0xEB;
		disk_img[1] = 0xFE;
		disk_img[510] = 0x55;
		disk_img[511] = 0xAA;
		disk_img[512] = 0x33;

		let cfg = ColdBootConfig::default()
			.with_ram_size(2 << 20)
			.with_vram_size(16 << 20)
			.with_disk(0x80, Disk::new(Box::new(MemSource(disk_img)), 0x80, false));
		let m = Machine::boot_cold(cfg).expect("boot_cold");
		let mut eng = RustEngine::new(m);

		eng.m.cpu.gpr[0] = 0x1234_5678_9ABC_DEF0;
		eng.m.cpu.rip = 0xFFFF_8000_0000_1234;
		let cs = eng.cpu_state();
		assert_eq!(cs.regs[0], 0x1234_5678_9ABC_DEF0);
		assert_eq!(cs.ip, 0xFFFF_8000_0000_1234);

		// Write sector 2 before saving, save VDS1, then mutate GPR and sector 1 afterwards.
		eng.m.board.hw.disks.get_mut(&0x80).unwrap().write_sectors(2, &[0x77u8; 512]);
		let snap = eng.save().expect("save VDS1");

		eng.m.cpu.gpr[0] = 0xDEAD_BEEF_CAFE_BABE;
		eng.m.board.hw.disks.get_mut(&0x80).unwrap().write_sectors(1, &[0x99u8; 512]);
		assert!(eng.load(b"not-a-vds").is_err(), "invalid snapshot must fail without corrupting engine");
		assert_eq!(eng.cpu_state().regs[0], 0xDEAD_BEEF_CAFE_BABE);

		eng.load(&snap).expect("load VDS1");
		// In 16-bit real mode, VDS1 serializes 32-bit GPRs (64-bit GPRs use the x64 bank in long mode).
		assert_eq!(eng.cpu_state().regs[0], 0x9ABC_DEF0);

		let mut sec1 = [0u8; 512];
		let mut sec2 = [0u8; 512];
		let disk = eng.m.board.hw.disks.get_mut(&0x80).unwrap();
		disk.read_sectors(1, 1, &mut sec1);
		disk.read_sectors(2, 1, &mut sec2);
		assert_eq!(sec1[0], 0x33, "post-save disk write must not leak across load");
		assert_eq!(sec2[0], 0x77, "pre-save disk write must persist across load");
	}
}
