//! Multi-instruction differential test. The host CPU fixtures are single instructions, so
//! they check each instruction's semantics but not what only shows up across instructions:
//! lazy flags handed from one instruction to the next, registers held in host registers
//! across a block, loops inside a block, exits and links between blocks.
//!
//! Each program is 6 to 24 instructions drawn from the fixture instruction bytes (alu,
//! shift, muldiv, stack, bit, string, bmi; only encodings vibe-jit compiles, no DIV/IDIV) of
//! one mode, followed by `dec cx` / `jnz start` and UD2. It runs
//! three ways from the same state, over demand-paged memory (every page exists, filled
//! from a seed of its address, so random addresses rarely fault):
//! - vibe-jit with blocks of up to 64 instructions, loops and linking (the subject);
//! - vibe-jit with one-instruction blocks (each instruction checked against the host CPU by
//!   tests/fixtures.rs);
//! - with `--features vibe-cpu`, the vibe-cpu interpreter.
//!
//! The block run retires R instructions within its budget; the other two run exactly R
//! steps, and registers, RIP, flags and every memory page must agree.

use std::collections::{BTreeMap, HashMap};
use std::ffi::c_void;

use serde_json::Value;
use vibe_jit::{Exit, Jit, JitState, MemoryModel, Options, ARITH, CS, DS, ES, FS, GS, SS};

const SEG16_BASE: u64 = 0x0002_0000;
const FS32_BASE: u64 = 0x7FFD_0000;

fn mulberry_fill(seed: u32, out: &mut [u8]) {
	let mut a = seed;
	for chunk in out.chunks_mut(4) {
		a = a.wrapping_add(0x6D2B_79F5);
		let mut t = a;
		t = (t ^ (t >> 15)).wrapping_mul(t | 1);
		t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
		let v = t ^ (t >> 14);
		chunk.copy_from_slice(&v.to_le_bytes()[..chunk.len()]);
	}
}

fn unhex(s: &str) -> Vec<u8> {
	(0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap()).collect()
}

fn h(v: &Value) -> u64 {
	u64::from_str_radix(v.as_str().unwrap(), 16).unwrap()
}

struct Rng(u64);

impl Rng {
	fn next(&mut self) -> u64 {
		self.0 ^= self.0 << 13;
		self.0 ^= self.0 >> 7;
		self.0 ^= self.0 << 17;
		self.0
	}
	fn below(&mut self, n: u64) -> u64 {
		self.next() % n
	}
}

/// Every canonical page exists; untouched pages are generated from their address.
#[derive(Clone)]
struct Mem {
	pages: BTreeMap<u64, Vec<u8>>,
}

impl Mem {
	fn page(&mut self, a: u64) -> Option<&mut Vec<u8>> {
		let top = (a as i64) >> 47;
		if top != 0 && top != -1 {
			return None;
		}
		Some(self.pages.entry(a & !0xFFF).or_insert_with(|| {
			let mut b = vec![0u8; 4096];
			mulberry_fill((a >> 12) as u32 ^ ((a >> 44) as u32), &mut b);
			b
		}))
	}
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		for (i, b) in buf.iter_mut().enumerate() {
			let a = addr.wrapping_add(i as u64);
			match self.page(a) {
				Some(p) => *b = p[(a & 0xFFF) as usize],
				None => return false,
			}
		}
		true
	}
	fn write(&mut self, addr: u64, data: &[u8]) -> bool {
		for i in 0..data.len() {
			if self.page(addr.wrapping_add(i as u64)).is_none() {
				return false;
			}
		}
		for (i, b) in data.iter().enumerate() {
			let a = addr.wrapping_add(i as u64);
			self.page(a).unwrap()[(a & 0xFFF) as usize] = *b;
		}
		true
	}
	/// Pages that differ from their generated contents, for comparing two runs.
	fn same(&self, o: &Mem) -> Result<(), String> {
		let mut keys: Vec<u64> = self.pages.keys().chain(o.pages.keys()).copied().collect();
		keys.sort_unstable();
		keys.dedup();
		for k in keys {
			let mut a = self.clone();
			let mut b = o.clone();
			let pa = a.page(k).unwrap().clone();
			let pb = b.page(k).unwrap().clone();
			if pa != pb {
				let i = (0..4096).find(|&i| pa[i] != pb[i]).unwrap();
				return Err(format!("memory at {:#x}: {:02x} vs {:02x}", k + i as u64, pa[i], pb[i]));
			}
		}
		Ok(())
	}
}

unsafe extern "C" fn bus_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
	let m = unsafe { &mut *(ctx as *mut Mem) };
	let out = unsafe { std::slice::from_raw_parts_mut(buf, len as usize) };
	if m.read(addr, out) { 0 } else { 1 }
}

unsafe extern "C" fn bus_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
	let m = unsafe { &mut *(ctx as *mut Mem) };
	let data = unsafe { std::slice::from_raw_parts(buf, len as usize) };
	if m.write(addr, data) { 0 } else { 1 }
}

struct Case {
	mode: u32,
	g: [u64; 16],
	fl: u64,
}

fn load(files: &[&str]) -> (HashMap<u32, Vec<Vec<u8>>>, HashMap<u32, Vec<Case>>) {
	let mut insns: HashMap<u32, Vec<Vec<u8>>> = HashMap::new();
	let mut cases: HashMap<u32, Vec<Case>> = HashMap::new();
	for f in files {
		let path = format!("{}/../vibe-cpu/tests/fixtures/{f}.jsonl", env!("CARGO_MANIFEST_DIR"));
		for line in std::fs::read_to_string(&path).unwrap().lines().filter(|l| !l.is_empty()) {
			let c: Value = serde_json::from_str(line).unwrap();
			let mode = c["mode"].as_u64().unwrap() as u32;
			let bytes = unhex(c["bytes"].as_str().unwrap());
			// whole programs only from compiled instructions; DIV and IDIV with random
			// operands end most programs at once with #DE, so they stay in fixtures.rs
			let m = iced_x86::Decoder::new(mode, &bytes, 0).decode().mnemonic();
			if vibe_jit::supports(&bytes, mode, true) && !matches!(m, iced_x86::Mnemonic::Div | iced_x86::Mnemonic::Idiv) {
				insns.entry(mode).or_default().push(bytes);
			}
			let mut g = [0u64; 16];
			for (i, v) in c["g"].as_array().unwrap().iter().enumerate() {
				g[i] = h(v);
			}
			cases.entry(mode).or_default().push(Case { mode, g, fl: h(&c["fl"]) });
		}
	}
	(insns, cases)
}

const CODE_IP: u64 = 0x1000;

fn build(rng: &mut Rng, insns: &[Vec<u8>], mode: u32) -> Vec<u8> {
	let n = 6 + rng.below(19) as usize;
	let mut code = Vec::new();
	for _ in 0..n {
		let i = &insns[rng.below(insns.len() as u64) as usize];
		if code.len() + i.len() > 110 {
			break;
		}
		code.extend_from_slice(i);
	}
	if mode == 64 {
		code.extend_from_slice(&[0x48, 0xFF, 0xC9]);
	} else {
		code.push(0x49);
	}
	let rel = -((code.len() + 2) as i64);
	code.push(0x75);
	code.push(rel as i8 as u8);
	code.extend_from_slice(&[0x0F, 0x0B]);
	code
}

fn state(c: &Case, rng: &mut Rng, mem: &mut Mem) -> JitState {
	let mut st = JitState::new(c.mode);
	st.gpr = c.g;
	st.gpr[1] = 1 + rng.below(5);
	st.rflags = c.fl | 0x202;
	match c.mode {
		16 => {
			for s in [ES, CS, SS, DS] {
				st.seg_base[s] = SEG16_BASE;
				st.seg_limit[s] = 0xFFFF;
				st.seg_sel[s] = if s == CS { 0x07 } else { 0x0F };
			}
			st.ss_big = 0;
			for s in [FS, GS] {
				st.seg_base[s] = FS32_BASE;
				st.seg_limit[s] = 0xFFFF;
				st.seg_sel[s] = 0x17;
			}
		}
		32 => {
			for s in [ES, CS, SS, DS] {
				st.seg_sel[s] = if s == CS { 0x23 } else { 0x2B };
			}
			for s in [FS, GS] {
				st.seg_base[s] = FS32_BASE;
				st.seg_limit[s] = 0xFFFF;
				st.seg_sel[s] = 0x17;
			}
		}
		_ => {}
	}
	st.rip = CODE_IP;
	st.bus_ctx = mem as *mut Mem as *mut c_void;
	st.bus_read = Some(bus_read);
	st.bus_write = Some(bus_write);
	st
}

fn code_lin(st: &JitState) -> u64 {
	st.seg_base[CS] + CODE_IP
}

#[derive(Debug, PartialEq)]
enum Stop {
	Budget,
	SelfModified,
	Fault(u8),
	Unsupported,
}

fn cmp(mode: u32, what: &str, a: &JitState, b_gpr: &[u64; 16], b_rip: u64, b_fl: u64, fmask: u64) -> Result<(), String> {
	let m = if mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
	if a.rip & m != b_rip & m {
		return Err(format!("{what}: rip {:x} vs {:x}", a.rip, b_rip));
	}
	for i in 0..16 {
		if a.gpr[i] & m != b_gpr[i] & m {
			return Err(format!("{what}: gpr{i} {:x} vs {:x}", a.gpr[i] & m, b_gpr[i] & m));
		}
	}
	if (a.flags() ^ b_fl) & fmask != 0 {
		return Err(format!("{what}: flags {:x} vs {:x}", a.flags() & fmask, b_fl & fmask));
	}
	Ok(())
}

fn one(block_jit: &mut Jit, step_jit: &mut Jit, insns: &[Vec<u8>], cases: &[Case], rng: &mut Rng, budget: i64) -> Result<(u64, Stop), String> {
	let c = &cases[rng.below(cases.len() as u64) as usize];
	let code = build(rng, insns, c.mode);
	let mut seed_rng = Rng(rng.next() | 1);
	let mut mem_a = Mem { pages: BTreeMap::new() };
	let mut st_a = state(c, &mut seed_rng, &mut mem_a);
	let lin = code_lin(&st_a);
	mem_a.write(lin, &code);
	let mem_init = mem_a.clone();
	let init = st_a.clone();

	block_jit.flush();
	st_a.budget = budget;
	let stop = loop {
		match block_jit.run(&mut st_a) {
			Exit::Budget | Exit::Cold => break Stop::Budget,
			Exit::Fault(v) => break Stop::Fault(v),
			Exit::Unsupported => break Stop::Unsupported,
		}
	};
	let retired = (budget - st_a.budget) as u64;
	// self-modifying code is not detected yet (the caller must flush); skip programs that
	// wrote into their own code
	let mut now = vec![0u8; code.len()];
	mem_a.read(lin, &mut now);
	if now != code {
		return Ok((retired, Stop::SelfModified));
	}

	// one-instruction blocks: exactly `retired` steps, then the block run's stop
	step_jit.flush();
	let mut mem_b = mem_init.clone();
	let mut st_b = init.clone();
	st_b.bus_ctx = &mut mem_b as *mut Mem as *mut c_void;
	for _ in 0..retired {
		st_b.budget = 1;
		let e = step_jit.run(&mut st_b);
		if e != Exit::Budget {
			return Err(format!("{}-bit program {code:02x?}: step run stopped early with {e:?} at {:x}", c.mode, st_b.rip));
		}
	}
	let stop_b = if stop == Stop::Budget {
		Stop::Budget
	} else {
		st_b.budget = 1;
		match step_jit.run(&mut st_b) {
			Exit::Budget | Exit::Cold => Stop::Budget,
			Exit::Fault(v) => Stop::Fault(v),
			Exit::Unsupported => Stop::Unsupported,
		}
	};
	let ctx = format!("{}-bit program {code:02x?}, {retired} retired, stop {stop:?}", c.mode);
	if stop != stop_b {
		return Err(format!("{ctx}: block stop {stop:?} vs step stop {stop_b:?}"));
	}
	cmp(c.mode, &format!("{ctx}: block vs step"), &st_a, &st_b.gpr, st_b.rip, st_b.flags(), ARITH | 0x400)?;
	mem_a.same(&mem_b).map_err(|e| format!("{ctx}: block vs step {e}"))?;

	#[cfg(feature = "vibe-cpu")]
	{
		use vibe_cpu::{Bus, Cpu, Mode, Segment};
		struct B<'a>(&'a mut Mem);
		impl Bus for B<'_> {
			fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
				self.0.read(addr, buf)
			}
			fn write(&mut self, addr: u64, data: &[u8]) -> bool {
				self.0.write(addr, data)
			}
		}
		let mut mem_c = mem_init.clone();
		let mut cpu = Cpu::new(match c.mode {
			16 => Mode::Bits16,
			32 => Mode::Bits32,
			_ => Mode::Bits64,
		});
		cpu.amd = true;
		cpu.gpr = init.gpr;
		cpu.rip = init.rip;
		cpu.rflags = init.rflags;
		for s in 0..6 {
			cpu.seg[s] = Segment { selector: init.seg_sel[s], base: init.seg_base[s], limit: init.seg_limit[s], big: init.mode != 16 || s == FS || s == GS };
		}
		if c.mode == 16 {
			cpu.seg[SS].big = false;
		}
		let mut bus = B(&mut mem_c);
		let mut fault = None;
		let mut at = String::new();
		for i in 0..retired {
			let (rip, g) = (cpu.rip, cpu.gpr);
			if let Err(f) = cpu.step(&mut bus) {
				fault = Some(f.vector);
				let mut bytes = [0u8; 15];
				bus.0.read(cpu.seg[CS].base + rip, &mut bytes);
				at = format!(" at step {i}, rip {rip:x}, bytes {bytes:02x?}, regs {g:x?}");
				break;
			}
		}
		if fault.is_none()
			&& let Stop::Fault(_) = stop
			&& let Err(f) = cpu.step(&mut bus)
		{
			fault = Some(f.vector);
		}
		let want = match stop {
			Stop::Fault(v) => Some(v),
			_ => None,
		};
		if stop != Stop::Unsupported && fault != want {
			return Err(format!("{ctx}: vibe-cpu fault {fault:?}{at}"));
		}
		if stop != Stop::Unsupported {
			cmp(c.mode, &format!("{ctx}: block vs vibe-cpu"), &st_a, &cpu.gpr, cpu.rip, cpu.rflags, ARITH | 0x400)?;
			mem_a.same(&mem_c).map_err(|e| format!("{ctx}: block vs vibe-cpu {e}"))?;
		}
	}
	Ok((retired, stop))
}

#[test]
fn random_sequences() {
	let (insns, cases) = load(&["alu", "shift", "muldiv", "stack", "bit", "string", "bmi"]);
	let mut block_jit = Jit::new(Options { memory: MemoryModel::Callback, ..Options::default() });
	let mut step_jit = Jit::new(Options { memory: MemoryModel::Callback, max_insns: 1, ..Options::default() });
	let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
	let mut fails = Vec::new();
	let mut total_retired = 0;
	let mut stops: BTreeMap<String, u32> = BTreeMap::new();
	let n = std::env::var("VIBE_JIT_SEQ").ok().and_then(|s| s.parse().ok()).unwrap_or(1500);
	for mode in [16u32, 32, 64] {
		for _ in 0..n {
			match one(&mut block_jit, &mut step_jit, &insns[&mode], &cases[&mode], &mut rng, 200) {
				Ok((r, s)) => {
					total_retired += r;
					*stops.entry(format!("{mode}-bit {s:?}")).or_default() += 1;
				}
				Err(e) => fails.push(e),
			}
		}
	}
	println!("{} programs, {total_retired} instructions retired, stops {stops:?}", 3 * n);
	for f in fails.iter().take(10) {
		println!("{f}");
	}
	assert!(fails.is_empty(), "{} of {} programs differ", fails.len(), 3 * n);
}
