//! x87, SSE and XSAVE state images and the FP fault rules: the instructions the
//! differential fixtures cannot carry (vibe-cpu-diff excludes FSAVE, FXSAVE and XSAVE from
//! generated cases) and the control register checks.

use vibe_cpu::fpu::Reg;
use vibe_cpu::system::{CR0_TS, CR4_OSFXSR};
use vibe_cpu::{vector, Bus, Cpu, Mode, Segment, CS, DS, ES, FS, GS, SS};

const CR4_OSXSAVE: u64 = 1 << 18;
const CODE: u64 = 0x1000;
const DATA: u64 = 0x4000;

struct Flat(Vec<u8>);

impl Bus for Flat {
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		let a = addr as usize;
		if a + buf.len() > self.0.len() {
			return false;
		}
		buf.copy_from_slice(&self.0[a..a + buf.len()]);
		true
	}
	fn write(&mut self, addr: u64, data: &[u8]) -> bool {
		let a = addr as usize;
		if a + data.len() > self.0.len() {
			return false;
		}
		self.0[a..a + data.len()].copy_from_slice(data);
		true
	}
}

fn machine() -> (Cpu, Flat) {
	let mut cpu = Cpu::new(Mode::Bits32);
	for s in [ES, CS, SS, DS, FS, GS] {
		cpu.seg[s] = Segment { selector: if s == CS { 0x08 } else { 0x10 }, base: 0, limit: 0xFFFF_FFFF, big: true };
	}
	cpu.sys.cr4 |= CR4_OSFXSR | CR4_OSXSAVE;
	cpu.sys.xcr0 = 7;
	(cpu, Flat(vec![0; 0x10000]))
}

/// Runs `code` (one or more instructions) from CODE with EBX = DATA.
fn run(cpu: &mut Cpu, mem: &mut Flat, code: &[u8], steps: usize) -> Result<(), vibe_cpu::Fault> {
	mem.0[CODE as usize..CODE as usize + code.len()].copy_from_slice(code);
	cpu.rip = CODE;
	cpu.gpr[3] = DATA;
	for _ in 0..steps {
		cpu.step(mem)?;
	}
	Ok(())
}

fn sample_state(cpu: &mut Cpu) {
	let f = &mut cpu.fpu;
	f.cw = 0x027F;
	f.top = 5;
	f.sw = 0x0021;
	f.st = [
		Reg { m: 0x8000_0000_0000_0000, se: 0x3FFF },
		Reg { m: 0, se: 0x8000 },
		Reg { m: 0xC000_0000_0000_0001, se: 0x7FFF },
		Reg { m: 0x0000_0000_0000_1234, se: 0 },
		Reg { m: 0xDEAD_BEEF_0123_4567, se: 0x4123 },
		Reg { m: 0xFFFF_FFFF_FFFF_FFFF, se: 0x43FE },
		Reg { m: 0x8000_0000_0000_0000, se: 0x7FFF },
		Reg { m: 0x1111_2222_3333_4444, se: 0xFFFF },
	];
	f.set_abridged_tag(0b1101_1110);
	f.fip = 0x1234_5678;
	f.fcs = 0x08;
	f.fdp = 0x9ABC_DEF0;
	f.fds = 0x10;
	f.fop = 0x5D9;
	for (i, x) in f.xmm.iter_mut().enumerate() {
		*x = 0x0102_0304_0506_0708_090A_0B0C_0D0E_0F10u128.wrapping_mul(i as u128 + 3);
	}
	for (i, x) in f.ymmh.iter_mut().enumerate() {
		*x = 0xA5A5_0000_FFFF_1234_5678_9ABC_DEF0_0001u128.wrapping_mul(i as u128 + 7);
	}
	f.mxcsr = 0x9FA1;
}

fn same_x87(a: &Cpu, b: &Cpu) {
	let (f, g) = (&a.fpu, &b.fpu);
	assert_eq!(f.cw, g.cw, "cw");
	assert_eq!(f.status(), g.status(), "sw");
	assert_eq!(f.abridged_tag(), g.abridged_tag(), "tag");
	assert_eq!(f.st, g.st, "registers");
}

#[test]
fn fld_fstp_m80_copies_every_encoding() {
	let (mut cpu, mut mem) = machine();
	let values: [[u8; 10]; 5] = [
		[0x01, 0, 0, 0, 0, 0, 0, 0xA0, 0xFF, 0x7F], // signaling NaN
		[0x34, 0x12, 0, 0, 0, 0, 0, 0, 0, 0],       // denormal
		[0, 0, 0, 0, 0, 0, 0, 0x80, 0, 0],          // pseudo-denormal
		[0, 0, 0, 0, 0, 0, 0, 0x40, 0x34, 0x12],    // unnormal
		[0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE, 0x7F],
	];
	for v in values {
		mem.0[DATA as usize..DATA as usize + 10].copy_from_slice(&v);
		// fld tbyte [ebx]; fstp tbyte [ebx+16]
		run(&mut cpu, &mut mem, &[0xDB, 0x2B, 0xDB, 0x7B, 0x10], 2).unwrap();
		assert_eq!(&mem.0[DATA as usize + 16..DATA as usize + 26], &v);
	}
}

#[test]
fn fild_fistp_m64_is_exact() {
	let (mut cpu, mut mem) = machine();
	for v in [i64::MIN, i64::MAX, 0x0123_4567_89AB_CDEF, -3, (1 << 53) + 1] {
		mem.0[DATA as usize..DATA as usize + 8].copy_from_slice(&v.to_le_bytes());
		// fild qword [ebx]; fistp qword [ebx+8]
		run(&mut cpu, &mut mem, &[0xDF, 0x2B, 0xDF, 0x7B, 0x08], 2).unwrap();
		assert_eq!(i64::from_le_bytes(mem.0[DATA as usize + 8..DATA as usize + 16].try_into().unwrap()), v);
	}
}

#[test]
fn fxsave_fxrstor_round_trip() {
	let (mut cpu, mut mem) = machine();
	sample_state(&mut cpu);
	let saved = cpu.clone();
	// fxsave [ebx]
	run(&mut cpu, &mut mem, &[0x0F, 0xAE, 0x03], 1).unwrap();
	let img = mem.0[DATA as usize..DATA as usize + 512].to_vec();
	assert_eq!(u16::from_le_bytes([img[0], img[1]]), 0x027F);
	assert_eq!(u16::from_le_bytes([img[2], img[3]]), 0x2821);
	assert_eq!(img[4], 0b1101_1110);
	assert_eq!(u32::from_le_bytes(img[24..28].try_into().unwrap()), 0x9FA1);
	assert_eq!(u32::from_le_bytes(img[28..32].try_into().unwrap()), 0xFFFF);
	// ST(0) is physical register 5
	assert_eq!(&img[32..42], &[0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE, 0x43]);
	// 32-bit mode saves XMM0..7 only
	assert!(img[288..416].iter().all(|&b| b == 0));
	cpu.fpu.init();
	cpu.fpu.st = [Reg::default(); 8];
	cpu.fpu.xmm = [0; 16];
	cpu.fpu.mxcsr = 0x1F80;
	// fxrstor [ebx]
	run(&mut cpu, &mut mem, &[0x0F, 0xAE, 0x0B], 1).unwrap();
	same_x87(&cpu, &saved);
	assert_eq!(cpu.fpu.mxcsr, 0x9FA1);
	assert_eq!(cpu.fpu.xmm[..8], saved.fpu.xmm[..8]);
	assert_eq!(cpu.fpu.fip, saved.fpu.fip);
	assert_eq!(cpu.fpu.fdp, saved.fpu.fdp);
	assert_eq!(cpu.fpu.fop, saved.fpu.fop);
}

#[test]
fn fxsave_needs_16_byte_alignment_and_fxrstor_checks_mxcsr() {
	let (mut cpu, mut mem) = machine();
	// fxsave [ebx+8]
	let r = run(&mut cpu, &mut mem, &[0x0F, 0xAE, 0x43, 0x08], 1);
	assert_eq!(r.unwrap_err().vector, vector::GP);
	mem.0[DATA as usize + 24..DATA as usize + 28].copy_from_slice(&0x0001_0000u32.to_le_bytes());
	let r = run(&mut cpu, &mut mem, &[0x0F, 0xAE, 0x0B], 1);
	assert_eq!(r.unwrap_err().vector, vector::GP);
}

#[test]
fn fnsave_frstor_round_trip_and_full_tags() {
	let (mut cpu, mut mem) = machine();
	cpu.sys.cr0 |= 1;
	sample_state(&mut cpu);
	let saved = cpu.clone();
	// fnsave [ebx]
	run(&mut cpu, &mut mem, &[0xDD, 0x33], 1).unwrap();
	assert_eq!(cpu.fpu.cw, 0x037F, "FNSAVE reinitializes");
	assert_eq!(cpu.fpu.tag, 0xFFFF);
	let img = &mem.0[DATA as usize..DATA as usize + 108];
	let tag = u16::from_le_bytes([img[8], img[9]]);
	// physical 0: empty, 1: zero, 2: special (NaN), 3: special (denormal), 4: valid, 6: inf
	assert_eq!(tag & 3, 3);
	assert_eq!((tag >> 2) & 3, 1);
	assert_eq!((tag >> 4) & 3, 2);
	assert_eq!((tag >> 6) & 3, 2);
	assert_eq!((tag >> 8) & 3, 0);
	assert_eq!(u32::from_le_bytes(img[12..16].try_into().unwrap()), 0x1234_5678);
	assert_eq!(u16::from_le_bytes([img[18], img[19]]), 0x5D9);
	// frstor [ebx]
	run(&mut cpu, &mut mem, &[0xDD, 0x23], 1).unwrap();
	same_x87(&cpu, &saved);
}

#[test]
fn fnstenv_real_mode_layout() {
	let (mut cpu, mut mem) = machine();
	cpu.sys.cr0 &= !1;
	cpu.fpu.fcs = 0x1000;
	cpu.fpu.fip = 0x0123;
	cpu.fpu.fop = 0x7FF;
	// o32 fnstenv [ebx]
	run(&mut cpu, &mut mem, &[0xD9, 0x33], 1).unwrap();
	let img = &mem.0[DATA as usize..DATA as usize + 28];
	assert_eq!(u16::from_le_bytes([img[12], img[13]]), 0x0123);
	assert_eq!(u32::from_le_bytes(img[16..20].try_into().unwrap()), (0x1 << 12) | 0x7FF);
	assert_eq!(cpu.fpu.cw & 0x3F, 0x3F, "FNSTENV masks every exception");
}

#[test]
fn xsave_xrstor_round_trip_with_avx() {
	let (mut cpu, mut mem) = machine();
	sample_state(&mut cpu);
	let saved = cpu.clone();
	cpu.gpr[0] = 7;
	cpu.gpr[2] = 0;
	// xsave [ebx]
	run(&mut cpu, &mut mem, &[0x0F, 0xAE, 0x23], 1).unwrap();
	let img = mem.0[DATA as usize..DATA as usize + 832].to_vec();
	assert_eq!(u64::from_le_bytes(img[512..520].try_into().unwrap()), 7);
	assert_eq!(u128::from_le_bytes(img[576..592].try_into().unwrap()), saved.fpu.ymmh[0]);
	cpu.fpu.init();
	cpu.fpu.st = [Reg::default(); 8];
	cpu.fpu.xmm = [0; 16];
	cpu.fpu.ymmh = [0; 16];
	cpu.fpu.mxcsr = 0x1F80;
	cpu.gpr[0] = 7;
	// xrstor [ebx]
	run(&mut cpu, &mut mem, &[0x0F, 0xAE, 0x2B], 1).unwrap();
	same_x87(&cpu, &saved);
	assert_eq!(cpu.fpu.mxcsr, saved.fpu.mxcsr);
	assert_eq!(cpu.fpu.xmm[..8], saved.fpu.xmm[..8]);
	assert_eq!(cpu.fpu.ymmh[..8], saved.fpu.ymmh[..8]);
	// XSTATE_BV = 0 puts every requested component in its initial state
	mem.0[DATA as usize + 512..DATA as usize + 520].fill(0);
	cpu.gpr[0] = 7;
	run(&mut cpu, &mut mem, &[0x0F, 0xAE, 0x2B], 1).unwrap();
	assert_eq!(cpu.fpu.cw, 0x037F);
	assert_eq!(cpu.fpu.tag, 0xFFFF);
	assert_eq!(cpu.fpu.xmm[3], 0);
	assert_eq!(cpu.fpu.ymmh[3], 0);
	assert_eq!(cpu.fpu.mxcsr, saved.fpu.mxcsr, "standard-form XRSTOR loads MXCSR whatever XSTATE_BV says");
}

#[test]
fn lazy_switch_and_control_register_faults() {
	let (mut cpu, mut mem) = machine();
	cpu.sys.cr0 |= CR0_TS;
	// fld1
	assert_eq!(run(&mut cpu, &mut mem, &[0xD9, 0xE8], 1).unwrap_err().vector, vector::NM);
	// addps xmm0, xmm1
	assert_eq!(run(&mut cpu, &mut mem, &[0x0F, 0x58, 0xC1], 1).unwrap_err().vector, vector::NM);
	cpu.sys.cr0 &= !CR0_TS;
	cpu.sys.cr4 &= !CR4_OSFXSR;
	assert_eq!(run(&mut cpu, &mut mem, &[0x0F, 0x58, 0xC1], 1).unwrap_err().vector, vector::UD);
	// MMX does not need CR4.OSFXSR: paddb mm0, mm1
	run(&mut cpu, &mut mem, &[0x0F, 0xFC, 0xC1], 1).unwrap();
	assert_eq!(cpu.fpu.tag, 0, "MMX marks every register valid");
	cpu.sys.cr4 |= CR4_OSFXSR;
	mem.0[DATA as usize..DATA as usize + 4].copy_from_slice(&0x0002_0000u32.to_le_bytes());
	// ldmxcsr [ebx] with a reserved bit
	assert_eq!(run(&mut cpu, &mut mem, &[0x0F, 0xAE, 0x13], 1).unwrap_err().vector, vector::GP);
	// movaps xmm0, [ebx+4] is misaligned
	assert_eq!(run(&mut cpu, &mut mem, &[0x0F, 0x28, 0x43, 0x04], 1).unwrap_err().vector, vector::GP);
	// movups xmm0, [ebx+4] is not
	run(&mut cpu, &mut mem, &[0x0F, 0x10, 0x43, 0x04], 1).unwrap();
}

#[test]
fn pending_x87_exception_raises_mf() {
	let (mut cpu, mut mem) = machine();
	cpu.sys.cr0 |= vibe_cpu::system::CR0_NE;
	// unmask zero divide; fld1; fldz; fdivp st(1), st; fld1
	cpu.fpu.cw = 0x037B;
	for (i, code) in [[0xD9u8, 0xE8], [0xD9, 0xEE], [0xDE, 0xF9]].iter().enumerate() {
		run(&mut cpu, &mut mem, code, 1).unwrap_or_else(|e| panic!("step {i}: {e:?} sw={:x}", cpu.fpu.sw));
	}
	assert_ne!(cpu.fpu.sw & 0x84, 0);
	assert_eq!(run(&mut cpu, &mut mem, &[0xD9, 0xE8], 1).unwrap_err().vector, vector::MF);
	// fnclex does not wait
	run(&mut cpu, &mut mem, &[0xDB, 0xE2, 0xD9, 0xE8], 2).unwrap();
}

#[test]
fn snapshot_import() {
	let mut cpu = Cpu::new(Mode::Bits32);
	let mut st = vec![0u8; 128];
	st[7] = 0x80;
	st[8] = 0xFF;
	st[9] = 0x3F;
	let mut xmm = vec![0u8; 256];
	xmm[16] = 0x42;
	let v = serde_json::json!({
		"mxcsr": 0x1FA0,
		"simd": { "xmmBytes": xmm, "stBytes": st, "fcw": 0x27F, "fsw": 0x3800, "ftw": 0x80 },
	});
	cpu.fpu.import_json(&v);
	assert_eq!(cpu.fpu.mxcsr, 0x1FA0);
	assert_eq!(cpu.fpu.cw, 0x27F);
	assert_eq!(cpu.fpu.top, 7);
	assert_eq!(cpu.fpu.get(0), Reg { m: 0x8000_0000_0000_0000, se: 0x3FFF });
	assert!(!cpu.fpu.empty(0) && cpu.fpu.empty(1));
	assert_eq!(cpu.fpu.xmm[1], 0x42);
}
