//! Differential parity tests for SSE/SSE2 scalar FP, conversions, and packed integer/float ops
//! in vibe-jit against the vibe-cpu interpreter (when compiled with `--features vibe-cpu`) and
//! standalone invariants.

use std::ffi::c_void;

use vibe_jit::{supports, Exit, Jit, JitState, MemoryModel, Options, DF};

#[derive(Clone)]
struct InitState {
	gpr: [u64; 16],
	xmm: [u128; 16],
	ymmh: [u128; 16],
	rflags: u64,
	mxcsr: u32,
	xcr0: u64,
	cr0_set: u64,
	cr2: u64,
	cr3: u64,
	cr4_clear: u64,
	cpl: u8,
	mem_writes: Vec<(usize, Vec<u8>)>,
}

impl Default for InitState {
	fn default() -> Self {
		Self {
			gpr: [0; 16],
			xmm: [0; 16],
			ymmh: [0; 16],
			rflags: 0x202,
			mxcsr: 0x1F80,
			xcr0: 7,
			cr0_set: 0,
			cr2: 0,
			cr3: 0,
			cr4_clear: 0,
			cpl: 0,
			mem_writes: Vec::new(),
		}
	}
}

impl InitState {
	fn write_u32(&mut self, addr: usize, v: u32) {
		self.mem_writes.push((addr, v.to_le_bytes().to_vec()));
	}
	fn write_u64(&mut self, addr: usize, v: u64) {
		self.mem_writes.push((addr, v.to_le_bytes().to_vec()));
	}
	fn write_u128(&mut self, addr: usize, v: u128) {
		self.mem_writes.push((addr, v.to_le_bytes().to_vec()));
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
	st.xmm = init.xmm;
	st.ymmh = init.ymmh;
	st.rflags = init.rflags;
	st.mxcsr = init.mxcsr;
	st.xcr0 = init.xcr0;
	st.cr0 |= init.cr0_set;
	st.cr2 = init.cr2;
	st.cr3 = init.cr3;
	st.cr4 &= !init.cr4_clear;
	st.cpl = init.cpl as u32;
	st.budget = 128;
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
	cpu.fpu.xmm = init.xmm;
	cpu.fpu.ymmh = init.ymmh;
	cpu.rflags = init.rflags;
	cpu.fpu.mxcsr = init.mxcsr;
	cpu.sys.xcr0 = init.xcr0;
	cpu.sys.cr0 |= init.cr0_set;
	cpu.sys.cr2 = init.cr2;
	cpu.sys.cr3 = init.cr3;
	cpu.sys.cr4 &= !init.cr4_clear;
	cpu.sys.cpl = init.cpl;
	let mut bus = Flat(&mut mem);
	let mut fault = None;
	for _ in 0..128 {
		if let Err(f) = cpu.step(&mut bus) {
			fault = Some(f.vector);
			break;
		}
	}
	(cpu, mem, fault)
}

/// Runs `code` in vibe-jit (Flat and Callback models) and in vibe-cpu when `--features vibe-cpu`
/// is enabled, asserting bit-for-bit parity across GPRs, XMM0..15, RIP, RFLAGS and RAM.
fn assert_parity(label: &str, code: &[u8], mode: u32, init: &InitState) -> (JitState, Vec<u8>, Exit) {
	let (st_f, mem_f, exit_f) = run_jit(code, mode, init, MemoryModel::Flat);
	let (st_c, mem_c, exit_c) = run_jit(code, mode, init, MemoryModel::Callback);
	assert_eq!(exit_f, exit_c, "{label}: flat vs callback exit");
	assert_eq!(st_f.rip, st_c.rip, "{label}: flat vs callback rip");
	assert_eq!(st_f.flags(), st_c.flags(), "{label}: flat vs callback rflags");
	assert_eq!(st_f.gpr, st_c.gpr, "{label}: flat vs callback gpr");
	assert_eq!(st_f.xmm, st_c.xmm, "{label}: flat vs callback xmm");
	assert_eq!(st_f.ymmh, st_c.ymmh, "{label}: flat vs callback ymmh");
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
		assert_eq!(st_f.flags(), cpu.rflags, "{label}: rflags mismatch");
		assert_eq!(st_f.gpr, cpu.gpr, "{label}: gpr mismatch");
		for r in 0..16 {
			assert_eq!(st_f.xmm[r], cpu.fpu.xmm[r], "{label}: xmm{r} mismatch: jit={:#034x} cpu={:#034x}", st_f.xmm[r], cpu.fpu.xmm[r]);
			assert_eq!(st_f.ymmh[r], cpu.fpu.ymmh[r], "{label}: ymmh{r} mismatch: jit={:#034x} cpu={:#034x}", st_f.ymmh[r], cpu.fpu.ymmh[r]);
		}
		assert_eq!(mem_f, mem_i, "{label}: memory mismatch");
	}
	(st_f, mem_f, exit_f)
}

#[test]
fn movss_and_movsd_upper_lane_semantics_and_string_disambiguation() {
	let code = [
		0xF3, 0x0F, 0x10, 0xC1, // movss xmm0, xmm1
		0xF3, 0x0F, 0x10, 0x16, // movss xmm2, [rsi]
		0xF3, 0x0F, 0x11, 0x07, // movss [rdi], xmm0
		0xF2, 0x0F, 0x10, 0xDC, // movsd xmm3, xmm4
		0xF2, 0x0F, 0x10, 0x2B, // movsd xmm5, [rbx]
		0xF2, 0x0F, 0x11, 0x5D, 0x00, // movsd [rbp+0], xmm3
		0x0F, 0x0B, // ud2
	];
	let mut init = InitState::default();
	init.gpr[6] = 0x2001; // RSI unaligned
	init.gpr[7] = 0x2013; // RDI unaligned
	init.gpr[3] = 0x2025; // RBX unaligned
	init.gpr[5] = 0x2037; // RBP unaligned
	init.write_u32(0x2001, 0x3F80_0000);
	init.write_u64(0x2025, 0x4009_21FB_5444_2D18);
	init.xmm[0] = 0xAAAA_BBBB_CCCC_DDDD_1111_2222_3333_4444;
	init.xmm[1] = 0x9999_8888_7777_6666_5555_4444_DEAD_BEEF;
	init.xmm[2] = u128::MAX;
	init.xmm[3] = 0x1234_5678_9ABC_DEF0_0000_0000_0000_0001;
	init.xmm[4] = 0xFFFF_FFFF_FFFF_FFFF_CAFE_BABE_FEED_FACE;
	init.xmm[5] = u128::MAX;

	let (st, mem, exit) = assert_parity("movss_movsd_64", &code, 64, &init);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.xmm[0], 0xAAAA_BBBB_CCCC_DDDD_1111_2222_DEAD_BEEF);
	assert_eq!(st.xmm[2], 0x3F80_0000u128);
	assert_eq!(u32::from_le_bytes(mem[0x2013..0x2017].try_into().unwrap()), 0xDEAD_BEEF);
	assert_eq!(st.xmm[3], 0x1234_5678_9ABC_DEF0_CAFE_BABE_FEED_FACE);
	assert_eq!(st.xmm[5], 0x4009_21FB_5444_2D18u128);
	assert_eq!(u64::from_le_bytes(mem[0x2037..0x203F].try_into().unwrap()), 0xCAFE_BABE_FEED_FACE);

	// String MOVSD (0xA5) in 32-bit mode must still act as a string op, not SSE2 MOVSD
	let mut str_init = InitState::default();
	str_init.gpr[6] = 0x2000; // ESI
	str_init.gpr[7] = 0x2100; // EDI
	str_init.rflags &= !DF;
	str_init.write_u32(0x2000, 0x1122_3344);
	let (st_s, mem_s, exit_s) = assert_parity("string_movsd_32", &[0xA5, 0x0F, 0x0B], 32, &str_init);
	assert_eq!(exit_s, Exit::Fault(6));
	assert_eq!(st_s.gpr[6], 0x2004);
	assert_eq!(st_s.gpr[7], 0x2104);
	assert_eq!(u32::from_le_bytes(mem_s[0x2100..0x2104].try_into().unwrap()), 0x1122_3344);
}

#[test]
fn scalar_fp_arith_sqrt_min_max_edge_cases() {
	let code_ss = [
		0xF3, 0x0F, 0x58, 0xC1, // addss xmm0, xmm1
		0xF3, 0x0F, 0x5C, 0xCA, // subss xmm1, xmm2
		0xF3, 0x0F, 0x59, 0x16, // mulss xmm2, [rsi]
		0xF3, 0x0F, 0x5E, 0xDC, // divss xmm3, xmm4
		0xF3, 0x0F, 0x51, 0xE5, // sqrtss xmm4, xmm5
		0xF3, 0x0F, 0x5D, 0xEE, // minss xmm5, xmm6
		0xF3, 0x0F, 0x5F, 0xF7, // maxss xmm6, xmm7
		0xF3, 0x45, 0x0F, 0x5D, 0xC1, // minss xmm8, xmm9 (NaN in xmm9)
		0xF3, 0x45, 0x0F, 0x5F, 0xCA, // maxss xmm9, xmm10 (NaN in xmm9)
		0xF3, 0x45, 0x0F, 0x5D, 0xDC, // minss xmm11, xmm12 (+0.0 vs -0.0)
		0xF3, 0x45, 0x0F, 0x5F, 0xEC, // maxss xmm13, xmm12 (-0.0 vs +0.0)
		0xF3, 0x45, 0x0F, 0x51, 0xF7, // sqrtss xmm14, xmm15 (sqrt(-1.0) -> QNaN indefinite)
		0x0F, 0x0B, // ud2
	];
	let mut init = InitState::default();
	init.gpr[6] = 0x2000;
	init.write_u32(0x2000, (-2.5f32).to_bits());
	let hi = 0xDEAD_BEEF_CAFE_BABE_1234_5678_0000_0000u128;
	init.xmm[0] = hi | (1.5f32.to_bits() as u128);
	init.xmm[1] = hi | (2.25f32.to_bits() as u128);
	init.xmm[2] = hi | (4.0f32.to_bits() as u128);
	init.xmm[3] = hi | (10.0f32.to_bits() as u128);
	init.xmm[4] = hi | (3.0f32.to_bits() as u128);
	init.xmm[5] = hi | (9.0f32.to_bits() as u128);
	init.xmm[6] = hi | ((-4.5f32).to_bits() as u128);
	init.xmm[7] = hi | (12.0f32.to_bits() as u128);
	init.xmm[8] = hi | (5.0f32.to_bits() as u128);
	init.xmm[9] = hi | 0x7F81_2345u128; // SNaN payload
	init.xmm[10] = hi | (7.0f32.to_bits() as u128);
	init.xmm[11] = hi | (0.0f32.to_bits() as u128);
	init.xmm[12] = hi | ((-0.0f32).to_bits() as u128);
	init.xmm[13] = hi | (0.0f32.to_bits() as u128);
	init.xmm[14] = hi | (1.0f32.to_bits() as u128);
	init.xmm[15] = (-1.0f32).to_bits() as u128;

	let (st, _, exit) = assert_parity("scalar_fp_ss", &code_ss, 64, &init);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.xmm[0] as u32, (1.5f32 + 2.25f32).to_bits());
	assert_eq!(st.xmm[0] >> 32, 0xDEAD_BEEF_CAFE_BABE_1234_5678u128);
	assert_eq!(st.xmm[8] as u32, 0x7F81_2345);
	assert_eq!(st.xmm[9] as u32, 7.0f32.to_bits());
	assert_eq!(st.xmm[11] as u32, (-0.0f32).to_bits());
	assert_eq!(st.xmm[14] as u32, 0xFFC0_0000);

	// Double-precision scalar ops (*sd)
	let code_sd = [
		0xF2, 0x0F, 0x58, 0xC1, // addsd xmm0, xmm1
		0xF2, 0x0F, 0x5C, 0xCA, // subsd xmm1, xmm2
		0xF2, 0x0F, 0x59, 0x16, // mulsd xmm2, [rsi]
		0xF2, 0x0F, 0x5E, 0xDC, // divsd xmm3, xmm4
		0xF2, 0x0F, 0x51, 0xE5, // sqrtsd xmm4, xmm5
		0xF2, 0x0F, 0x5D, 0xEE, // minsd xmm5, xmm6
		0xF2, 0x0F, 0x5F, 0xF7, // maxsd xmm6, xmm7
		0xF2, 0x45, 0x0F, 0x5D, 0xC1, // minsd xmm8, xmm9 (NaN in xmm9)
		0xF2, 0x45, 0x0F, 0x5F, 0xCA, // maxsd xmm9, xmm10 (NaN in xmm9)
		0xF2, 0x45, 0x0F, 0x5D, 0xDC, // minsd xmm11, xmm12 (+0.0 vs -0.0)
		0x0F, 0x0B, // ud2
	];
	let mut init_d = InitState::default();
	init_d.gpr[6] = 0x2000;
	init_d.write_u64(0x2000, 0.5f64.to_bits());
	let hi_d = 0xABCD_EF01_2345_6789u128 << 64;
	init_d.xmm[0] = hi_d | (1.25f64.to_bits() as u128);
	init_d.xmm[1] = hi_d | (3.5f64.to_bits() as u128);
	init_d.xmm[2] = hi_d | (7.0f64.to_bits() as u128);
	init_d.xmm[3] = hi_d | (1.0f64.to_bits() as u128);
	init_d.xmm[4] = hi_d | (0.0f64.to_bits() as u128);
	init_d.xmm[5] = hi_d | (25.0f64.to_bits() as u128);
	init_d.xmm[6] = hi_d | (4.0f64.to_bits() as u128);
	init_d.xmm[7] = hi_d | (99.0f64.to_bits() as u128);
	init_d.xmm[8] = hi_d | (1.0f64.to_bits() as u128);
	init_d.xmm[9] = hi_d | 0x7FF0_0000_0000_1234u128; // SNaN f64
	init_d.xmm[10] = hi_d | (2.0f64.to_bits() as u128);
	init_d.xmm[11] = hi_d | (0.0f64.to_bits() as u128);
	init_d.xmm[12] = hi_d | ((-0.0f64).to_bits() as u128);
	let (st_d, _, exit_d) = assert_parity("scalar_fp_sd", &code_sd, 64, &init_d);
	assert_eq!(exit_d, Exit::Fault(6));
	assert_eq!(st_d.xmm[3] as u64, f64::INFINITY.to_bits());
	assert_eq!((st_d.xmm[3] >> 64) as u64, 0xABCD_EF01_2345_6789);
}

#[test]
fn scalar_fp_conversions_and_overflow_sentinels() {
	let code = [
		0xF3, 0x0F, 0x5A, 0xC1, // cvtss2sd xmm0, xmm1
		0xF2, 0x0F, 0x5A, 0xCA, // cvtsd2ss xmm1, xmm2
		0xF3, 0x0F, 0x2A, 0xD0, // cvtsi2ss xmm2, eax
		0xF2, 0x48, 0x0F, 0x2A, 0xDB, // cvtsi2sd xmm3, rbx
		0xF3, 0x0F, 0x2C, 0xC9, // cvttss2si ecx, xmm1
		0xF2, 0x48, 0x0F, 0x2C, 0xD3, // cvttsd2si rdx, xmm3
		0xF3, 0x0F, 0x2C, 0x36, // cvttss2si esi, [rsi] (overflow -> 0x8000_0000)
		0xF2, 0x48, 0x0F, 0x2C, 0x3F, // cvttsd2si rdi, [rdi] (NaN -> 0x8000_0000_0000_0000)
		0xF2, 0x44, 0x0F, 0x2C, 0xC4, // cvttsd2si r8d, xmm4 (-2147483648.75 -> 0x8000_0000)
		0xF2, 0x44, 0x0F, 0x2C, 0xCD, // cvttsd2si r9d, xmm5 (-2147483649.0 -> 0x8000_0000)
		0xF3, 0x4C, 0x0F, 0x2C, 0xD6, // cvttss2si r10, xmm6 (2^63 -> 0x8000_0000_0000_0000)
		0xF2, 0x4C, 0x0F, 0x2C, 0xDF, // cvttsd2si r11, xmm7 (-2^63 -> 0x8000_0000_0000_0000)
		0xF2, 0x4D, 0x0F, 0x2C, 0xE0, // cvttsd2si r12, xmm8 (2^63 -> 0x8000_0000_0000_0000)
		0x0F, 0x0B, // ud2
	];
	let mut init = InitState::default();
	init.gpr[0] = 0xFFFF_FFFF_FFFF_FF9Cu64; // EAX = -100
	init.gpr[3] = (-1_000_000_000_000i64) as u64; // RBX
	init.gpr[1] = 0xDEAD_BEEF_0000_0000; // ECX upper bits check
	init.gpr[6] = 0x2000;
	init.gpr[7] = 0x2010;
	init.write_u32(0x2000, 2147483648.0f32.to_bits());
	init.write_u64(0x2010, f64::NAN.to_bits());
	let hi = 0x1122_3344_5566_7788_0000_0000_0000_0000u128;
	init.xmm[0] = hi | 0x1234_5678_1234_5678u128;
	init.xmm[1] = hi | (12.75f32.to_bits() as u128);
	init.xmm[2] = hi | ((-42.9f64).to_bits() as u128);
	init.xmm[3] = hi;
	init.xmm[4] = (-2147483648.75f64).to_bits() as u128;
	init.xmm[5] = (-2147483649.0f64).to_bits() as u128;
	init.xmm[6] = 9223372036854775808.0f32.to_bits() as u128;
	init.xmm[7] = (-9223372036854775808.0f64).to_bits() as u128;
	init.xmm[8] = 9223372036854775808.0f64.to_bits() as u128;

	let (st, _, exit) = assert_parity("scalar_cvt", &code, 64, &init);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[1], (-42i32 as u32) as u64);
	assert_eq!(st.gpr[2], (-1_000_000_000_000i64) as u64);
	assert_eq!(st.gpr[6], 0x8000_0000);
	assert_eq!(st.gpr[7], 0x8000_0000_0000_0000);
	assert_eq!(st.gpr[8], 0x8000_0000);
	assert_eq!(st.gpr[9], 0x8000_0000);
	assert_eq!(st.gpr[10], 0x8000_0000_0000_0000);
	assert_eq!(st.gpr[11], 0x8000_0000_0000_0000);
	assert_eq!(st.gpr[12], 0x8000_0000_0000_0000);
}

#[test]
fn packed_sse2_integer_compare_arith_shuffle_unpack() {
	let code = [
		0x66, 0x0F, 0x74, 0xC1, // pcmpeqb xmm0, xmm1
		0x66, 0x0F, 0xD7, 0xC0, // pmovmskb eax, xmm0
		0x66, 0x0F, 0x75, 0xCB, // pcmpeqw xmm1, xmm3
		0x66, 0x0F, 0x76, 0xD3, // pcmpeqd xmm2, xmm3
		0x66, 0x0F, 0xFC, 0xC3, // paddb xmm0, xmm3
		0x66, 0x0F, 0xFD, 0xCB, // paddw xmm1, xmm3
		0x66, 0x0F, 0xFE, 0xD3, // paddd xmm2, xmm3
		0x66, 0x0F, 0xD4, 0xDC, // paddq xmm3, xmm4
		0x66, 0x0F, 0xF8, 0xE5, // psubb xmm4, xmm5
		0x66, 0x0F, 0xF9, 0xEE, // psubw xmm5, xmm6
		0x66, 0x0F, 0xFA, 0xF7, // psubd xmm6, xmm7
		0x66, 0x45, 0x0F, 0xFB, 0xC1, // psubq xmm8, xmm9
		0x66, 0x45, 0x0F, 0xD5, 0xCA, // pmullw xmm9, xmm10
		0x66, 0x45, 0x0F, 0x70, 0xD3, 0x1B, // pshufd xmm10, xmm11, 0x1B
		0x66, 0x45, 0x0F, 0x60, 0xDC, // punpcklbw xmm11, xmm12
		0x66, 0x45, 0x0F, 0x68, 0xE5, // punpckhbw xmm12, xmm13
		0x66, 0x45, 0x0F, 0x61, 0xEE, // punpcklwd xmm13, xmm14
		0x66, 0x45, 0x0F, 0x69, 0xF7, // punpckhwd xmm14, xmm15
		0x66, 0x0F, 0x62, 0x06, // punpckldq xmm0, [rsi]
		0x66, 0x0F, 0x6A, 0x0E, // punpckhdq xmm1, [rsi]
		0x66, 0x0F, 0x6C, 0x16, // punpcklqdq xmm2, [rsi]
		0x66, 0x0F, 0x6D, 0x1E, // punpckhqdq xmm3, [rsi]
		0x66, 0x48, 0x0F, 0xD7, 0xDA, // pmovmskb rbx, xmm2
		0x0F, 0x0B, // ud2
	];
	let mut init = InitState::default();
	init.gpr[6] = 0x2000; // 16-byte aligned
	init.gpr[3] = u64::MAX; // RBX upper bits check
	init.write_u128(0x2000, 0x0F1E_2D3C_4B5A_6978_8796_A5B4_C3D2_E1F0);
	for i in 0..16 {
		init.xmm[i] = ((i as u128 + 1).wrapping_mul(0x1122_3344_5566_7788_99AA_BBCC_DDEE_FF01)).wrapping_add(i as u128);
	}
	init.xmm[0] = 0x00FF_1234_5678_9ABC_DEF0_1122_3344_5566;
	init.xmm[1] = 0x0000_1200_5678_9A00_DEF0_1100_3344_5500;

	let (st, _, exit) = assert_parity("packed_sse2_int", &code, 64, &init);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[0] & 0xFFFF, 0xAEEE);
	assert_eq!(st.gpr[3] >> 16, 0); // pmovmskb rbx zero-extends to 64 bits
}

#[test]
fn packed_sse2_shifts_and_packed_fp() {
	let code = [
		0x66, 0x0F, 0x71, 0xF0, 0x05, // psllw xmm0, 5
		0x66, 0x0F, 0x71, 0xD1, 0x10, // psrlw xmm1, 16 (zero!)
		0x66, 0x0F, 0x71, 0xE2, 0x20, // psraw xmm2, 32 (sign-fill!)
		0x66, 0x0F, 0x72, 0xF3, 0x09, // pslld xmm3, 9
		0x66, 0x0F, 0x72, 0xD4, 0x20, // psrld xmm4, 32 (zero!)
		0x66, 0x0F, 0x72, 0xE5, 0xFF, // psrad xmm5, 255 (sign-fill!)
		0x66, 0x0F, 0x73, 0xF6, 0x11, // psllq xmm6, 17
		0x66, 0x0F, 0x73, 0xD7, 0x40, // psrlq xmm7, 64 (zero!)
		0x66, 0x45, 0x0F, 0xF1, 0xC1, // psllw xmm8, xmm9 (count = 3)
		0x66, 0x45, 0x0F, 0xE1, 0xCB, // psraw xmm9, xmm11 (count = 0x1_0000_0001 -> sign-fill!)
		0x66, 0x44, 0x0F, 0xD2, 0x16, // psrld xmm10, [rsi] (count = 4)
		0x0F, 0x58, 0xDF, // addps xmm3, xmm7
		0x0F, 0x5C, 0xDC, // subps xmm3, xmm4
		0x0F, 0x59, 0xDF, // mulps xmm3, xmm7
		0x0F, 0x5E, 0x16, // divps xmm2, [rsi]
		0x66, 0x0F, 0x58, 0xC1, // addpd xmm0, xmm1
		0x66, 0x0F, 0x5C, 0xC8, // subpd xmm1, xmm0
		0x66, 0x0F, 0x59, 0x16, // mulpd xmm2, [rsi]
		0x66, 0x0F, 0x5E, 0xCA, // divpd xmm1, xmm2
		0x0F, 0x0B, // ud2
	];
	let mut init = InitState::default();
	init.gpr[6] = 0x2000;
	// low qword = 4 (shift count), high qword = 2.0f64 (also valid f32/f64 lanes for divps/mulpd)
	init.write_u128(0x2000, ((2.0f64.to_bits() as u128) << 64) | 4u128);
	init.xmm[0] = (1.5f64.to_bits() as u128) | ((2.5f64.to_bits() as u128) << 64);
	init.xmm[1] = ((-3.5f64).to_bits() as u128) | ((4.5f64.to_bits() as u128) << 64);
	init.xmm[2] = 0x8001_0002_FFFF_7FFF_8000_1234_0001_FFFE;
	init.xmm[3] = 0x8000_0001_7FFF_FFFF_1234_5678_9ABC_DEF0;
	init.xmm[4] = 0x1234_5678_9ABC_DEF0_FEDC_BA98_7654_3210;
	init.xmm[5] = 0x8000_0000_7FFF_FFFF_FFFF_FFFF_0000_0001;
	init.xmm[6] = 0x1122_3344_5566_7788_99AA_BBCC_DDEE_FF00;
	init.xmm[7] = (1.0f32.to_bits() as u128)
		| ((2.0f32.to_bits() as u128) << 32)
		| ((3.0f32.to_bits() as u128) << 64)
		| ((4.0f32.to_bits() as u128) << 96);
	init.xmm[8] = 0x8001_7FFF_1234_ABCD_0000_FFFF_0001_8000;
	init.xmm[9] = 0xFFFF_0000_0000_0000_0000_0000_0000_0003; // low qword = 3
	init.xmm[10] = 0x8000_0000_1234_5678_FFFF_0000_0000_00FF;
	init.xmm[11] = 0x0000_0000_0000_0000_0000_0001_0000_0001; // low qword >= 16

	let (_, _, exit) = assert_parity("packed_shifts_and_fp", &code, 64, &init);
	assert_eq!(exit, Exit::Fault(6));
}

#[test]
fn alignment_faults_and_mmx_exclusion() {
	// Unaligned m128 on pcmpeqb raises #GP (13)
	let mut init = InitState::default();
	init.gpr[6] = 0x2008;
	let (_, _, exit) = assert_parity("pcmpeqb_unaligned_gp", &[0x66, 0x0F, 0x74, 0x06, 0x0F, 0x0B], 64, &init);
	assert_eq!(exit, Exit::Fault(13));

	// MMX and hot x87 instructions are supported by vibe-jit; transcendental x87 stays excluded
	assert!(supports(&[0x0F, 0xFE, 0xC1], 32, false)); // paddd mm0, mm1
	assert!(supports(&[0x0F, 0xD7, 0xC0], 32, false)); // pmovmskb eax, mm0
	assert!(supports(&[0x0F, 0x71, 0xF0, 0x01], 32, false)); // psllw mm0, 1
	assert!(supports(&[0xD9, 0xE8], 32, false)); // fld1 (x87)
	assert!(!supports(&[0xD9, 0xFE], 32, false)); // fsin (x87 transcendental stays excluded)
	assert!(supports(&[0xF2, 0x0F, 0x10, 0xC1], 64, false)); // movsd xmm0, xmm1
	assert!(supports(&[0xA5], 32, false)); // string movsd

	// Unaligned m128 succeeds when MXCSR.MM (bit 17) is set on AMD
	let mut mm_init = InitState::default();
	mm_init.gpr[6] = 0x2008;
	mm_init.mxcsr |= 1 << 17;
	mm_init.write_u128(0x2008, 0x0102_0304_0506_0708_090A_0B0C_0D0E_0F10);
	mm_init.xmm[0] = 0x0100_0300_0500_0700_0900_0B00_0D00_0F00;
	let (st_mm, _, exit_mm) = run_jit(&[0x66, 0x0F, 0x74, 0x06, 0x0F, 0x0B], 64, &mm_init, MemoryModel::Flat);
	assert_eq!(exit_mm, Exit::Fault(6));
	assert_eq!(st_mm.xmm[0], 0xFF00_FF00_FF00_FF00_FF00_FF00_FF00_FF00);

	// CR0.TS raises #NM (7); CR0.EM or !CR4.OSFXSR raises #UD (6)
	let mut ts_st = JitState::new(64);
	let mut mem = vec![0u8; 0x10000];
	mem[0x1000..0x1006].copy_from_slice(&[0xF3, 0x0F, 0x58, 0xC1, 0x0F, 0x0B]); // addss xmm0, xmm1; ud2
	ts_st.rip = 0x1000;
	ts_st.mem_base = mem.as_mut_ptr();
	ts_st.mem_size = mem.len() as u64;
	ts_st.budget = 16;
	ts_st.cr0 |= 1 << 3; // CR0.TS
	let mut jit = Jit::new(Options { memory: MemoryModel::Flat, ..Options::default() });
	assert_eq!(jit.run(&mut ts_st), Exit::Fault(7));

	ts_st.cr0 = (ts_st.cr0 & !(1 << 3)) | (1 << 2); // CR0.EM
	assert_eq!(jit.run(&mut ts_st), Exit::Fault(6));

	ts_st.cr0 &= !(1 << 2);
	ts_st.cr4 &= !(1 << 9); // !CR4.OSFXSR
	assert_eq!(jit.run(&mut ts_st), Exit::Fault(6));
}

#[test]
fn memory_operands_and_32bit_mode_parity() {
	// Memory-source forms for scalar FP, conversions, and packed SSE2 ops in 64-bit mode
	let code64 = [
		0xF3, 0x0F, 0x5A, 0x06, // cvtss2sd xmm0, [rsi]
		0xF2, 0x0F, 0x5A, 0x4E, 0x10, // cvtsd2ss xmm1, [rsi+16]
		0xF3, 0x0F, 0x2A, 0x56, 0x20, // cvtsi2ss xmm2, dword ptr [rsi+32]
		0xF2, 0x48, 0x0F, 0x2A, 0x5E, 0x28, // cvtsi2sd xmm3, qword ptr [rsi+40]
		0x66, 0x0F, 0xFE, 0x66, 0x30, // paddd xmm4, [rsi+48]
		0x66, 0x0F, 0xFA, 0x6E, 0x40, // psubd xmm5, [rsi+64]
		0x66, 0x0F, 0xD5, 0x76, 0x50, // pmullw xmm6, [rsi+80]
		0x66, 0x0F, 0x70, 0x7E, 0x60, 0xB1, // pshufd xmm7, [rsi+96], 0xB1
		0x66, 0x44, 0x0F, 0xE2, 0x46, 0x70, // psrad xmm8, [rsi+112]
		0x0F, 0x58, 0x46, 0x30, // addps xmm0, [rsi+48]
		0x66, 0x0F, 0x5C, 0x4E, 0x40, // subpd xmm1, [rsi+64]
		0x0F, 0x0B, // ud2
	];
	let mut init = InitState::default();
	init.gpr[6] = 0x2000; // RSI (16-byte aligned)
	init.write_u32(0x2000, (-3.25f32).to_bits());
	init.write_u64(0x2010, 125.5f64.to_bits());
	init.write_u32(0x2020, (-77i32) as u32);
	init.write_u64(0x2028, (-1234567890123i64) as u64);
	init.write_u128(
		0x2030,
		(1.0f32.to_bits() as u128)
			| ((2.0f32.to_bits() as u128) << 32)
			| ((3.0f32.to_bits() as u128) << 64)
			| ((4.0f32.to_bits() as u128) << 96),
	);
	init.write_u128(0x2040, (1.5f64.to_bits() as u128) | ((2.5f64.to_bits() as u128) << 64));
	init.write_u128(0x2050, 0x0002_0003_0004_0005_FFFF_FFFE_0010_0020);
	init.write_u128(0x2060, 0x1111_2222_3333_4444_5555_6666_7777_8888);
	init.write_u128(0x2070, 5u128);
	for i in 0..10 {
		init.xmm[i] = 0x1234_5678_9ABC_DEF0_0F1E_2D3C_4B5A_6978u128.wrapping_add(i as u128);
	}
	init.xmm[8] = 0x8000_0020_7FFF_FFF0_FFFF_FF00_0000_0100;
	let (_, _, exit) = assert_parity("memory_operands_64", &code64, 64, &init);
	assert_eq!(exit, Exit::Fault(6));

	// 32-bit mode parity check
	let code32 = [
		0xF3, 0x0F, 0x10, 0xC1, // movss xmm0, xmm1
		0xF2, 0x0F, 0x10, 0xD3, // movsd xmm2, xmm3
		0xF3, 0x0F, 0x58, 0xC2, // addss xmm0, xmm2
		0xF3, 0x0F, 0x2C, 0xC0, // cvttss2si eax, xmm0
		0x66, 0x0F, 0x74, 0xCB, // pcmpeqb xmm1, xmm3
		0x66, 0x0F, 0xD7, 0xCA, // pmovmskb ecx, xmm2
		0x66, 0x0F, 0x70, 0xD9, 0x4E, // pshufd xmm3, xmm1, 0x4E
		0x66, 0x0F, 0x60, 0xE5, // punpcklbw xmm4, xmm5
		0x66, 0x0F, 0x72, 0xF6, 0x03, // pslld xmm6, 3
		0x0F, 0x59, 0xF7, // mulps xmm6, xmm7
		0x0F, 0x0B, // ud2
	];
	let mut init32 = InitState::default();
	init32.xmm[0] = 0xAAAA_BBBB_CCCC_DDDD_0000_0000_0000_0000;
	init32.xmm[1] = 0x1122_3344_5566_7788_0000_0000_0000_0000 | (3.5f32.to_bits() as u128);
	init32.xmm[2] = 0x9988_7766_5544_3322_1100_FFEEDDCC_BBAAu128;
	init32.xmm[3] = 0x8000_8000_0000_0000_0000_0000_0000_0000 | (2.25f32.to_bits() as u128);
	init32.xmm[4] = 0x0102_0304_0506_0708_090A_0B0C_0D0E_0F10;
	init32.xmm[5] = 0x1112_1314_1516_1718_191A_1B1C_1D1E_1F20;
	init32.xmm[6] = 0x4000_0000_3F80_0000_0000_0001_FFFF_FFFF;
	init32.xmm[7] = (2.0f32.to_bits() as u128)
		| ((0.5f32.to_bits() as u128) << 32)
		| ((1.0f32.to_bits() as u128) << 64)
		| ((3.0f32.to_bits() as u128) << 96);
	let (_, _, exit32) = assert_parity("mode_32", &code32, 32, &init32);
	assert_eq!(exit32, Exit::Fault(6));
}

#[test]
fn vex_128_avx_ymmh_zeroing_moves_logic_int_fp_and_faults() {
	// 1) Moves and scalar/GPR transfers with selective ymmh zeroing
	let code_moves = [
		0xC5, 0xF8, 0x10, 0x06, // vmovups xmm0, [rsi] (unaligned!)
		0xC5, 0xF9, 0x10, 0xC8, // vmovupd xmm1, xmm0
		0xC5, 0xF8, 0x28, 0x17, // vmovaps xmm2, [rdi] (aligned)
		0xC5, 0xF9, 0x28, 0xDA, // vmovapd xmm3, xmm2
		0xC5, 0xFA, 0x6F, 0x66, 0x01, // vmovdqu xmm4, [rsi+1] (unaligned!)
		0xC5, 0xF9, 0x6F, 0x6F, 0x10, // vmovdqa xmm5, [rdi+16] (aligned)
		0xC5, 0xF8, 0x11, 0x47, 0x20, // vmovups [rdi+32], xmm0
		0xC5, 0xF2, 0x10, 0xF2, // vmovss xmm6, xmm1, xmm2
		0xC5, 0xE3, 0x10, 0xFC, // vmovsd xmm7, xmm3, xmm4
		0xC5, 0x7A, 0x10, 0x06, // vmovss xmm8, [rsi]
		0xC5, 0x7B, 0x10, 0x0E, // vmovsd xmm9, [rsi]
		0xC5, 0x79, 0x6E, 0xD0, // vmovd xmm10, eax
		0xC4, 0x61, 0xF9, 0x6E, 0xDB, // vmovq xmm11, rbx
		0xC5, 0x79, 0x7E, 0xD1, // vmovd ecx, xmm10
		0xC4, 0x61, 0xF9, 0x7E, 0xDA, // vmovq rdx, xmm11
		0xC5, 0xFA, 0x11, 0x77, 0x40, // vmovss [rdi+64], xmm6
		0xC5, 0xFB, 0x11, 0x7F, 0x48, // vmovsd [rdi+72], xmm7
		0x0F, 0x0B, // ud2
	];
	let mut init = InitState::default();
	init.gpr[0] = 0x1122_3344_5566_7788; // RAX
	init.gpr[3] = 0xDEAD_BEEF_CAFE_BABE; // RBX
	init.gpr[6] = 0x2003; // RSI (unaligned)
	init.gpr[7] = 0x2100; // RDI (16-byte aligned)
	init.write_u128(0x2003, 0x0102_0304_0506_0708_090A_0B0C_0D0E_0F10);
	init.write_u128(0x2010, 0xAABB_CCDD_EEFF_0011_2233_4455_6677_8899);
	init.write_u128(0x2100, 0x3F80_0000_4000_0000_4040_0000_4080_0000);
	init.write_u128(0x2110, 0x4009_21FB_5444_2D18_3FF0_0000_0000_0000);
	for i in 0..16 {
		init.xmm[i] = 0xAAAA_0000_0000_0000_BBBB_0000_0000_0000u128 | (i as u128);
		init.ymmh[i] = 0xDEAD_0000_0000_0000_CAFE_0000_0000_0001u128 | ((i as u128) << 32);
	}
	let (st, _, exit) = assert_parity("vex_moves_64", &code_moves, 64, &init);
	assert_eq!(exit, Exit::Fault(6));
	for r in 0..12 {
		assert_eq!(st.ymmh[r], 0, "ymmh[{r}] must be zeroed by VEX.128 write");
	}
	for r in 12..16 {
		assert_ne!(st.ymmh[r], 0, "ymmh[{r}] must remain preserved");
	}

	// 2) 3-op bitwise, integer, shuffle, unpack, and FP VEX.128 ops
	let code_alu = [
		0xC5, 0xF1, 0xEF, 0xC2, // vpxor xmm0, xmm1, xmm2
		0xC4, 0x41, 0x19, 0xEF, 0xE4, // vpxor xmm12, xmm12, xmm12
		0xC5, 0xE9, 0xEB, 0x4E, 0x01, // vpor xmm1, xmm2, [rsi+1] (unaligned!)
		0xC5, 0xE1, 0xDB, 0xD4, // vpand xmm2, xmm3, xmm4
		0xC5, 0xD9, 0xDF, 0xDD, // vpandn xmm3, xmm4, xmm5
		0xC5, 0xD0, 0x57, 0xE6, // vxorps xmm4, xmm5, xmm6
		0xC5, 0xC9, 0x57, 0xEF, // vxorpd xmm5, xmm6, xmm7
		0xC5, 0xC0, 0x56, 0x76, 0x03, // vorps xmm6, xmm7, [rsi+3]
		0xC5, 0xF1, 0x56, 0xC2, // vorpd xmm0, xmm1, xmm2
		0xC5, 0xE8, 0x54, 0xCB, // vandps xmm1, xmm2, xmm3
		0xC5, 0xE1, 0x54, 0xD4, // vandpd xmm2, xmm3, xmm4
		0xC5, 0xD8, 0x55, 0xDD, // vandnps xmm3, xmm4, xmm5
		0xC5, 0xD1, 0x55, 0xE6, // vandnpd xmm4, xmm5, xmm6
		0xC5, 0xF1, 0x74, 0xC2, // vpcmpeqb xmm0, xmm1, xmm2
		0xC5, 0xE9, 0x75, 0xCB, // vpcmpeqw xmm1, xmm2, xmm3
		0xC5, 0xE1, 0x76, 0x56, 0x01, // vpcmpeqd xmm2, xmm3, [rsi+1]
		0xC4, 0xE1, 0xF9, 0xD7, 0xC0, // vpmovmskb rax, xmm0
		0xC5, 0xF9, 0x70, 0x5E, 0x05, 0xB1, // vpshufd xmm3, [rsi+5], 0xB1
		0xC5, 0xF1, 0xFC, 0xC2, // vpaddb xmm0, xmm1, xmm2
		0xC5, 0xE9, 0xFD, 0xCB, // vpaddw xmm1, xmm2, xmm3
		0xC5, 0xE1, 0xFE, 0xD4, // vpaddd xmm2, xmm3, xmm4
		0xC5, 0xD9, 0xD4, 0xDD, // vpaddq xmm3, xmm4, xmm5
		0xC5, 0xD1, 0xF8, 0xE6, // vpsubb xmm4, xmm5, xmm6
		0xC5, 0xC9, 0xF9, 0xEF, // vpsubw xmm5, xmm6, xmm7
		0xC5, 0xC1, 0xFA, 0xF0, // vpsubd xmm6, xmm7, xmm0
		0xC5, 0xF9, 0xFB, 0xF9, // vpsubq xmm7, xmm0, xmm1
		0xC5, 0xF1, 0x60, 0xC2, // vpunpcklbw xmm0, xmm1, xmm2
		0xC5, 0xE9, 0x61, 0xCB, // vpunpcklwd xmm1, xmm2, xmm3
		0xC5, 0xE1, 0x62, 0xD4, // vpunpckldq xmm2, xmm3, xmm4
		0xC5, 0xD9, 0x6C, 0xDD, // vpunpcklqdq xmm3, xmm4, xmm5
		0xC5, 0xD1, 0x68, 0xE6, // vpunpckhbw xmm4, xmm5, xmm6
		0xC5, 0xC9, 0x69, 0xEF, // vpunpckhwd xmm5, xmm6, xmm7
		0xC5, 0xC1, 0x6A, 0xF0, // vpunpckhdq xmm6, xmm7, xmm0
		0xC5, 0xF9, 0x6D, 0xF9, // vpunpckhqdq xmm7, xmm0, xmm1
		0x0F, 0x0B, // ud2
	];
	let mut init_alu = InitState::default();
	init_alu.gpr[6] = 0x2002;
	init_alu.write_u128(0x2003, 0x00FF_1122_3344_5566_7788_99AA_BBCC_DDEE);
	init_alu.write_u128(0x2007, 0x1020_3040_5060_7080_90A0_B0C0_D0E0_F001);
	for i in 0..16 {
		init_alu.xmm[i] = 0x0102_0304_0506_0708_090A_0B0C_0D0E_0F10u128.wrapping_mul(i as u128 + 1);
		init_alu.ymmh[i] = 0xBEEF_0000_0000_0000_0000_0000_0000_0001u128 | ((i as u128) << 16);
	}
	let (st_alu, _, exit_alu) = assert_parity("vex_alu_64", &code_alu, 64, &init_alu);
	assert_eq!(exit_alu, Exit::Fault(6));
	assert_eq!(st_alu.ymmh[12], 0);
	assert_ne!(st_alu.ymmh[13], 0);

	// 3) VEX scalar/packed FP (including dst != src1 != src2 upper-lane preservation!)
	let code_fp = [
		0xC5, 0xF2, 0x58, 0xC2, // vaddss xmm0, xmm1, xmm2
		0xC5, 0xEA, 0x5C, 0xCB, // vsubss xmm1, xmm2, xmm3
		0xC5, 0xE2, 0x59, 0xD4, // vmulss xmm2, xmm3, xmm4
		0xC5, 0xDA, 0x5E, 0xDD, // vdivss xmm3, xmm4, xmm5
		0xC5, 0xD3, 0x58, 0xE6, // vaddsd xmm4, xmm5, xmm6
		0xC5, 0xCB, 0x5C, 0xEF, // vsubsd xmm5, xmm6, xmm7
		0xC5, 0xC3, 0x59, 0xF0, // vmulsd xmm6, xmm7, xmm0
		0xC5, 0xFB, 0x5E, 0xF9, // vdivsd xmm7, xmm0, xmm1
		0xC5, 0xF0, 0x58, 0x46, 0x01, // vaddps xmm0, xmm1, [rsi+1] (unaligned!)
		0xC5, 0xE8, 0x5C, 0xCB, // vsubps xmm1, xmm2, xmm3
		0xC5, 0xE0, 0x59, 0xD4, // vmulps xmm2, xmm3, xmm4
		0xC5, 0xD8, 0x5E, 0xDD, // vdivps xmm3, xmm4, xmm5
		0xC5, 0xD1, 0x58, 0xE6, // vaddpd xmm4, xmm5, xmm6
		0xC5, 0xC9, 0x5C, 0xEF, // vsubpd xmm5, xmm6, xmm7
		0xC5, 0xC1, 0x59, 0xF0, // vmulpd xmm6, xmm7, xmm0
		0xC5, 0xF9, 0x5E, 0xF9, // vdivpd xmm7, xmm0, xmm1
		0x0F, 0x0B, // ud2
	];
	let mut init_fp = InitState::default();
	init_fp.gpr[6] = 0x2000;
	let f32x4 = |a: f32, b: f32, c: f32, d: f32| -> u128 {
		(a.to_bits() as u128) | ((b.to_bits() as u128) << 32) | ((c.to_bits() as u128) << 64) | ((d.to_bits() as u128) << 96)
	};
	init_fp.write_u128(0x2001, f32x4(1.0, 2.0, 3.0, 4.0));
	for i in 0..8 {
		init_fp.xmm[i] = f32x4(1.5 + i as f32, -2.5 + i as f32, 3.25 + i as f32, 4.5 + i as f32);
		init_fp.ymmh[i] = 0xAAAA_BBBB_CCCC_DDDDu128;
	}
	assert_parity("vex_fp_64", &code_fp, 64, &init_fp);

	// 4) VZEROUPPER in 64-bit mode zeroes all 16, in 32-bit mode zeroes only 0..8!
	let mut init_zu = InitState::default();
	for i in 0..16 {
		init_zu.ymmh[i] = 0x1111_2222_3333_4444_5555_6666_7777_8888u128 + i as u128;
	}
	let (st_zu64, _, exit_zu64) = assert_parity("vzeroupper_64", &[0xC5, 0xF8, 0x77, 0x0F, 0x0B], 64, &init_zu);
	assert_eq!(exit_zu64, Exit::Fault(6));
	assert_eq!(st_zu64.ymmh, [0u128; 16]);

	let (st_zu32, _, exit_zu32) = assert_parity("vzeroupper_32", &[0xC5, 0xF8, 0x77, 0x0F, 0x0B], 32, &init_zu);
	assert_eq!(exit_zu32, Exit::Fault(6));
	for r in 0..8 {
		assert_eq!(st_zu32.ymmh[r], 0);
	}
	for r in 8..16 {
		assert_eq!(st_zu32.ymmh[r], init_zu.ymmh[r]);
	}

	// 5) #UD when AVX disabled (XCR0.YMM==0, !CR4.OSXSAVE, CR0.EM==1), #NM on CR0.TS==1
	let mut init_noxcr0 = InitState::default();
	init_noxcr0.xcr0 = 3;
	let (_, _, ex) = assert_parity("avx_disabled_xcr0", &[0xC5, 0xF8, 0x77, 0x90], 64, &init_noxcr0);
	assert_eq!(ex, Exit::Fault(6));

	let mut init_noosxsave = InitState::default();
	init_noosxsave.cr4_clear = 1 << 18;
	let (_, _, ex) = assert_parity("avx_disabled_osxsave", &[0xC5, 0xF1, 0xEF, 0xC2, 0x90], 64, &init_noosxsave);
	assert_eq!(ex, Exit::Fault(6));

	let mut init_em = InitState::default();
	init_em.cr0_set = 1 << 2;
	let (_, _, ex) = assert_parity("avx_disabled_em", &[0xC5, 0xF1, 0xEF, 0xC2, 0x90], 64, &init_em);
	assert_eq!(ex, Exit::Fault(6));

	let mut init_ts = InitState::default();
	init_ts.cr0_set = 1 << 3;
	let (_, _, ex) = assert_parity("avx_disabled_ts", &[0xC5, 0xF8, 0x77, 0x90], 64, &init_ts);
	assert_eq!(ex, Exit::Fault(7));

	// 6) VEX aligned moves still #GP(13) on unaligned memory even with MXCSR.MM set
	let mut init_valign = InitState::default();
	init_valign.gpr[6] = 0x2008;
	init_valign.mxcsr |= 1 << 17;
	let (_, _, ex) = assert_parity("vmovdqa_unaligned_gp", &[0xC5, 0xF9, 0x6F, 0x06, 0x0F, 0x0B], 64, &init_valign);
	assert_eq!(ex, Exit::Fault(13));

	// 7) 256-bit VEX (L=1) is now claimed by supports()
	assert!(supports(&[0xC5, 0xFE, 0x6F, 0x06], 64, false)); // vmovdqu ymm0, [rsi]
	assert!(supports(&[0xC5, 0xF5, 0xEF, 0xC2], 64, false)); // vpxor ymm0, ymm1, ymm2
	assert!(supports(&[0xC5, 0xF4, 0x58, 0xC2], 64, false)); // vaddps ymm0, ymm1, ymm2
}

#[test]
fn ssse3_sse41_and_sse2_extra_parity() {
	// Pshufb, Pack*, Movmskps/pd, Pshufhw/lw, Shufps/pd, Unpck*ps/pd, Pavg*, Pmin*/Pmax*,
	// Pmulld, Pmovzx*/sx*, Padd*sat/Psub*sat, Pcmpgt*, Movhlps/lhps/lps/hps/lpd/hpd,
	// Pinsrw/Pextrw/Pinsrd/Pextrd, Cvtps2pd/pd2ps/dq2ps/dq2pd/ttps2dq/ttpd2dq
	let code = [
		0x66, 0x0F, 0x38, 0x00, 0xC1, // pshufb xmm0, xmm1
		0x66, 0x0F, 0x67, 0xCA, // packuswb xmm1, xmm2
		0x66, 0x0F, 0x63, 0xD3, // packsswb xmm2, xmm3
		0x66, 0x0F, 0x6B, 0xDC, // packssdw xmm3, xmm4
		0x66, 0x0F, 0x38, 0x2B, 0xE5, // packusdw xmm4, xmm5
		0x0F, 0x50, 0xC0, // movmskps eax, xmm0
		0x66, 0x0F, 0x50, 0xCA, // movmskpd ecx, xmm2
		0xF3, 0x0F, 0x70, 0xEC, 0xB1, // pshufhw xmm5, xmm4, 0xB1
		0xF2, 0x0F, 0x70, 0xF5, 0x4E, // pshuflw xmm6, xmm5, 0x4E
		0x0F, 0xC6, 0xF7, 0xE4, // shufps xmm6, xmm7, 0xE4
		0x66, 0x0F, 0xC6, 0xF8, 0x02, // shufpd xmm7, xmm0, 0x02
		0x0F, 0x14, 0xC1, // unpcklps xmm0, xmm1
		0x0F, 0x15, 0xCA, // unpckhps xmm1, xmm2
		0x66, 0x0F, 0x14, 0xD3, // unpcklpd xmm2, xmm3
		0x66, 0x0F, 0x15, 0xDC, // unpckhpd xmm3, xmm4
		0x66, 0x0F, 0xE0, 0xE5, // pavgb xmm4, xmm5
		0x66, 0x0F, 0xE3, 0xEE, // pavgw xmm5, xmm6
		0x66, 0x0F, 0xDA, 0xF7, // pminub xmm6, xmm7
		0x66, 0x0F, 0xDE, 0xF8, // pmaxub xmm7, xmm0
		0x66, 0x45, 0x0F, 0xEA, 0xC1, // pminsw xmm8, xmm9
		0x66, 0x45, 0x0F, 0xEE, 0xCA, // pmaxsw xmm9, xmm10
		0x66, 0x45, 0x0F, 0x38, 0x39, 0xD3, // pminsd xmm10, xmm11
		0x66, 0x45, 0x0F, 0x38, 0x3D, 0xDC, // pmaxsd xmm11, xmm12
		0x66, 0x45, 0x0F, 0x38, 0x40, 0xE5, // pmulld xmm12, xmm13
		0x66, 0x44, 0x0F, 0x38, 0x30, 0x6E, 0x01, // pmovzxbw xmm13, [rsi+1] (m64 unaligned!)
		0x66, 0x44, 0x0F, 0x38, 0x31, 0x76, 0x03, // pmovzxbd xmm14, [rsi+3] (m32 unaligned!)
		0x66, 0x44, 0x0F, 0x38, 0x33, 0x7E, 0x05, // pmovzxwd xmm15, [rsi+5] (m64 unaligned!)
		0x66, 0x0F, 0x38, 0x20, 0x46, 0x07, // pmovsxbw xmm0, [rsi+7] (m64 unaligned!)
		0x66, 0x0F, 0x38, 0x23, 0x4E, 0x09, // pmovsxwd xmm1, [rsi+9] (m64 unaligned!)
		0x66, 0x0F, 0xDC, 0xD3, // paddusb xmm2, xmm3
		0x66, 0x0F, 0xDD, 0xDC, // paddusw xmm3, xmm4
		0x66, 0x0F, 0xEC, 0xE5, // paddsb xmm4, xmm5
		0x66, 0x0F, 0xED, 0xEE, // paddsw xmm5, xmm6
		0x66, 0x0F, 0xD8, 0xF7, // psubusb xmm6, xmm7
		0x66, 0x0F, 0xD9, 0xF8, // psubusw xmm7, xmm0
		0x66, 0x45, 0x0F, 0xE8, 0xC1, // psubsb xmm8, xmm9
		0x66, 0x45, 0x0F, 0xE9, 0xCA, // psubsw xmm9, xmm10
		0x66, 0x45, 0x0F, 0x64, 0xD3, // pcmpgtb xmm10, xmm11
		0x66, 0x45, 0x0F, 0x65, 0xDC, // pcmpgtw xmm11, xmm12
		0x66, 0x45, 0x0F, 0x66, 0xE5, // pcmpgtd xmm12, xmm13
		0x0F, 0x12, 0xC1, // movhlps xmm0, xmm1
		0x0F, 0x16, 0xCA, // movlhps xmm1, xmm2
		0x0F, 0x12, 0x56, 0x02, // movlps xmm2, [rsi+2]
		0x0F, 0x13, 0x5F, 0x01, // movlps [rdi+1], xmm3
		0x0F, 0x16, 0x66, 0x04, // movhps xmm4, [rsi+4]
		0x0F, 0x17, 0x6F, 0x03, // movhps [rdi+3], xmm5
		0x66, 0x0F, 0x12, 0x76, 0x06, // movlpd xmm6, [rsi+6]
		0x66, 0x0F, 0x17, 0x7F, 0x0D, // movhpd [rdi+13], xmm7
		0x66, 0x0F, 0xC4, 0xC3, 0x05, // pinsrw xmm0, ebx, 5
		0x66, 0x0F, 0xC5, 0xD0, 0x05, // pextrw edx, xmm0, 5
		0x66, 0x0F, 0x3A, 0x22, 0xCB, 0x02, // pinsrd xmm1, ebx, 2
		0x66, 0x0F, 0x3A, 0x16, 0xCE, 0x02, // pextrd esi, xmm1, 2
		0x0F, 0x0B, // ud2
	];
	let mut init = InitState::default();
	init.gpr[3] = 0x1234_5678; // EBX
	init.gpr[6] = 0x2000; // RSI
	init.gpr[7] = 0x2200; // RDI
	init.write_u128(0x2000, 0x80FF_7F01_FE02_7FFF_8000_FFFF_0001_817E);
	init.write_u128(0x2010, 0x1122_3344_5566_7788_99AA_BBCC_DDEE_FF00);
	init.xmm[0] = 0x0011_2233_4455_6677_8899_AABB_CCDDEEFFu128;
	// Mix of <16, >=16 (mod 16!), and >=0x80 (zeroing!) bytes for PSHUFB:
	init.xmm[1] = 0x80FF_1200_810F_1F05_0A7F_8001_0213_9000;
	init.xmm[2] = 0xFF00_0100_007F_FF80_0001_8000_0200_FFFF;
	init.xmm[3] = 0x0080_FF7F_0100_FE00_8000_7FFF_0001_FFFF;
	init.xmm[4] = 0xFFFF_0000_0001_0000_8000_0000_0000_8000;
	init.xmm[5] = 0x0001_0000_FFFF_FFFF_0000_7FFF_7FFF_FFFF;
	for i in 6..16 {
		init.xmm[i] = 0x8001_7FFF_0002_FFFE_0123_4567_89AB_CDEFu128.wrapping_mul(i as u128);
	}
	let (st, _, exit) = assert_parity("ssse3_sse41_sse2_extra", &code, 64, &init);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[6], 0x1234_5678); // pextrd esi, xmm1, 2

	// Packed float/int conversions + scalar rounding-mode conversions
	let code_cvt = [
		0x0F, 0x5A, 0x46, 0x01, // cvtps2pd xmm0, [rsi+1] (m64 unaligned!)
		0x66, 0x0F, 0x5A, 0xCB, // cvtpd2ps xmm1, xmm3
		0x0F, 0x5B, 0xD4, // cvtdq2ps xmm2, xmm4
		0xF3, 0x0F, 0xE6, 0x5E, 0x03, // cvtdq2pd xmm3, [rsi+3] (m64 unaligned!)
		0xF3, 0x0F, 0x5B, 0xE5, // cvttps2dq xmm4, xmm5
		0x66, 0x0F, 0xE6, 0xEE, // cvttpd2dq xmm5, xmm6
		0xF3, 0x0F, 0x2D, 0xC7, // cvtss2si eax, xmm7
		0xF2, 0x48, 0x0F, 0x2D, 0xDF, // cvtsd2si rbx, xmm7
		0x0F, 0x0B, // ud2
	];
	let f32x4 = |a: f32, b: f32, c: f32, d: f32| -> u128 {
		(a.to_bits() as u128) | ((b.to_bits() as u128) << 32) | ((c.to_bits() as u128) << 64) | ((d.to_bits() as u128) << 96)
	};
	for rc in 0..4u32 {
		let mut init_c = InitState::default();
		init_c.mxcsr = 0x1F80 | (rc << 13);
		init_c.gpr[6] = 0x2000;
		init_c.write_u64(0x2001, (1.5f32.to_bits() as u64) | ((2.25f32.to_bits() as u64) << 32));
		init_c.write_u64(0x2003, ((-7i32 as u32) as u64) | (((42i32 as u32) as u64) << 32));
		init_c.xmm[3] = (1.25f64.to_bits() as u128) | (((-3.5f64).to_bits() as u128) << 64);
		init_c.xmm[4] = 0x0000_000A_FFFF_FF9C_0000_0000_0000_0064;
		init_c.xmm[5] = f32x4(12.9, -42.7, f32::NAN, 2147483648.0);
		init_c.xmm[6] = ((-2147483648.75f64).to_bits() as u128) | ((f64::INFINITY.to_bits() as u128) << 64);
		init_c.xmm[7] = (3.5f32.to_bits() as u128) | (((-2.5f64).to_bits() as u128) << 64);
		let (_, _, exit_c) = assert_parity(&format!("cvt_rc_{rc}"), &code_cvt, 64, &init_c);
		assert_eq!(exit_c, Exit::Fault(6));

		// Also test cvtsd2si with -2.5 (tie-to-even vs floor vs ceil vs trunc)
		let mut init_sd = InitState::default();
		init_sd.mxcsr = 0x1F80 | (rc << 13);
		init_sd.xmm[0] = (-2.5f64).to_bits() as u128;
		init_sd.xmm[1] = 2147483647.5f64.to_bits() as u128;
		let code_sd = [
			0xF2, 0x0F, 0x2D, 0xC0, // cvtsd2si eax, xmm0
			0xF2, 0x0F, 0x2D, 0xC9, // cvtsd2si ecx, xmm1
			0x0F, 0x0B, // ud2
		];
		assert_parity(&format!("cvtsd2si_rc_{rc}"), &code_sd, 64, &init_sd);
	}

	// MMX forms of newly added mnemonics are also supported in Wave 13B
	assert!(supports(&[0x0F, 0x38, 0x00, 0xC1], 32, false)); // pshufb mm0, mm1
	assert!(supports(&[0x0F, 0x67, 0xC1], 32, false)); // packuswb mm0, mm1
	assert!(supports(&[0x0F, 0xE0, 0xC1], 32, false)); // pavgb mm0, mm1
	assert!(supports(&[0x0F, 0xDC, 0xC1], 32, false)); // paddusb mm0, mm1
	assert!(supports(&[0x0F, 0x64, 0xC1], 32, false)); // pcmpgtb mm0, mm1
	assert!(supports(&[0x0F, 0xC4, 0xC0, 0x01], 32, false)); // pinsrw mm0, eax, 1
	assert!(supports(&[0x0F, 0xC5, 0xC0, 0x01], 32, false)); // pextrw eax, mm0, 1
}


#[test]
fn sse_wave9b_cmp_cvt_shift_nt_parity() {
	// 1) CMPPS / CMPSS / CMPPD / CMPSD across all 8 predicates + imm8 >= 8 masking + NaN/-0.0/Inf
	let mut init_cmp = InitState::default();
	let f0 = [1.0f32, -0.0f32, f32::NAN, f32::NEG_INFINITY];
	let f1 = [1.0f32, 0.0f32, 2.0f32, f32::INFINITY];
	let d0 = [-0.0f64, f64::NAN];
	let d1 = [0.0f64, 3.0f64];
	let pack_f32x4 = |a: [f32; 4]| -> u128 {
		let mut b = [0u8; 16];
		for (i, v) in a.iter().enumerate() {
			b[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
		}
		u128::from_le_bytes(b)
	};
	let pack_f64x2 = |a: [f64; 2]| -> u128 {
		let mut b = [0u8; 16];
		for (i, v) in a.iter().enumerate() {
			b[i * 8..i * 8 + 8].copy_from_slice(&v.to_le_bytes());
		}
		u128::from_le_bytes(b)
	};
	init_cmp.xmm[1] = pack_f32x4(f0);
	init_cmp.xmm[2] = pack_f32x4(f1);
	init_cmp.xmm[3] = pack_f64x2(d0);
	init_cmp.xmm[4] = pack_f64x2(d1);
	for pred in 0u8..16 {
		let code = [
			0x0F, 0x28, 0xC1, // movaps xmm0, xmm1
			0x0F, 0xC2, 0xC2, pred, // cmpps xmm0, xmm2, pred
			0x0F, 0x28, 0xE9, // movaps xmm5, xmm1
			0xF3, 0x0F, 0xC2, 0xEA, pred, // cmpss xmm5, xmm2, pred
			0x66, 0x0F, 0x28, 0xF3, // movapd xmm6, xmm3
			0x66, 0x0F, 0xC2, 0xF4, pred, // cmppd xmm6, xmm4, pred
			0x66, 0x0F, 0x28, 0xFB, // movapd xmm7, xmm3
			0xF2, 0x0F, 0xC2, 0xFC, pred, // cmpsd xmm7, xmm4, pred
			0x0F, 0x0B, // ud2
		];
		assert_parity(&format!("cmp_pred_{pred}"), &code, 64, &init_cmp);
	}

	// String CMPSD (0xA7) vs SSE2 CMPSD disambiguation in 32-bit mode
	assert!(supports(&[0xA7], 32, false));
	let mut init_str = InitState::default();
	init_str.gpr[6] = 0x2000;
	init_str.gpr[7] = 0x2010;
	init_str.write_u32(0x2000, 0x1234_5678);
	init_str.write_u32(0x2010, 0x1234_5678);
	assert_parity("string_cmpsd", &[0xA7, 0x0F, 0x0B], 32, &init_str);

	// 2) CVTPS2DQ / CVTPD2DQ across all 4 MXCSR rounding modes + CVTTPD2DQ overflow/NaN sentinels
	let mut init_cvt = InitState::default();
	init_cvt.xmm[0] = pack_f32x4([-2.5, -1.5, 1.5, 2.5]);
	init_cvt.xmm[1] = pack_f32x4([3e18, -3e18, f32::NAN, -2147483648.0]);
	init_cvt.xmm[2] = pack_f64x2([-2.5, 2.5]);
	init_cvt.xmm[3] = pack_f64x2([-2147483648.5, 2147483648.0]);
	init_cvt.xmm[4] = pack_f64x2([f64::NAN, -2147483904.0]);
	for rc in 0u32..4 {
		init_cvt.mxcsr = 0x1F80 | (rc << 13);
		let code = [
			0x66, 0x0F, 0x5B, 0xE8, // cvtps2dq xmm5, xmm0
			0x66, 0x0F, 0x5B, 0xF1, // cvtps2dq xmm6, xmm1
			0xF2, 0x0F, 0xE6, 0xFA, // cvtpd2dq xmm7, xmm2
			0xF2, 0x44, 0x0F, 0xE6, 0xC3, // cvtpd2dq xmm8, xmm3
			0x66, 0x44, 0x0F, 0xE6, 0xCB, // cvttpd2dq xmm9, xmm3
			0x66, 0x44, 0x0F, 0xE6, 0xD4, // cvttpd2dq xmm10, xmm4
			0x0F, 0x0B, // ud2
		];
		assert_parity(&format!("cvt_rc_{rc}"), &code, 64, &init_cvt);
	}

	// 3) PSLLDQ / PSRLDQ + SQRTPS / SQRTPD
	let mut init_sh = InitState::default();
	init_sh.xmm[0] = 0x0F0E_0D0C_0B0A_0908_0706_0504_0302_0100;
	init_sh.xmm[1] = 0x1122_3344_5566_7788_99AA_BBCC_DDEE_FF00;
	init_sh.xmm[2] = 0xFFFF_FFFF_FFFF_FFFF_FFFF_FFFF_FFFF_FFFF;
	init_sh.xmm[3] = pack_f32x4([4.0, 0.0, -0.0, -1.0]);
	init_sh.xmm[4] = pack_f64x2([9.0, -0.0]);
	let code_sh = [
		0x66, 0x0F, 0x73, 0xF8, 0x03, // pslldq xmm0, 3
		0x66, 0x0F, 0x73, 0xD9, 0x05, // psrldq xmm1, 5
		0x66, 0x0F, 0x73, 0xFA, 0x10, // pslldq xmm2, 16
		0x66, 0x0F, 0x73, 0xFB, 0xC8, // pslldq xmm3 (wait: D8..DF is psrldq!)
		0x0F, 0x51, 0xEB, // sqrtps xmm5, xmm3
		0x66, 0x0F, 0x51, 0xF4, // sqrtpd xmm6, xmm4
		0x0F, 0x0B,
	];
	// Re-check byte for psrldq xmm2, 200 on xmm7
	let _ = code_sh;
	let code_sh2 = [
		0x66, 0x0F, 0x73, 0xF8, 0x03, // pslldq xmm0, 3
		0x66, 0x0F, 0x73, 0xD9, 0x05, // psrldq xmm1, 5
		0x66, 0x0F, 0x73, 0xFA, 0x10, // pslldq xmm2, 16
		0x0F, 0x51, 0xEB, // sqrtps xmm5, xmm3
		0x66, 0x0F, 0x51, 0xF4, // sqrtpd xmm6, xmm4
		0x66, 0x0F, 0x73, 0xDB, 0xC8, // psrldq xmm3, 200
		0x0F, 0x0B,
	];
	assert_parity("pslldq_psrldq_sqrtp", &code_sh2, 64, &init_sh);

	// 4) MOVNTPS / MOVNTPD / MOVNTDQ / MOVNTDQA / LDDQU + PREFETCHW / PREFETCHT0 / CLFLUSH
	let mut init_nt = InitState::default();
	init_nt.gpr[6] = 0x2000; // rsi
	init_nt.gpr[7] = 0x2040; // rdi
	init_nt.xmm[0] = 0x1122_3344_5566_7788_99AA_BBCC_DDEE_FF00;
	init_nt.xmm[1] = 0xAABB_CCDD_EEFF_0011_2233_4455_6677_8899;
	init_nt.xmm[2] = 0xDEAD_BEEF_CAFE_BABE_0123_4567_89AB_CDEF;
	init_nt.write_u128(0x2000, 0xAAAA_BBBB_CCCC_DDDD_EEEE_FFFF_0000_1111);
	init_nt.write_u128(0x2013, 0x1234_5678_9ABC_DEF0_0FED_CBA9_8765_4321);
	let code_nt = [
		0x0F, 0x2B, 0x07, // movntps [rdi], xmm0
		0x66, 0x0F, 0x2B, 0x4F, 0x10, // movntpd [rdi+16], xmm1
		0x66, 0x0F, 0xE7, 0x57, 0x20, // movntdq [rdi+32], xmm2
		0x66, 0x0F, 0x38, 0x2A, 0x1E, // movntdqa xmm3, [rsi]
		0xF2, 0x0F, 0xF0, 0x66, 0x13, // lddqu xmm4, [rsi+0x13]
		0x0F, 0x0D, 0x0E, // prefetchw [rsi]
		0x0F, 0x18, 0x0E, // prefetcht0 [rsi]
		0x0F, 0xAE, 0x3E, // clflush [rsi]
		0x0F, 0x0B, // ud2
	];
	assert_parity("movnt_lddqu_prefetch_clflush", &code_nt, 64, &init_nt);

	// Unaligned MOVNTPS / MOVNTDQA raises #GP(13)
	let mut init_nt_un = InitState::default();
	init_nt_un.gpr[7] = 0x2008;
	let (_, _, ex) = assert_parity("movntps_unaligned_gp", &[0x0F, 0x2B, 0x07, 0x0F, 0x0B], 64, &init_nt_un);
	assert_eq!(ex, Exit::Fault(13));
	let (_, _, ex) = assert_parity("movntdqa_unaligned_gp", &[0x66, 0x0F, 0x38, 0x2A, 0x07, 0x0F, 0x0B], 64, &init_nt_un);
	assert_eq!(ex, Exit::Fault(13));

	// 5) MOVNTI m32/m64: unaligned allowed, !CR4.OSFXSR allowed, CR0.TS -> #NM(7), CR0.EM -> #UD(6)
	let mut init_nti = InitState::default();
	init_nti.gpr[0] = 0x1122_3344_5566_7788;
	init_nti.gpr[6] = 0x2003; // unaligned
	init_nti.cr4_clear = 1 << 9; // !CR4.OSFXSR
	let code_nti = [
		0x0F, 0xC3, 0x06, // movnti [rsi], eax
		0x48, 0x0F, 0xC3, 0x46, 0x08, // movnti [rsi+8], rax
		0x0F, 0x0B,
	];
	assert_parity("movnti_unaligned_no_osfxsr", &code_nti, 64, &init_nti);

	let mut init_nti_ts = InitState::default();
	init_nti_ts.gpr[6] = 0x2000;
	init_nti_ts.cr0_set = 1 << 3; // CR0.TS
	let (_, _, ex) = assert_parity("movnti_ts_nm", &[0x0F, 0xC3, 0x06, 0x0F, 0x0B], 64, &init_nti_ts);
	assert_eq!(ex, Exit::Fault(7));

	let mut init_nti_em = InitState::default();
	init_nti_em.gpr[6] = 0x2000;
	init_nti_em.cr0_set = 1 << 2; // CR0.EM
	let (_, _, ex) = assert_parity("movnti_em_ud", &[0x0F, 0xC3, 0x06, 0x0F, 0x0B], 64, &init_nti_em);
	assert_eq!(ex, Exit::Fault(6));
}

#[test]
fn ssse3_sse41_wave9b_blends_muls_ext_ins_parity() {
	let mut init = InitState::default();
	init.gpr[0] = 0x1122_3344_5566_7788;
	init.gpr[1] = 0xDEAD_BEEF_CAFE_BABE;
	init.gpr[6] = 0x2000;
	init.gpr[7] = 0x2040;
	init.write_u128(0x2000, 0xFEDC_BA98_7654_3210_0123_4567_89AB_CDEF);
	init.xmm[0] = 0x807F_00FF_817E_01FE_8000_7FFF_FF00_0080; // blendv mask
	init.xmm[1] = 0x8000_7FFF_FFFE_0001_8081_7F7E_1020_3040;
	init.xmm[2] = 0x8000_0001_7FFF_8000_FFEE_DDCC_BBAA_9988;
	init.xmm[3] = 0x0102_0304_8586_8788_F0F1_F2F3_7475_7677;
	init.xmm[4] = 0x1020_3040_5060_7080_90A0_B0C0_D0E0_F000;

	// Blends, Pabs, Muls, Palignr, Cmp, Min/Max
	let code1 = [
		0x66, 0x0F, 0x38, 0x10, 0xCB, // pblendvb xmm1, xmm3, xmm0
		0x66, 0x0F, 0x38, 0x14, 0xD4, // blendvps xmm2, xmm4, xmm0
		0x66, 0x0F, 0x38, 0x15, 0xDC, // blendvpd xmm3, xmm4, xmm0
		0x66, 0x0F, 0x3A, 0x0E, 0xCC, 0x5A, // pblendw xmm1, xmm4, 0x5A
		0x66, 0x0F, 0x3A, 0x0C, 0xD3, 0x05, // blendps xmm2, xmm3, 0x05
		0x66, 0x0F, 0x3A, 0x0D, 0xDC, 0x02, // blendpd xmm3, xmm4, 0x02
		0x66, 0x0F, 0x38, 0x1C, 0xE9, // pabsb xmm5, xmm1
		0x66, 0x0F, 0x38, 0x1D, 0xF2, // pabsw xmm6, xmm2
		0x66, 0x0F, 0x38, 0x1E, 0xFB, // pabsd xmm7, xmm3
		0x66, 0x44, 0x0F, 0xE5, 0xC2, // pmulhw xmm8, xmm2
		0x66, 0x44, 0x0F, 0xE4, 0xCB, // pmulhuw xmm9, xmm3
		0x66, 0x44, 0x0F, 0x38, 0x0B, 0xD4, // pmulhrsw xmm10, xmm4
		0x66, 0x44, 0x0F, 0x38, 0x04, 0xD9, // pmaddubsw xmm11, xmm1
		0x66, 0x44, 0x0F, 0xF5, 0xE2, // pmaddwd xmm12, xmm2
		0x66, 0x44, 0x0F, 0xF4, 0xEB, // pmuludq xmm13, xmm3
		0x66, 0x44, 0x0F, 0x38, 0x28, 0xF4, // pmuldq xmm14, xmm4
		0x66, 0x44, 0x0F, 0xF6, 0xF9, // psadbw xmm15, xmm1
		0x0F, 0x0B,
	];
	// Seed xmm8..15 cleanly before multiplying
	for i in 8..16 {
		init.xmm[i] = init.xmm[i - 8] ^ 0x5555_AAAA_1234_5678_9ABC_DEF0_1122_3344;
	}
	assert_parity("ssse3_sse41_blend_pabs_mul", &code1, 64, &init);

	// Pmaddwd -32768 * -32768 + -32768 * -32768 overflow case + Palignr + Pcmpeqq/Pcmpgtq + Min/Max
	let mut init2 = init.clone();
	init2.xmm[5] = 0x8000_8000_8000_8000_8000_8000_8000_8000;
	init2.xmm[6] = 0x8000_8000_7FFF_8000_8000_8000_0001_0002;
	let code2 = [
		0x66, 0x0F, 0xF5, 0xEE, // pmaddwd xmm5, xmm6
		0x66, 0x0F, 0x3A, 0x0F, 0xCB, 0x05, // palignr xmm1, xmm3, 5
		0x66, 0x0F, 0x3A, 0x0F, 0xD4, 0x17, // palignr xmm2, xmm4, 23
		0x66, 0x0F, 0x3A, 0x0F, 0xDC, 0x20, // palignr xmm3, xmm4, 32
		0x66, 0x0F, 0x38, 0x29, 0xFC, // pcmpeqq xmm7, xmm4
		0x66, 0x44, 0x0F, 0x38, 0x37, 0xC4, // pcmpgtq xmm8, xmm4
		0x66, 0x44, 0x0F, 0x38, 0x3A, 0xCB, // pminuw xmm9, xmm3
		0x66, 0x44, 0x0F, 0x38, 0x3E, 0xD3, // pmaxuw xmm10, xmm3
		0x66, 0x44, 0x0F, 0x38, 0x3B, 0xDB, // pminud xmm11, xmm3
		0x66, 0x44, 0x0F, 0x38, 0x3F, 0xE3, // pmaxud xmm12, xmm3
		0x66, 0x44, 0x0F, 0x38, 0x38, 0xEB, // pminsb xmm13, xmm3
		0x66, 0x44, 0x0F, 0x38, 0x3C, 0xF3, // pmaxsb xmm14, xmm3
		0x0F, 0x0B,
	];
	assert_parity("pmaddwd_palignr_qcmp_minmax", &code2, 64, &init2);

	// PTEST all 4 (ZF, CF) outcomes
	let ptest_cases: [(u128, u128); 4] = [
		(0x0000_0000_0000_0000, 0xFFFF_FFFF_FFFF_FFFF), // ZF=1, CF=0
		(0xFFFF_FFFF_FFFF_FFFF, 0x0F0F_0F0F_0F0F_0F0F), // ZF=0, CF=1
		(0x00FF_00FF_00FF_00FF, 0xFFFF_FFFF_FFFF_FFFF), // ZF=0, CF=0
		(0x0000_0000_0000_0000, 0x0000_0000_0000_0000), // ZF=1, CF=1
	];
	for (idx, (a, b)) in ptest_cases.iter().enumerate() {
		let mut ip = InitState::default();
		ip.rflags = 0xCD7; // pre-seed all arith flags to check clearing of OF/PF/AF/SF
		ip.xmm[1] = *a;
		ip.xmm[2] = *b;
		assert_parity(&format!("ptest_{idx}"), &[0x66, 0x0F, 0x38, 0x17, 0xCA, 0x0F, 0x0B], 64, &ip);
	}

	// All 12 PMOVZX / PMOVSX (reg and mem) + PINSRB/PINSRQ/PEXTRB/PEXTRQ
	let code3 = [
		0x66, 0x0F, 0x38, 0x30, 0xC8, // pmovzxbw xmm1, xmm0
		0x66, 0x0F, 0x38, 0x31, 0xD0, // pmovzxbd xmm2, xmm0
		0x66, 0x0F, 0x38, 0x32, 0xD8, // pmovzxbq xmm3, xmm0
		0x66, 0x0F, 0x38, 0x33, 0xE0, // pmovzxwd xmm4, xmm0
		0x66, 0x0F, 0x38, 0x34, 0xE8, // pmovzxwq xmm5, xmm0
		0x66, 0x0F, 0x38, 0x35, 0xF0, // pmovzxdq xmm6, xmm0
		0x66, 0x0F, 0x38, 0x20, 0x3E, // pmovsxbw xmm7, [rsi]
		0x66, 0x44, 0x0F, 0x38, 0x21, 0x06, // pmovsxbd xmm8, [rsi]
		0x66, 0x44, 0x0F, 0x38, 0x22, 0x0E, // pmovsxbq xmm9, [rsi]
		0x66, 0x44, 0x0F, 0x38, 0x23, 0x16, // pmovsxwd xmm10, [rsi]
		0x66, 0x44, 0x0F, 0x38, 0x24, 0x1E, // pmovsxwq xmm11, [rsi]
		0x66, 0x44, 0x0F, 0x38, 0x25, 0x26, // pmovsxdq xmm12, [rsi]
		0x66, 0x0F, 0x3A, 0x20, 0xC8, 0x0F, // pinsrb xmm1, eax, 15
		0x66, 0x0F, 0x3A, 0x20, 0x0E, 0x02, // pinsrb xmm1, byte ptr [rsi], 2
		0x66, 0x48, 0x0F, 0x3A, 0x22, 0xD1, 0x01, // pinsrq xmm2, rcx, 1
		0x66, 0x48, 0x0F, 0x3A, 0x22, 0x56, 0x08, 0x00, // pinsrq xmm2, [rsi+8], 0
		0x66, 0x0F, 0x3A, 0x14, 0xCA, 0x11, // pextrb edx, xmm1, 0x11 (mask & 0xF = 1)
		0x66, 0x0F, 0x3A, 0x14, 0x0F, 0x03, // pextrb [rdi], xmm1, 3
		0x66, 0x48, 0x0F, 0x3A, 0x16, 0xD3, 0x01, // pextrq rbx, xmm2, 1
		0x66, 0x48, 0x0F, 0x3A, 0x16, 0x57, 0x08, 0x00, // pextrq [rdi+8], xmm2, 0
		0x0F, 0x0B,
	];
	let mut init3 = init.clone();
	init3.gpr[2] = 0xFFFF_FFFF_FFFF_FFFF; // rdx pre-filled to verify pextrb zero-extends
	assert_parity("pmovx_pinsr_pextr", &code3, 64, &init3);
}

#[test]
fn vex_256_avx_and_avx2_parity() {
	let vex2 = |r: bool, vvvv: u8, l: bool, pp: u8, op: u8, modrm: u8| -> [u8; 4] {
		let b1 = ((r as u8 ^ 1) << 7) | (((!vvvv) & 0xF) << 3) | ((l as u8) << 2) | (pp & 3);
		[0xC5, b1, op, modrm]
	};
	let vex3 = |r: bool, b: bool, map: u8, w: bool, vvvv: u8, l: bool, pp: u8, op: u8, modrm: u8| -> [u8; 5] {
		let b1 = ((r as u8 ^ 1) << 7) | 0x40 | ((b as u8 ^ 1) << 5) | (map & 0x1F);
		let b2 = ((w as u8) << 7) | (((!vvvv) & 0xF) << 3) | ((l as u8) << 2) | (pp & 3);
		[0xC4, b1, b2, op, modrm]
	};
	let pack_f32x4 = |a: [f32; 4]| -> u128 {
		let mut b = [0u8; 16];
		for (i, v) in a.iter().enumerate() {
			b[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
		}
		u128::from_le_bytes(b)
	};
	let pack_f64x2 = |a: [f64; 2]| -> u128 {
		let mut b = [0u8; 16];
		for (i, v) in a.iter().enumerate() {
			b[i * 8..i * 8 + 8].copy_from_slice(&v.to_le_bytes());
		}
		u128::from_le_bytes(b)
	};

	let mut init = InitState::default();
	init.gpr[6] = 0x2000; // rsi (32-byte aligned)
	init.gpr[7] = 0x2040; // rdi (32-byte aligned)
	init.write_u128(0x2000, 0x0F0E_0D0C_0B0A_0908_0706_0504_0302_0100);
	init.write_u128(0x2010, 0x1F1E_1D1C_1B1A_1918_1716_1514_1312_1110);
	init.write_u128(0x2023, 0xAAAA_BBBB_CCCC_DDDD_EEEE_FFFF_0000_1111);
	init.write_u128(0x2033, 0x2222_3333_4444_5555_6666_7777_8888_9999);
	init.xmm[0] = 0x807F_00FF_817E_01FE_8000_7FFF_FF00_0080;
	init.ymmh[0] = 0x00FF_807F_FE01_7E81_FFFF_0000_7F80_0180;
	init.xmm[1] = 0x8000_7FFF_FFFE_0001_8081_7F7E_1020_3040;
	init.ymmh[1] = 0x1122_3344_5566_7788_8000_7FFF_FF00_0001;
	init.xmm[2] = 0x0102_0304_0506_0708_090A_0B0C_0D0E_0F10;
	init.ymmh[2] = 0xA1A2_A3A4_A5A6_A7A8_A9AA_ABAC_ADAE_AFB0;
	init.xmm[3] = pack_f32x4([1.5, -2.5, 4.0, 9.0]);
	init.ymmh[3] = pack_f32x4([16.0, -0.0, 2.25, f32::NAN]);
	init.xmm[4] = pack_f32x4([2.0, 3.0, 4.0, 5.0]);
	init.ymmh[4] = pack_f32x4([4.0, 1.0, 1.5, 6.0]);
	init.xmm[5] = pack_f64x2([9.0, -2.5]);
	init.ymmh[5] = pack_f64x2([2147483648.0, 16.0]);

	// 1) 256-bit moves, logic, packed int, packed FP, shuffles, blends
	let mut code1 = Vec::new();
	code1.extend_from_slice(&vex2(true, 0, true, 1, 0x6F, 0x36)); // vmovdqa ymm6, [rsi]
	code1.extend_from_slice(&vex2(true, 0, true, 2, 0x6F, 0x7E)); // wait modrm 0x7E = [rsi+disp8]
	code1.pop();
	code1.pop(); // clean redo:
	code1.clear();
	code1.extend_from_slice(&vex2(true, 0, true, 1, 0x6F, 0x36)); // vmovdqa ymm6, [rsi]
	code1.extend_from_slice(&vex2(true, 0, true, 3, 0xF0, 0x7E)); // vlddqu ymm7, [rsi+0x23]
	code1.push(0x23);
	code1.extend_from_slice(&vex3(false, true, 2, false, 0, true, 1, 0x2A, 0x06)); // vmovntdqa ymm8, [rsi]
	code1.extend_from_slice(&vex2(true, 6, true, 1, 0xEF, 0xF9)); // vpxor ymm7, ymm6, ymm1
	code1.extend_from_slice(&vex2(false, 7, true, 1, 0xFE, 0xC2)); // vpaddd ymm8, ymm7, ymm2
	code1.extend_from_slice(&vex2(false, 8, true, 1, 0x66, 0xC9)); // vpcmpgtd ymm9, ymm8, ymm1
	code1.extend_from_slice(&vex3(false, true, 2, false, 0, true, 1, 0x1E, 0xD1)); // vpabsd ymm10, ymm1
	code1.extend_from_slice(&vex2(false, 1, true, 1, 0xF5, 0xDA)); // vpmaddwd ymm11, ymm1, ymm2
	code1.extend_from_slice(&vex2(false, 1, true, 1, 0xF6, 0xE2)); // vpsadbw ymm12, ymm1, ymm2
	code1.extend_from_slice(&vex3(false, true, 2, false, 1, true, 1, 0x00, 0xEA)); // vpshufb ymm13, ymm1, ymm2
	code1.extend_from_slice(&vex3(false, true, 3, false, 1, true, 1, 0x0F, 0xF2)); // vpalignr ymm14, ymm1, ymm2, 5
	code1.push(5);
	code1.extend_from_slice(&vex3(false, true, 3, false, 1, true, 1, 0x02, 0xFA)); // vpblendd ymm15, ymm1, ymm2, 0xA5
	code1.push(0xA5);
	code1.extend_from_slice(&vex2(true, 3, true, 0, 0x58, 0xF4)); // vaddps ymm6, ymm3, ymm4
	code1.extend_from_slice(&vex2(true, 0, true, 0, 0x51, 0xFE)); // vsqrtps ymm7, ymm6
	code1.extend_from_slice(&vex2(true, 3, true, 0, 0xC2, 0xEC)); // vcmpps ymm5, ymm3, ymm4, 1 (lt)
	code1.push(1);
	code1.extend_from_slice(&vex3(true, true, 3, false, 3, true, 1, 0x4A, 0xF4)); // vblendvps ymm6, ymm3, ymm4, ymm0
	code1.push(0x00);
	code1.extend_from_slice(&vex2(true, 0, true, 1, 0xE7, 0x37)); // vmovntdq [rdi], ymm6
	code1.extend_from_slice(&[0x0F, 0x0B]);
	assert_parity("vex256_int_fp_nt", &code1, 64, &init);

	// 2) VEX 256-bit conversions, broadcasts, insert/extract/perm2, maskmov, pmovx, pslldq
	let mut code2 = Vec::new();
	code2.extend_from_slice(&vex2(true, 0, true, 1, 0x5B, 0xF3)); // vcvtps2dq ymm6, ymm3
	code2.extend_from_slice(&vex2(true, 0, true, 0, 0x5B, 0xFE)); // vcvtdq2ps ymm7, ymm6
	code2.extend_from_slice(&vex3(false, true, 1, false, 0, true, 0, 0x5A, 0xC3)); // vcvtps2pd ymm8, xmm3
	code2.extend_from_slice(&vex3(false, true, 1, false, 0, true, 1, 0x5A, 0xCD)); // vcvtpd2ps xmm9, ymm5
	code2.extend_from_slice(&vex3(false, true, 1, false, 0, true, 3, 0xE6, 0xD5)); // vcvtpd2dq xmm10, ymm5
	code2.extend_from_slice(&vex3(false, true, 1, false, 0, true, 1, 0xE6, 0xDD)); // vcvttpd2dq xmm11, ymm5
	code2.extend_from_slice(&vex3(false, true, 2, false, 0, true, 1, 0x18, 0x26)); // vbroadcastss ymm12, [rsi]
	code2.extend_from_slice(&vex3(false, true, 2, false, 0, true, 1, 0x19, 0x2E)); // vbroadcastsd ymm13, [rsi]
	code2.extend_from_slice(&vex3(false, true, 2, false, 0, true, 1, 0x78, 0xF1)); // vpbroadcastb ymm14, xmm1
	code2.extend_from_slice(&vex3(false, true, 2, false, 0, true, 1, 0x59, 0xFA)); // vpbroadcastq ymm15, xmm2
	code2.extend_from_slice(&vex3(true, true, 3, false, 1, true, 1, 0x18, 0xEA)); // vinsertf128 ymm5, ymm1, xmm2, 1
	code2.push(1);
	code2.extend_from_slice(&vex3(true, true, 3, false, 0, true, 1, 0x19, 0xEC)); // vextractf128 xmm4, ymm5, 1
	code2.push(1);
	code2.extend_from_slice(&vex3(true, true, 3, false, 1, true, 1, 0x06, 0xCA)); // vperm2f128 ymm1, ymm1, ymm2, 0x82
	code2.push(0x82);
	code2.extend_from_slice(&vex3(true, true, 2, false, 0, true, 1, 0x31, 0xD0)); // vpmovzxbd ymm2, xmm0
	code2.extend_from_slice(&vex2(true, 2, true, 1, 0x73, 0xFA)); // vpslldq ymm2, ymm2, 4
	code2.push(4);
	code2.extend_from_slice(&vex2(true, 0, true, 1, 0xD7, 0xC1)); // vpmovmskb eax, ymm1
	code2.extend_from_slice(&vex2(true, 0, true, 0, 0x50, 0xCE)); // vmovmskps ecx, ymm6
	code2.extend_from_slice(&[0x0F, 0x0B]);
	assert_parity("vex256_cvt_bcast_perm_msk", &code2, 64, &init);

	// 3) VPTEST / VTESTPS / VTESTPD (128-bit and 256-bit)
	let mut code3 = Vec::new();
	code3.extend_from_slice(&vex3(true, true, 2, false, 0, true, 1, 0x17, 0xCA)); // vptest ymm1, ymm2
	code3.extend_from_slice(&[0x0F, 0x94, 0xC0, 0x0F, 0x92, 0xC2]); // sete al; setb dl
	code3.extend_from_slice(&vex3(true, true, 2, false, 0, true, 1, 0x0E, 0xDC)); // vtestps ymm3, ymm4
	code3.extend_from_slice(&vex3(true, true, 2, false, 0, false, 1, 0x0F, 0xED)); // vtestpd xmm5, xmm5
	code3.extend_from_slice(&[0x0F, 0x0B]);
	assert_parity("vptest_vtestps_vtestpd", &code3, 64, &init);

	// 4) VZEROALL in 64-bit and 32-bit modes
	assert_parity("vzeroall_64", &[0xC5, 0xFC, 0x77, 0x0F, 0x0B], 64, &init);
	assert_parity("vzeroall_32", &[0xC5, 0xFC, 0x77, 0x0F, 0x0B], 32, &init);

	// 5) 32-byte alignment fault on VMOVDQA ymm0, [rsi+16] even with MXCSR.MM set
	let mut init_a = InitState::default();
	init_a.gpr[6] = 0x2010;
	init_a.mxcsr |= 1 << 17;
	let (_, _, ex) = assert_parity("vmovdqa_ymm_16byte_gp", &[0xC5, 0xFD, 0x6F, 0x06, 0x0F, 0x0B], 64, &init_a);
	assert_eq!(ex, Exit::Fault(13));
}

#[test]
fn system_cli_sti_popf_cr_parity() {
	// 1) CLI, STI, MOV RAX/RCX, CR2/CR3, POPFQ at CPL=0
	let mut init0 = InitState::default();
	init0.cpl = 0;
	init0.cr2 = 0xDEAD_BEEF_1234_5678;
	init0.cr3 = 0x0000_0000_0012_3000;
	init0.gpr[4] = 0x3000; // rsp
	init0.rflags = 0x202; // IF=1
	init0.write_u64(0x3000, 0x0001_3287); // RF=1, IOPL=3, IF=1, SF/PF/CF=1
	let code0 = [
		0xFA, // cli
		0x0F, 0x20, 0xD0, // mov rax, cr2
		0x0F, 0x20, 0xD9, // mov rcx, cr3
		0x9D, // popfq (clears RF, sets IOPL=3, IF=1)
		0xFB, // sti
		0x0F, 0x0B, // ud2
	];
	assert_parity("cli_sti_popfq_cr_cpl0", &code0, 64, &init0);

	// 2) CPL=3 with IOPL=0: CLI, STI, MOV RAX CR2 raise #GP(13), POPFQ ignores IF/IOPL bits
	let mut init3 = InitState::default();
	init3.cpl = 3;
	init3.rflags = 0x202; // IOPL=0, IF=1
	init3.gpr[4] = 0x3000;
	init3.write_u64(0x3000, 0x3045); // tries to set IOPL=3 and clear IF
	let (_, _, ex) = assert_parity("cli_cpl3_gp", &[0xFA, 0x0F, 0x0B], 64, &init3);
	assert_eq!(ex, Exit::Fault(13));
	let (_, _, ex) = assert_parity("sti_cpl3_gp", &[0xFB, 0x0F, 0x0B], 64, &init3);
	assert_eq!(ex, Exit::Fault(13));
	let (_, _, ex) = assert_parity("mov_cr2_cpl3_gp", &[0x0F, 0x20, 0xD0, 0x0F, 0x0B], 64, &init3);
	assert_eq!(ex, Exit::Fault(13));
	assert_parity("popfq_cpl3_ignores_if_iopl", &[0x9D, 0x0F, 0x0B], 64, &init3);

	// 3) CPL=3 with IOPL=3: CLI and STI succeed
	let mut init3_iopl3 = InitState::default();
	init3_iopl3.cpl = 3;
	init3_iopl3.rflags = 0x3202; // IOPL=3, IF=1
	assert_parity("cli_sti_cpl3_iopl3", &[0xFA, 0xFB, 0x0F, 0x0B], 64, &init3_iopl3);
}

#[test]
fn rcp_rsqrt_legacy_and_vex_128_256_parity() {
	let vex2 = |r: bool, vvvv: u8, l: bool, pp: u8, op: u8, modrm: u8| -> [u8; 4] {
		let b1 = ((r as u8 ^ 1) << 7) | (((!vvvv) & 0xF) << 3) | ((l as u8) << 2) | (pp & 3);
		[0xC5, b1, op, modrm]
	};
	let pack_u32x4 = |a: [u32; 4]| -> u128 {
		let mut b = [0u8; 16];
		for (i, v) in a.iter().enumerate() {
			b[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
		}
		u128::from_le_bytes(b)
	};

	// Verify supports() for all 8 mnemonics
	assert!(supports(&[0x0F, 0x53, 0xC1], 64, false)); // rcpps xmm0, xmm1
	assert!(supports(&[0xF3, 0x0F, 0x53, 0xC1], 64, false)); // rcpss xmm0, xmm1
	assert!(supports(&[0x0F, 0x52, 0xC1], 64, false)); // rsqrtps xmm0, xmm1
	assert!(supports(&[0xF3, 0x0F, 0x52, 0xC1], 64, false)); // rsqrtss xmm0, xmm1
	assert!(supports(&vex2(true, 0, true, 0, 0x53, 0xC1), 64, false)); // vrcpps ymm0, ymm1
	assert!(supports(&vex2(true, 1, false, 2, 0x53, 0xC2), 64, false)); // vrcpss xmm0, xmm1, xmm2
	assert!(supports(&vex2(true, 0, true, 0, 0x52, 0xC1), 64, false)); // vrsqrtps ymm0, ymm1
	assert!(supports(&vex2(true, 1, false, 2, 0x52, 0xC2), 64, false)); // vrsqrtss xmm0, xmm1, xmm2

	// 1) Legacy RCPPS / RSQRTPS / RCPSS / RSQRTSS across normal, negative, denorm, +-0, +-inf, underflow-to-FTZ, SNaN/QNaN
	let mut init = InitState::default();
	init.gpr[6] = 0x2000; // rsi (16-byte aligned)
	init.gpr[7] = 0x2013; // rdi (unaligned, for scalar mem)
	init.write_u128(0x2000, pack_u32x4([
		0x7F00_0000, // 2^127 (rcp underflows to +0.0)
		0xFF00_0000, // -2^127 (rcp underflows to -0.0)
		0x0000_0001, // +denorm -> +inf
		0x807F_FFFF, // -denorm -> -inf
	]));
	init.write_u32(0x2013, 3.0f32.to_bits());
	init.xmm[0] = 0xAAAA_BBBB_CCCC_DDDD_1111_2222_3333_4444;
	init.ymmh[0] = 0x9999_8888_7777_6666_5555_4444_3333_2222;
	init.xmm[1] = pack_u32x4([
		1.0f32.to_bits(),
		(-2.5f32).to_bits(),
		0.0f32.to_bits(),
		(-0.0f32).to_bits(),
	]);
	init.xmm[2] = pack_u32x4([
		0x7F80_0000, // +inf
		0xFF80_0000, // -inf
		0x7F81_2345, // SNaN -> quietened
		0xFFC0_1234, // -QNaN
	]);
	init.xmm[3] = pack_u32x4([
		3.0f32.to_bits(),
		9.0f32.to_bits(),
		(-4.0f32).to_bits(),
		0x0080_0000, // smallest normal
	]);
	init.xmm[4] = 0xDEAD_BEEF_CAFE_BABE_0000_0000_0000_0000 | (4.0f32.to_bits() as u128);
	init.ymmh[4] = 0x1234_5678_9ABC_DEF0_FEDC_BA98_7654_3210;
	init.xmm[5] = 0x0000_0001u128; // +denorm for scalar
	init.xmm[6] = 0x8000_0000u128; // -0.0 for scalar
	init.xmm[7] = (-1.0f32).to_bits() as u128;

	let code_sse = [
		0x0F, 0x53, 0xC1, // rcpps xmm0, xmm1
		0x0F, 0x53, 0xC2, // rcpps xmm0, xmm2 -> wait keep separate regs!
		0x0F, 0x52, 0xCA, // rsqrtps xmm1, xmm2
		0x0F, 0x53, 0x16, // rcpps xmm2, [rsi]
		0x0F, 0x52, 0x1E, // rsqrtps xmm3, [rsi]
		0xF3, 0x0F, 0x53, 0x27, // rcpss xmm4, [rdi]
		0xF3, 0x0F, 0x52, 0x2F, // rsqrtss xmm5, [rdi]
		0xF3, 0x0F, 0x53, 0xF5, // rcpss xmm6, xmm5
		0xF3, 0x0F, 0x52, 0xFF, // rsqrtss xmm7, xmm7
		0x0F, 0x0B,
	];
	// Keep xmm0 from xmm1 without overwriting in line 2:
	let mut code_sse_clean = code_sse.to_vec();
	code_sse_clean[3..6].copy_from_slice(&[0x0F, 0x53, 0xCE]); // rcpps xmm1, xmm6? Wait: keep xmm0, test xmm2 in xmm8
	code_sse_clean = vec![
		0x0F, 0x53, 0xC1, // rcpps xmm0, xmm1
		0x44, 0x0F, 0x53, 0xC2, // rcpps xmm8, xmm2
		0x44, 0x0F, 0x52, 0xCA, // rsqrtps xmm9, xmm2
		0x44, 0x0F, 0x52, 0xD3, // rsqrtps xmm10, xmm3
		0x0F, 0x53, 0x16, // rcpps xmm2, [rsi]
		0x0F, 0x52, 0x1E, // rsqrtps xmm3, [rsi]
		0xF3, 0x0F, 0x53, 0x27, // rcpss xmm4, [rdi]
		0xF3, 0x0F, 0x52, 0x2F, // rsqrtss xmm5, [rdi]
		0xF3, 0x0F, 0x53, 0xF5, // rcpss xmm6, xmm5
		0xF3, 0x0F, 0x52, 0xFF, // rsqrtss xmm7, xmm7
		0x0F, 0x0B,
	];
	let (st_sse, _, ex_sse) = assert_parity("rcp_rsqrt_sse", &code_sse_clean, 64, &init);
	assert_eq!(ex_sse, Exit::Fault(6));
	assert_eq!(st_sse.ymmh[0], init.ymmh[0]);
	assert_eq!(st_sse.ymmh[4], init.ymmh[4]);

	// Legacy RCPPS alignment fault on unaligned [rdi]
	let (_, _, ex_align) = assert_parity("rcpps_align_gp", &[0x0F, 0x53, 0x07, 0x0F, 0x0B], 64, &init);
	assert_eq!(ex_align, Exit::Fault(13));

	// 2) VEX 128-bit and 256-bit VRCPPS / VRSQRTPS / VRCPSS / VRSQRTSS
	let mut init_v = init.clone();
	init_v.write_u128(0x2020, pack_u32x4([4.0f32.to_bits(), 16.0f32.to_bits(), 0x7F81_1111, 0x8000_0000]));
	init_v.write_u128(0x2030, pack_u32x4([0x7F00_0000, (-9.0f32).to_bits(), 0x0000_0002, 0x7F80_0000]));
	init_v.ymmh[1] = pack_u32x4([3.0f32.to_bits(), 0x8000_0001, 0x7F80_0000, 0xFF80_0000]);
	init_v.ymmh[2] = pack_u32x4([25.0f32.to_bits(), (-1.0f32).to_bits(), 0x0040_0000, 0xFFC0_0001]);
	init_v.ymmh[3] = 0x1111_2222_3333_4444_5555_6666_7777_8888;
	init_v.ymmh[8] = 0xDEAD_BEEF_CAFE_BABE_1111_2222_3333_4444;
	init_v.ymmh[9] = 0xDEAD_BEEF_CAFE_BABE_1111_2222_3333_4444;
	init_v.ymmh[10] = 0xDEAD_BEEF_CAFE_BABE_1111_2222_3333_4444;
	init_v.gpr[3] = 0x2020; // rbx (aligned)
	init_v.gpr[5] = 0x2013; // rbp (unaligned)

	let mut code_vex = Vec::new();
	code_vex.extend_from_slice(&vex2(false, 0, false, 0, 0x53, 0xC1)); // vrcpps xmm0, xmm1 (zeroes ymmh0)
	code_vex.extend_from_slice(&vex2(false, 0, true, 0, 0x53, 0xE9)); // vrcpps ymm5, ymm1
	code_vex.extend_from_slice(&vex2(false, 0, true, 0, 0x52, 0xF2)); // vrsqrtps ymm6, ymm2
	code_vex.extend_from_slice(&vex2(false, 0, true, 0, 0x53, 0x3B)); // vrcpps ymm7, [rbx]
	code_vex.extend_from_slice(&vex2(true, 0, true, 0, 0x52, 0x03)); // vrsqrtps ymm8, [rbx]
	code_vex.extend_from_slice(&vex2(true, 4, false, 2, 0x53, 0xCA)); // vrcpss xmm9, xmm4, xmm2
	code_vex.extend_from_slice(&vex2(true, 4, false, 2, 0x52, 0x55)); // vrsqrtss xmm10, xmm4, [rbp+0]
	code_vex.push(0x00);
	code_vex.extend_from_slice(&[0x0F, 0x0B]);
	let (st_v, _, ex_v) = assert_parity("rcp_rsqrt_vex", &code_vex, 64, &init_v);
	assert_eq!(ex_v, Exit::Fault(6));
	assert_eq!(st_v.ymmh[0], 0);
	assert_eq!(st_v.ymmh[9], 0);
	assert_eq!(st_v.ymmh[10], 0);
}

#[test]
fn packed_fp_min_max_addsub_hadd_hsub_and_vex_scalar_parity() {
	let vex2 = |r: bool, vvvv: u8, l: bool, pp: u8, op: u8, modrm: u8| -> [u8; 4] {
		let b1 = ((r as u8 ^ 1) << 7) | (((!vvvv) & 0xF) << 3) | ((l as u8) << 2) | (pp & 3);
		[0xC5, b1, op, modrm]
	};
	let vex3 = |r: bool, b: bool, map: u8, w: bool, vvvv: u8, l: bool, pp: u8, op: u8, modrm: u8| -> [u8; 5] {
		let b1 = ((r as u8 ^ 1) << 7) | 0x40 | ((b as u8 ^ 1) << 5) | (map & 0x1F);
		let b2 = ((w as u8) << 7) | (((!vvvv) & 0xF) << 3) | ((l as u8) << 2) | (pp & 3);
		[0xC4, b1, b2, op, modrm]
	};
	let pack_f32x4 = |a: [f32; 4]| -> u128 {
		let mut b = [0u8; 16];
		for (i, v) in a.iter().enumerate() {
			b[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
		}
		u128::from_le_bytes(b)
	};
	let pack_f64x2 = |a: [f64; 2]| -> u128 {
		let mut b = [0u8; 16];
		for (i, v) in a.iter().enumerate() {
			b[i * 8..i * 8 + 8].copy_from_slice(&v.to_le_bytes());
		}
		u128::from_le_bytes(b)
	};

	let mut init = InitState::default();
	init.gpr[0] = 0xFFFF_FFFF_8000_0042u64; // rax
	init.gpr[3] = 0x0000_0001_0000_0007u64; // rbx
	init.gpr[6] = 0x2000; // rsi (aligned)
	init.gpr[7] = 0x2040; // rdi (aligned)
	init.write_u64(0x2000, 12.5f64.to_bits());
	init.write_u64(0x2008, (-7.25f64).to_bits());
	init.xmm[0] = pack_f32x4([1.5, -0.0, 0.0, f32::from_bits(0x7FC0_1234)]);
	init.ymmh[0] = pack_f32x4([-3.0, 0.0, -0.0, 10.0]);
	init.xmm[1] = pack_f32x4([-2.5, 0.0, -0.0, 5.0]);
	init.ymmh[1] = pack_f32x4([4.0, -0.0, 0.0, f32::from_bits(0x7F81_1111)]);
	init.xmm[2] = pack_f64x2([3.5, -0.0]);
	init.ymmh[2] = pack_f64x2([0.0, f64::from_bits(0x7FF8_0000_0000_0001)]);
	init.xmm[3] = pack_f64x2([-1.5, 0.0]);
	init.ymmh[3] = pack_f64x2([-0.0, 9.0]);
	init.xmm[4] = pack_f32x4([9.0, 2.0, -3.5, 4.0]);
	init.ymmh[4] = 0xAAAA_BBBB_CCCC_DDDD_1111_2222_3333_4444;
	init.xmm[5] = pack_f64x2([25.0, -4.5]);
	init.ymmh[5] = 0x5555_6666_7777_8888_9999_AAAA_BBBB_CCCC;

	init.ymmh[8] = 0xDEAD_BEEF_CAFE_BABE_0000_1111_2222_3333;
	init.ymmh[9] = 0xDEAD_BEEF_CAFE_BABE_0000_1111_2222_3333;
	init.ymmh[10] = 0xDEAD_BEEF_CAFE_BABE_0000_1111_2222_3333;
	init.ymmh[11] = 0xDEAD_BEEF_CAFE_BABE_0000_1111_2222_3333;
	init.ymmh[12] = 0xDEAD_BEEF_CAFE_BABE_0000_1111_2222_3333;
	init.ymmh[13] = 0xDEAD_BEEF_CAFE_BABE_0000_1111_2222_3333;
	init.ymmh[14] = 0xDEAD_BEEF_CAFE_BABE_0000_1111_2222_3333;
	init.ymmh[15] = 0xDEAD_BEEF_CAFE_BABE_0000_1111_2222_3333;

	// 1) Legacy Minps/Maxps/Minpd/Maxpd/Addsubps/Addsubpd/Haddps/Haddpd/Hsubps/Hsubpd
	let code_sse = [
		0x0F, 0x5D, 0xC1, // minps xmm0, xmm1
		0x0F, 0x5F, 0xC9, // maxps xmm1, xmm1
		0x66, 0x0F, 0x5D, 0xD3, // minpd xmm2, xmm3
		0x66, 0x0F, 0x5F, 0xDA, // maxpd xmm3, xmm2
		0xF2, 0x0F, 0xD0, 0xC4, // addsubps xmm0, xmm4
		0x66, 0x0F, 0xD0, 0xD5, // addsubpd xmm2, xmm5
		0xF2, 0x0F, 0x7C, 0xE0, // haddps xmm4, xmm0
		0x66, 0x0F, 0x7C, 0xEA, // haddpd xmm5, xmm2
		0xF2, 0x44, 0x0F, 0x7D, 0xC4, // hsubps xmm8, xmm4
		0x66, 0x44, 0x0F, 0x7D, 0xCD, // hsubpd xmm9, xmm5
		0x0F, 0x0B,
	];
	let (st_s, _, _) = assert_parity("sse_min_max_addsub_hadd_hsub", &code_sse, 64, &init);
	assert_eq!(st_s.ymmh[0], init.ymmh[0]);
	assert_eq!(st_s.ymmh[8], init.ymmh[8]);

	// 2) VEX 256-bit Vminps/Vmaxps/Vminpd/Vmaxpd/Vaddsubps/Vaddsubpd/Vhaddps/Vhaddpd/Vhsubps/Vhsubpd
	let mut code_v256 = Vec::new();
	code_v256.extend_from_slice(&vex2(false, 0, true, 0, 0x5D, 0xF1)); // vminps ymm6, ymm0, ymm1
	code_v256.extend_from_slice(&vex2(false, 0, true, 0, 0x5F, 0xF9)); // vmaxps ymm7, ymm0, ymm1
	code_v256.extend_from_slice(&vex2(true, 2, true, 1, 0x5D, 0xC3)); // vminpd ymm8, ymm2, ymm3
	code_v256.extend_from_slice(&vex2(true, 2, true, 1, 0x5F, 0xCB)); // vmaxpd ymm9, ymm2, ymm3
	code_v256.extend_from_slice(&vex2(true, 0, true, 3, 0xD0, 0xD1)); // vaddsubps ymm10, ymm0, ymm1
	code_v256.extend_from_slice(&vex2(true, 2, true, 1, 0xD0, 0xDB)); // vaddsubpd ymm11, ymm2, ymm3
	code_v256.extend_from_slice(&vex2(true, 0, true, 3, 0x7C, 0xE1)); // vhaddps ymm12, ymm0, ymm1
	code_v256.extend_from_slice(&vex2(true, 2, true, 1, 0x7C, 0xEB)); // vhaddpd ymm13, ymm2, ymm3
	code_v256.extend_from_slice(&vex2(true, 0, true, 3, 0x7D, 0xF1)); // vhsubps ymm14, ymm0, ymm1
	code_v256.extend_from_slice(&vex2(true, 2, true, 1, 0x7D, 0xFB)); // vhsubpd ymm15, ymm2, ymm3
	code_v256.extend_from_slice(&[0x0F, 0x0B]);
	assert_parity("vex256_min_max_addsub_hadd_hsub", &code_v256, 64, &init);

	// 3) Vsqrtss, Vsqrtsd, Vcomiss/Vcomisd/Vucomiss/Vucomisd, Vcvt*, Vmovhlps/Vmovlhps/Vmovlps/Vmovhps/Vmovlpd/Vmovhpd
	let mut code_vs = Vec::new();
	code_vs.extend_from_slice(&vex2(true, 4, false, 2, 0x51, 0xC4)); // vsqrtss xmm8, xmm4, xmm4
	code_vs.extend_from_slice(&vex2(true, 5, false, 3, 0x51, 0xCD)); // vsqrtsd xmm9, xmm5, xmm5
	code_vs.extend_from_slice(&vex2(false, 0, false, 0, 0x2F, 0xE0)); // vcomiss xmm4, xmm0
	code_vs.extend_from_slice(&[0x0F, 0x97, 0xC1]); // seta cl
	code_vs.extend_from_slice(&vex2(false, 0, false, 1, 0x2E, 0xEA)); // vucomisd xmm5, xmm2
	code_vs.extend_from_slice(&[0x0F, 0x9A, 0xC2]); // setp dl
	code_vs.extend_from_slice(&vex2(true, 5, false, 2, 0x5A, 0xD4)); // vcvtss2sd xmm10, xmm5, xmm4
	code_vs.extend_from_slice(&vex2(true, 4, false, 3, 0x5A, 0xDD)); // vcvtsd2ss xmm11, xmm4, xmm5
	code_vs.extend_from_slice(&vex3(true, false, 1, true, 4, false, 2, 0x2A, 0xE3)); // vcvtsi2ss xmm12, xmm4, rbx
	code_vs.extend_from_slice(&vex3(true, false, 1, false, 5, false, 3, 0x2A, 0xE8)); // vcvtsi2sd xmm13, xmm5, eax
	code_vs.extend_from_slice(&vex3(true, false, 1, true, 0, false, 2, 0x2C, 0xC4)); // vcvttss2si r8, xmm4
	code_vs.extend_from_slice(&vex2(true, 0, false, 3, 0x2D, 0xCD)); // vcvtsd2si r9d, xmm5
	code_vs.extend_from_slice(&vex2(true, 4, false, 0, 0x12, 0xF0)); // vmovhlps xmm14, xmm4, xmm0
	code_vs.extend_from_slice(&vex2(true, 4, false, 0, 0x16, 0xF8)); // vmovlhps xmm15, xmm4, xmm0
	code_vs.extend_from_slice(&vex2(false, 4, false, 0, 0x12, 0x06)); // vmovlps xmm0, xmm4, [rsi]
	code_vs.extend_from_slice(&vex2(false, 5, false, 1, 0x16, 0x0E)); // vmovhpd xmm1, xmm5, [rsi]
	code_vs.extend_from_slice(&vex2(false, 0, false, 0, 0x13, 0x07)); // vmovlps [rdi], xmm0
	code_vs.extend_from_slice(&vex2(false, 0, false, 1, 0x17, 0x4F)); // vmovhpd [rdi+8], xmm1
	code_vs.push(8);
	code_vs.extend_from_slice(&[0x0F, 0x0B]);
	let (st_vs, _, ex_vs) = assert_parity("vex_scalar_fp_comi_cvt_movlh", &code_vs, 64, &init);
	assert_eq!(ex_vs, Exit::Fault(6));
	for r in [0usize, 1, 8, 9, 10, 11, 12, 13, 14, 15] {
		assert_eq!(st_vs.ymmh[r], 0, "ymmh[{r}] must be zeroed");
	}
}

#[test]
fn clts_xgetbv_stac_clac_parity() {
	// 1) CLTS at CPL=0 clears CR0.TS and lets movaps run in the very same block;
	//    XGETBV with ECX=0, ECX=1, and ECX with upper 32 bits set;
	//    STAC / CLAC preserve pending arithmetic flags and toggle FLAG_AC (1<<18).
	let mut init = InitState::default();
	init.cr0_set = 1 << 3; // CR0.TS = 1
	init.xcr0 = 0x0000_0001_0000_0007;
	init.xmm[1] = 0x1122_3344_5566_7788_99AA_BBCC_DDEE_FF00;
	init.gpr[4] = 0x3000; // RSP for pushfq/pop
	init.gpr[1] = 0; // ECX = 0
	init.gpr[8] = 1; // R8 = 1
	init.gpr[9] = 0xDEAD_BEEF_0000_0001; // R9 = 1 in low 32, garbage in high 32
	init.gpr[10] = 0x1234_5678;

	let code = [
		0x0F, 0x06, // clts
		0x0F, 0x28, 0xC1, // movaps xmm0, xmm1 (must succeed now that CR0.TS=0)
		0x0F, 0x01, 0xD0, // xgetbv (ECX=0)
		0x49, 0x89, 0xC3, // mov r11, rax
		0x49, 0x89, 0xD4, // mov r12, rdx
		0x44, 0x89, 0xC1, // mov ecx, r8d (ECX=1)
		0x0F, 0x01, 0xD0, // xgetbv
		0x49, 0x89, 0xC5, // mov r13, rax
		0x4C, 0x89, 0xC9, // mov rcx, r9 (ECX=1, upper 32 non-zero)
		0x0F, 0x01, 0xD0, // xgetbv
		0x41, 0x83, 0xFA, 0x00, // cmp r10d, 0 (sets pending lazy flags)
		0x0F, 0x01, 0xCB, // stac
		0x9C, // pushfq
		0x41, 0x5E, // pop r14 (observes FLAG_AC=1 and cmp flags)
		0x0F, 0x01, 0xCA, // clac
		0x0F, 0x0B, // ud2
	];
	let (st, _, ex) = assert_parity("clts_xgetbv_stac_clac", &code, 64, &init);
	assert_eq!(ex, Exit::Fault(6));
	assert_eq!(st.cr0 & (1 << 3), 0);
	assert_eq!(st.xmm[0], init.xmm[1]);
	assert_eq!(st.gpr[11], 7);
	assert_eq!(st.gpr[12], 1);
	assert_eq!(st.gpr[13], 7);
	assert_eq!(st.gpr[0], 7);
	assert_eq!(st.gpr[2], 1);
	assert_ne!(st.gpr[14] & (1 << 18), 0);
	assert_eq!(st.flags() & (1 << 18), 0);

	// 2) CLTS at CPL=3 raises #GP(13) and leaves CR0.TS=1
	let mut init_cpl3 = InitState::default();
	init_cpl3.cpl = 3;
	init_cpl3.cr0_set = 1 << 3;
	let (st_g, _, ex_g) = assert_parity("clts_cpl3_gp", &[0x0F, 0x06, 0x0F, 0x0B], 64, &init_cpl3);
	assert_eq!(ex_g, Exit::Fault(13));
	assert_ne!(st_g.cr0 & (1 << 3), 0);

	// 3) XGETBV with ECX=2 raises #GP(13); without CR4.OSXSAVE raises #UD(6)
	let mut init_x2 = InitState::default();
	init_x2.gpr[1] = 2;
	let (_, _, ex_x2) = assert_parity("xgetbv_ecx2_gp", &[0x0F, 0x01, 0xD0, 0x0F, 0x0B], 64, &init_x2);
	assert_eq!(ex_x2, Exit::Fault(13));

	let mut init_nox = InitState::default();
	init_nox.cr4_clear = 1 << 18;
	let (_, _, ex_nox) = assert_parity("xgetbv_no_osxsave_ud", &[0x0F, 0x01, 0xD0, 0x0F, 0x0B], 64, &init_nox);
	assert_eq!(ex_nox, Exit::Fault(6));

	// 4) STAC/CLAC at CPL=3 raises #UD(6)
	let (_, _, ex_stac) = assert_parity("stac_cpl3_ud", &[0x0F, 0x01, 0xCB, 0x0F, 0x0B], 64, &init_cpl3);
	assert_eq!(ex_stac, Exit::Fault(6));
	let (_, _, ex_clac) = assert_parity("clac_cpl3_ud", &[0x0F, 0x01, 0xCA, 0x0F, 0x0B], 64, &init_cpl3);
	assert_eq!(ex_clac, Exit::Fault(6));
}

#[test]
fn aes_and_pclmulqdq_legacy_and_vex_parity() {
	let vex3 = |r: bool, b: bool, map: u8, w: bool, vvvv: u8, l: bool, pp: u8, op: u8, modrm: u8| -> [u8; 5] {
		let b1 = ((r as u8 ^ 1) << 7) | 0x40 | ((b as u8 ^ 1) << 5) | (map & 0x1F);
		let b2 = ((w as u8) << 7) | (((!vvvv) & 0xF) << 3) | ((l as u8) << 2) | (pp & 3);
		[0xC4, b1, b2, op, modrm]
	};

	let mut init = InitState::default();
	init.gpr[6] = 0x2000; // RSI (16-byte aligned)
	init.gpr[7] = 0x2013; // RDI (unaligned)
	// FIPS-197 Appendix C.1 state & key
	init.xmm[0] = u128::from_le_bytes([0x00, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90, 0xa0, 0xb0, 0xc0, 0xd0, 0xe0, 0xf0]);
	init.xmm[1] = u128::from_le_bytes([0xd6, 0xaa, 0x74, 0xfd, 0xd2, 0xaf, 0x72, 0xfa, 0xda, 0xa6, 0x78, 0xf1, 0xd6, 0xab, 0x76, 0xfe]);
	init.xmm[2] = 0x1122_3344_5566_7788_99AA_BBCC_DDEE_FF00;
	init.xmm[3] = 0x0F1E_2D3C_4B5A_6978_8796_A5B4_C3D2_E1F0;
	init.xmm[4] = 0xABCD_EF01_2345_6789_0123_4567_89AB_CDEF;
	init.xmm[5] = 0xCAFE_BABE_DEAD_BEEF_FEED_FACE_1234_5678;
	init.write_u128(0x2000, 0x7766_5544_3322_1100_FFEEDDCC_BBAA_9988);
	init.write_u128(0x2013, 0x1357_9BDF_2468_ACE0_FDB9_7531_ECA8_6420);
	for r in 0..16 {
		init.ymmh[r] = 0xDEAD_BEEF_CAFE_BABE_1111_2222_3333_4444;
	}

	// 1) Legacy AES-NI + PCLMULQDQ (reg-reg and aligned memory)
	let code_leg = [
		0x66, 0x0F, 0x38, 0xDC, 0xC1, // aesenc xmm0, xmm1 (FIPS-197 vector)
		0x66, 0x0F, 0x38, 0xDD, 0xD3, // aesenclast xmm2, xmm3
		0x66, 0x0F, 0x38, 0xDE, 0x26, // aesdec xmm4, [rsi]
		0x66, 0x0F, 0x38, 0xDF, 0xEA, // aesdeclast xmm5, xmm2
		0x66, 0x44, 0x0F, 0x38, 0xDB, 0xC4, // aesimc xmm8, xmm4
		0x66, 0x44, 0x0F, 0x3A, 0xDF, 0xCA, 0x1B, // aeskeygenassist xmm9, xmm2, 0x1B
		0x66, 0x44, 0x0F, 0x3A, 0x44, 0x16, 0x11, // pclmulqdq xmm10, [rsi], 0x11
		0x0F, 0x0B, // ud2
	];
	let (st_l, _, ex_l) = assert_parity("legacy_aes_pclmulqdq", &code_leg, 64, &init);
	assert_eq!(ex_l, Exit::Fault(6));
	assert_eq!(
		st_l.xmm[0].to_le_bytes(),
		[0x89, 0xd8, 0x10, 0xe8, 0x85, 0x5a, 0xce, 0x68, 0x2d, 0x18, 0x43, 0xd8, 0xcb, 0x12, 0x8f, 0xe4]
	);
	assert_eq!(st_l.ymmh[0], init.ymmh[0]);
	assert_eq!(st_l.ymmh[8], init.ymmh[8]);

	// Legacy unaligned memory operand raises #GP(13)
	let (_, _, ex_ua) = assert_parity("legacy_aesenc_unaligned_gp", &[0x66, 0x0F, 0x38, 0xDC, 0x07, 0x0F, 0x0B], 64, &init);
	assert_eq!(ex_ua, Exit::Fault(13));

	// Legacy CR0.TS=1 raises #NM(7)
	let mut init_ts = init.clone();
	init_ts.cr0_set = 1 << 3;
	let (_, _, ex_ts) = assert_parity("legacy_aesenc_ts_nm", &[0x66, 0x0F, 0x38, 0xDC, 0xC1, 0x0F, 0x0B], 64, &init_ts);
	assert_eq!(ex_ts, Exit::Fault(7));

	// 2) VEX 128-bit VAES* and VPCLMULQDQ (including unaligned memory operand and ymmh zeroing)
	let mut code_vex = Vec::new();
	code_vex.extend_from_slice(&vex3(true, false, 2, false, 0, false, 1, 0xDC, 0xC1)); // vaesenc xmm8, xmm0, xmm1
	code_vex.extend_from_slice(&vex3(true, false, 2, false, 2, false, 1, 0xDD, 0xCB)); // vaesenclast xmm9, xmm2, xmm3
	code_vex.extend_from_slice(&vex3(true, false, 2, false, 4, false, 1, 0xDE, 0x17)); // vaesdec xmm10, xmm4, [rdi] (unaligned ok in VEX!)
	code_vex.extend_from_slice(&vex3(true, false, 2, false, 5, false, 1, 0xDF, 0xDA)); // vaesdeclast xmm11, xmm5, xmm2
	code_vex.extend_from_slice(&vex3(true, false, 2, false, 0, false, 1, 0xDB, 0xE7)); // vaesimc xmm12, [rdi]
	code_vex.extend_from_slice(&vex3(true, false, 3, false, 0, false, 1, 0xDF, 0xEA)); // vaeskeygenassist xmm13, xmm2, 0x20
	code_vex.push(0x20);
	code_vex.extend_from_slice(&vex3(true, false, 3, false, 3, false, 1, 0x44, 0x37)); // vpclmulqdq xmm14, xmm3, [rdi], 0x10
	code_vex.push(0x10);
	code_vex.extend_from_slice(&[0x0F, 0x0B]);
	let (st_v, _, ex_v) = assert_parity("vex_aes_pclmulqdq", &code_vex, 64, &init);
	assert_eq!(ex_v, Exit::Fault(6));
	assert_eq!(st_v.xmm[8], st_l.xmm[0]);
	for r in 8..=14 {
		assert_eq!(st_v.ymmh[r], 0, "ymmh[{r}] must be zeroed by VEX.128");
	}
	assert_eq!(st_v.ymmh[0], init.ymmh[0]);

	// VEX without CR4.OSXSAVE raises #UD(6)
	let mut init_nox = init.clone();
	init_nox.cr4_clear = 1 << 18;
	let mut vaes_one = vex3(false, false, 2, false, 0, false, 1, 0xDC, 0xC1).to_vec();
	vaes_one.extend_from_slice(&[0x0F, 0x0B]);
	let (_, _, ex_nox) = assert_parity("vex_aesenc_no_osxsave_ud", &vaes_one, 64, &init_nox);
	assert_eq!(ex_nox, Exit::Fault(6));
}

#[test]
fn sha256_ni_parity() {
	let mut init = InitState::default();
	init.gpr[6] = 0x2000; // ESI/RSI (16-byte aligned)
	init.gpr[7] = 0x2013; // EDI/RDI (unaligned)
	init.xmm[0] = 0x0011_2233_4455_6677_8899_AABB_CCDD_EEFF;
	init.xmm[1] = 0x6A09_E667_BB67_AE85_3C6E_F372_A54F_F53A;
	init.xmm[2] = 0x510E_527F_9B05_688C_1F83_D9AB_5BE0_CD19;
	init.xmm[3] = 0x428A_2F98_7137_4491_B5C0_FBCF_E9B5_DBA5;
	init.xmm[4] = 0x3956_C25B_59F1_11F1_923F_82A4_AB1C_5ED5;
	init.xmm[5] = 0xD807_AA98_1283_5B01_2431_85BE_550C_7DC3;
	init.xmm[6] = 0x72BE_5D74_80DE_B1FE_9BDC_06A7_C19B_F174;
	init.write_u128(0x2000, 0xE49B_69C1_EFBE_4786_0FC1_9DC6_240C_A1CC);
	init.write_u128(0x2013, 0x1357_9BDF_2468_ACE0_FDB9_7531_ECA8_6420);
	for r in 0..8 {
		init.ymmh[r] = 0xDEAD_BEEF_CAFE_BABE_1111_2222_3333_4444;
	}

	// 32-bit protected mode (matches Windows 11 bootmgr SHA-NI verification)
	let code = [
		0x0F, 0x38, 0xCB, 0xCA, // sha256rnds2 xmm1, xmm2
		0x0F, 0x38, 0xCB, 0x16, // sha256rnds2 xmm2, [esi]
		0x0F, 0x38, 0xCB, 0xC2, // sha256rnds2 xmm0, xmm2 (dst == implicit xmm0)
		0x0F, 0x38, 0xCC, 0xDC, // sha256msg1 xmm3, xmm4
		0x0F, 0x38, 0xCC, 0x1E, // sha256msg1 xmm3, [esi]
		0x0F, 0x38, 0xCD, 0xEA, // sha256msg2 xmm5, xmm2
		0x0F, 0x38, 0xCD, 0x36, // sha256msg2 xmm6, [esi]
		0x0F, 0x0B, // ud2
	];
	let (st32, _, ex32) = assert_parity("sha256_ni_mode32", &code, 32, &init);
	assert_eq!(ex32, Exit::Fault(6));
	for r in 0..7 {
		assert_eq!(st32.ymmh[r], init.ymmh[r], "legacy SHA-NI must preserve ymmh[{r}]");
	}

	let (st64, _, ex64) = assert_parity("sha256_ni_mode64", &code, 64, &init);
	assert_eq!(ex64, Exit::Fault(6));
	for r in 0..7 {
		assert_eq!(st64.xmm[r], st32.xmm[r]);
	}

	// Unaligned memory operand raises #GP(13)
	let (_, _, ex_ua) = assert_parity("sha256rnds2_unaligned_gp", &[0x0F, 0x38, 0xCB, 0x07, 0x0F, 0x0B], 32, &init);
	assert_eq!(ex_ua, Exit::Fault(13));
}
