//! Differential parity tests for SSE/SSE2 scalar FP, conversions, and packed integer/float ops
//! in vibe-jit against the vibe-cpu interpreter (when compiled with `--features vibe-cpu`) and
//! standalone invariants.

use std::ffi::c_void;

use vibe_jit::{supports, Exit, Jit, JitState, MemoryModel, Options, DF};

#[derive(Clone)]
struct InitState {
	gpr: [u64; 16],
	xmm: [u128; 16],
	rflags: u64,
	mxcsr: u32,
	mem_writes: Vec<(usize, Vec<u8>)>,
}

impl Default for InitState {
	fn default() -> Self {
		Self { gpr: [0; 16], xmm: [0; 16], rflags: 0x202, mxcsr: 0x1F80, mem_writes: Vec::new() }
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
	let a = addr as usize;
	let Some(src) = mem.get(a..a + len as usize) else { return 1 };
	unsafe { std::ptr::copy_nonoverlapping(src.as_ptr(), buf, len as usize) };
	0
}

unsafe extern "C" fn cb_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
	let mem = unsafe { &mut *(ctx as *mut Vec<u8>) };
	let a = addr as usize;
	let Some(dst) = mem.get_mut(a..a + len as usize) else { return 1 };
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
	st.rflags = init.rflags;
	st.mxcsr = init.mxcsr;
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
	cpu.rflags = init.rflags;
	cpu.fpu.mxcsr = init.mxcsr;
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

	// MMX instructions must NOT be claimed by supports()
	assert!(!supports(&[0x0F, 0xFE, 0xC1], 32, false)); // paddd mm0, mm1
	assert!(!supports(&[0x0F, 0xD7, 0xC0], 32, false)); // pmovmskb eax, mm0
	assert!(!supports(&[0x0F, 0x71, 0xF0, 0x01], 32, false)); // psllw mm0, 1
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
