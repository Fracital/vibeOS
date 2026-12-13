//! The engine interface vibebox drives: the Rust x86 engine (vibe-dev on vibe-cpu), the
//! 100% Rust zero-emulation Windows engine (native_win_engine.rs), and the legacy TypeScript
//! engine in V8 (legacy.rs) all implement it, so the window, steps, and dev tools work the same.

use std::time::{Duration, Instant};

use vibe_dev::machine::Machine;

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
}

pub struct RustEngine {
	pub m: Machine,
	last_mouse: Option<(i32, i32)>,
}

impl RustEngine {
	pub fn new(m: Machine) -> RustEngine {
		RustEngine { m, last_mouse: None }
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
		let s = self.m.run_until(deadline);
		RunStats { instructions: s.instructions, elapsed: s.elapsed, halted: s.halted }
	}

	fn key(&mut self, scancode: u8) {
		self.m.key(scancode);
	}

	fn mouse_rel(&mut self, dx: i32, dy: i32, buttons: u8) {
		self.m.mouse(dx, dy, buttons);
	}

	// Unified absolute mouse path (VBoxVmmDev > UsbTablet > Win32kHle > PS/2/Serial/InPort).
	fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8) {
		self.last_mouse = Some((x, y));
		self.m.mouse_move_abs(x as f64, y as f64, buttons);
	}

	fn mouse_wheel(&mut self, notches: i32) {
		self.m.mouse_wheel(notches);
	}

	fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		self.m.render(out)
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
