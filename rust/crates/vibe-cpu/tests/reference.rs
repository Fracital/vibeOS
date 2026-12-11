//! Replays the host CPU fixtures in tests/fixtures (written by `vibe-cpu-diff fixtures`) on
//! vibe-cpu. Each line holds one case: the instruction bytes, the input registers and
//! pages, the flags iced-x86 marks undefined for the instruction, and the host CPU's state
//! after each step (registers, changed memory bytes, fault vector, and for the x87, MMX and
//! SSE classes the vector, x87 and MMX registers).
//!
//! The pages are rebuilt from their seeds with the same mulberry32 generator vibe-cpu-diff
//! and src/dos/cpuDiffHarness.ts use.

use std::collections::{BTreeMap, HashMap};

use serde_json::Value;
use vibe_cpu::fpu::{float, Reg};
use vibe_cpu::{Bus, Cpu, Mode, Segment, CS, DS, ES, FS, GS, SS};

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

/// Paged memory that records the first old value of every byte written in a step.
struct Mem {
	pages: HashMap<u64, Vec<u8>>,
	touched: BTreeMap<u64, u8>,
}

impl Bus for Mem {
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		for (i, b) in buf.iter_mut().enumerate() {
			let a = addr.wrapping_add(i as u64);
			match self.pages.get(&(a & !0xFFF)) {
				Some(p) => *b = p[(a & 0xFFF) as usize],
				None => return false,
			}
		}
		true
	}
	fn write(&mut self, addr: u64, data: &[u8]) -> bool {
		for i in 0..data.len() {
			let a = addr.wrapping_add(i as u64);
			if !self.pages.contains_key(&(a & !0xFFF)) {
				return false;
			}
		}
		for (i, b) in data.iter().enumerate() {
			let a = addr.wrapping_add(i as u64);
			let p = self.pages.get_mut(&(a & !0xFFF)).unwrap();
			let old = p[(a & 0xFFF) as usize];
			self.touched.entry(a).or_insert(old);
			p[(a & 0xFFF) as usize] = *b;
		}
		true
	}
}

fn setup(c: &Value) -> (Cpu, Mem) {
	let mode = c["mode"].as_u64().unwrap() as u8;
	let mut pages = HashMap::new();
	for p in c["p"].as_array().unwrap() {
		let mut b = vec![0u8; 4096];
		mulberry_fill(p["s"].as_u64().unwrap() as u32, &mut b);
		for w in p["w"].as_array().unwrap() {
			let off = w[0].as_u64().unwrap() as usize;
			let d = unhex(w[1].as_str().unwrap());
			let end = (off + d.len()).min(4096);
			b[off..end].copy_from_slice(&d[..end - off]);
		}
		pages.insert(h(&p["a"]), b);
	}
	let mut cpu = Cpu::new(match mode {
		16 => Mode::Bits16,
		32 => Mode::Bits32,
		_ => Mode::Bits64,
	});
	for (i, g) in c["g"].as_array().unwrap().iter().enumerate() {
		cpu.gpr[i] = h(g);
	}
	// the fixtures come from an AMD Zen 4 host
	cpu.amd = true;
	cpu.rip = h(&c["rip"]);
	cpu.rflags = h(&c["fl"]) | 0x202;
	match mode {
		16 => {
			for s in [ES, CS, SS, DS] {
				cpu.seg[s] = Segment { selector: if s == CS { 0x07 } else { 0x0F }, base: SEG16_BASE, limit: 0xFFFF, big: false };
			}
			for s in [FS, GS] {
				cpu.seg[s] = Segment { selector: 0x17, base: FS32_BASE, limit: 0xFFFF, big: true };
			}
		}
		32 => {
			for s in [ES, CS, SS, DS] {
				cpu.seg[s] = Segment { selector: if s == CS { 0x23 } else { 0x2B }, base: 0, limit: 0xFFFF_FFFF, big: true };
			}
			for s in [FS, GS] {
				cpu.seg[s] = Segment { selector: 0x17, base: FS32_BASE, limit: 0xFFFF, big: true };
			}
		}
		_ => {}
	}
	if c.get("cmp").is_some() {
		load_vector_state(&mut cpu, c);
	}
	(cpu, Mem { pages, touched: BTreeMap::new() })
}

fn f80_of_f64(bits: u64) -> Reg {
	let (m, se) = float::exact80(&float::unpack64(bits).0);
	Reg { m, se }
}

/// The reference ran under Linux (FXSR, XSAVE and SIMD exceptions enabled, XCR0 = 7) and
/// loaded the case's XMM, x87 and MMX inputs through XRSTOR.
fn load_vector_state(cpu: &mut Cpu, c: &Value) {
	cpu.sys.cr4 |= vibe_cpu::system::CR4_OSFXSR | (1 << 10) | (1 << 18);
	cpu.sys.xcr0 = 7;
	let f = &mut cpu.fpu;
	f.mxcsr = h(&c["mx"]) as u32;
	if let Some(v) = c.get("v") {
		let b = unhex(v.as_str().unwrap());
		for r in 0..16.min(b.len() / 32) {
			f.xmm[r] = u128::from_le_bytes(b[r * 32..r * 32 + 16].try_into().unwrap());
			f.ymmh[r] = u128::from_le_bytes(b[r * 32 + 16..r * 32 + 32].try_into().unwrap());
		}
	}
	if let Some(fi) = c.get("f") {
		let sw = fi["sw"].as_u64().unwrap() as u16;
		f.cw = fi["cw"].as_u64().unwrap() as u16;
		f.sw = sw & !0x3800;
		f.top = ((sw >> 11) & 7) as u8;
		for (i, x) in fi["st"].as_array().unwrap().iter().enumerate() {
			let p = (f.top as usize + i) & 7;
			f.st[p] = f80_of_f64(h(x));
		}
		f.set_abridged_tag(fi["tw"].as_u64().unwrap() as u8);
	}
	if let Some(mm) = c.get("mm") {
		f.sw &= !0x3800;
		f.top = 0;
		for (i, x) in mm.as_array().unwrap().iter().enumerate() {
			f.st[i] = Reg { m: h(x), se: 0xFFFF };
		}
		f.set_abridged_tag(0xFF);
	}
}

/// Compares the vector, x87 and MMX state the way vibe-cpu-diff does: C1 and the busy bit
/// are not compared, and only registers the reference tags as valid.
fn compare_vector_state(cpu: &Cpu, mode: u64, st: &Value) -> Result<(), String> {
	let f = &cpu.fpu;
	if let Some(v) = st.get("v") {
		let b = unhex(v.as_str().unwrap());
		let n = if mode == 64 { 16 } else { 8 };
		for r in 0..n.min(b.len() / 32) {
			let want = u128::from_le_bytes(b[r * 32..r * 32 + 16].try_into().unwrap());
			let hi = u128::from_le_bytes(b[r * 32 + 16..r * 32 + 32].try_into().unwrap());
			if want != f.xmm[r] {
				return Err(format!("xmm{r}: ref={want:032x} vibe-cpu={:032x}", f.xmm[r]));
			}
			if hi != f.ymmh[r] {
				return Err(format!("ymm{r}h: ref={hi:032x} vibe-cpu={:032x}", f.ymmh[r]));
			}
		}
	}
	if let Some(m) = st.get("mx") {
		if h(m) as u32 != f.mxcsr {
			return Err(format!("mxcsr: ref={:x} vibe-cpu={:x}", h(m), f.mxcsr));
		}
	}
	if let Some(fo) = st.get("f") {
		let (cw, sw, tw) = (fo["cw"].as_u64().unwrap() as u16, fo["sw"].as_u64().unwrap() as u16, fo["tw"].as_u64().unwrap() as u8);
		if cw != f.cw {
			return Err(format!("fcw: ref={cw:x} vibe-cpu={:x}", f.cw));
		}
		if (sw ^ f.status()) & 0x7FFF & !0x0200 != 0 {
			return Err(format!("fsw: ref={sw:x} vibe-cpu={:x}", f.status()));
		}
		if tw != f.abridged_tag() {
			return Err(format!("ftw: ref={tw:x} vibe-cpu={:x}", f.abridged_tag()));
		}
		let top = ((sw >> 11) & 7) as usize;
		for (i, x) in fo["st"].as_array().unwrap().iter().enumerate() {
			if tw & (1 << ((top + i) & 7)) == 0 {
				continue;
			}
			let b = unhex(x.as_str().unwrap());
			let r = f.get(i);
			let want = Reg { m: u64::from_le_bytes(b[..8].try_into().unwrap()), se: u16::from_le_bytes([b[8], b[9]]) };
			if want != r {
				return Err(format!("st{i}: ref={:04x}{:016x} vibe-cpu={:04x}{:016x}", want.se, want.m, r.se, r.m));
			}
		}
	}
	if let Some(mm) = st.get("mm") {
		for (p, x) in mm.as_array().unwrap().iter().enumerate() {
			if h(x) != f.st[p].m {
				return Err(format!("mm{p}: ref={:x} vibe-cpu={:x}", h(x), f.st[p].m));
			}
		}
	}
	Ok(())
}

/// Runs one fixture case; returns the first difference, if any.
fn run_case(c: &Value) -> Result<(), String> {
	let (mut cpu, mut mem) = setup(c);
	let mode = c["mode"].as_u64().unwrap();
	let undef = h(&c["undef"]);
	let mask = if mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
	let names = ["rax", "rcx", "rdx", "rbx", "rsp", "rbp", "rsi", "rdi", "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15"];
	for st in c["ref"].as_array().unwrap() {
		mem.touched.clear();
		let fault = cpu.step(&mut mem).err();
		let want_fault = st.get("e").and_then(|e| e.as_u64());
		let got_fault = fault.as_ref().map(|f| f.vector as u64);
		if want_fault != got_fault {
			let un = fault.as_ref().map(|f| if f.unimplemented { " (unimplemented)" } else { "" }).unwrap_or("");
			return Err(format!("fault: ref={want_fault:?} vibe-cpu={got_fault:?}{un}"));
		}
		if h(&st["rip"]) & mask != cpu.rip & mask {
			return Err(format!("rip: ref={:x} vibe-cpu={:x}", h(&st["rip"]), cpu.rip));
		}
		let fm = 0xCD5 & !undef;
		if (h(&st["fl"]) ^ cpu.rflags) & fm != 0 {
			return Err(format!("flags: ref={:x} vibe-cpu={:x} (mask {fm:x})", h(&st["fl"]) & fm, cpu.rflags & fm));
		}
		for (i, g) in st["g"].as_array().unwrap().iter().enumerate() {
			if h(g) & mask != cpu.gpr[i] & mask {
				return Err(format!("{}: ref={:x} vibe-cpu={:x}", names[i], h(g) & mask, cpu.gpr[i] & mask));
			}
		}
		let mut want = BTreeMap::new();
		for run in st["m"].as_array().unwrap() {
			let a = h(&run[0]);
			for (i, b) in unhex(run[1].as_str().unwrap()).into_iter().enumerate() {
				want.insert(a + i as u64, b);
			}
		}
		let mut got = BTreeMap::new();
		let touched = std::mem::take(&mut mem.touched);
		for (a, old) in &touched {
			let mut b = [0u8];
			mem.read(*a, &mut b);
			if b[0] != *old {
				got.insert(*a, b[0]);
			}
		}
		if want != got {
			return Err(format!("memory: ref={want:x?} vibe-cpu={got:x?}"));
		}
		compare_vector_state(&cpu, mode, st)?;
		if fault.is_some() {
			break;
		}
	}
	Ok(())
}

fn run_file(name: &str) {
	let path = format!("{}/tests/fixtures/{name}.jsonl", env!("CARGO_MANIFEST_DIR"));
	let text = std::fs::read_to_string(&path).unwrap();
	let mut fails: BTreeMap<String, (u32, String)> = BTreeMap::new();
	let mut total = 0;
	let mut bad = 0;
	for line in text.lines().filter(|l| !l.is_empty()) {
		let c: Value = serde_json::from_str(line).unwrap();
		total += 1;
		if let Err(e) = run_case(&c) {
			bad += 1;
			let code = c["code"].as_str().unwrap_or("?").to_string();
			let e = fails.entry(code).or_insert((0, format!("{}-bit {} [{}]: {e}", c["mode"], c["text"].as_str().unwrap_or(""), c["bytes"].as_str().unwrap_or(""))));
			e.0 += 1;
		}
	}
	if bad > 0 {
		let mut v: Vec<_> = fails.into_iter().collect();
		v.sort_by(|a, b| b.1.0.cmp(&a.1.0));
		let lines: Vec<String> = v.iter().map(|(k, (n, ex))| format!("  {n:>3} {k}: {ex}")).collect();
		panic!("{name}: {bad} of {total} cases differ from the host CPU\n{}", lines.join("\n"));
	}
}

#[test]
fn alu() {
	run_file("alu");
}

#[test]
fn shift() {
	run_file("shift");
}

#[test]
fn muldiv() {
	run_file("muldiv");
}

#[test]
fn bit() {
	run_file("bit");
}

#[test]
fn string() {
	run_file("string");
}

#[test]
fn stack() {
	run_file("stack");
}

#[test]
fn flow() {
	run_file("flow");
}

#[test]
fn bmi() {
	run_file("bmi");
}

#[test]
fn x87() {
	run_file("x87");
}

#[test]
fn mmx() {
	run_file("mmx");
}

#[test]
fn sse() {
	run_file("sse");
}
