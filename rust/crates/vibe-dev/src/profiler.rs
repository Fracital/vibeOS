//! Low-overhead sampling profiler, guest PE/NE symbol resolver, HLE tracker,
//! and live debugger snapshot generator for vibeDOS.
//!
//! Zero overhead when closed: `Machine` only checks `self.profiler.enabled`
//! (a single false boolean) at slice boundaries.

use std::collections::{BTreeMap, HashMap, VecDeque};

use serde_json::{Value, json};
use vibe_cpu::{CS, DS, ES, FS, GS, Mode, SS, Cpu};

use crate::clock::Instant;
use crate::machine::Board;

const MAX_TIMELINE_SAMPLES: usize = 480;
const MAX_PC_BUCKETS: usize = 8192;
const MAX_MODULES: usize = 96;
const MAX_EXPORTS_PER_MODULE: usize = 512;

/// A discovered guest executable or DLL module with optional export symbols.
#[derive(Clone, Debug)]
pub struct GuestModule {
	pub name: String,
	pub base: u64,
	pub size: u64,
	pub kind: &'static str, // "PE" or "NE"
	pub exports: Vec<(u32, String)>, // sorted by RVA
}

impl GuestModule {
	pub fn resolve(&self, addr: u64) -> Option<(String, u64)> {
		if addr < self.base || addr >= self.base.saturating_add(self.size) {
			return None;
		}
		let rva = (addr - self.base) as u32;
		if self.exports.is_empty() {
			return Some((format!("{}+0x{:x}", self.name, rva), rva as u64));
		}
		let idx = self.exports.partition_point(|(r, _)| *r <= rva);
		if idx == 0 {
			return Some((format!("{}+0x{:x}", self.name, rva), rva as u64));
		}
		let (sym_rva, ref sym_name) = self.exports[idx - 1];
		let off = (rva - sym_rva) as u64;
		if off > 0x4000 {
			return Some((format!("{}+0x{:x}", self.name, rva), rva as u64));
		}
		if off == 0 {
			Some((format!("{}!{}", self.name, sym_name), 0))
		} else {
			Some((format!("{}!{}+0x{:x}", self.name, sym_name, off), off))
		}
	}
}

/// Aggregated HLE call telemetry.
#[derive(Clone, Copy, Debug, Default)]
pub struct HleStat {
	pub count: u64,
	pub total_ns: u64,
	pub max_ns: u64,
}

/// One timeline sample captured at a slice boundary while recording.
#[derive(Clone, Debug)]
pub struct TimelineSample {
	pub t_ms: f64,
	pub instructions: u64,
	pub delta_instructions: u64,
	pub busy_pct: f32,
	pub hlt_pct: f32,
	pub vga_pct: f32,
	pub irq_count: u32,
	pub mips: f32,
	pub top_pc: u64,
	pub top_module: String,
	pub top_symbol: String,
	pub halted: bool,
}

#[derive(Clone, Debug)]
pub struct Profiler {
	pub enabled: bool,
	pub recording: bool,
	pub paused: bool,
	pub has_breakpoints: bool,
	pub hit_breakpoint: Option<u64>,
	pub breakpoints: Vec<u64>,

	start_time: Option<Instant>,
	last_sample_time: Option<Instant>,
	last_total_instructions: u64,
	pending_irq_count: u32,
	pending_vga_ns: u64,
	pending_hlt_ns: u64,
	pending_busy_ns: u64,
	total_busy_samples: u64,
	total_hlt_samples: u64,
	total_irq_count: u64,
	total_vga_presents: u64,
	total_vga_ms: f64,

	pc_samples: HashMap<u64, u64>,
	timeline: VecDeque<TimelineSample>,
	hle_stats: BTreeMap<String, HleStat>,
	pub modules: Vec<GuestModule>,
	modules_scanned: bool,
}

impl Default for Profiler {
	fn default() -> Self {
		Self::new()
	}
}

impl Profiler {
	pub fn new() -> Self {
		Self {
			enabled: false,
			recording: false,
			paused: false,
			has_breakpoints: false,
			hit_breakpoint: None,
			breakpoints: Vec::new(),
			start_time: None,
			last_sample_time: None,
			last_total_instructions: 0,
			pending_irq_count: 0,
			pending_vga_ns: 0,
			pending_hlt_ns: 0,
			pending_busy_ns: 0,
			total_busy_samples: 0,
			total_hlt_samples: 0,
			total_irq_count: 0,
			total_vga_presents: 0,
			total_vga_ms: 0.0,
			pc_samples: HashMap::new(),
			timeline: VecDeque::with_capacity(MAX_TIMELINE_SAMPLES),
			hle_stats: BTreeMap::new(),
			modules: Vec::new(),
			modules_scanned: false,
		}
	}

	pub fn set_enabled(&mut self, enabled: bool) {
		self.enabled = enabled;
		if enabled && self.start_time.is_none() {
			let now = Instant::now();
			self.start_time = Some(now);
			self.last_sample_time = Some(now);
		}
		if !enabled {
			self.recording = false;
			self.paused = false;
		}
	}

	pub fn set_recording(&mut self, recording: bool) {
		if recording {
			self.set_enabled(true);
			if self.start_time.is_none() {
				let now = Instant::now();
				self.start_time = Some(now);
				self.last_sample_time = Some(now);
			}
		}
		self.recording = recording;
	}

	pub fn reset(&mut self) {
		let now = Instant::now();
		self.start_time = Some(now);
		self.last_sample_time = Some(now);
		self.last_total_instructions = 0;
		self.pending_irq_count = 0;
		self.pending_vga_ns = 0;
		self.pending_hlt_ns = 0;
		self.pending_busy_ns = 0;
		self.total_busy_samples = 0;
		self.total_hlt_samples = 0;
		self.total_irq_count = 0;
		self.total_vga_presents = 0;
		self.total_vga_ms = 0.0;
		self.pc_samples.clear();
		self.timeline.clear();
		self.hle_stats.clear();
		self.hit_breakpoint = None;
	}

	pub fn add_breakpoint(&mut self, addr: u64) {
		if !self.breakpoints.contains(&addr) {
			self.breakpoints.push(addr);
			self.has_breakpoints = true;
		}
	}

	pub fn remove_breakpoint(&mut self, addr: u64) {
		self.breakpoints.retain(|&b| b != addr);
		self.has_breakpoints = !self.breakpoints.is_empty();
		if self.hit_breakpoint == Some(addr) {
			self.hit_breakpoint = None;
		}
	}

	pub fn clear_breakpoints(&mut self) {
		self.breakpoints.clear();
		self.has_breakpoints = false;
		self.hit_breakpoint = None;
	}

	#[inline]
	pub fn check_breakpoint(&mut self, lin_pc: u64) -> bool {
		if !self.has_breakpoints {
			return false;
		}
		if self.breakpoints.contains(&lin_pc) {
			self.hit_breakpoint = Some(lin_pc);
			self.paused = true;
			return true;
		}
		false
	}

	#[inline]
	pub fn record_irq(&mut self) {
		if self.enabled {
			self.pending_irq_count = self.pending_irq_count.saturating_add(1);
			self.total_irq_count = self.total_irq_count.saturating_add(1);
		}
	}

	#[inline]
	pub fn record_vga_present_ms(&mut self, ms: f64) {
		if self.enabled && ms >= 0.0 {
			let ns = (ms * 1_000_000.0) as u64;
			self.pending_vga_ns = self.pending_vga_ns.saturating_add(ns);
			self.total_vga_presents = self.total_vga_presents.saturating_add(1);
			self.total_vga_ms += ms;
		}
	}

	#[inline]
	pub fn record_hle_call(&mut self, name: &str, duration_ns: u64) {
		if !self.enabled {
			return;
		}
		let entry = self.hle_stats.entry(name.to_string()).or_default();
		entry.count = entry.count.saturating_add(1);
		entry.total_ns = entry.total_ns.saturating_add(duration_ns);
		if duration_ns > entry.max_ns {
			entry.max_ns = duration_ns;
		}
	}

	/// Called from `Machine::run_slice_mode` only when `self.enabled` is true.
	pub fn record_slice(&mut self, cpu: &Cpu, total_instructions: u64, done: u64, elapsed_ns: u64, halted: bool) {
		if !self.enabled {
			return;
		}
		let lin_pc = linear_pc(cpu);
		if halted {
			self.pending_hlt_ns = self.pending_hlt_ns.saturating_add(elapsed_ns.max(1));
			self.total_hlt_samples = self.total_hlt_samples.saturating_add(1);
		} else {
			self.pending_busy_ns = self.pending_busy_ns.saturating_add(elapsed_ns.max(1));
			self.total_busy_samples = self.total_busy_samples.saturating_add(1);
			// Bucket PCs by 16-byte alignment when histogram grows large so memory stays bounded.
			let key = if self.pc_samples.len() >= MAX_PC_BUCKETS && !self.pc_samples.contains_key(&lin_pc) {
				lin_pc & !0xF
			} else {
				lin_pc
			};
			if self.pc_samples.len() < MAX_PC_BUCKETS || self.pc_samples.contains_key(&key) {
				let weight = done.max(1);
				*self.pc_samples.entry(key).or_insert(0) += weight;
			}
		}

		if !self.recording {
			return;
		}

		let now = Instant::now();
		let start = *self.start_time.get_or_insert(now);
		let last = *self.last_sample_time.get_or_insert(now);
		let dt_ms = now.duration_since(last).as_secs_f64() * 1000.0;
		// Record a timeline sample roughly every 16ms (60Hz cap) or when a lot of instructions ran.
		if dt_ms < 16.0 && total_instructions.saturating_sub(self.last_total_instructions) < 500_000 {
			return;
		}
		let t_ms = now.duration_since(start).as_secs_f64() * 1000.0;
		let delta_instr = total_instructions.saturating_sub(self.last_total_instructions);
		let mips = if dt_ms > 0.01 {
			(delta_instr as f64 / (dt_ms * 1000.0)) as f32
		} else {
			0.0
		};
		let total_ns = self
			.pending_busy_ns
			.saturating_add(self.pending_hlt_ns)
			.saturating_add(self.pending_vga_ns)
			.max(1);
		let busy_pct = (self.pending_busy_ns as f64 / total_ns as f64 * 100.0) as f32;
		let hlt_pct = (self.pending_hlt_ns as f64 / total_ns as f64 * 100.0) as f32;
		let vga_pct = (self.pending_vga_ns as f64 / total_ns as f64 * 100.0) as f32;

		let (top_module, top_symbol) = self.resolve_pc(lin_pc);
		if self.timeline.len() >= MAX_TIMELINE_SAMPLES {
			self.timeline.pop_front();
		}
		self.timeline.push_back(TimelineSample {
			t_ms,
			instructions: total_instructions,
			delta_instructions: delta_instr,
			busy_pct,
			hlt_pct,
			vga_pct,
			irq_count: self.pending_irq_count,
			mips,
			top_pc: lin_pc,
			top_module,
			top_symbol,
			halted,
		});

		self.last_sample_time = Some(now);
		self.last_total_instructions = total_instructions;
		self.pending_irq_count = 0;
		self.pending_vga_ns = 0;
		self.pending_hlt_ns = 0;
		self.pending_busy_ns = 0;
	}

	/// Resolve a linear PC address to `(module_name, symbol_name)`.
	pub fn resolve_pc(&self, pc: u64) -> (String, String) {
		for m in &self.modules {
			if let Some((sym, _)) = m.resolve(pc) {
				return (m.name.clone(), sym);
			}
		}
		if (0x000F_0000..=0x000F_FFFF).contains(&pc) {
			return ("BIOS_ROM".to_string(), format!("bios+0x{:04x}", pc & 0xFFFF));
		}
		if (0x000A_0000..=0x000B_FFFF).contains(&pc) {
			return ("VGA_VRAM".to_string(), format!("vram+0x{:05x}", pc - 0xA0000));
		}
		if (0x000C_0000..=0x000E_FFFF).contains(&pc) {
			return ("OPTION_ROM".to_string(), format!("rom+0x{:05x}", pc - 0xC0000));
		}
		if (0x000F_0000..=0x000F_FFFF).contains(&pc) {
			return ("BIOS_ROM".to_string(), format!("bios+0x{:05x}", pc - 0xF0000));
		}
		if pc < 0x0010_0000 {
			return ("DOS_LOW".to_string(), format!("low:0x{:05x}", pc));
		}
		if pc >= 0x8000_0000 && pc < 0xFFFF_FFFF {
			return ("NT_KERNEL".to_string(), format!("kern:0x{:08x}", pc & 0xFFFF_FFFF));
		}
		if pc >= 0xFFFF_0000_0000_0000 {
			return ("KERNEL64".to_string(), format!("k64:0x{:016x}", pc));
		}
		let page_group = pc & !0xFFFF;
		("GUEST_USER".to_string(), format!("fn_{:08x}+0x{:04x}", page_group, pc & 0xFFFF))
	}

	/// Scans guest physical RAM for PE (32/64-bit) and NE (16-bit Windows) module headers
	/// and extracts their names and export tables for live symbol resolution.
	pub fn scan_guest_modules(&mut self, board: &mut Board) -> usize {
		let ram_len = board.hw.ram.total_size();
		let scan_limit = ram_len.min(64 * 1024 * 1024); // cap scan to first 64 MiB for speed
		let mut found: Vec<GuestModule> = Vec::new();
		let mut hdr = [0u8; 64];
		let mut sig = [0u8; 4];

		let mut addr = 0x1000u64;
		while addr + 0x100 <= scan_limit && found.len() < MAX_MODULES {
			if board.hw.ram.read_phys(addr, &mut hdr) && hdr[0] == b'M' && hdr[1] == b'Z' {
				let lfanew = u32::from_le_bytes([hdr[0x3C], hdr[0x3D], hdr[0x3E], hdr[0x3F]]) as u64;
				if lfanew >= 0x40 && lfanew < 0x1000 && addr + lfanew + 0x18 <= ram_len {
					if board.hw.ram.read_phys(addr + lfanew, &mut sig) {
						if &sig == b"PE\0\0" {
							if let Some(m) = parse_pe_module(&mut board.hw.ram, addr, addr + lfanew) {
								found.push(m);
							}
						} else if sig[0] == b'N' && sig[1] == b'E' {
							if let Some(m) = parse_ne_module(&mut board.hw.ram, addr, addr + lfanew) {
								found.push(m);
							}
						}
					}
				}
			}
			addr += 0x10000; // PE/NE images align on 64KB boundaries in Windows
		}

		// Also check 4KB boundaries inside conventional memory for Win16/DOS NE modules.
		let mut ne_addr = 0x1000u64;
		while ne_addr + 0x100 <= ram_len.min(0x10_0000) && found.len() < MAX_MODULES {
			if !found.iter().any(|m| m.base == ne_addr)
				&& board.hw.ram.read_phys(ne_addr, &mut hdr)
				&& hdr[0] == b'M'
				&& hdr[1] == b'Z'
			{
				let lfanew = u32::from_le_bytes([hdr[0x3C], hdr[0x3D], hdr[0x3E], hdr[0x3F]]) as u64;
				if lfanew >= 0x40 && lfanew < 0x800 && ne_addr + lfanew + 0x40 <= ram_len {
					if board.hw.ram.read_phys(ne_addr + lfanew, &mut sig) && sig[0] == b'N' && sig[1] == b'E' {
						if let Some(m) = parse_ne_module(&mut board.hw.ram, ne_addr, ne_addr + lfanew) {
							found.push(m);
						}
					}
				}
			}
			ne_addr += 0x1000;
		}

		// Fallback for DOS guests: scan conventional memory for DOS 4.0+ MCB headers with printable ASCII names.
		if found.is_empty() {
			let mut mcb = [0u8; 16];
			let mut para = 0x0040u64;
			let max_para = ram_len.min(0x0009_F000) >> 4;
			while para + 1 < max_para && found.len() < MAX_MODULES {
				let addr = para << 4;
				if board.hw.ram.read_phys(addr, &mut mcb) && (mcb[0] == b'M' || mcb[0] == b'Z') {
					let owner = u16::from_le_bytes([mcb[1], mcb[2]]);
					let size_paras = u16::from_le_bytes([mcb[3], mcb[4]]) as u64;
					if owner >= 0x0008 && size_paras > 0 && para + 1 + size_paras <= max_para {
						let raw_name = &mcb[8..16];
						let name_end = raw_name.iter().position(|&b| b == 0).unwrap_or(raw_name.len());
						let name_bytes = &raw_name[..name_end];
						if !name_bytes.is_empty()
							&& name_bytes.iter().all(|&b| (0x20..=0x7E).contains(&b))
						{
							let name = String::from_utf8_lossy(name_bytes).trim().to_string();
							if !name.is_empty() {
								found.push(GuestModule {
									name,
									base: addr + 16,
									size: size_paras << 4,
									kind: "DOS",
									exports: Vec::new(),
								});
							}
						}
					}
				}
				para += 1;
			}
		}

		found.sort_by_key(|m| m.base);
		self.modules = found;
		self.modules_scanned = true;
		self.modules.len()
	}

	/// Export JSON payload for the Performance timeline and Heat Map tabs.
	pub fn profile_json(&mut self, cpu: &Cpu, board: &mut Board, total_instructions: u64) -> String {
		if !self.modules_scanned && self.enabled {
			self.scan_guest_modules(board);
		}
		let total_samples: u64 = self.pc_samples.values().copied().sum();
		let mut func_map: HashMap<(String, String), (u64, u64)> = HashMap::new();
		let mut mod_map: HashMap<String, u64> = HashMap::new();

		for (&pc, &weight) in &self.pc_samples {
			let (mname, sname) = self.resolve_pc(pc);
			*mod_map.entry(mname.clone()).or_insert(0) += weight;
			let entry = func_map.entry((mname, sname)).or_insert((0, pc));
			entry.0 += weight;
		}

		let mut functions: Vec<Value> = func_map
			.into_iter()
			.map(|((module, symbol), (samples, addr))| {
				let pct = if total_samples > 0 {
					samples as f64 / total_samples as f64 * 100.0
				} else {
					0.0
				};
				json!({
					"module": module,
					"symbol": symbol,
					"addr": format!("0x{:x}", addr),
					"samples": samples,
					"pct": (pct * 100.0).round() / 100.0,
				})
			})
			.collect();
		functions.sort_by(|a, b| {
			b["samples"]
				.as_u64()
				.unwrap_or(0)
				.cmp(&a["samples"].as_u64().unwrap_or(0))
		});
		functions.truncate(120);

		let mut modules_heat: Vec<Value> = mod_map
			.into_iter()
			.map(|(name, samples)| {
				let pct = if total_samples > 0 {
					samples as f64 / total_samples as f64 * 100.0
				} else {
					0.0
				};
				json!({
					"name": name,
					"samples": samples,
					"pct": (pct * 100.0).round() / 100.0,
				})
			})
			.collect();
		modules_heat.sort_by(|a, b| {
			b["samples"]
				.as_u64()
				.unwrap_or(0)
				.cmp(&a["samples"].as_u64().unwrap_or(0))
		});

		let timeline: Vec<Value> = self
			.timeline
			.iter()
			.map(|s| {
				json!({
					"tMs": (s.t_ms * 10.0).round() / 10.0,
					"instr": s.instructions,
					"deltaInstr": s.delta_instructions,
					"busyPct": (s.busy_pct * 10.0).round() / 10.0,
					"hltPct": (s.hlt_pct * 10.0).round() / 10.0,
					"vgaPct": (s.vga_pct * 10.0).round() / 10.0,
					"irqs": s.irq_count,
					"mips": (s.mips * 100.0).round() / 100.0,
					"topPc": format!("0x{:x}", s.top_pc),
					"topModule": s.top_module,
					"topSymbol": s.top_symbol,
					"halted": s.halted,
				})
			})
			.collect();

		let hle: Vec<Value> = self
			.hle_stats
			.iter()
			.map(|(name, st)| {
				json!({
					"name": name,
					"count": st.count,
					"totalMs": (st.total_ns as f64 / 1_000_000.0 * 1000.0).round() / 1000.0,
					"maxUs": (st.max_ns as f64 / 1_000.0 * 10.0).round() / 10.0,
				})
			})
			.collect();

		let loaded_modules: Vec<Value> = self
			.modules
			.iter()
			.map(|m| {
				json!({
					"name": m.name,
					"kind": m.kind,
					"base": format!("0x{:x}", m.base),
					"size": m.size,
					"exports": m.exports.len(),
				})
			})
			.collect();

		let total_bh = self.total_busy_samples.saturating_add(self.total_hlt_samples).max(1);
		let payload = json!({
			"enabled": self.enabled,
			"recording": self.recording,
			"paused": self.paused,
			"totalInstructions": total_instructions,
			"pc": format!("0x{:x}", linear_pc(cpu)),
			"mode": mode_name(cpu.mode),
			"summary": {
				"totalSamples": total_samples,
				"busyPct": ((self.total_busy_samples as f64 / total_bh as f64) * 1000.0).round() / 10.0,
				"hltPct": ((self.total_hlt_samples as f64 / total_bh as f64) * 1000.0).round() / 10.0,
				"irqTotal": self.total_irq_count,
				"vgaPresents": self.total_vga_presents,
				"vgaAvgMs": if self.total_vga_presents > 0 {
					((self.total_vga_ms / self.total_vga_presents as f64) * 100.0).round() / 100.0
				} else {
					0.0
				},
				"modulesCount": self.modules.len(),
				"uniquePcs": self.pc_samples.len(),
			},
			"timeline": timeline,
			"functions": functions,
			"modulesHeat": modules_heat,
			"hle": hle,
			"modules": loaded_modules,
		});
		payload.to_string()
	}

	/// Export JSON payload for the Debugger tab (registers, flags, CR0/CR3/CS:EIP, disasm, hex dump, stack, breakpoints).
	pub fn debugger_json(
		&mut self,
		cpu: &mut Cpu,
		board: &mut Board,
		total_instructions: u64,
		mem_addr: Option<u64>,
	) -> String {
		let lin_pc = linear_pc(cpu);
		let (cur_mod, cur_sym) = self.resolve_pc(lin_pc);
		let dump_addr = mem_addr.unwrap_or(lin_pc);

		// Read 128 bytes for disassembly from CS:EIP
		let mut code_buf = [0u8; 128];
		let mut code_len = 0usize;
		for i in 0..code_buf.len() {
			let mut b = [0u8; 1];
			if cpu.read_linear(board, lin_pc.wrapping_add(i as u64), &mut b) {
				code_buf[i] = b[0];
				code_len = i + 1;
			} else {
				break;
			}
		}
		let disasm = disassemble_simple(&code_buf[..code_len], lin_pc, cpu.mode, 24);

		// Read 256 bytes for memory hex dump
		let mut mem_buf = Vec::with_capacity(256);
		for i in 0..256u64 {
			let mut b = [0u8; 1];
			if cpu.read_linear(board, dump_addr.wrapping_add(i), &mut b) {
				mem_buf.push(b[0]);
			} else {
				break;
			}
		}

		// Read top 16 stack values from SS:ESP
		let sp_lin = match cpu.mode {
			Mode::Bits16 => cpu.seg[SS].base.wrapping_add(cpu.gpr[4] & 0xFFFF),
			Mode::Bits32 => cpu.seg[SS].base.wrapping_add(cpu.gpr[4] & 0xFFFF_FFFF),
			Mode::Bits64 => cpu.gpr[4],
		};
		let word_size = match cpu.mode {
			Mode::Bits16 => 2u64,
			Mode::Bits32 => 4u64,
			Mode::Bits64 => 8u64,
		};
		let mut stack = Vec::new();
		for i in 0..16u64 {
			let a = sp_lin.wrapping_add(i * word_size);
			let mut raw = [0u8; 8];
			if cpu.read_linear(board, a, &mut raw[..word_size as usize]) {
				let val = match word_size {
					2 => u16::from_le_bytes([raw[0], raw[1]]) as u64,
					4 => u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as u64,
					_ => u64::from_le_bytes(raw),
				};
				stack.push(json!({
					"offset": format!("+0x{:02x}", i * word_size),
					"addr": format!("0x{:x}", a),
					"value": format!("0x{:0width$x}", val, width = (word_size * 2) as usize),
				}));
			} else {
				break;
			}
		}

		let f = cpu.rflags;
		let seg_json = |idx: usize| {
			let s = &cpu.seg[idx];
			json!({
				"selector": format!("0x{:04x}", s.selector),
				"base": format!("0x{:08x}", s.base),
				"limit": format!("0x{:08x}", s.limit),
			})
		};

		let payload = json!({
			"mode": mode_name(cpu.mode),
			"halted": cpu.sys.halted,
			"paused": self.paused,
			"hitBreakpoint": self.hit_breakpoint.map(|b| format!("0x{:x}", b)),
			"totalInstructions": total_instructions,
			"linPc": format!("0x{:x}", lin_pc),
			"module": cur_mod,
			"symbol": cur_sym,
			"regs": {
				"eax": format!("0x{:08x}", cpu.gpr[0] as u32),
				"ecx": format!("0x{:08x}", cpu.gpr[1] as u32),
				"edx": format!("0x{:08x}", cpu.gpr[2] as u32),
				"ebx": format!("0x{:08x}", cpu.gpr[3] as u32),
				"esp": format!("0x{:08x}", cpu.gpr[4] as u32),
				"ebp": format!("0x{:08x}", cpu.gpr[5] as u32),
				"esi": format!("0x{:08x}", cpu.gpr[6] as u32),
				"edi": format!("0x{:08x}", cpu.gpr[7] as u32),
				"eip": format!("0x{:08x}", cpu.rip as u32),
				"eflags": format!("0x{:08x}", cpu.rflags as u32),
				"cr0": format!("0x{:08x}", cpu.sys.cr0 as u32),
				"cr2": format!("0x{:08x}", cpu.sys.cr2 as u32),
				"cr3": format!("0x{:08x}", cpu.sys.cr3 as u32),
				"cr4": format!("0x{:08x}", cpu.sys.cr4 as u32),
			},
			"segs": {
				"cs": seg_json(CS),
				"ds": seg_json(DS),
				"es": seg_json(ES),
				"fs": seg_json(FS),
				"gs": seg_json(GS),
				"ss": seg_json(SS),
			},
			"flags": {
				"CF": (f & (1 << 0)) != 0,
				"PF": (f & (1 << 2)) != 0,
				"AF": (f & (1 << 4)) != 0,
				"ZF": (f & (1 << 6)) != 0,
				"SF": (f & (1 << 7)) != 0,
				"TF": (f & (1 << 8)) != 0,
				"IF": (f & (1 << 9)) != 0,
				"DF": (f & (1 << 10)) != 0,
				"OF": (f & (1 << 11)) != 0,
				"NT": (f & (1 << 14)) != 0,
				"VM": (f & (1 << 17)) != 0,
				"IOPL": ((f >> 12) & 3) as u8,
			},
			"disasm": disasm,
			"memAddr": format!("0x{:x}", dump_addr),
			"memBytes": mem_buf,
			"stack": stack,
			"breakpoints": self.breakpoints.iter().map(|b| format!("0x{:x}", b)).collect::<Vec<_>>(),
		});
		payload.to_string()
	}
}

#[inline]
pub fn linear_pc(cpu: &Cpu) -> u64 {
	match cpu.mode {
		Mode::Bits16 => cpu.seg[CS].base.wrapping_add(cpu.rip & 0xFFFF),
		Mode::Bits32 => cpu.seg[CS].base.wrapping_add(cpu.rip & 0xFFFF_FFFF),
		Mode::Bits64 => cpu.rip,
	}
}

fn mode_name(mode: Mode) -> &'static str {
	match mode {
		Mode::Bits16 => "16-bit",
		Mode::Bits32 => "32-bit",
		Mode::Bits64 => "64-bit",
	}
}

fn read_u16_ram(ram: &mut crate::ram::Ram, addr: u64) -> Option<u16> {
	let mut b = [0u8; 2];
	if ram.read_phys(addr, &mut b) {
		Some(u16::from_le_bytes(b))
	} else {
		None
	}
}

fn read_u32_ram(ram: &mut crate::ram::Ram, addr: u64) -> Option<u32> {
	let mut b = [0u8; 4];
	if ram.read_phys(addr, &mut b) {
		Some(u32::from_le_bytes(b))
	} else {
		None
	}
}

fn read_cstr_ram(ram: &mut crate::ram::Ram, addr: u64, max_len: usize) -> String {
	let mut buf = vec![0u8; max_len];
	if !ram.read_phys(addr, &mut buf) {
		return String::new();
	}
	let end = buf.iter().position(|&b| b == 0 || b < 0x20 || b > 0x7E).unwrap_or(max_len);
	String::from_utf8_lossy(&buf[..end]).into_owned()
}

fn parse_pe_module(ram: &mut crate::ram::Ram, base: u64, pe_off: u64) -> Option<GuestModule> {
	let opt_off = pe_off + 24;
	let magic = read_u16_ram(ram, opt_off)?;
	let is_pe32_plus = magic == 0x20B;
	if magic != 0x10B && !is_pe32_plus {
		return None;
	}
	let size_of_image = read_u32_ram(ram, opt_off + 56)? as u64;
	if size_of_image == 0 || size_of_image > 64 * 1024 * 1024 {
		return None;
	}
	let exp_dir_off = if is_pe32_plus { opt_off + 112 } else { opt_off + 96 };
	let exp_rva = read_u32_ram(ram, exp_dir_off).unwrap_or(0);
	let mut name = String::new();
	let mut exports = Vec::new();
	if exp_rva != 0 && (exp_rva as u64) < size_of_image {
		let ea = base + exp_rva as u64;
		if let Some(name_rva) = read_u32_ram(ram, ea + 12) {
			if (name_rva as u64) < size_of_image {
				name = read_cstr_ram(ram, base + name_rva as u64, 48);
			}
		}
		let num_names = read_u32_ram(ram, ea + 24).unwrap_or(0).min(MAX_EXPORTS_PER_MODULE as u32);
		let addr_funcs = read_u32_ram(ram, ea + 28).unwrap_or(0);
		let addr_names = read_u32_ram(ram, ea + 32).unwrap_or(0);
		let addr_ords = read_u32_ram(ram, ea + 36).unwrap_or(0);
		if addr_funcs != 0 && addr_names != 0 && addr_ords != 0 {
			for i in 0..num_names {
				let Some(n_rva) = read_u32_ram(ram, base + addr_names as u64 + i as u64 * 4) else {
					break;
				};
				let Some(ord) = read_u16_ram(ram, base + addr_ords as u64 + i as u64 * 2) else {
					break;
				};
				let Some(f_rva) = read_u32_ram(ram, base + addr_funcs as u64 + ord as u64 * 4) else {
					break;
				};
				if f_rva != 0 && (f_rva as u64) < size_of_image && (n_rva as u64) < size_of_image {
					let sym = read_cstr_ram(ram, base + n_rva as u64, 64);
					if !sym.is_empty() {
						exports.push((f_rva, sym));
					}
				}
			}
			exports.sort_by_key(|(r, _)| *r);
		}
	}
	if name.is_empty() {
		name = format!("PE_{:08x}", base);
	}
	Some(GuestModule { name, base, size: size_of_image, kind: "PE", exports })
}

fn parse_ne_module(ram: &mut crate::ram::Ram, base: u64, ne_off: u64) -> Option<GuestModule> {
	let resident_off = read_u16_ram(ram, ne_off + 0x26)? as u64;
	let mut len_b = [0u8; 1];
	let mut name = String::new();
	if resident_off > 0 && ram.read_phys(ne_off + resident_off, &mut len_b) {
		let nlen = (len_b[0] as usize).min(32);
		if nlen > 0 {
			let mut nb = vec![0u8; nlen];
			if ram.read_phys(ne_off + resident_off + 1, &mut nb) {
				let s = String::from_utf8_lossy(&nb);
				if s.chars().all(|c| c.is_ascii_graphic()) {
					name = s.into_owned();
				}
			}
		}
	}
	if name.is_empty() {
		name = format!("NE_{:05x}", base);
	}
	Some(GuestModule { name, base, size: 0x10000, kind: "NE", exports: Vec::new() })
}

/// Compact x86/x86-64 disassembler for the Debugger tab (no extra crate deps).
fn disassemble_simple(bytes: &[u8], base_pc: u64, mode: Mode, max_insns: usize) -> Vec<Value> {
	let mut out = Vec::new();
	let mut i = 0usize;
	while i < bytes.len() && out.len() < max_insns {
		let start = i;
		let b = bytes[i];
		let (len, text) = match b {
			0x90 => (1, "nop".to_string()),
			0xC3 => (1, "ret".to_string()),
			0xCB => (1, "retf".to_string()),
			0xCF => (1, "iret".to_string()),
			0xCC => (1, "int3".to_string()),
			0xF4 => (1, "hlt".to_string()),
			0xFA => (1, "cli".to_string()),
			0xFB => (1, "sti".to_string()),
			0xFC => (1, "cld".to_string()),
			0xFD => (1, "std".to_string()),
			0x9C => (1, "pushf".to_string()),
			0x9D => (1, "popf".to_string()),
			0x60 => (1, if mode == Mode::Bits16 { "pusha" } else { "pushad" }.to_string()),
			0x61 => (1, if mode == Mode::Bits16 { "popa" } else { "popad" }.to_string()),
			0x50..=0x57 => (1, format!("push {}", reg_name((b - 0x50) as usize, mode))),
			0x58..=0x5F => (1, format!("pop {}", reg_name((b - 0x58) as usize, mode))),
			0x40..=0x47 => (1, format!("inc {}", reg_name((b - 0x40) as usize, mode))),
			0x48..=0x4F => (1, format!("dec {}", reg_name((b - 0x48) as usize, mode))),
			0xB0..=0xB7 if i + 2 <= bytes.len() => (2, format!("mov {}, 0x{:02x}", reg8_name((b - 0xB0) as usize), bytes[i + 1])),
			0xB8..=0xBF => {
				if mode == Mode::Bits16 && i + 3 <= bytes.len() {
					let imm = u16::from_le_bytes([bytes[i + 1], bytes[i + 2]]);
					(3, format!("mov {}, 0x{:04x}", reg_name((b - 0xB8) as usize, mode), imm))
				} else if i + 5 <= bytes.len() {
					let imm = u32::from_le_bytes([bytes[i + 1], bytes[i + 2], bytes[i + 3], bytes[i + 4]]);
					(5, format!("mov {}, 0x{:08x}", reg_name((b - 0xB8) as usize, mode), imm))
				} else {
					(1, format!("db 0x{:02x}", b))
				}
			}
			0xCD if i + 2 <= bytes.len() => (2, format!("int 0x{:02x}", bytes[i + 1])),
			0xE4 if i + 2 <= bytes.len() => (2, format!("in al, 0x{:02x}", bytes[i + 1])),
			0xE6 if i + 2 <= bytes.len() => (2, format!("out 0x{:02x}, al", bytes[i + 1])),
			0xEC => (1, "in al, dx".to_string()),
			0xED => (1, "in eax, dx".to_string()),
			0xEE => (1, "out dx, al".to_string()),
			0xEF => (1, "out dx, eax".to_string()),
			0xEB if i + 2 <= bytes.len() => {
				let rel = bytes[i + 1] as i8 as i64;
				let target = base_pc.wrapping_add((i + 2) as u64).wrapping_add(rel as u64);
				(2, format!("jmp 0x{:x}", target))
			}
			0x70..=0x7F if i + 2 <= bytes.len() => {
				let rel = bytes[i + 1] as i8 as i64;
				let target = base_pc.wrapping_add((i + 2) as u64).wrapping_add(rel as u64);
				(2, format!("{} 0x{:x}", jcc_name(b & 0x0F), target))
			}
			0xE8 if i + 5 <= bytes.len() && mode != Mode::Bits16 => {
				let rel = i32::from_le_bytes([bytes[i + 1], bytes[i + 2], bytes[i + 3], bytes[i + 4]]) as i64;
				let target = base_pc.wrapping_add((i + 5) as u64).wrapping_add(rel as u64);
				(5, format!("call 0x{:x}", target))
			}
			0xE8 if i + 3 <= bytes.len() && mode == Mode::Bits16 => {
				let rel = i16::from_le_bytes([bytes[i + 1], bytes[i + 2]]) as i64;
				let target = base_pc.wrapping_add((i + 3) as u64).wrapping_add(rel as u64);
				(3, format!("call 0x{:x}", target))
			}
			0xE9 if i + 5 <= bytes.len() && mode != Mode::Bits16 => {
				let rel = i32::from_le_bytes([bytes[i + 1], bytes[i + 2], bytes[i + 3], bytes[i + 4]]) as i64;
				let target = base_pc.wrapping_add((i + 5) as u64).wrapping_add(rel as u64);
				(5, format!("jmp 0x{:x}", target))
			}
			0xC2 if i + 3 <= bytes.len() => {
				let imm = u16::from_le_bytes([bytes[i + 1], bytes[i + 2]]);
				(3, format!("ret 0x{:x}", imm))
			}
			0xA4 => (1, "movsb".to_string()),
			0xA5 => (1, "movsd".to_string()),
			0xAA => (1, "stosb".to_string()),
			0xAB => (1, "stosd".to_string()),
			0xF3 if i + 2 <= bytes.len() => match bytes[i + 1] {
				0xA4 => (2, "rep movsb".to_string()),
				0xA5 => (2, "rep movsd".to_string()),
				0xAA => (2, "rep stosb".to_string()),
				0xAB => (2, "rep stosd".to_string()),
				0x90 => (2, "pause".to_string()),
				_ => (1, "rep".to_string()),
			},
			0x89 if i + 2 <= bytes.len() => {
				let modrm = bytes[i + 1];
				let md = modrm >> 6;
				let reg = ((modrm >> 3) & 7) as usize;
				let rm = (modrm & 7) as usize;
				if md == 3 {
					(2, format!("mov {}, {}", reg_name(rm, mode), reg_name(reg, mode)))
				} else {
					(2, format!("mov [{}], {}", reg_name(rm, mode), reg_name(reg, mode)))
				}
			}
			0x8B if i + 2 <= bytes.len() => {
				let modrm = bytes[i + 1];
				let md = modrm >> 6;
				let reg = ((modrm >> 3) & 7) as usize;
				let rm = (modrm & 7) as usize;
				if md == 3 {
					(2, format!("mov {}, {}", reg_name(reg, mode), reg_name(rm, mode)))
				} else {
					(2, format!("mov {}, [{}]", reg_name(reg, mode), reg_name(rm, mode)))
				}
			}
			0x31 | 0x33 if i + 2 <= bytes.len() => {
				let modrm = bytes[i + 1];
				let reg = ((modrm >> 3) & 7) as usize;
				let rm = (modrm & 7) as usize;
				(2, format!("xor {}, {}", reg_name(rm, mode), reg_name(reg, mode)))
			}
			0x85 if i + 2 <= bytes.len() => {
				let modrm = bytes[i + 1];
				let reg = ((modrm >> 3) & 7) as usize;
				let rm = (modrm & 7) as usize;
				(2, format!("test {}, {}", reg_name(rm, mode), reg_name(reg, mode)))
			}
			0x39 | 0x3B if i + 2 <= bytes.len() => {
				let modrm = bytes[i + 1];
				let reg = ((modrm >> 3) & 7) as usize;
				let rm = (modrm & 7) as usize;
				(2, format!("cmp {}, {}", reg_name(rm, mode), reg_name(reg, mode)))
			}
			0x0F if i + 2 <= bytes.len() => match bytes[i + 1] {
				0x31 => (2, "rdtsc".to_string()),
				0xA2 => (2, "cpuid".to_string()),
				0x80..=0x8F if i + 6 <= bytes.len() => {
					let rel = i32::from_le_bytes([bytes[i + 2], bytes[i + 3], bytes[i + 4], bytes[i + 5]]) as i64;
					let target = base_pc.wrapping_add((i + 6) as u64).wrapping_add(rel as u64);
					(6, format!("{} 0x{:x}", jcc_name(bytes[i + 1] & 0x0F), target))
				}
				_ => (2, format!("0f {:02x}", bytes[i + 1])),
			},
			_ => (1, format!("db 0x{:02x}", b)),
		};
		let hex = bytes[start..start + len]
			.iter()
			.map(|x| format!("{:02x}", x))
			.collect::<Vec<_>>()
			.join(" ");
		out.push(json!({
			"addr": format!("0x{:x}", base_pc.wrapping_add(start as u64)),
			"bytes": hex,
			"text": text,
		}));
		i += len;
	}
	out
}

fn reg_name(idx: usize, mode: Mode) -> &'static str {
	const R16: [&str; 8] = ["ax", "cx", "dx", "bx", "sp", "bp", "si", "di"];
	const R32: [&str; 8] = ["eax", "ecx", "edx", "ebx", "esp", "ebp", "esi", "edi"];
	const R64: [&str; 8] = ["rax", "rcx", "rdx", "rbx", "rsp", "rbp", "rsi", "rdi"];
	match mode {
		Mode::Bits16 => R16[idx & 7],
		Mode::Bits32 => R32[idx & 7],
		Mode::Bits64 => R64[idx & 7],
	}
}

fn reg8_name(idx: usize) -> &'static str {
	const R8: [&str; 8] = ["al", "cl", "dl", "bl", "ah", "ch", "dh", "bh"];
	R8[idx & 7]
}

fn jcc_name(cc: u8) -> &'static str {
	match cc {
		0x0 => "jo",
		0x1 => "jno",
		0x2 => "jb",
		0x3 => "jae",
		0x4 => "je",
		0x5 => "jne",
		0x6 => "jbe",
		0x7 => "ja",
		0x8 => "js",
		0x9 => "jns",
		0xA => "jp",
		0xB => "jnp",
		0xC => "jl",
		0xD => "jge",
		0xE => "jle",
		_ => "jg",
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn dos_mcb_discovery_and_profile_json_nonempty() {
		let mut p = Profiler::new();
		p.set_recording(true);
		p.modules.push(GuestModule {
			name: "COMMAND".to_string(),
			base: 0x0810,
			size: 0x2000,
			kind: "DOS",
			exports: Vec::new(),
		});
		p.modules_scanned = true;
		let (mname, sname) = p.resolve_pc(0x0810 + 0x24);
		assert_eq!(mname, "COMMAND");
		assert_eq!(sname, "COMMAND+0x24");
		assert_eq!(p.resolve_pc(0xF0123).0, "BIOS_ROM");

		let mut cpu = Cpu::new(Mode::Bits16);
		cpu.seg[CS].base = 0x00810;
		cpu.rip = 0x24;
		p.record_slice(&cpu, 600_000, 600_000, 100_000, false);
		assert_eq!(p.pc_samples.get(&0x0834).copied(), Some(600_000));
		assert_eq!(p.timeline.len(), 1);
		assert_eq!(p.timeline[0].top_module, "COMMAND");
	}

	#[test]
	fn profiler_disabled_has_no_samples() {
		let mut p = Profiler::new();
		let cpu = Cpu::new(Mode::Bits32);
		p.record_slice(&cpu, 1000, 1000, 5000, false);
		p.record_irq();
		p.record_hle_call("USER32!CreateWindowExA", 1200);
		assert!(!p.enabled);
		assert!(p.pc_samples.is_empty());
		assert!(p.hle_stats.is_empty());
		assert_eq!(p.total_irq_count, 0);
	}

	#[test]
	fn profiler_records_samples_and_timeline_when_enabled() {
		let mut p = Profiler::new();
		p.set_recording(true);
		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.rip = 0x0040_1234;
		p.record_slice(&cpu, 600_000, 600_000, 50_000, false);
		p.record_irq();
		p.record_vga_present_ms(1.5);
		p.record_hle_call("KERNEL32!GetTickCount", 500);
		assert_eq!(p.pc_samples.get(&0x0040_1234).copied(), Some(600_000));
		assert_eq!(p.total_irq_count, 1);
		assert_eq!(p.total_vga_presents, 1);
		assert_eq!(p.timeline.len(), 1);
		assert_eq!(p.hle_stats.get("KERNEL32!GetTickCount").unwrap().count, 1);
	}

	#[test]
	fn module_export_resolution_matches_nearest_symbol() {
		let m = GuestModule {
			name: "KERNEL32.DLL".to_string(),
			base: 0xBFF7_0000,
			size: 0x0008_0000,
			kind: "PE",
			exports: vec![(0x1000, "GetTickCount".to_string()), (0x2000, "CreateFileA".to_string())],
		};
		assert_eq!(m.resolve(0xBFF7_1000).unwrap().0, "KERNEL32.DLL!GetTickCount");
		assert_eq!(m.resolve(0xBFF7_1014).unwrap().0, "KERNEL32.DLL!GetTickCount+0x14");
		assert_eq!(m.resolve(0xBFF7_2000).unwrap().0, "KERNEL32.DLL!CreateFileA");
		assert!(m.resolve(0x0040_0000).is_none());
	}

	#[test]
	fn breakpoints_pause_and_clear() {
		let mut p = Profiler::new();
		p.set_enabled(true);
		p.add_breakpoint(0x0040_1000);
		assert!(p.has_breakpoints);
		assert!(!p.check_breakpoint(0x0040_1004));
		assert!(p.check_breakpoint(0x0040_1000));
		assert!(p.paused);
		assert_eq!(p.hit_breakpoint, Some(0x0040_1000));
		p.clear_breakpoints();
		assert!(!p.has_breakpoints);
		assert_eq!(p.hit_breakpoint, None);
	}

	#[test]
	fn disassembler_decodes_common_opcodes() {
		let code = [0x55u8, 0x89, 0xE5, 0x90, 0xF4, 0xC3];
		let insns = disassemble_simple(&code, 0x401000, Mode::Bits32, 10);
		assert_eq!(insns.len(), 5);
		assert_eq!(insns[0]["text"], "push ebp");
		assert_eq!(insns[1]["text"], "mov ebp, esp");
		assert_eq!(insns[2]["text"], "nop");
		assert_eq!(insns[3]["text"], "hlt");
		assert_eq!(insns[4]["text"], "ret");
	}

	#[test]
	#[ignore]
	fn global_heatmap_report() {
		use std::io::Read;
		let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
		let presets = [
			("winxp", "public/vibedos-states/winxp.vds.br"),
			("win95", "public/vibedos-states/win95.vds.br"),
			("winme", "public/vibedos-states/winme.vds.br"),
		];
		let mut global_funcs: HashMap<String, u64> = HashMap::new();
		let mut global_mods: HashMap<String, u64> = HashMap::new();
		let mut global_total: u64 = 0;

		for (name, rel) in presets {
			let path = root.join(rel);
			let Ok(raw) = std::fs::read(&path) else {
				println!("[heatmap] skipping {name}: missing {}", path.display());
				continue;
			};
			let mut vds = Vec::new();
			brotli_decompressor::Decompressor::new(raw.as_slice(), 65536)
				.read_to_end(&mut vds)
				.expect("brotli decode");
			let cfg = crate::machine::MachineConfig::default();
			let mut m = crate::machine::Machine::restore(&vds, cfg).expect("restore");
			m.profiler.set_recording(true);
			// Wake Start Menu (Ctrl+Esc) so shell/USER32/GDI32/win32k paint actively.
			for sc in [0x1Du8, 0x01, 0x81, 0x9D] {
				m.key(sc);
			}
			// Run in 200k slices so PC histogram captures diverse active sites across 12M instructions.
			for _ in 0..60 {
				let s = m.run_instructions(200_000);
				if s.instructions > 0 {
					m.profiler.record_slice(&m.cpu, m.total_instructions, s.instructions, s.elapsed.as_nanos() as u64, false);
				}
			}
			let mod_count = m.profiler.scan_guest_modules(&mut m.board);
			let pj: Value = serde_json::from_str(&m.profiler.profile_json(&m.cpu, &mut m.board, m.total_instructions)).unwrap();
			let total = pj["summary"]["totalSamples"].as_u64().unwrap_or(0);
			println!("=== {name} (modules={mod_count}, totalSamples={total}) ===");
			if let Some(mods) = pj["modulesHeat"].as_array() {
				for row in mods.iter().take(8) {
					let mn = row["name"].as_str().unwrap_or("?");
					let s = row["samples"].as_u64().unwrap_or(0);
					let pct = row["pct"].as_f64().unwrap_or(0.0);
					println!("  MOD {mn:<22} {pct:>6.2}% ({s})");
					*global_mods.entry(format!("{name}:{mn}")).or_insert(0) += s;
				}
			}
			if let Some(funcs) = pj["functions"].as_array() {
				for row in funcs.iter().take(12) {
					let sym = row["symbol"].as_str().unwrap_or("?");
					let addr = row["addr"].as_str().unwrap_or("?");
					let s = row["samples"].as_u64().unwrap_or(0);
					let pct = row["pct"].as_f64().unwrap_or(0.0);
					println!("  FN  {sym:<38} {addr:<12} {pct:>6.2}% ({s})");
					*global_funcs.entry(format!("{name} | {sym} @ {addr}")).or_insert(0) += s;
				}
			}
			global_total += total;
		}

		let mut ranked: Vec<(String, u64)> = global_funcs.into_iter().collect();
		ranked.sort_by(|a, b| b.1.cmp(&a.1));
		println!("=== TOP-30 GLOBAL HOTSPOTS (totalSamples={global_total}) ===");
		for (i, (label, samples)) in ranked.iter().take(30).enumerate() {
			let pct = if global_total > 0 { *samples as f64 / global_total as f64 * 100.0 } else { 0.0 };
			println!("{:>2}. {:<62} {:>6.2}% ({})", i + 1, label, pct, samples);
		}
	}
}
