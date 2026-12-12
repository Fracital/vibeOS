//! Replays the host CPU fixtures of rust/crates/vibe-cpu/tests/fixtures (written by
//! `vibe-cpu-diff fixtures` on an AMD Zen 4 host) through vibe-jit.
//!
//! Two passes per file:
//! - step: blocks of one instruction, state compared after every step (the semantics of each
//!   instruction, faults included);
//! - block: blocks of up to 64 instructions run with the case's whole step budget, final state
//!   compared (lazy flags across instructions, register allocation across the block).
//!
//! A case whose instruction vibe-jit does not compile counts as unsupported, not as a
//! failure. The loader is a copy of the one in rust/crates/vibe-cpu/tests/reference.rs.

use std::collections::{BTreeMap, HashMap};
use std::ffi::c_void;

use serde_json::Value;
use vibe_jit::{Exit, Jit, JitState, MemoryModel, Options, CS, DS, ES, FS, GS, SS};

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

/// Paged memory that records the first old value of every byte written.
struct Mem {
	pages: HashMap<u64, Vec<u8>>,
	touched: BTreeMap<u64, u8>,
}

impl Mem {
	fn read(&self, addr: u64, buf: &mut [u8]) -> bool {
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
			if !self.pages.contains_key(&(addr.wrapping_add(i as u64) & !0xFFF)) {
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

unsafe extern "C" fn bus_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
	let m = unsafe { &*(ctx as *const Mem) };
	let out = unsafe { std::slice::from_raw_parts_mut(buf, len as usize) };
	if m.read(addr, out) { 0 } else { 1 }
}

unsafe extern "C" fn bus_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
	let m = unsafe { &mut *(ctx as *mut Mem) };
	let data = unsafe { std::slice::from_raw_parts(buf, len as usize) };
	if m.write(addr, data) { 0 } else { 1 }
}

fn setup(c: &Value) -> (JitState, Box<Mem>) {
	let mode = c["mode"].as_u64().unwrap() as u32;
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
	let mut st = JitState::new(mode);
	for (i, g) in c["g"].as_array().unwrap().iter().enumerate() {
		st.gpr[i] = h(g);
	}
	st.rip = h(&c["rip"]);
	st.rflags = h(&c["fl"]) | 0x202;
	match mode {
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
				st.seg_base[s] = 0;
				st.seg_limit[s] = 0xFFFF_FFFF;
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
	let mut mem = Box::new(Mem { pages, touched: BTreeMap::new() });
	st.bus_ctx = &mut *mem as *mut Mem as *mut c_void;
	st.bus_read = Some(bus_read);
	st.bus_write = Some(bus_write);
	(st, mem)
}

enum Outcome {
	Pass,
	Unsupported,
	Mismatch(String),
}

const NAMES: [&str; 16] = ["rax", "rcx", "rdx", "rbx", "rsp", "rbp", "rsi", "rdi", "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15"];

/// Compares the JIT state with one reference state (memory: bytes changed since `mem.touched`
/// was last cleared, against the union of the reference changes in `want_mem`).
fn compare(c: &Value, st: &JitState, mem: &Mem, r: &Value, want_mem: &BTreeMap<u64, u8>, fault: Option<u8>) -> Result<(), String> {
	let mode = c["mode"].as_u64().unwrap();
	let undef = h(&c["undef"]);
	let mask = if mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
	let want_fault = r.get("e").and_then(|e| e.as_u64());
	if want_fault != fault.map(|f| f as u64) {
		return Err(format!("fault: ref={want_fault:?} jit={fault:?}"));
	}
	if h(&r["rip"]) & mask != st.rip & mask {
		return Err(format!("rip: ref={:x} jit={:x}", h(&r["rip"]), st.rip));
	}
	let fm = 0xCD5 & !undef;
	let fl = st.flags();
	if (h(&r["fl"]) ^ fl) & fm != 0 {
		return Err(format!("flags: ref={:x} jit={:x} (mask {fm:x})", h(&r["fl"]) & fm, fl & fm));
	}
	for (i, g) in r["g"].as_array().unwrap().iter().enumerate() {
		if h(g) & mask != st.gpr[i] & mask {
			return Err(format!("{}: ref={:x} jit={:x}", NAMES[i], h(g) & mask, st.gpr[i] & mask));
		}
	}
	let mut got = BTreeMap::new();
	for (a, old) in &mem.touched {
		let mut b = [0u8];
		mem.read(*a, &mut b);
		if b[0] != *old {
			got.insert(*a, b[0]);
		}
	}
	if *want_mem != got {
		return Err(format!("memory: ref={want_mem:x?} jit={got:x?}"));
	}
	Ok(())
}

fn ref_mem(r: &Value, into: &mut BTreeMap<u64, u8>) {
	for run in r["m"].as_array().unwrap() {
		let a = h(&run[0]);
		for (i, b) in unhex(run[1].as_str().unwrap()).into_iter().enumerate() {
			into.insert(a + i as u64, b);
		}
	}
}

fn run_step(jit: &mut Jit, c: &Value) -> Outcome {
	jit.flush();
	let (mut st, mut mem) = setup(c);
	for r in c["ref"].as_array().unwrap() {
		mem.touched.clear();
		st.budget = 1;
		let fault = match jit.run(&mut st) {
			Exit::Unsupported => return Outcome::Unsupported,
			Exit::Fault(v) => Some(v),
			Exit::Budget | Exit::Cold => None,
		};
		let mut want = BTreeMap::new();
		ref_mem(r, &mut want);
		if let Err(e) = compare(c, &st, &mem, r, &want, fault) {
			return Outcome::Mismatch(e);
		}
		if fault.is_some() {
			break;
		}
	}
	Outcome::Pass
}

fn run_block(jit: &mut Jit, c: &Value) -> Outcome {
	jit.flush();
	let (mut st, mem) = setup(c);
	let refs = c["ref"].as_array().unwrap();
	st.budget = refs.len() as i64;
	let fault = match jit.run(&mut st) {
		Exit::Unsupported => return Outcome::Unsupported,
		Exit::Fault(v) => Some(v),
		Exit::Budget | Exit::Cold => None,
	};
	// a block may overshoot the budget by the rest of its instructions: only cases where the
	// run stopped exactly on the reference's last step compare
	let retired = refs.len() as i64 - st.budget;
	let last = &refs[refs.len() - 1];
	let expect_fault = last.get("e").is_some();
	let want_retired = if expect_fault { refs.len() as i64 - 1 } else { refs.len() as i64 };
	if retired != want_retired && fault.is_none() {
		return Outcome::Unsupported;
	}
	let mut want = BTreeMap::new();
	for r in refs {
		ref_mem(r, &mut want);
	}
	match compare(c, &st, &mem, last, &want, fault) {
		Ok(()) => Outcome::Pass,
		Err(e) => Outcome::Mismatch(e),
	}
}

struct Tally {
	pass: u32,
	unsupported: u32,
	mismatch: u32,
	unsupported_codes: BTreeMap<String, u32>,
	fails: BTreeMap<String, (u32, String)>,
}

fn run_file(name: &str, block: bool) -> Tally {
	let path = format!("{}/../vibe-cpu/tests/fixtures/{name}.jsonl", env!("CARGO_MANIFEST_DIR"));
	let text = std::fs::read_to_string(&path).unwrap();
	let mut jit = Jit::new(Options { memory: MemoryModel::Callback, max_insns: if block { 64 } else { 1 }, ..Options::default() });
	let mut t = Tally { pass: 0, unsupported: 0, mismatch: 0, unsupported_codes: BTreeMap::new(), fails: BTreeMap::new() };
	for line in text.lines().filter(|l| !l.is_empty()) {
		let c: Value = serde_json::from_str(line).unwrap();
		let code = c["code"].as_str().unwrap_or("?").to_string();
		match if block { run_block(&mut jit, &c) } else { run_step(&mut jit, &c) } {
			Outcome::Pass => t.pass += 1,
			Outcome::Unsupported => {
				t.unsupported += 1;
				*t.unsupported_codes.entry(code).or_default() += 1;
			}
			Outcome::Mismatch(e) => {
				t.mismatch += 1;
				let ex = format!("{}-bit {} [{}]: {e}", c["mode"], c["text"].as_str().unwrap_or(""), c["bytes"].as_str().unwrap_or(""));
				t.fails.entry(code).or_insert((0, ex)).0 += 1;
			}
		}
	}
	t
}

fn check(name: &str) {
	let mut report = String::new();
	let mut bad = 0;
	for block in [false, true] {
		let t = run_file(name, block);
		let total = t.pass + t.unsupported + t.mismatch;
		report += &format!(
			"{name} {}: {} pass, {} unsupported, {} mismatch of {total}\n",
			if block { "block" } else { "step" },
			t.pass,
			t.unsupported,
			t.mismatch
		);
		if !block && !t.unsupported_codes.is_empty() {
			let mut v: Vec<_> = t.unsupported_codes.iter().collect();
			v.sort_by(|a, b| b.1.cmp(a.1));
			let top: Vec<String> = v.iter().take(12).map(|(k, n)| format!("{k} {n}")).collect();
			report += &format!("  unsupported: {}\n", top.join(", "));
		}
		let mut v: Vec<_> = t.fails.into_iter().collect();
		v.sort_by(|a, b| b.1.0.cmp(&a.1.0));
		for (k, (n, ex)) in v.iter().take(20) {
			report += &format!("  {n:>3} {k}: {ex}\n");
		}
		bad += t.mismatch;
	}
	println!("{report}");
	assert!(bad == 0, "{name}: {bad} mismatches against the host CPU\n{report}");
}

#[test]
fn alu() {
	check("alu");
}

#[test]
fn shift() {
	check("shift");
}

#[test]
fn muldiv() {
	check("muldiv");
}

#[test]
fn bit() {
	check("bit");
}

#[test]
fn string() {
	check("string");
}

#[test]
fn stack() {
	check("stack");
}

#[test]
fn flow() {
	check("flow");
}

#[test]
fn bmi() {
	check("bmi");
}
