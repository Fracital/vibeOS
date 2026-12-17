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
	/// Engine-specific numbers for the perf overlay (V8 heap, HLE call counts).
	fn extra_stats(&mut self) -> String {
		String::new()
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
	/// Tells the engine whether the host desktop cursor is active over the VM display so it
	/// suppresses guest-drawn cursors (avoiding a detached second cursor) or restores them.
	fn set_host_cursor_active(&mut self, _active: bool) {}
}

pub struct RustEngine {
	pub m: Machine,
	host_cursor_active: bool,
	legacy_root_scan_enabled: bool,
	last_mouse: Option<(i32, i32)>,
	last_buttons: u8,
	guest_mouse_sync: GuestKernelMouseSync,
	modern_mouse_sync: ModernMouseSync,
	windows_root: Option<guest_windows::Root>,
	last_root_scan: Option<Instant>,
	last_cursor_poll: Option<Instant>,
	last_cursor_shape: Option<ModernCursorShape>,
}

impl RustEngine {
	pub fn new(mut m: Machine) -> RustEngine {
		// Suppress guest-drawn SVGA/modern/legacy cursors immediately at tick 0 so only the 0ms host cursor renders.
		m.set_host_dom_cursor_active(true, None);
		let _ = m.suppress_cursors_immediately(None);
		RustEngine {
			m,
			host_cursor_active: true,
			legacy_root_scan_enabled: true,
			last_mouse: None,
			last_buttons: 0,
			guest_mouse_sync: GuestKernelMouseSync::default(),
			modern_mouse_sync: ModernMouseSync::new(),
			windows_root: None,
			last_root_scan: None,
			last_cursor_poll: None,
			last_cursor_shape: None,
		}
	}

	/// Enables or disables the legacy `guest_windows::detect` RAM scan (useful for skipping
	/// known-unsupported 32-bit guests such as NT 3.1/3.51, ReactOS, and BSD/Linux).
	pub fn set_legacy_root_scan_enabled(&mut self, enabled: bool) {
		self.legacy_root_scan_enabled = enabled;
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
		if self.host_cursor_active && !self.m.host_dom_cursor_active() {
			self.m.set_host_dom_cursor_active(true, self.windows_root.as_ref());
		}
		if !self.m.board.hw.svga.is_enabled() && self.m.board.hw.vga.is_text_mode() {
			return;
		}
		let (sw, sh) = self.screen_dimensions();
		if self.guest_mouse_sync.target().is_none() {
			let _ = self.guest_mouse_sync.detect(&self.m.board.hw.ram, sw, sh);
		}
		if let Some(target) = self.guest_mouse_sync.target() {
			if target.kind == vibe_dev::guest_mouse_sync::GuestKernelMouseKind::Win16User {
				self.m.poll_win16_cursor(target.addr);
				if !self.m.cpu.sys.protected() {
					return;
				}
			}
		}
		if !self.m.cpu.sys.protected() || !self.m.cpu.sys.paging() {
			return;
		}
		let now = Instant::now();
		if self.last_cursor_poll.is_some_and(|t| now.duration_since(t) < Duration::from_millis(33)) {
			return;
		}

		let (w_i32, h_i32) = (sw as i32, sh as i32);
		if let Some(root) = self.windows_root {
			if root.width != w_i32 || root.height != h_i32 || !guest_windows::validate(&self.m.board.hw.ram, &root) {
				self.windows_root = None;
				self.last_root_scan = None;
			}
		}
		// guest_windows::detect only knows 32-bit Win16/Win9x/NT4/2k/XP/Win7 layouts; skip on
		// known-unsupported guests (e.g. NT 3.51/3.1, ReactOS, BSD/Linux), 64-bit, and >=1 GiB
		// modern guests (Win7/8.1/10/11 use ModernCursorSuppressor) to avoid 100ms-1.3s RAM
		// scans inside render(), and back off to 15s after a miss.
		let skip_legacy_root_scan = !self.legacy_root_scan_enabled
			|| self.m.cpu.sys.long_mode()
			|| self.m.mouse_engine.modern_cursor.is_located();
		if !skip_legacy_root_scan
			&& self.windows_root.is_none()
			&& self.last_root_scan.map_or(true, |t| now.duration_since(t) >= Duration::from_secs(15))
		{
			self.last_root_scan = Some(Instant::now());
			if let Some(root) = guest_windows::detect(&self.m.board.hw.ram, w_i32, h_i32, false) {
				self.windows_root = Some(root);
				self.m.set_host_dom_cursor_active(self.host_cursor_active, self.windows_root.as_ref());
			}
		}
		if let Some(shape) = self.m.poll_cursor_suppression(self.windows_root.as_ref()) {
			if shape.name.is_some() || self.last_cursor_shape.is_none() {
				self.last_cursor_shape = Some(shape);
			}
		}
		self.last_cursor_poll = Some(Instant::now());
	}
}

impl Engine for RustEngine {
	fn name(&self) -> &'static str {
		"rust"
	}

	fn run(&mut self, n: u64) -> RunStats {
		let s = self.m.run_instructions(n);
		RunStats { instructions: s.instructions, elapsed: s.elapsed, halted: s.halted }
	}

	fn run_until(&mut self, deadline: Instant) -> RunStats {
		let t0 = Instant::now();
		let mut total_instr = 0u64;
		loop {
			let s = self.m.run_until(deadline);
			total_instr += s.instructions;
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
		self.guest_mouse_sync.reset();
		self.modern_mouse_sync.reset();
		Ok(())
	}

	fn mouse_rel(&mut self, dx: i32, dy: i32, buttons: u8) {
		self.m.mouse(dx, dy, buttons);
	}

	// True absolute mouse path:
	// 1. Hardware/HLE absolute transports (Win32kHle, VBoxVmmDev, UsbTablet)
	// 2. Modern Windows direct gptCursorAsync RAM sync (+ rate-limited USB tablet reconnect)
	// 3. Win16/Win9x/NT/Win2k/WinXP direct ptCursor/gptCursorAsync RAM sync (+ XP ballistics linearization)
	// 4. Unified fallback router (PS/2 unaccelerated / Serial / InPort / INT 33h)
	fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8) {
		if self.host_cursor_active && !self.m.host_dom_cursor_active() {
			self.m.set_host_dom_cursor_active(true, self.windows_root.as_ref());
		}
		if self.last_cursor_poll.is_none() {
			self.poll_guest_cursor_suppression();
		}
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
			self.m.mouse_move_abs(cx as f64, cy as f64, btn);
			return;
		}

		if self.m.board.hw.svga.is_enabled() || !self.m.board.hw.vga.is_text_mode() {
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
					if btn_changed && self.m.board.hw.chip.aux_reporting() {
						self.m.board.hw.chip.push_mouse(0, 0, btn);
					}
					self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					self.m.board.hw.service();
					self.m.cpu.sys.halted = false;
					return;
				}
				ModernSyncAction::UsbTabletAbsolute { .. } => {
					self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					self.m.board.hw.service();
					self.m.cpu.sys.halted = false;
					return;
				}
				ModernSyncAction::DirectRamWithNudge { dx, dy } => {
					if (dx != 0 || dy != 0) && btn_changed {
						// Move the guest cursor to (cx, cy) before asserting or releasing buttons so a direct click never drags.
						self.m.mouse_move_rel(dx as f64, dy as f64, prev_buttons);
						self.m.mouse_move_rel(0.0, 0.0, btn);
					} else if dx != 0 || dy != 0 || btn_changed {
						self.m.mouse_move_rel(dx as f64, dy as f64, btn);
					}
					self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					return;
				}
				ModernSyncAction::Fallback => {}
			}

			let skip_legacy_sync = self.m.cpu.sys.long_mode()
				|| (self.m.board.hw.ram.len() >= 1024 * 1024 * 1024
					&& !self.guest_mouse_sync.detect(&self.m.board.hw.ram, sw, sh));
			if !skip_legacy_sync {
				match self.guest_mouse_sync.apply(&mut self.m.board.hw.ram, cx, cy, sw, sh) {
					SyncAction::SyncedWithNudge { dx, dy } => {
						if (dx != 0 || dy != 0) && btn_changed {
							// Keep button transitions separate from the sync nudge so direct clicks never turn into drags.
							self.m.mouse_move_rel(dx as f64, dy as f64, prev_buttons);
							self.m.mouse_move_rel(0.0, 0.0, btn);
						} else if dx != 0 || dy != 0 || btn_changed {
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
		self.poll_guest_cursor_suppression();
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

	fn set_host_cursor_active(&mut self, active: bool) {
		self.host_cursor_active = active;
		self.m.set_host_dom_cursor_active(active, self.windows_root.as_ref());
	}

	fn request_display_resize(&mut self, width: u32, height: u32) -> (u32, u32) {
		self.m.request_display_resize(width, height)
	}

	fn cpu_state(&mut self) -> CpuState {
		let c = &self.m.cpu;
		let mut sregs = [0u16; 6];
		for (i, s) in sregs.iter_mut().enumerate() {
			*s = c.seg[i].selector;
		}
		CpuState { ip: c.rip, regs: std::array::from_fn(|i| c.gpr[i] & 0xFFFF_FFFF), sregs }
	}

	fn text_screen(&mut self) -> String {
		if self.m.board.hw.vga.is_text_mode() && !self.m.board.hw.svga.is_enabled() { self.m.text_screen() } else { String::new() }
	}

	fn save(&mut self) -> Option<Vec<u8>> {
		self.m.save().ok()
	}

	fn load(&mut self, _vds: &[u8]) -> Result<(), String> {
		Err("vibe-dev cannot save or reload a running machine yet (Machine has restore, no save)".into())
	}

	// the win32k traps (VIBEBOX_WIN32K_HLE=1)
	fn extra_stats(&mut self) -> String {
		if !self.m.board.win32k.enabled {
			return String::new();
		}
		let mut s = format!("executed instructions {}\n{}", self.m.total_instructions, self.m.board.win32k.describe());
		for l in self.m.board.win32k.log.drain(..) {
			s.push_str(&l);
			s.push('\n');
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
			guest_modules.push(("win32k.sys".into(), "HLE trap".into(), 1.0));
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
}

/// Returns false for guests known not to use `guest_windows::detect` layouts (NT 3.1/3.51,
/// ReactOS, DOS/Win1-3.0, BSD/Linux) so `RustEngine::render` avoids a 100-400 ms RAM scan on frame 1.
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
}
