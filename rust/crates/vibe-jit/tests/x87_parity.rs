//! Differential parity tests for Wave 16A: x87 FPU instructions in vibe-jit
//! against the vibe-cpu interpreter (`--features vibe-cpu`).

use std::ffi::c_void;

use vibe_jit::{supports, Exit, Jit, JitState, MemoryModel, Options};

#[derive(Clone)]
struct InitState {
	gpr: [u64; 16],
	mmx: [u64; 8],
	fpu_se: [u16; 8],
	fpu_tag: u16,
	fpu_sw: u16,
	fpu_cw: u16,
	fpu_top: u8,
	rflags: u64,
	cr0_set: u64,
	mem_writes: Vec<(usize, Vec<u8>)>,
}

impl Default for InitState {
	fn default() -> Self {
		Self {
			gpr: [0; 16],
			mmx: [0; 8],
			fpu_se: [0; 8],
			fpu_tag: 0xFFFF,
			fpu_sw: 0,
			fpu_cw: 0x037F,
			fpu_top: 0,
			rflags: 0x202,
			cr0_set: 0,
			mem_writes: Vec::new(),
		}
	}
}

impl InitState {
	fn write_u16(&mut self, addr: usize, v: u16) {
		self.mem_writes.push((addr, v.to_le_bytes().to_vec()));
	}
	fn write_u32(&mut self, addr: usize, v: u32) {
		self.mem_writes.push((addr, v.to_le_bytes().to_vec()));
	}
	fn write_u64(&mut self, addr: usize, v: u64) {
		self.mem_writes.push((addr, v.to_le_bytes().to_vec()));
	}
	fn write_bytes(&mut self, addr: usize, bytes: &[u8]) {
		self.mem_writes.push((addr, bytes.to_vec()));
	}
	fn apply_mem(&self, mem: &mut [u8]) {
		for (a, bytes) in &self.mem_writes {
			mem[*a..*a + bytes.len()].copy_from_slice(bytes);
		}
	}
}

unsafe extern "C" fn cb_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
	let mem = unsafe { &*(ctx as *const Vec<u8>) };
	let Some(a) = usize::try_from(addr).ok() else { return 1 };
	let Some(src) = a.checked_add(len as usize).and_then(|end| mem.get(a..end)) else { return 1 };
	unsafe { std::ptr::copy_nonoverlapping(src.as_ptr(), buf, len as usize) };
	0
}

unsafe extern "C" fn cb_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
	let mem = unsafe { &mut *(ctx as *mut Vec<u8>) };
	let Some(a) = usize::try_from(addr).ok() else { return 1 };
	let Some(dst) = a.checked_add(len as usize).and_then(|end| mem.get_mut(a..end)) else { return 1 };
	unsafe { std::ptr::copy_nonoverlapping(buf, dst.as_mut_ptr(), len as usize) };
	0
}

fn run_jit(code: &[u8], mode: u32, init: &InitState, model: MemoryModel) -> (JitState, Vec<u8>, Exit) {
	let mut mem = Box::new(vec![0u8; 0x10000]);
	mem[0x1000..0x1000 + code.len()].copy_from_slice(code);
	init.apply_mem(&mut mem);
	let mut st = JitState::new(mode);
	st.rip = 0x1000;
	st.gpr = init.gpr;
	st.mmx = init.mmx;
	st.fpu_se = init.fpu_se;
	st.fpu_tag = init.fpu_tag;
	st.fpu_sw = init.fpu_sw;
	st.fpu_cw = init.fpu_cw;
	st.fpu_top = init.fpu_top;
	st.rflags = init.rflags;
	st.cr0 |= init.cr0_set;
	st.cpl = 0;
	st.budget = 256;
	match model {
		MemoryModel::Flat => {
			st.mem_base = mem.as_mut_ptr();
			st.mem_size = mem.len() as u64;
		}
		MemoryModel::Callback => {
			st.bus_ctx = &mut *mem as *mut Vec<u8> as *mut c_void;
			st.bus_read = Some(cb_read);
			st.bus_write = Some(cb_write);
		}
	}
	let mut jit = Jit::new(Options { memory: model, ..Options::default() });
	let exit = jit.run(&mut st);
	(st, *mem, exit)
}

#[cfg(feature = "vibe-cpu")]
fn run_interp(code: &[u8], mode: u32, init: &InitState) -> (vibe_cpu::Cpu, Vec<u8>, Option<u8>) {
	use vibe_cpu::{Bus, Cpu, Mode};
	struct Flat<'a>(&'a mut [u8]);
	impl Bus for Flat<'_> {
		fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			let a = addr as usize;
			match self.0.get(a..a + buf.len()) {
				Some(s) => {
					buf.copy_from_slice(s);
					true
				}
				None => false,
			}
		}
		fn write(&mut self, addr: u64, data: &[u8]) -> bool {
			let a = addr as usize;
			match self.0.get_mut(a..a + data.len()) {
				Some(s) => {
					s.copy_from_slice(data);
					true
				}
				None => false,
			}
		}
	}
	let mut mem = vec![0u8; 0x10000];
	mem[0x1000..0x1000 + code.len()].copy_from_slice(code);
	init.apply_mem(&mut mem);
	let cpu_mode = match mode {
		16 => Mode::Bits16,
		32 => Mode::Bits32,
		_ => Mode::Bits64,
	};
	let mut cpu = Cpu::new(cpu_mode);
	if mode == 32 {
		for s in [vibe_cpu::ES, vibe_cpu::CS, vibe_cpu::SS, vibe_cpu::DS] {
			cpu.seg[s].limit = u32::MAX;
			cpu.seg[s].big = true;
		}
	}
	cpu.rip = 0x1000;
	cpu.gpr = init.gpr;
	for i in 0..8 {
		cpu.fpu.st[i].m = init.mmx[i];
		cpu.fpu.st[i].se = init.fpu_se[i];
	}
	cpu.fpu.tag = init.fpu_tag;
	cpu.fpu.sw = init.fpu_sw;
	cpu.fpu.cw = init.fpu_cw;
	cpu.fpu.top = init.fpu_top;
	cpu.rflags = init.rflags;
	cpu.sys.cr0 |= init.cr0_set;
	cpu.sys.cpl = 0;
	let mut bus = Flat(&mut mem);
	let mut fault = None;
	for _ in 0..256 {
		if let Err(f) = cpu.step(&mut bus) {
			fault = Some(f.vector);
			break;
		}
	}
	(cpu, mem, fault)
}

fn assert_parity(label: &str, code: &[u8], mode: u32, init: &InitState) -> (JitState, Vec<u8>, Exit) {
	let (st_f, mem_f, exit_f) = run_jit(code, mode, init, MemoryModel::Flat);
	let (st_c, mem_c, exit_c) = run_jit(code, mode, init, MemoryModel::Callback);
	assert_eq!(exit_f, exit_c, "{label}: flat vs callback exit");
	assert_eq!(st_f.rip, st_c.rip, "{label}: flat vs callback rip");
	assert_eq!(st_f.flags(), st_c.flags(), "{label}: flat vs callback rflags");
	assert_eq!(st_f.gpr, st_c.gpr, "{label}: flat vs callback gpr");
	assert_eq!(st_f.mmx, st_c.mmx, "{label}: flat vs callback st.m");
	assert_eq!(st_f.fpu_se, st_c.fpu_se, "{label}: flat vs callback st.se");
	assert_eq!(st_f.fpu_tag, st_c.fpu_tag, "{label}: flat vs callback fpu_tag");
	assert_eq!(st_f.fpu_sw, st_c.fpu_sw, "{label}: flat vs callback fpu_sw");
	assert_eq!(st_f.fpu_cw, st_c.fpu_cw, "{label}: flat vs callback fpu_cw");
	assert_eq!(st_f.fpu_top, st_c.fpu_top, "{label}: flat vs callback fpu_top");
	assert_eq!(mem_f, mem_c, "{label}: flat vs callback memory");

	#[cfg(feature = "vibe-cpu")]
	{
		let (cpu, mem_i, fault_i) = run_interp(code, mode, init);
		let fault_j = match exit_f {
			Exit::Fault(v) => Some(v),
			_ => None,
		};
		assert_eq!(fault_j, fault_i, "{label}: fault mismatch (jit={exit_f:?}, cpu={fault_i:?})");
		assert_eq!(st_f.rip, cpu.rip, "{label}: rip mismatch");
		assert_eq!(st_f.flags(), cpu.rflags, "{label}: rflags mismatch: jit={:#x} cpu={:#x}", st_f.flags(), cpu.rflags);
		assert_eq!(st_f.gpr, cpu.gpr, "{label}: gpr mismatch");
		for r in 0..8 {
			assert_eq!(st_f.mmx[r], cpu.fpu.st[r].m, "{label}: st[{r}].m mismatch");
			assert_eq!(st_f.fpu_se[r], cpu.fpu.st[r].se, "{label}: st[{r}].se mismatch");
		}
		assert_eq!(st_f.fpu_tag, cpu.fpu.tag, "{label}: fpu_tag mismatch");
		assert_eq!(st_f.fpu_sw, cpu.fpu.sw, "{label}: fpu_sw mismatch");
		assert_eq!(st_f.fpu_cw, cpu.fpu.cw, "{label}: fpu_cw mismatch");
		assert_eq!(st_f.fpu_top, cpu.fpu.top, "{label}: fpu_top mismatch");
		assert_eq!(mem_f, mem_i, "{label}: memory mismatch");
	}

	(st_f, mem_f, exit_f)
}

#[test]
fn x87_supports_hot_opcodes() {
	let cases: &[(&str, &[u8])] = &[
		("fld m32", &[0xD9, 0x03]),
		("fld m64", &[0xDD, 0x03]),
		("fld m80", &[0xDB, 0x2B]),
		("fld st(2)", &[0xD9, 0xC2]),
		("fst m32", &[0xD9, 0x13]),
		("fst m64", &[0xDD, 0x13]),
		("fst st(1)", &[0xDD, 0xD1]),
		("fstp m32", &[0xD9, 0x1B]),
		("fstp m64", &[0xDD, 0x1B]),
		("fstp m80", &[0xDB, 0x3B]),
		("fstp st(0)", &[0xDD, 0xD8]),
		("fild m16", &[0xDF, 0x03]),
		("fild m32", &[0xDB, 0x03]),
		("fild m64", &[0xDF, 0x2B]),
		("fist m16", &[0xDF, 0x13]),
		("fist m32", &[0xDB, 0x13]),
		("fistp m16", &[0xDF, 0x1B]),
		("fistp m32", &[0xDB, 0x1B]),
		("fistp m64", &[0xDF, 0x3B]),
		("fisttp m64", &[0xDD, 0x0B]),
		("fadd m32", &[0xD8, 0x03]),
		("fadd m64", &[0xDC, 0x03]),
		("faddp st(1), st(0)", &[0xDE, 0xC1]),
		("fsub m64", &[0xDC, 0x23]),
		("fsubp st(1), st(0)", &[0xDE, 0xE9]),
		("fsubr m64", &[0xDC, 0x2B]),
		("fsubrp st(1), st(0)", &[0xDE, 0xE1]),
		("fmul m64", &[0xDC, 0x0B]),
		("fmulp st(1), st(0)", &[0xDE, 0xC9]),
		("fdiv m64", &[0xDC, 0x33]),
		("fdivp st(1), st(0)", &[0xDE, 0xF9]),
		("fdivr m64", &[0xDC, 0x3B]),
		("fdivrp st(1), st(0)", &[0xDE, 0xF1]),
		("fchs", &[0xD9, 0xE0]),
		("fabs", &[0xD9, 0xE1]),
		("fxch", &[0xD9, 0xC9]),
		("fxch st(3)", &[0xD9, 0xCB]),
		("fcom m64", &[0xDC, 0x13]),
		("fcomp st(1)", &[0xD8, 0xD9]),
		("fcompp", &[0xDE, 0xD9]),
		("fucom st(1)", &[0xDD, 0xE1]),
		("fucomp st(1)", &[0xDD, 0xE9]),
		("fucompp", &[0xDA, 0xE9]),
		("fcomi st(0), st(1)", &[0xDB, 0xF1]),
		("fcomip st(0), st(1)", &[0xDF, 0xF1]),
		("fucomi st(0), st(1)", &[0xDB, 0xE9]),
		("fucomip st(0), st(1)", &[0xDF, 0xE9]),
		("fnstsw ax", &[0xDF, 0xE0]),
		("fstsw ax", &[0x9B, 0xDF, 0xE0]),
		("fnstsw [ebx]", &[0xDD, 0x3B]),
		("fldz", &[0xD9, 0xEE]),
		("fld1", &[0xD9, 0xE8]),
		("ffree st(2)", &[0xDD, 0xC2]),
		("fnstcw [ebx]", &[0xD9, 0x3B]),
		("fldcw [ebx]", &[0xD9, 0x2B]),
		("fnclex", &[0xDB, 0xE2]),
	];
	for (name, bytes) in cases {
		assert!(supports(bytes, 32, false), "{name} should be supported in 32-bit");
	}
}

#[test]
fn x87_loads_stores_int_and_ext80_precision_parity() {
	let mut init = InitState::default();
	init.gpr[3] = 0x4000; // EBX = 0x4000
	init.write_u32(0x4000, (-3.5f32).to_bits());
	init.write_u64(0x4008, 12.25f64.to_bits());
	// 80-bit value: 1.0 + 2^-60 (exact in 80-bit, loses bits in f64)
	init.write_bytes(0x4010, &[0x10, 0, 0, 0, 0, 0, 0, 0x80, 0xFF, 0x3F]);
	// 64-bit integer: (1 << 53) + 1 and negative
	init.write_u64(0x4020, ((1i64 << 53) + 1) as u64);
	init.write_u32(0x4028, (-42i32) as u32);
	init.write_u16(0x402C, (-1234i16) as u16);

	// 32-bit sequence:
	// fld1; fldz; fxch; fchs; fabs;
	// fld dword [ebx]; fld qword [ebx+8]; fld tbyte [ebx+16];
	// fld st(0); fst st(2); fstp st(0);
	// fstp tbyte [ebx+64]; fst qword [ebx+80]; fstp dword [ebx+88];
	// fild qword [ebx+32]; fistp qword [ebx+96];
	// fild dword [ebx+40]; fistp dword [ebx+104];
	// fild word [ebx+44]; fist word [ebx+108]; fistp word [ebx+110];
	// ffree st(1); fstp st(0); fstp st(0); ud2
	let code: Vec<u8> = vec![
		0xD9, 0xE8, // fld1
		0xD9, 0xEE, // fldz
		0xD9, 0xC9, // fxch
		0xD9, 0xE0, // fchs
		0xD9, 0xE1, // fabs
		0xD9, 0x03, // fld dword [ebx]
		0xDD, 0x43, 0x08, // fld qword [ebx+8]
		0xDB, 0x6B, 0x10, // fld tbyte [ebx+16]
		0xD9, 0xC0, // fld st(0)
		0xDD, 0xD2, // fst st(2)
		0xDD, 0xD8, // fstp st(0)
		0xDB, 0x7B, 0x40, // fstp tbyte [ebx+64]
		0xDD, 0x53, 0x50, // fst qword [ebx+80]
		0xD9, 0x5B, 0x58, // fstp dword [ebx+88]
		0xDF, 0x6B, 0x20, // fild qword [ebx+32]
		0xDF, 0x7B, 0x60, // fistp qword [ebx+96]
		0xDB, 0x43, 0x28, // fild dword [ebx+40]
		0xDB, 0x5B, 0x68, // fistp dword [ebx+104]
		0xDF, 0x43, 0x2C, // fild word [ebx+44]
		0xDF, 0x53, 0x6C, // fist word [ebx+108]
		0xDF, 0x5B, 0x6E, // fistp word [ebx+110]
		0xDD, 0xC1, // ffree st(1)
		0xDD, 0xD8, // fstp st(0)
		0xDD, 0xD8, // fstp st(0)
		0x0F, 0x0B, // ud2
	];
	let (st, mem, ex) = assert_parity("x87_loads_stores", &code, 32, &init);
	assert_eq!(ex, Exit::Fault(6));
	assert_eq!(st.gpr[3], 0x4000);
	assert_eq!(&mem[0x4040..0x404A], &[0x10, 0, 0, 0, 0, 0, 0, 0x80, 0xFF, 0x3F]);
	assert_eq!(i64::from_le_bytes(mem[0x4060..0x4068].try_into().unwrap()), (1i64 << 53) + 1);
	assert_eq!(i32::from_le_bytes(mem[0x4068..0x406C].try_into().unwrap()), -42);
	assert_eq!(i16::from_le_bytes(mem[0x406C..0x406E].try_into().unwrap()), -1234);
	assert_eq!(i16::from_le_bytes(mem[0x406E..0x4070].try_into().unwrap()), -1234);
}

#[test]
fn x87_arith_80bit_rounding_and_compares_parity() {
	let mut init = InitState::default();
	init.gpr[3] = 0x4000;
	init.write_u64(0x4000, 10.5f64.to_bits());
	init.write_u32(0x4008, 2.25f32.to_bits());
	init.write_u64(0x4010, 3.0f64.to_bits());
	// 2^-60 in 80-bit: m = 1<<63, se = 0x3FFF - 60 = 0x3FC3
	init.write_bytes(0x4020, &[0, 0, 0, 0, 0, 0, 0, 0x80, 0xC3, 0x3F]);

	// 1) All basic arithmetic ops + 80-bit precision test (1.0 + 2^-60)
	let code = [
		0xD9, 0xE8, // fld1
		0xDB, 0x6B, 0x20, // fld tbyte [ebx+32] (2^-60)
		0xDE, 0xC1, // faddp st(1), st(0) -> 1 + 2^-60 (exact in 80-bit!)
		0xDB, 0x7B, 0x40, // fstp tbyte [ebx+64]
		0xDD, 0x03, // fld qword [ebx] (10.5)
		0xD8, 0x43, 0x08, // fadd dword [ebx+8] (+2.25 = 12.75)
		0xDD, 0x03, // fld qword [ebx] (10.5)
		0xDC, 0xE1, // fsub st(1), st(0) (st1 = 12.75 - 10.5 = 2.25)
		0xDE, 0xEB, // fsubrp st(1), st(0) -> wait: fsubrp st(1), st(0): st(1) = st(0) - st(1) = 10.5 - 2.25 = 8.25
		0xDC, 0x4B, 0x10, // fmul qword [ebx+16] (8.25 * 3.0 = 24.75)
		0xDC, 0x73, 0x10, // fdiv qword [ebx+16] (24.75 / 3.0 = 8.25)
		0xD9, 0xE8, // fld1
		0xD8, 0xF9, // fdivr st(0), st(1) (8.25 / 1.0 = 8.25)
		0xDE, 0xC9, // fmulp st(1), st(0) (8.25 * 8.25)
		0xDD, 0x5B, 0x50, // fstp qword [ebx+80]
		// fadd/fsub/fsubr/fdiv/fdivr/fdivp/fdivrp/fsubp reg variants:
		0xDD, 0x03, // fld qword [ebx]
		0xD9, 0xE8, // fld1
		0xD8, 0xC1, // fadd st(0), st(1)
		0xD8, 0xE1, // fsub st(0), st(1)
		0xD8, 0xE9, // fsubr st(0), st(1)
		0xD8, 0xC9, // fmul st(0), st(1)
		0xD8, 0xF1, // fdiv st(0), st(1)
		0xDE, 0xF1, // fdivrp st(1), st(0)
		0xD9, 0xE8, // fld1
		0xDE, 0xE1, // fsubp st(1), st(0) -> wait: DE E9 is fsubp, DE E1 is fsubrp
		0xDD, 0x03, // fld qword [ebx]
		0xDE, 0xF9, // fdivp st(1), st(0)
		0xDD, 0x5B, 0x58, // fstp qword [ebx+88]
		0x0F, 0x0B, // ud2
	];
	let (_, mem, ex) = assert_parity("x87_arith_80bit", &code, 32, &init);
	assert_eq!(ex, Exit::Fault(6));
	// Check 1.0 + 2^-60 kept bit 3 in 80-bit significand!
	assert_eq!(&mem[0x4040..0x404A], &[0x08, 0, 0, 0, 0, 0, 0, 0x80, 0xFF, 0x3F]);

	// 2) Precision control 53-bit vs 24-bit and rounding modes (RD) via fldcw
	init.write_u16(0x4030, 0x067F); // PC=2 (53-bit), RC=1 (RD)
	let code_cw = [
		0xD9, 0x6B, 0x30, // fldcw [ebx+48]
		0xD9, 0xE8, // fld1
		0xDB, 0x6B, 0x20, // fld tbyte [ebx+32] (2^-60)
		0xDE, 0xC1, // faddp st(1), st(0) -> rounded to 53 bits (== 1.0)
		0xDB, 0x7B, 0x60, // fstp tbyte [ebx+96]
		0xD9, 0x7B, 0x6C, // fnstcw [ebx+108]
		0xDF, 0xE0, // fnstsw ax
		0x0F, 0x0B, // ud2
	];
	assert_parity("x87_pc53_rd", &code_cw, 32, &init);
}

#[test]
fn x87_compare_fcom_fcomi_fnstsw_sahf_and_ftol_parity() {
	let mut init = InitState::default();
	init.gpr[3] = 0x4000;
	init.rflags = 0x297; // CF|PF|AF|SF set before FCOMI to test exact bit clearing/preserving
	init.write_u64(0x4000, 3.0f64.to_bits());
	init.write_u64(0x4008, 5.0f64.to_bits());
	init.write_u64(0x4010, f64::NAN.to_bits()); // quiet NaN
	init.write_u32(0x4018, 3.0f32.to_bits());

	let code = [
		// FCOM / FCOMP / FCOMPP + FNSTSW AX + SAHF + conditional jump
		0xDD, 0x03, // fld qword [ebx] (3.0)
		0xDC, 0x53, 0x08, // fcom qword [ebx+8] (3.0 vs 5.0 -> LT)
		0xDF, 0xE0, // fnstsw ax
		0x9E, // sahf
		0x72, 0x02, // jb +2
		0x0F, 0x0B, // ud2 (skipped)
		0xD8, 0x5B, 0x18, // fcomp dword [ebx+24] (3.0 vs 3.0 -> EQ, pop)
		0x9B, 0xDF, 0xE0, // fstsw ax
		0xDD, 0x5B, 0x40, // fnstsw [ebx+64] (Wait: DD 7B 40 is fnstsw [ebx+64]!)
		0x0F, 0x0B,
	];
	let mut code = code.to_vec();
	// Replace DD 5B 40 with DD 7B 40 (fnstsw [ebx+64])
	code[18] = 0xDD;
	code[19] = 0x7B;
	code[20] = 0x40;
	assert_parity("x87_fcom_fnstsw_sahf", &code, 32, &init);

	// FCOMI / FCOMIP / FUCOMI / FUCOMIP + QNaN unordered parity + FUCOMPP/FCOMPP
	let code_comi = [
		0xDD, 0x43, 0x08, // fld qword [ebx+8] (5.0)
		0xDD, 0x03, // fld qword [ebx] (3.0)
		0xDB, 0xF1, // fcomi st(0), st(1) -> 3.0 < 5.0 (CF=1)
		0xDF, 0xE9, // fucomip st(0), st(1) -> 3.0 < 5.0, pop
		0xDD, 0x43, 0x10, // fld qword [ebx+16] (QNaN)
		0xDB, 0xE9, // fucomi st(0), st(1) -> unordered (ZF=PF=CF=1, NO IE!)
		0xDF, 0xF1, // fcomip st(0), st(1) -> unordered + IE!
		0xDD, 0x03, // fld qword [ebx]
		0xDA, 0xE9, // fucompp
		0xDD, 0x03, // fld qword [ebx]
		0xDD, 0x43, 0x08, // fld qword [ebx+8]
		0xDE, 0xD9, // fcompp
		0xDF, 0xE0, // fnstsw ax
		0x0F, 0x0B,
	];
	assert_parity("x87_comi_fucompp", &code_comi, 32, &init);

	// MSVC _ftol2 style sequence: fnstcw, or 0xc00, fldcw, fistp, fldcw
	init.write_u64(0x4020, (-3.75f64).to_bits());
	let code_ftol = [
		0xDD, 0x43, 0x20, // fld qword [ebx+32] (-3.75)
		0xD9, 0x7B, 0x50, // fnstcw [ebx+80]
		0x0F, 0xB7, 0x43, 0x50, // movzx eax, word [ebx+80]
		0x0D, 0x00, 0x0C, 0x00, 0x00, // or eax, 0x0C00 (RZ)
		0x66, 0x89, 0x43, 0x52, // mov [ebx+82], ax
		0xD9, 0x6B, 0x52, // fldcw [ebx+82]
		0xDF, 0x7B, 0x58, // fistp qword [ebx+88] -> -3 (truncated, not -4!)
		0xD9, 0x6B, 0x50, // fldcw [ebx+80]
		0x0F, 0x0B,
	];
	let (_, mem_ftol, _) = assert_parity("x87_msvc_ftol", &code_ftol, 32, &init);
	assert_eq!(i64::from_le_bytes(mem_ftol[0x4058..0x4060].try_into().unwrap()), -3);
}

#[test]
fn x87_faults_exceptions_and_mmx_mix_parity() {
	// 1) CR0.TS -> #NM on fld1, fnstsw, fcomi
	let mut init_ts = InitState::default();
	init_ts.cr0_set = 1 << 3;
	let (_, _, ex) = assert_parity("x87_cr0_ts_fld1", &[0xD9, 0xE8, 0x0F, 0x0B], 32, &init_ts);
	assert_eq!(ex, Exit::Fault(7));
	let (_, _, ex) = assert_parity("x87_cr0_ts_fnstsw", &[0xDF, 0xE0, 0x0F, 0x0B], 32, &init_ts);
	assert_eq!(ex, Exit::Fault(7));
	let (_, _, ex) = assert_parity("x87_cr0_ts_fcomi", &[0xDB, 0xF1, 0x0F, 0x0B], 32, &init_ts);
	assert_eq!(ex, Exit::Fault(7));

	// 2) CR0.EM -> #NM on x87 (unlike MMX/SSE which raise #UD!)
	let mut init_em = InitState::default();
	init_em.cr0_set = 1 << 2;
	let (_, _, ex) = assert_parity("x87_cr0_em_fld1", &[0xD9, 0xE8, 0x0F, 0x0B], 32, &init_em);
	assert_eq!(ex, Exit::Fault(7));
	let (_, _, ex) = assert_parity("x87_cr0_em_fnstsw", &[0xDF, 0xE0, 0x0F, 0x0B], 32, &init_em);
	assert_eq!(ex, Exit::Fault(7));
	let (_, _, ex) = assert_parity("x87_cr0_em_fcomip", &[0xDF, 0xF1, 0x0F, 0x0B], 32, &init_em);
	assert_eq!(ex, Exit::Fault(7));

	// 3) Pending unmasked x87 exception: CR0.NE=1 -> #MF on waiting ops, NOT on fnstsw/fstsw/fnclex
	let mut init_mf = InitState::default();
	init_mf.cr0_set = 1 << 5; // CR0.NE
	init_mf.fpu_cw = 0x037B; // unmask ZE
	// fld1; fldz; fdivp st(1), st(0); fnstsw ax; fld1 -> #MF on final fld1!
	let code_mf = [0xD9, 0xE8, 0xD9, 0xEE, 0xDE, 0xF9, 0xDF, 0xE0, 0xD9, 0xE8, 0x0F, 0x0B];
	let (st_mf, _, ex_mf) = assert_parity("x87_pending_mf", &code_mf, 32, &init_mf);
	assert_eq!(ex_mf, Exit::Fault(16));
	assert_ne!(st_mf.fpu_sw & 0x84, 0);
	assert_ne!(st_mf.gpr[0] & 0x84, 0);

	// fnclex clears ES so subsequent fld1 succeeds
	let code_clex = [0xD9, 0xE8, 0xD9, 0xEE, 0xDE, 0xF9, 0xDB, 0xE2, 0xD9, 0xE8, 0x0F, 0x0B];
	let (_, _, ex_clex) = assert_parity("x87_fnclex_clears_mf", &code_clex, 32, &init_mf);
	assert_eq!(ex_clex, Exit::Fault(6));

	// 4) Unmasked IE on FSTP skips memory write and leaves stack unpopped; #PF on FSTP leaves FPU untouched
	let mut init_inv = InitState::default();
	init_inv.gpr[3] = 0x4000;
	init_inv.fpu_cw = 0x037E; // unmask IE
	init_inv.write_u64(0x4000, 0x1122_3344_5566_7788);
	// fstp qword [ebx] on empty stack -> IE unmasked, skips write!
	let (_, mem_inv, _) = assert_parity("x87_fstp_unmasked_ie", &[0xDD, 0x1B, 0x0F, 0x0B], 32, &init_inv);
	assert_eq!(u64::from_le_bytes(mem_inv[0x4000..0x4008].try_into().unwrap()), 0x1122_3344_5566_7788);

	// #PF on FSTP tbyte [0xFFF8] (crosses past 64 KiB RAM end) must not modify FPU state
	let mut init_pf = InitState::default();
	init_pf.gpr[3] = 0xFFF8;
	let (_, _, ex_pf) = assert_parity("x87_fstp_m80_pf", &[0xD9, 0xE8, 0xDB, 0x3B, 0x0F, 0x0B], 32, &init_pf);
	assert_eq!(ex_pf, Exit::Fault(14));

	// 5) Mixed MMX + x87 in one block (x87 -> MMX -> x87)
	let mut init_mix = InitState::default();
	init_mix.mmx[0] = 10;
	init_mix.mmx[1] = 20;
	init_mix.fpu_se = [0x3FFF; 8];
	let code_mix = [
		0xD9, 0xE8, // fld1
		0x0F, 0xFC, 0xC1, // paddb mm0, mm1 (sets top=0, tag=0, st[0].se=0xFFFF)
		0x0F, 0x77, // emms
		0xD9, 0xE8, // fld1
		0xD9, 0xE8, // fld1
		0xDE, 0xC1, // faddp st(1), st(0)
		0x0F, 0x0B, // ud2
	];
	assert_parity("x87_mmx_mix", &code_mix, 64, &init_mix);
}

#[test]
fn x87_stack_edge_cases_denormals_and_wait_parity() {
	// 1) Stack overflow on fld1 / fldz (masked vs unmasked IE)
	let mut init_ovf = InitState::default();
	init_ovf.fpu_tag = 0; // all 8 slots full
	init_ovf.fpu_se = [0x3FFF; 8];
	assert_parity("x87_fld1_ovf_masked", &[0xD9, 0xE8, 0xD9, 0xEE, 0x0F, 0x0B], 32, &init_ovf);
	init_ovf.fpu_cw = 0x037E; // unmask IE
	assert_parity("x87_fld1_ovf_unmasked", &[0xD9, 0xE8, 0x0F, 0x0B], 32, &init_ovf);

	// 2) Stack underflow on fchs, fabs, fxch, fst st(1), fcom, fcomi (masked vs unmasked)
	let init_empty = InitState::default();
	assert_parity("x87_underflow_masked", &[0xD9, 0xE0, 0xD9, 0xE1, 0xD9, 0xC9, 0xDD, 0xD1, 0xD8, 0xD1, 0xDB, 0xF1, 0x0F, 0x0B], 32, &init_empty);
	let mut init_empty_unmasked = InitState::default();
	init_empty_unmasked.fpu_cw = 0x037E;
	assert_parity("x87_fcomi_underflow_unmasked", &[0xDB, 0xF1, 0x0F, 0x0B], 32, &init_empty_unmasked);

	// 3) Denormal m32fp/m64fp/m80fp and SNaN loads
	let mut init_den = InitState::default();
	init_den.gpr[3] = 0x4000;
	init_den.write_u32(0x4000, 0x0000_0001); // f32 min subnormal
	init_den.write_u64(0x4008, 0x0000_0000_0000_0001); // f64 min subnormal
	init_den.write_bytes(0x4010, &[1, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // f80 denormal
	init_den.write_u64(0x4020, 0x7FF0_0000_0000_0001); // f64 SNaN
	let code_den = [
		0xD9, 0x03, // fld dword [ebx]
		0xDD, 0x43, 0x08, // fld qword [ebx+8]
		0xDB, 0x6B, 0x10, // fld tbyte [ebx+16]
		0xDD, 0x43, 0x20, // fld qword [ebx+32] (SNaN)
		0xD9, 0x5B, 0x40, // fstp dword [ebx+64]
		0xDD, 0x5B, 0x48, // fstp qword [ebx+72]
		0xD9, 0x5B, 0x50, // fstp dword [ebx+80] (tiny f64 subnormal -> f32 underflow UE|PE!)
		0x0F, 0x0B,
	];
	assert_parity("x87_denormals_and_snan", &code_den, 32, &init_den);

	// 4) WAIT (0x9B) fault matrix
	let mut init_wait = InitState::default();
	init_wait.cr0_set = 1 << 3; // TS=1, MP=0 -> no #NM on WAIT!
	let (_, _, ex) = assert_parity("x87_wait_ts_no_mp", &[0x9B, 0x0F, 0x0B], 32, &init_wait);
	assert_eq!(ex, Exit::Fault(6));

	init_wait.cr0_set = (1 << 3) | (1 << 1); // TS=1, MP=1 -> #NM on WAIT!
	let (_, _, ex) = assert_parity("x87_wait_ts_mp", &[0x9B, 0x0F, 0x0B], 32, &init_wait);
	assert_eq!(ex, Exit::Fault(7));

	let mut init_wait_em = InitState::default();
	init_wait_em.cr0_set = 1 << 2; // EM=1 -> no #NM on WAIT!
	let (_, _, ex) = assert_parity("x87_wait_em", &[0x9B, 0x0F, 0x0B], 32, &init_wait_em);
	assert_eq!(ex, Exit::Fault(6));

	let mut init_wait_mf = InitState::default();
	init_wait_mf.cr0_set = 1 << 5; // NE=1
	init_wait_mf.fpu_sw = 0x80;
	let (_, _, ex) = assert_parity("x87_wait_mf", &[0x9B, 0x0F, 0x0B], 32, &init_wait_mf);
	assert_eq!(ex, Exit::Fault(16));
}

#[test]
fn x87_wince700_math_ops_parity() {
	let supported_cases: &[(&str, &[u8])] = &[
		("fldl2t", &[0xD9, 0xE9]),
		("fldl2e", &[0xD9, 0xEA]),
		("fldpi", &[0xD9, 0xEB]),
		("fldlg2", &[0xD9, 0xEC]),
		("fldln2", &[0xD9, 0xED]),
		("ftst", &[0xD9, 0xE4]),
		("fxam", &[0xD9, 0xE5]),
		("fsqrt", &[0xD9, 0xFA]),
		("frndint", &[0xD9, 0xFC]),
		("fiadd m16", &[0xDE, 0x03]),
		("fiadd m32", &[0xDA, 0x03]),
		("fisub m16", &[0xDE, 0x23]),
		("fisub m32", &[0xDA, 0x23]),
		("fisubr m16", &[0xDE, 0x2B]),
		("fisubr m32", &[0xDA, 0x2B]),
		("fimul m16", &[0xDE, 0x0B]),
		("fimul m32", &[0xDA, 0x0B]),
		("fidiv m16", &[0xDE, 0x33]),
		("fidiv m32", &[0xDA, 0x33]),
		("fidivr m16", &[0xDE, 0x3B]),
		("fidivr m32", &[0xDA, 0x3B]),
		("fidiv dword [eax+0x10]", &[0xDA, 0x70, 0x10]),
		("fimul dword [ebp+0x8]", &[0xDA, 0x4D, 0x08]),
	];
	for &(name, bytes) in supported_cases {
		assert!(supports(bytes, 32, false), "expected 32-bit support for {name}");
	}

	// 1) Extra x87 constants across all 4 rounding modes (RN, RD, RU, RZ)
	for rc in 0u16..4 {
		let mut init = InitState::default();
		init.fpu_cw = 0x037F | (rc << 10);
		assert_parity(
			&format!("x87_consts_rc{rc}"),
			&[0xD9, 0xE9, 0xD9, 0xEA, 0xD9, 0xEB, 0xD9, 0xEC, 0xD9, 0xED, 0x0F, 0x0B],
			32,
			&init,
		);
	}
	let mut init_ovf = InitState::default();
	init_ovf.fpu_tag = 0;
	init_ovf.fpu_se = [0x3FFF; 8];
	assert_parity("x87_fldl2e_ovf_masked", &[0xD9, 0xEA, 0x0F, 0x0B], 32, &init_ovf);
	init_ovf.fpu_cw = 0x037E;
	assert_parity("x87_fldl2e_ovf_unmasked", &[0xD9, 0xEA, 0x0F, 0x0B], 32, &init_ovf);

	// 2) FXAM and FTST across zero, normal, inf, NaN, denormal, empty
	let fxam_vals: &[(u64, u16)] = &[
		(0, 0x0000),
		(0, 0x8000),
		(0xA000_0000_0000_0000, 0x4000),
		(0xA000_0000_0000_0000, 0xC000),
		(1u64 << 63, 0x7FFF),
		(1u64 << 63, 0xFFFF),
		(0xC000_0000_0000_0000, 0x7FFF),
		(1, 0x0000),
	];
	for (idx, &(m, se)) in fxam_vals.iter().enumerate() {
		let mut init = InitState::default();
		init.mmx[0] = m;
		init.fpu_se[0] = se;
		init.fpu_tag = 0xFFFC;
		assert_parity(&format!("x87_fxam_{idx}"), &[0xD9, 0xE5, 0xD9, 0xE4, 0x0F, 0x0B], 32, &init);
	}
	assert_parity("x87_fxam_ftst_empty_masked", &[0xD9, 0xE5, 0xD9, 0xE4, 0x0F, 0x0B], 32, &InitState::default());
	let mut init_ftst_unm = InitState::default();
	init_ftst_unm.fpu_cw = 0x037E;
	assert_parity("x87_ftst_empty_unmasked", &[0xD9, 0xE4, 0x0F, 0x0B], 32, &init_ftst_unm);

	// 3) FRNDINT across all 4 rounding modes + special values
	let rnd_vals: &[(u64, u16)] = &[
		(0xA000_0000_0000_0000, 0x4000), // +2.5
		(0xE000_0000_0000_0000, 0x4000), // +3.5
		(0xA000_0000_0000_0000, 0xC000), // -2.5
		(0x8000_0000_0000_0000, 0xBFFD), // -0.25
		(0, 0x8000),                     // -0.0
		(1u64 << 63, 0x7FFF),            // +inf
		(1, 0x0000),                     // denormal
		(0x8000_0000_0000_0001, 0x7FFF), // SNaN
	];
	for rc in 0u16..4 {
		for (idx, &(m, se)) in rnd_vals.iter().enumerate() {
			let mut init = InitState::default();
			init.fpu_cw = 0x037F | (rc << 10);
			init.mmx[0] = m;
			init.fpu_se[0] = se;
			init.fpu_tag = 0xFFFC;
			assert_parity(&format!("x87_frndint_rc{rc}_{idx}"), &[0xD9, 0xFC, 0x0F, 0x0B], 32, &init);
		}
	}
	assert_parity("x87_frndint_empty", &[0xD9, 0xFC, 0x0F, 0x0B], 32, &InitState::default());

	// 4) FSQRT across zero, positive, negative, inf, denormal, SNaN, empty
	let sqrt_vals: &[(u64, u16)] = &[
		(0, 0x0000),
		(0, 0x8000),
		(1u64 << 63, 0x4000),            // 2.0
		(0x9000_0000_0000_0000, 0x4002), // 9.0
		(1u64 << 63, 0xBFFF),            // -1.0
		(1u64 << 63, 0x7FFF),            // +inf
		(1, 0x0000),                     // denormal
		(0x8000_0000_0000_0001, 0x7FFF), // SNaN
	];
	for (idx, &(m, se)) in sqrt_vals.iter().enumerate() {
		let mut init = InitState::default();
		init.mmx[0] = m;
		init.fpu_se[0] = se;
		init.fpu_tag = 0xFFFC;
		assert_parity(&format!("x87_fsqrt_{idx}"), &[0xD9, 0xFA, 0x0F, 0x0B], 32, &init);
	}
	let mut init_sq_unm = InitState::default();
	init_sq_unm.fpu_cw = 0x037E;
	init_sq_unm.mmx[0] = 1u64 << 63;
	init_sq_unm.fpu_se[0] = 0xBFFF;
	init_sq_unm.fpu_tag = 0xFFFC;
	assert_parity("x87_fsqrt_neg_unmasked", &[0xD9, 0xFA, 0x0F, 0x0B], 32, &init_sq_unm);

	// 5) Integer memory binops (m16int and m32int), including wince700 encodings and div-by-zero
	let mut init_int = InitState::default();
	init_int.gpr[3] = 0x4000;
	init_int.gpr[0] = 0x4010;
	init_int.gpr[5] = 0x4020;
	init_int.write_u16(0x4000, (-7i16) as u16);
	init_int.write_u32(0x4004, 13u32);
	init_int.write_u32(0x4008, 0u32);
	init_int.write_u32(0x4020, 5u32);
	init_int.write_u32(0x4028, (-3i32) as u32);
	let code_int = [
		0xD9, 0xE8, // fld1
		0xDE, 0x03, // fiadd word [ebx] (-7 -> -6)
		0xDA, 0x43, 0x04, // fiadd dword [ebx+4] (+13 -> 7)
		0xDE, 0x23, // fisub word [ebx] (-(-7) -> 14)
		0xDA, 0x63, 0x04, // fisub dword [ebx+4] (-13 -> 1)
		0xDE, 0x2B, // fisubr word [ebx] (-7-1 -> -8)
		0xDA, 0x6B, 0x04, // fisubr dword [ebx+4] (13-(-8) -> 21)
		0xDE, 0x0B, // fimul word [ebx] (*-7 -> -147)
		0xDA, 0x4D, 0x08, // fimul dword [ebp+8] (*-3 -> 441)
		0xDE, 0x33, // fidiv word [ebx] (/-7 -> -63)
		0xDA, 0x70, 0x10, // fidiv dword [eax+0x10] (/5 -> -12.6)
		0xDE, 0x3B, // fidivr word [ebx] (-7/-12.6)
		0xDA, 0x7B, 0x04, // fidivr dword [ebx+4]
		0xDA, 0x73, 0x08, // fidiv dword [ebx+8] (/0 -> ZE)
		0x0F, 0x0B,
	];
	assert_parity("x87_int_binops_m16_m32", &code_int, 32, &init_int);
}

#[test]
fn x87_wince700_trans_ops_parity() {
	for &(name, bytes) in &[("fscale", &[0xD9u8, 0xFD][..]), ("f2xm1", &[0xD9, 0xF0][..]), ("fyl2x", &[0xD9, 0xF1][..])] {
		assert!(supports(bytes, 32, false), "expected 32-bit support for {name}");
	}

	// 1) FSCALE (st(0) * 2^trunc(st(1)))
	let scale_cases: &[(u64, u16, u64, u16)] = &[
		(0xC000_0000_0000_0000, 0x3FFF, 0xC000_0000_0000_0000, 0x4000), // 1.5, 3.0 -> 12.0
		(0x8000_0000_0000_0000, 0x4001, 0xC000_0000_0000_0000, 0xC000), // 4.0, -3.0 -> 0.5
		(0x8000_0000_0000_0000, 0x4000, 0xC000_0000_0000_0000, 0x3FFF), // 2.0, 1.5 -> 4.0
		(0, 0x0000, 1u64 << 63, 0x7FFF),                                 // +0, +inf -> IE
		(1u64 << 63, 0x7FFF, 1u64 << 63, 0xFFFF),                        // +inf, -inf -> IE
		(0x8000_0000_0000_0000, 0x4000, 1u64 << 63, 0xFFFF),             // 2.0, -inf -> +0
		(1u64 << 63, 0x3FFF, 1u64 << 63, 0x4020),                        // overflow -> +inf
		(1, 0x0000, 1u64 << 63, 0x4000),                                 // denormal
		(0x8000_0000_0000_0001, 0x7FFF, 1u64 << 63, 0x3FFF),             // SNaN
	];
	for (idx, &(m0, se0, m1, se1)) in scale_cases.iter().enumerate() {
		let mut init = InitState::default();
		init.mmx[0] = m0;
		init.fpu_se[0] = se0;
		init.mmx[1] = m1;
		init.fpu_se[1] = se1;
		init.fpu_tag = 0xFFF0;
		assert_parity(&format!("x87_fscale_{idx}"), &[0xD9, 0xFD, 0x0F, 0x0B], 32, &init);
	}
	assert_parity("x87_fscale_empty", &[0xD9, 0xFD, 0x0F, 0x0B], 32, &InitState::default());

	// 2) F2XM1 (2^st(0) - 1 for -1 <= x <= 1; out-of-range leaves st(0) unchanged)
	let f2x_cases: &[(u64, u16)] = &[
		(1u64 << 63, 0xBFFF),            // -1.0
		(1u64 << 63, 0xBFFE),            // -0.5
		(0, 0x8000),                     // -0.0
		(0, 0x0000),                     // +0.0
		(1u64 << 63, 0x3FFE),            // +0.5
		(1u64 << 63, 0x3FFF),            // +1.0
		(1u64 << 63, 0x4000),            // +2.0 (out of range -> unchanged)
		(1u64 << 63, 0xFFFF),            // -inf -> -1.0
		(1u64 << 63, 0x7FFF),            // +inf -> +inf
		(1, 0x0000),                     // denormal
		(0x8000_0000_0000_0001, 0x7FFF), // SNaN
	];
	for (idx, &(m0, se0)) in f2x_cases.iter().enumerate() {
		let mut init = InitState::default();
		init.mmx[0] = m0;
		init.fpu_se[0] = se0;
		init.fpu_tag = 0xFFFC;
		assert_parity(&format!("x87_f2xm1_{idx}"), &[0xD9, 0xF0, 0x0F, 0x0B], 32, &init);
	}
	assert_parity("x87_f2xm1_empty", &[0xD9, 0xF0, 0x0F, 0x0B], 32, &InitState::default());

	// 3) FYL2X (st(1) * log2(st(0)), then pop)
	let yl2x_cases: &[(u64, u16, u64, u16)] = &[
		(1u64 << 63, 0x4000, 1u64 << 63, 0x3FFF),            // x=2.0, y=1.0 -> 1.0
		(1u64 << 63, 0x4002, 0xA000_0000_0000_0000, 0x4000), // x=8.0, y=2.5 -> 7.5
		(0, 0x0000, 1u64 << 63, 0x3FFF),                     // x=0.0, y=1.0 -> -inf (ZE)
		(0, 0x8000, 1u64 << 63, 0xBFFF),                     // x=-0.0, y=-1.0 -> +inf (ZE)
		(0, 0x0000, 0, 0x0000),                              // x=0.0, y=0.0 -> IE
		(1u64 << 63, 0xC000, 1u64 << 63, 0x3FFF),            // x=-2.0, y=1.0 -> IE
		(1u64 << 63, 0x3FFF, 1u64 << 63, 0x7FFF),            // x=1.0, y=+inf -> IE
		(1u64 << 63, 0x7FFF, 0, 0x0000),                     // x=+inf, y=0.0 -> IE
		(0x8000_0000_0000_0001, 0x7FFF, 1u64 << 63, 0x3FFF), // SNaN
	];
	for (idx, &(m0, se0, m1, se1)) in yl2x_cases.iter().enumerate() {
		let mut init = InitState::default();
		init.mmx[0] = m0;
		init.fpu_se[0] = se0;
		init.mmx[1] = m1;
		init.fpu_se[1] = se1;
		init.fpu_tag = 0xFFF0;
		assert_parity(&format!("x87_fyl2x_{idx}"), &[0xD9, 0xF1, 0x0F, 0x0B], 32, &init);
	}
	let mut init_yl_unm = InitState::default();
	init_yl_unm.fpu_cw = 0x037E;
	init_yl_unm.mmx[0] = 1u64 << 63;
	init_yl_unm.fpu_se[0] = 0xC000;
	init_yl_unm.mmx[1] = 1u64 << 63;
	init_yl_unm.fpu_se[1] = 0x3FFF;
	init_yl_unm.fpu_tag = 0xFFF0;
	assert_parity("x87_fyl2x_neg_unmasked", &[0xD9, 0xF1, 0x0F, 0x0B], 32, &init_yl_unm);
	assert_parity("x87_fyl2x_empty", &[0xD9, 0xF1, 0x0F, 0x0B], 32, &InitState::default());
}
