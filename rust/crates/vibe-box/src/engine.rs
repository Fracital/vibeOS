//! The engine interface vibebox drives: the Rust engine (vibe-dev on vibe-cpu) and the legacy
//! TypeScript engine in V8 (legacy.rs) implement it, so the window, the steps and the dev tools
//! (breakpoints, --diff, rewind) work the same on both.

use std::time::{Duration, Instant};

use vibe_dev::machine::Machine;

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
	/// The visible screen as R, G, B, A bytes per pixel (one u32 each, little endian).
	fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32);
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

	// win32k's raw input when its trap is armed (win32k_hle.rs), else relative PS/2 motion
	fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8) {
		if self.m.mouse_abs(x, y, buttons, 0) {
			self.last_mouse = Some((x, y));
			return;
		}
		let (dx, dy) = match self.last_mouse {
			Some((lx, ly)) => (x - lx, y - ly),
			None => (0, 0),
		};
		self.last_mouse = Some((x, y));
		self.m.mouse(dx, dy, buttons);
	}

	fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		self.m.render(out)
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
		None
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
}
