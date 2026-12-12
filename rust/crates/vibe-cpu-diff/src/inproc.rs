//! Engines that run inside this process: the Rust vibe-cpu interpreter, set up with the same
//! segments and pages the reference child and src/dos/cpuDiffHarness.ts use.

use std::collections::{BTreeMap, HashMap};

use vibe_cpu::{Bus, Cpu, Mode, Segment, CS, DS, ES, FS, GS, SS};

use crate::case::{f64_to_f80, Case, FpuOut, State};
use crate::layout::*;

/// (name, modes)
pub const ENGINES: &[(&str, &[u8])] = &[("vibe-cpu", &[16, 32, 64])];

/// Paged memory that remembers the old value of every byte written during one step.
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
		if (0..data.len()).any(|i| !self.pages.contains_key(&(addr.wrapping_add(i as u64) & !0xFFF))) {
			return false;
		}
		for (i, b) in data.iter().enumerate() {
			let a = addr.wrapping_add(i as u64);
			let p = self.pages.get_mut(&(a & !0xFFF)).unwrap();
			let slot = &mut p[(a & 0xFFF) as usize];
			self.touched.entry(a).or_insert(*slot);
			*slot = *b;
		}
		true
	}
}

/// Where the descriptor tables live: the top 64 KiB of the 32-bit space, which
/// layout::page_forbidden keeps free of case pages.
const GDT_BASE: u64 = 0xFFFF_0000;
const LDT_BASE: u64 = 0xFFFF_0800;

/// A descriptor: access byte (P, DPL, S, type) and flags nibble (G, D/B, L, AVL).
fn desc(base: u32, limit: u32, access: u8, flags: u8) -> u64 {
	(limit as u64 & 0xFFFF)
		| (base as u64 & 0xFF_FFFF) << 16
		| (access as u64) << 40
		| ((limit as u64 >> 16) & 0xF) << 48
		| (flags as u64 & 0xF) << 52
		| ((base as u64) >> 24) << 56
}

/// The tables the reference child runs under: the x86-64 Linux GDT (16 entries) and the
/// three LDT entries it installs with modify_ldt (accessed bits preset, as Linux does),
/// so selector loads fault or succeed as on the host.
fn descriptor_page() -> Vec<u8> {
	let gdt: [u64; 16] = [
		0,
		desc(0, 0xFFFFF, 0x9B, 0xC),
		desc(0, 0xFFFFF, 0x9B, 0xA),
		desc(0, 0xFFFFF, 0x93, 0xC),
		desc(0, 0xFFFFF, 0xFB, 0xC),
		desc(0, 0xFFFFF, 0xF3, 0xC),
		desc(0, 0xFFFFF, 0xFB, 0xA),
		0,
		desc(0, 0x206F, 0x8B, 0),
		0,
		desc(LDT_BASE as u32, 23, 0x82, 0),
		0,
		0,
		0,
		0,
		desc(0, 0, 0xF5, 0x4),
	];
	let ldt: [u64; 3] = [desc(SEG16_BASE as u32, 0xFFFF, 0xFB, 0x1), desc(SEG16_BASE as u32, 0xFFFF, 0xF3, 0x1), desc(FS32_BASE as u32, 0xFFFF, 0xF3, 0x5)];
	let mut p = vec![0u8; 0x1000];
	for (i, d) in gdt.iter().enumerate() {
		p[i * 8..i * 8 + 8].copy_from_slice(&d.to_le_bytes());
	}
	let lo = (LDT_BASE - GDT_BASE) as usize;
	for (i, d) in ldt.iter().enumerate() {
		p[lo + i * 8..lo + i * 8 + 8].copy_from_slice(&d.to_le_bytes());
	}
	p
}

fn setup(c: &Case) -> (Cpu, Mem) {
	let mut pages: HashMap<u64, Vec<u8>> = c.pages.iter().map(|p| (p.addr, p.bytes())).collect();
	pages.entry(GDT_BASE).or_insert_with(descriptor_page);
	let mode = match c.mode {
		16 => Mode::Bits16,
		32 => Mode::Bits32,
		_ => Mode::Bits64,
	};
	let mut cpu = Cpu::new(mode);
	cpu.gpr = c.gpr;
	// the reference is the host CPU, an AMD Zen 4 on devbox and the desktop
	cpu.amd = true;
	cpu.rip = c.rip;
	cpu.rflags = c.rflags | 0x202;
	let fs32 = Segment { selector: SEL_LDT_FS32, base: FS32_BASE, limit: 0xFFFF, big: true };
	match c.mode {
		16 => {
			for s in [ES, CS, SS, DS] {
				let selector = if s == CS { SEL_LDT_CODE16 } else { SEL_LDT_DATA16 };
				cpu.seg[s] = Segment { selector, base: SEG16_BASE, limit: 0xFFFF, big: false };
			}
			cpu.seg[FS] = fs32;
			cpu.seg[GS] = fs32;
		}
		32 => {
			for s in [ES, CS, SS, DS] {
				let selector = if s == CS { SEL_CODE32 } else { SEL_DATA };
				cpu.seg[s] = Segment { selector, base: 0, limit: 0xFFFF_FFFF, big: true };
			}
			cpu.seg[FS] = fs32;
			cpu.seg[GS] = fs32;
		}
		_ => {
			cpu.seg[CS].selector = SEL_CODE64;
			cpu.seg[SS].selector = SEL_DATA;
			cpu.seg[FS].base = c.fs_base;
			cpu.seg[GS].base = c.gs_base;
		}
	}
	load_vector_state(&mut cpu, c);
	// Linux runs user code with CR4.FSGSBASE (WRFSBASE works at CPL 3) and EFER.SCE (SYSRET
	// at CPL 3 is #GP, not #UD)
	cpu.sys.cr4 |= vibe_cpu::system::CR4_FSGSBASE;
	cpu.sys.gdtr = vibe_cpu::system::SysSeg { selector: 0, base: GDT_BASE, limit: 0x7F, attr: 0 };
	cpu.sys.ldtr = vibe_cpu::system::SysSeg { selector: 0x50, base: LDT_BASE, limit: 23, attr: 0x82 };
	if c.mode == 64 {
		cpu.sys.efer |= vibe_cpu::system::EFER_SCE;
	}
	(cpu, Mem { pages, touched: BTreeMap::new() })
}

/// The reference child runs under Linux, which enables FXSR, XSAVE and SIMD exceptions and
/// sets XCR0 to x87 | SSE | AVX; the case's XMM, x87 and MMX inputs are loaded the way the
/// reference loads them through XRSTOR.
pub fn load_vector_state(cpu: &mut Cpu, c: &Case) {
	cpu.sys.cr4 |= vibe_cpu::system::CR4_OSFXSR | (1 << 10) | (1 << 18);
	cpu.sys.xcr0 = 7;
	let f = &mut cpu.fpu;
	f.mxcsr = c.mxcsr;
	if let Some(v) = &c.vec {
		for r in 0..16.min(v.len() / 32) {
			f.xmm[r] = u128::from_le_bytes(v[r * 32..r * 32 + 16].try_into().unwrap());
			f.ymmh[r] = u128::from_le_bytes(v[r * 32 + 16..r * 32 + 32].try_into().unwrap());
		}
	}
	if let Some(fi) = &c.fpu {
		f.cw = fi.cw;
		f.sw = fi.sw & !0x3800;
		f.top = ((fi.sw >> 11) & 7) as u8;
		for i in 0..8 {
			let b = f64_to_f80(fi.st[i]);
			let p = (f.top as usize + i) & 7;
			f.st[p] = vibe_cpu::fpu::Reg { m: u64::from_le_bytes(b[..8].try_into().unwrap()), se: u16::from_le_bytes([b[8], b[9]]) };
		}
		f.set_abridged_tag(fi.tw);
	}
	if let Some(mm) = &c.mm {
		f.sw &= !0x3800;
		f.top = 0;
		for (i, v) in mm.iter().enumerate() {
			f.st[i] = vibe_cpu::fpu::Reg { m: *v, se: 0xFFFF };
		}
		f.set_abridged_tag(0xFF);
	}
}

/// Vector, x87 and MMX state in the shapes the reference captures.
pub fn save_vector_state(cpu: &Cpu, c: &Case, st: &mut State) {
	let f = &cpu.fpu;
	let nvec = if c.mode == 64 { 16 } else { 8 };
	let mut v = vec![0u8; nvec * 32];
	for r in 0..nvec {
		v[r * 32..r * 32 + 16].copy_from_slice(&f.xmm[r].to_le_bytes());
		v[r * 32 + 16..r * 32 + 32].copy_from_slice(&f.ymmh[r].to_le_bytes());
	}
	st.vec = Some(v);
	st.mxcsr = Some(f.mxcsr);
	let mut out = FpuOut { cw: f.cw, sw: f.status(), tw: f.abridged_tag(), st: Vec::with_capacity(8) };
	for i in 0..8 {
		let r = f.get(i);
		let mut b = [0u8; 10];
		b[..8].copy_from_slice(&r.m.to_le_bytes());
		b[8..].copy_from_slice(&r.se.to_le_bytes());
		out.st.push(b);
	}
	st.fpu = Some(out);
	let mut mm = [0u64; 8];
	for (p, m) in mm.iter_mut().enumerate() {
		*m = f.st[p].m;
	}
	st.mm = Some(mm);
}

pub fn run(name: &str, c: &Case) -> (Vec<State>, Option<String>) {
	if name != "vibe-cpu" {
		return (Vec::new(), Some(format!("unknown in-process engine {name}")));
	}
	let (mut cpu, mut mem) = setup(c);
	let mut states = Vec::new();
	for _ in 0..c.n {
		mem.touched.clear();
		let r = cpu.step(&mut mem);
		let mut st = State {
			rip: cpu.rip,
			rflags: cpu.rflags,
			gpr: cpu.gpr.to_vec(),
			sreg: [0; 6],
			..Default::default()
		};
		for (i, s) in cpu.seg.iter().enumerate() {
			st.sreg[i] = s.selector;
		}
		save_vector_state(&cpu, c, &mut st);
		for (a, old) in std::mem::take(&mut mem.touched) {
			let mut b = [0u8];
			mem.read(a, &mut b);
			if b[0] != old {
				st.mem.insert(a, b[0]);
			}
		}
		let stop = match r {
			Ok(()) => false,
			Err(f) => {
				if f.unimplemented {
					st.msg = Some("unimplemented instruction".into());
				}
				st.fault = Some(f.vector as u32);
				true
			}
		};
		states.push(st);
		if stop {
			break;
		}
	}
	(states, None)
}
