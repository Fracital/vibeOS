//! Differential parity tests for Wave 13B: MMX, mixed SSE/MMX, FMA3, SSSE3/SSE4.1/SSE4.2,
//! and VEX extensions in vibe-jit against the vibe-cpu interpreter (`--features vibe-cpu`).

use std::ffi::c_void;

use vibe_jit::{Exit, Jit, JitState, MemoryModel, Options};

#[derive(Clone)]
struct InitState {
	gpr: [u64; 16],
	xmm: [u128; 16],
	ymmh: [u128; 16],
	mmx: [u64; 8],
	fpu_tag: u16,
	fpu_sw: u16,
	fpu_top: u8,
	rflags: u64,
	mxcsr: u32,
	xcr0: u64,
	cr0_set: u64,
	cr4_clear: u64,
	mem_writes: Vec<(usize, Vec<u8>)>,
}

impl Default for InitState {
	fn default() -> Self {
		Self {
			gpr: [0; 16],
			xmm: [0; 16],
			ymmh: [0; 16],
			mmx: [0; 8],
			fpu_tag: 0xFFFF,
			fpu_sw: 0,
			fpu_top: 0,
			rflags: 0x202,
			mxcsr: 0x1F80,
			xcr0: 7,
			cr0_set: 0,
			cr4_clear: 0,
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
	fn write_u128(&mut self, addr: usize, v: u128) {
		self.mem_writes.push((addr, v.to_le_bytes().to_vec()));
	}
	fn write_u256(&mut self, addr: usize, lo: u128, hi: u128) {
		self.write_u128(addr, lo);
		self.write_u128(addr + 16, hi);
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
	st.mmx = init.mmx;
	st.fpu_tag = init.fpu_tag;
	st.fpu_sw = init.fpu_sw;
	st.fpu_top = init.fpu_top;
	st.rflags = init.rflags;
	st.mxcsr = init.mxcsr;
	st.xcr0 = init.xcr0;
	st.cr0 |= init.cr0_set;
	st.cr4 &= !init.cr4_clear;
	st.cpl = 0;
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
	for i in 0..8 {
		cpu.fpu.st[i].m = init.mmx[i];
		cpu.fpu.st[i].se = 0x3FFF;
	}
	cpu.fpu.tag = init.fpu_tag;
	cpu.fpu.sw = init.fpu_sw;
	cpu.fpu.top = init.fpu_top;
	cpu.rflags = init.rflags;
	cpu.fpu.mxcsr = init.mxcsr;
	cpu.sys.xcr0 = init.xcr0;
	cpu.sys.cr0 |= init.cr0_set;
	cpu.sys.cr4 &= !init.cr4_clear;
	cpu.sys.cpl = 0;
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

fn assert_parity(label: &str, code: &[u8], mode: u32, init: &InitState) -> (JitState, Vec<u8>, Exit) {
	let (st_f, mem_f, exit_f) = run_jit(code, mode, init, MemoryModel::Flat);
	let (st_c, mem_c, exit_c) = run_jit(code, mode, init, MemoryModel::Callback);
	assert_eq!(exit_f, exit_c, "{label}: flat vs callback exit");
	assert_eq!(st_f.rip, st_c.rip, "{label}: flat vs callback rip");
	assert_eq!(st_f.flags(), st_c.flags(), "{label}: flat vs callback rflags");
	assert_eq!(st_f.gpr, st_c.gpr, "{label}: flat vs callback gpr");
	assert_eq!(st_f.xmm, st_c.xmm, "{label}: flat vs callback xmm");
	assert_eq!(st_f.ymmh, st_c.ymmh, "{label}: flat vs callback ymmh");
	assert_eq!(st_f.mmx, st_c.mmx, "{label}: flat vs callback mmx");
	assert_eq!(st_f.fpu_tag, st_c.fpu_tag, "{label}: flat vs callback fpu_tag");
	assert_eq!(st_f.fpu_top, st_c.fpu_top, "{label}: flat vs callback fpu_top");
	assert_eq!(st_f.mmx_written, st_c.mmx_written, "{label}: flat vs callback mmx_written");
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
		for r in 0..16 {
			assert_eq!(st_f.xmm[r], cpu.fpu.xmm[r], "{label}: xmm{r} mismatch");
			assert_eq!(st_f.ymmh[r], cpu.fpu.ymmh[r], "{label}: ymmh{r} mismatch");
		}
		for r in 0..8 {
			assert_eq!(st_f.mmx[r], cpu.fpu.st[r].m, "{label}: mm{r} mismatch");
			if st_f.mmx_written & (1 << r) != 0 {
				assert_eq!(cpu.fpu.st[r].se, 0xFFFF, "{label}: st[{r}].se must be 0xFFFF when written by MMX");
			} else {
				assert_eq!(cpu.fpu.st[r].se, 0x3FFF, "{label}: st[{r}].se must stay untouched when not written");
			}
		}
		assert_eq!(st_f.fpu_tag, cpu.fpu.tag, "{label}: fpu_tag mismatch");
		assert_eq!(st_f.fpu_top, cpu.fpu.top, "{label}: fpu_top mismatch");
		assert_eq!(mem_f, mem_i, "{label}: memory mismatch");
	}

	(st_f, mem_f, exit_f)
}

fn vex3(r: bool, b: bool, map: u8, w: bool, vvvv: u8, l: bool, pp: u8, op: u8, modrm: u8) -> [u8; 5] {
	let b1 = ((r as u8 ^ 1) << 7) | 0x40 | ((b as u8 ^ 1) << 5) | (map & 0x1F);
	let b2 = ((w as u8) << 7) | (((!vvvv) & 0xF) << 3) | ((l as u8) << 2) | (pp & 3);
	[0xC4, b1, b2, op, modrm]
}

fn pack_f32x4(a: [f32; 4]) -> u128 {
	let mut b = [0u8; 16];
	for (i, v) in a.iter().enumerate() {
		b[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
	}
	u128::from_le_bytes(b)
}

fn pack_f64x2(a: [f64; 2]) -> u128 {
	let mut b = [0u8; 16];
	for (i, v) in a.iter().enumerate() {
		b[i * 8..i * 8 + 8].copy_from_slice(&v.to_le_bytes());
	}
	u128::from_le_bytes(b)
}

#[test]
fn mmx_moves_tag_top_faults_and_mixed_sse_parity() {
	// 1) MOVD / MOVQ / MOVNTQ / MOVQ2DQ / MOVDQ2Q and tag=0, top=0, se=0xFFFF
	let mut init = InitState::default();
	init.gpr[0] = 0x1122_3344_5566_7788; // rax
	init.gpr[6] = 0x2000; // rsi
	init.gpr[7] = 0x2040; // rdi
	init.fpu_top = 5;
	init.fpu_tag = 0xAA55;
	init.mmx[1] = 0xCAFE_BABE_DEAD_BEEF;
	init.mmx[2] = 0x0102_0304_0506_0708;
	init.xmm[3] = 0xAAAA_BBBB_CCCC_DDDD_1234_5678_9ABC_DEF0;
	init.ymmh[0] = 0x9999_8888_7777_6666_5555_4444_3333_2222;
	init.write_u32(0x2000, 0xAABB_CCDD);
	init.write_u64(0x2008, 0xFEDC_BA98_7654_3210);

	let code = [
		0x0F, 0x6E, 0xC0, // movd mm0, eax
		0x48, 0x0F, 0x6E, 0xE8, // movq mm5, rax
		0x0F, 0x7E, 0xCB, // movd ebx, mm1
		0x48, 0x0F, 0x7E, 0xC9, // movq rcx, mm1
		0x0F, 0x6F, 0x56, 0x08, // movq mm2, [rsi+8]
		0x0F, 0x7F, 0x17, // movq [rdi], mm2
		0x0F, 0xE7, 0x4F, 0x08, // movntq [rdi+8], mm1
		0xF3, 0x0F, 0xD6, 0xC1, // movq2dq xmm0, mm1
		0xF2, 0x0F, 0xD6, 0xE3, // movdq2q mm4, xmm3
		0x0F, 0x6E, 0x36, // movd mm6, [rsi]
		0x0F, 0x7E, 0x77, 0x10, // movd [rdi+16], mm6
		0x0F, 0x0B, // ud2
	];
	let (st, _, ex) = assert_parity("mmx_moves_tag_top", &code, 64, &init);
	assert_eq!(ex, Exit::Fault(6));
	assert_eq!(st.fpu_tag, 0);
	assert_eq!(st.fpu_top, 0);
	assert_eq!(st.mmx_written, (1 << 0) | (1 << 2) | (1 << 4) | (1 << 5) | (1 << 6));
	assert_eq!(st.ymmh[0], init.ymmh[0]);

	// 2) EMMS sets fpu_tag = 0xFFFF without clearing mmx_written
	let mut code_emms = vec![0x0F, 0x6F, 0xC1, 0x0F, 0x77, 0x0F, 0x0B]; // movq mm0, mm1; emms; ud2
	let (st_e, _, ex_e) = assert_parity("mmx_emms", &code_emms, 64, &init);
	assert_eq!(ex_e, Exit::Fault(6));
	assert_eq!(st_e.fpu_tag, 0xFFFF);
	assert_eq!(st_e.mmx_written, 1 << 0);
	assert_eq!(st_e.mmx[0], init.mmx[1]);

	// 3) Read-only MMX op (movq [rdi], mm1) sets top=0, tag=0 but does NOT mark mmx_written[1]
	let (st_ro, _, _) = assert_parity("mmx_readonly_mem", &[0x0F, 0x7F, 0x0F, 0x0F, 0x0B], 64, &init);
	assert_eq!(st_ro.fpu_tag, 0);
	assert_eq!(st_ro.fpu_top, 0);
	assert_eq!(st_ro.mmx_written, 0);

	// 4) Fault checks: CR0.EM -> #UD(6), CR0.TS -> #NM(7), pending x87 SW.ES & CR0.NE -> #MF(16),
	//    and !CR4.OSFXSR succeeds for pure MMX while failing #UD for movq2dq
	let mut init_em = init.clone();
	init_em.cr0_set = 1 << 2;
	let (_, _, ex_em) = assert_parity("mmx_cr0_em_ud", &code_emms, 64, &init_em);
	assert_eq!(ex_em, Exit::Fault(6));

	let mut init_ts = init.clone();
	init_ts.cr0_set = 1 << 3;
	let (_, _, ex_ts) = assert_parity("mmx_cr0_ts_nm", &code_emms, 64, &init_ts);
	assert_eq!(ex_ts, Exit::Fault(7));

	let mut init_mf_no_ne = init.clone();
	init_mf_no_ne.fpu_sw = 0x80;
	let (_, _, ex_mf_no_ne) = assert_parity("mmx_pending_no_ne", &code_emms, 64, &init_mf_no_ne);
	assert_eq!(ex_mf_no_ne, Exit::Fault(6));

	let mut init_mf = init.clone();
	init_mf.fpu_sw = 0x80;
	init_mf.cr0_set = 1 << 5; // CR0.NE
	let (_, _, ex_mf) = assert_parity("mmx_pending_mf", &code_emms, 64, &init_mf);
	assert_eq!(ex_mf, Exit::Fault(16));

	let mut init_nofx = init.clone();
	init_nofx.cr4_clear = 1 << 9;
	let (_, _, ex_nofx_mmx) = assert_parity("mmx_no_osfxsr_ok", &code_emms, 64, &init_nofx);
	assert_eq!(ex_nofx_mmx, Exit::Fault(6)); // ran through ud2!

	code_emms = vec![0xF3, 0x0F, 0xD6, 0xC1, 0x0F, 0x0B]; // movq2dq xmm0, mm1; ud2
	let (_, _, ex_nofx_sse) = assert_parity("movq2dq_no_osfxsr_ud", &code_emms, 64, &init_nofx);
	assert_eq!(ex_nofx_sse, Exit::Fault(6));

	// 5) CVTPI2PS / CVTPI2PD / CVTPS2PI / CVTTPS2PI / CVTPD2PI / CVTTPD2PI
	init.xmm[4] = 0xDEAD_BEEF_CAFE_BABE_0000_0000_0000_0000;
	init.xmm[5] = pack_f32x4([-1.75, 2.5, 9.0, 10.0]);
	init.xmm[6] = pack_f64x2([-3.6, 1e20]); // 1e20 overflows i32 -> 0x8000_0000
	init.mmx[7] = ((-42i32 as u32) as u64) | ((1234u64) << 32);
	let code_cvt = [
		0x0F, 0x2A, 0xE7, // cvtpi2ps xmm4, mm7 (keeps upper 64 bits of xmm4)
		0x66, 0x0F, 0x2A, 0xC7, // cvtpi2pd xmm0, mm7
		0x0F, 0x2D, 0xCD, // cvtps2pi mm1, xmm5
		0x0F, 0x2C, 0xD5, // cvttps2pi mm2, xmm5
		0x66, 0x0F, 0x2D, 0xDE, // cvtpd2pi mm3, xmm6
		0x66, 0x0F, 0x2C, 0xE6, // cvttpd2pi mm4, xmm6
		0x0F, 0x0B, // ud2
	];
	assert_parity("mmx_cvt_pi", &code_cvt, 64, &init);
}

#[test]
fn mmx_alu_shifts_pack_unpack_shuffle_and_ssse3_parity() {
	let mut init = InitState::default();
	init.gpr[0] = 0x1234_5678; // rax
	init.gpr[6] = 0x2000; // rsi
	init.mmx[0] = 0x0180_FF7F_0010_807F;
	init.mmx[1] = 0x0280_0102_FFF0_8080;
	init.mmx[2] = 0xF0E0_D0C0_0809_0A0B;
	init.mmx[3] = 0x8001_7FFF_0000_FFFF;
	init.mmx[4] = 0x0003_0002_0001_0000;
	init.mmx[5] = 0x0F80_0807_0605_0400; // bit 3 set (0x08, 0x0F) tests &7 wrapping on PSHUFB!
	init.mmx[6] = 0x0000_0000_0000_0005; // shift count 5
	init.mmx[7] = 0x0000_0000_0000_0040; // shift count 64 (overflows w/d/q!)
	init.write_u64(0x2000, 0x1122_3344_5566_7788);
	init.write_u16(0x2008, 0xABCD);

	let code_alu = [
		0x0F, 0xEF, 0xC0, // pxor mm0, mm0
		0x0F, 0xEB, 0xC1, // por mm0, mm1
		0x0F, 0xDB, 0xC2, // pand mm0, mm2
		0x0F, 0xDF, 0xC3, // pandn mm0, mm3
		0x0F, 0xFC, 0xC1, // paddb mm0, mm1
		0x0F, 0xFD, 0xC2, // paddw mm0, mm2
		0x0F, 0xFE, 0xC3, // paddd mm0, mm3
		0x0F, 0xD4, 0xC4, // paddq mm0, mm4
		0x0F, 0xF8, 0xD1, // psubb mm2, mm1
		0x0F, 0xF9, 0xD3, // psubw mm2, mm3
		0x0F, 0xFA, 0xD4, // psubd mm2, mm4
		0x0F, 0xFB, 0xD0, // psubq mm2, mm0
		0x0F, 0xDC, 0xCB, // paddusb mm1, mm3
		0x0F, 0xDD, 0xCC, // paddusw mm1, mm4
		0x0F, 0xEC, 0xCD, // paddsb mm1, mm5
		0x0F, 0xED, 0xCE, // paddsw mm1, [rsi] (0x2000) -> Wait: 0x0E? No, 0x0E is mm1,[rsi]; 0xCE is mm1,mm6
		0x0F, 0xD8, 0xDC, // psubusb mm3, mm4
		0x0F, 0xD9, 0xDD, // psubusw mm3, mm5
		0x0F, 0xE8, 0xDE, // psubsb mm3, mm6
		0x0F, 0xE9, 0xDF, // psubsw mm3, mm7
		0x0F, 0xD5, 0xE0, // pmullw mm4, mm0
		0x0F, 0xE5, 0xE1, // pmulhw mm4, mm1
		0x0F, 0xE4, 0xE2, // pmulhuw mm4, mm2
		0x0F, 0xF4, 0xE3, // pmuludq mm4, mm3
		0x0F, 0xF5, 0xE5, // pmaddwd mm4, mm5
		0x0F, 0x38, 0x0B, 0xE2, // pmulhrsw mm4, mm2
		0x0F, 0x38, 0x04, 0xE3, // pmaddubsw mm4, mm3
		0x0F, 0xE0, 0xC2, // pavgb mm0, mm2
		0x0F, 0xE3, 0xC3, // pavgw mm0, mm3
		0x0F, 0xDA, 0xC4, // pminub mm0, mm4
		0x0F, 0xDE, 0xC5, // pmaxub mm0, mm5
		0x0F, 0xEA, 0xC1, // pminsw mm0, mm1
		0x0F, 0xEE, 0xC2, // pmaxsw mm0, mm2
		0x0F, 0xF6, 0xC3, // psadbw mm0, mm3
		0x0F, 0x74, 0xD0, // pcmpeqb mm2, mm0
		0x0F, 0x75, 0xD1, // pcmpeqw mm2, mm1
		0x0F, 0x76, 0xD3, // pcmpeqd mm2, mm3
		0x0F, 0x64, 0xD4, // pcmpgtb mm2, mm4
		0x0F, 0x65, 0xD5, // pcmpgtw mm2, mm5
		0x0F, 0x66, 0xD6, // pcmpgtd mm2, mm6
		0x0F, 0x0B, // ud2
	];
	assert_parity("mmx_alu_32", &code_alu, 32, &init);
	assert_parity("mmx_alu_64", &code_alu, 64, &init);

	let code_shuf_pack_shift = [
		0x0F, 0x38, 0x00, 0xC5, // pshufb mm0, mm5 (tests & 7 wrapping!)
		0x0F, 0x70, 0xC9, 0xB1, // pshufw mm1, mm1, 0xB1
		0x0F, 0x3A, 0x0F, 0xD0, 0x05, // palignr mm2, mm0, 5
		0x0F, 0x3A, 0x0F, 0xD8, 0x12, // palignr mm3, mm0, 18 (>= 16 -> 0)
		0x0F, 0x63, 0xC1, // packsswb mm0, mm1
		0x0F, 0x6B, 0xD3, // packssdw mm2, mm3
		0x0F, 0x67, 0xE5, // packuswb mm4, mm5
		0x0F, 0x60, 0xC2, // punpcklbw mm0, mm2
		0x0F, 0x61, 0xCA, // punpcklwd mm1, mm2
		0x0F, 0x62, 0xD3, // punpckldq mm2, mm3
		0x0F, 0x68, 0xDC, // punpckhbw mm3, mm4
		0x0F, 0x69, 0xE5, // punpckhwd mm4, mm5
		0x0F, 0x6A, 0xEE, // punpckhdq mm5, mm6
		0x0F, 0x38, 0x1C, 0xC0, // pabsb mm0, mm0
		0x0F, 0x38, 0x1D, 0xC9, // pabsw mm1, mm1
		0x0F, 0x38, 0x1E, 0xD2, // pabsd mm2, mm2
		0x0F, 0x38, 0x08, 0xC1, // psignb mm0, mm1
		0x0F, 0x38, 0x09, 0xCA, // psignw mm1, mm2
		0x0F, 0x38, 0x0A, 0xD3, // psignd mm2, mm3
		0x0F, 0x38, 0x01, 0xC1, // phaddw mm0, mm1
		0x0F, 0x38, 0x02, 0xCA, // phaddd mm1, mm2
		0x0F, 0x38, 0x03, 0xD3, // phaddsw mm2, mm3
		0x0F, 0x38, 0x05, 0xDC, // phsubw mm3, mm4
		0x0F, 0x38, 0x06, 0xE5, // phsubd mm4, mm5
		0x0F, 0x38, 0x07, 0xEE, // phsubsw mm5, mm6
		0x0F, 0x71, 0xF0, 0x03, // psllw mm0, 3
		0x0F, 0x71, 0xD1, 0x04, // psrlw mm1, 4
		0x0F, 0x71, 0xE2, 0x1F, // psraw mm2, 31 (clamped sign-fill)
		0x0F, 0xF2, 0xDE, // pslld mm3, mm6
		0x0F, 0xD3, 0xE7, // psrlq mm4, mm7 (64 -> 0!)
		0x0F, 0xE2, 0xEF, // psrad mm5, mm7 (64 -> sign fill!)
		0x0F, 0xC4, 0xC0, 0x02, // pinsrw mm0, eax, 2
		0x0F, 0xC4, 0x4E, 0x08, 0x03, // pinsrw mm1, word ptr [rsi+8], 3
		0x0F, 0xC5, 0xD8, 0x01, // pextrw ebx, mm0, 1
		0x0F, 0xD7, 0xD2, // pmovmskb edx, mm2
		0x0F, 0x0B, // ud2
	];
	assert_parity("mmx_shuf_pack_shift", &code_shuf_pack_shift, 64, &init);
}

#[test]
fn fma3_128_256_scalar_and_edge_cases_parity() {
	let mut init = InitState::default();
	init.gpr[6] = 0x2000; // rsi
	init.gpr[7] = 0x2023; // rdi (unaligned ok in VEX!)
	init.xmm[0] = pack_f32x4([1.5, -2.25, 0.0, -0.0]);
	init.ymmh[0] = pack_f32x4([3.5, 4.0, -1.25, 8.0]);
	init.xmm[1] = pack_f32x4([2.0, -3.5, -0.0, 5.0]);
	init.ymmh[1] = pack_f32x4([-0.5, 1.25, 6.0, -2.0]);
	init.xmm[2] = pack_f32x4([0.75, 1.5, 0.0, -4.0]);
	init.ymmh[2] = pack_f32x4([2.25, -3.0, 0.5, 7.0]);
	init.xmm[3] = pack_f64x2([1.25, -3.5]);
	init.ymmh[3] = pack_f64x2([4.5, -0.5]);
	init.xmm[4] = pack_f64x2([-2.0, 0.75]);
	init.ymmh[4] = pack_f64x2([1.5, 6.25]);
	init.xmm[5] = pack_f64x2([0.5, 2.5]);
	init.ymmh[5] = pack_f64x2([-3.25, 1.0]);
	// Distinct upper elements in xmm8..10 to verify scalar FMA keeps op0's upper elements!
	init.xmm[8] = 0xDEAD_BEEF_CAFE_BABE_1111_2222_0000_0000 | (2.5f32.to_bits() as u128);
	init.ymmh[8] = 0x9999_8888_7777_6666_5555_4444_3333_2222;
	init.xmm[9] = 0x1122_3344_5566_7788_0000_0000_0000_0000 | (3.25f64.to_bits() as u128);
	init.ymmh[9] = 0xAAAA_BBBB_CCCC_DDDD_EEEE_FFFF_0000_1111;
	init.write_u256(0x2000, pack_f32x4([0.25, -1.5, 2.0, -0.5]), pack_f32x4([1.0, 2.0, 3.0, 4.0]));
	init.write_u256(0x2023, pack_f64x2([0.125, -2.5]), pack_f64x2([3.0, -1.25]));

	let mut code = Vec::new();
	// 128-bit packed ps: 132, 213, 231 across madd/msub/nmadd/nmsub/maddsub/msubadd
	code.extend_from_slice(&vex3(false, false, 2, false, 1, false, 1, 0x98, 0xC2)); // vfmadd132ps xmm0, xmm1, xmm2
	code.extend_from_slice(&vex3(false, false, 2, false, 2, false, 1, 0xAA, 0x0E)); // vfmsub213ps xmm1, xmm2, [rsi]
	code.extend_from_slice(&vex3(false, false, 2, false, 0, false, 1, 0xBC, 0xD1)); // vfnmadd231ps xmm2, xmm0, xmm1
	code.extend_from_slice(&vex3(true, false, 2, false, 1, false, 1, 0x9E, 0xD0)); // vfnmsub132ps xmm10, xmm1, xmm0
	code.extend_from_slice(&vex3(true, false, 2, false, 2, false, 1, 0xA6, 0xD8)); // vfmaddsub213ps xmm11, xmm2, xmm0
	code.extend_from_slice(&vex3(true, false, 2, false, 0, false, 1, 0xB7, 0xE1)); // vfmsubadd231ps xmm12, xmm0, xmm1
	// 256-bit packed ps & pd
	code.extend_from_slice(&vex3(true, false, 2, false, 1, true, 1, 0x98, 0xEE)); // vfmadd132ps ymm13, ymm1, [rsi] (modrm 0x2E for r13)
	code.pop();
	code.push(0x2E);
	code.extend_from_slice(&vex3(true, false, 2, true, 4, true, 1, 0xAE, 0x37)); // vfmsub213pd ymm14, ymm4, [rdi] (unaligned!)
	code.extend_from_slice(&vex3(true, false, 2, true, 3, true, 1, 0xBC, 0xFC)); // vfnmadd231pd ymm15, ymm3, ymm4
	code.extend_from_slice(&vex3(false, false, 2, true, 4, true, 1, 0x96, 0xDD)); // vfmaddsub132pd ymm3, ymm4, ymm5
	code.extend_from_slice(&vex3(false, false, 2, true, 3, true, 1, 0xA7, 0xE5)); // vfmsubadd213pd ymm4, ymm3, ymm5
	// Scalar ss & sd (r0 != r1 to verify upper lanes come from r0!)
	code.extend_from_slice(&vex3(true, false, 2, false, 1, false, 1, 0x99, 0xC2)); // vfmadd132ss xmm8, xmm1, xmm2
	code.extend_from_slice(&vex3(true, false, 2, true, 4, false, 1, 0xBB, 0x0F)); // vfmsub231sd xmm9, xmm4, [rdi]
	code.extend_from_slice(&[0x0F, 0x0B]); // ud2

	let (st, _, ex) = assert_parity("fma3_all_forms", &code, 64, &init);
	assert_eq!(ex, Exit::Fault(6));
	assert_eq!(st.xmm[8] >> 32, init.xmm[8] >> 32);
	assert_eq!(st.xmm[9] >> 64, init.xmm[9] >> 64);
	assert_eq!(st.ymmh[8], 0);
	assert_eq!(st.ymmh[9], 0);
	assert_eq!(st.ymmh[0], 0);
}

#[test]
fn wave13b_sse41_sse42_ssse3_vex_parity() {
	let mut init = InitState::default();
	init.gpr[0] = 6; // rax explicit length for pcmpestr
	init.gpr[2] = 5; // rdx explicit length for pcmpestr
	init.gpr[6] = 0x2000; // rsi (16-byte aligned)
	init.gpr[7] = 0x2013; // rdi (unaligned)
	init.xmm[0] = pack_f32x4([-1.6, 2.5, -0.0, 3.4]);
	init.ymmh[0] = pack_f32x4([1.25, -2.5, 4.9, -0.1]);
	init.xmm[1] = pack_f32x4([2.0, -4.0, 5.0, 0.5]);
	init.ymmh[1] = pack_f32x4([-1.0, 3.0, 2.0, -8.0]);
	init.xmm[2] = pack_f64x2([-3.75, 4.5]);
	init.ymmh[2] = pack_f64x2([2.25, -1.5]);
	init.xmm[3] = 0x0102_0304_0506_0708_F0E0_D0C0_B0A0_9080;
	init.ymmh[3] = 0x1122_3344_5566_7788_99AA_BBCC_DDEE_FF00;
	init.xmm[4] = u128::from_le_bytes(*b"hello\0world12345");
	init.xmm[5] = u128::from_le_bytes(*b"xxllo\0yyyyyyyyyy");
	init.ymmh[6] = 0xDEAD_BEEF_CAFE_BABE_1111_2222_3333_4444;
	init.write_u128(0x2000, pack_f32x4([0.5, 1.5, -2.5, 3.5]));
	init.write_u128(0x2013, u128::from_le_bytes(*b"world\0xxxxxxxxxx"));

	let mut code = Vec::new();
	// Legacy PHADD* / PHSUB* / PSIGN* / ROUND* / DPPS / DPPD / MPSADBW / INSERTPS / EXTRACTPS
	code.extend_from_slice(&[0x66, 0x0F, 0x38, 0x01, 0xDB]); // phaddw xmm3, xmm3
	code.extend_from_slice(&[0x66, 0x0F, 0x38, 0x05, 0xD8]); // phsubw xmm3, xmm0
	code.extend_from_slice(&[0x66, 0x0F, 0x38, 0x08, 0xD9]); // psignb xmm3, xmm1
	code.extend_from_slice(&[0x66, 0x0F, 0x3A, 0x08, 0xF0, 0x01]); // roundps xmm6, xmm0, 1 (floor)
	code.extend_from_slice(&[0x66, 0x0F, 0x3A, 0x09, 0xFA, 0x02]); // roundpd xmm7, xmm2, 2 (ceil)
	code.extend_from_slice(&[0x66, 0x44, 0x0F, 0x3A, 0x0A, 0xC0, 0x03]); // roundss xmm8, xmm0, 3 (trunc)
	code.extend_from_slice(&[0x66, 0x44, 0x0F, 0x3A, 0x0B, 0xCA, 0x04]); // roundsd xmm9, xmm2, 4 (mxcsr)
	code.extend_from_slice(&[0x66, 0x44, 0x0F, 0x3A, 0x40, 0x16, 0xF5]); // dpps xmm10, [rsi], 0xF5
	code.extend_from_slice(&[0x66, 0x44, 0x0F, 0x3A, 0x41, 0xDA, 0x31]); // dppd xmm11, xmm2, 0x31
	code.extend_from_slice(&[0x66, 0x44, 0x0F, 0x3A, 0x42, 0xE3, 0x05]); // mpsadbw xmm12, xmm3, 0x05
	code.extend_from_slice(&[0x66, 0x44, 0x0F, 0x3A, 0x21, 0xE8, 0x95]); // insertps xmm13, xmm0, 0x95
	code.extend_from_slice(&[0x66, 0x44, 0x0F, 0x3A, 0x17, 0xC3, 0x02]); // extractps ebx, xmm8, 2
	// VEX 256-bit VPHADD* / VPSIGN* / VROUNDPS / VDPPS / VMPSADBW + VINSERTPS / VEXTRACTPS
	code.extend_from_slice(&vex3(true, false, 2, false, 3, true, 1, 0x02, 0xF0)); // vphaddd ymm14, ymm3, ymm0
	code.extend_from_slice(&vex3(true, false, 2, false, 3, true, 1, 0x0A, 0xF9)); // vpsignd ymm15, ymm3, ymm1
	code.extend_from_slice(&vex3(false, false, 3, false, 0, true, 1, 0x08, 0xF0)); // vroundps ymm6, ymm0, 0
	code.push(0x00);
	code.extend_from_slice(&vex3(false, false, 3, false, 0, true, 1, 0x40, 0xF9)); // vdpps ymm7, ymm0, ymm1, 0xFB
	code.push(0xFB);
	code.extend_from_slice(&vex3(false, false, 3, false, 3, true, 1, 0x42, 0xEB)); // vmpsadbw ymm5, ymm3, ymm3, 0x09
	code.push(0x09);
	// PCMPESTRI / PCMPISTRI / VPCMPISTRI / PCMPISTRM
	code.extend_from_slice(&[0x66, 0x0F, 0x3A, 0x63, 0xE5, 0x0C]); // pcmpistri xmm4, xmm5, 0x0C
	code.extend_from_slice(&[0x66, 0x0F, 0x3A, 0x61, 0x27, 0x0C]); // pcmpestri xmm4, [rdi], 0x0C (unaligned ok!)
	code.extend_from_slice(&[0x66, 0x0F, 0x3A, 0x62, 0xE5, 0x40]); // pcmpistrm xmm4, xmm5, 0x40 (writes xmm0)
	code.extend_from_slice(&[0x0F, 0x0B]); // ud2

	assert_parity("wave13b_sse41_sse42_ssse3_vex", &code, 64, &init);

	// Check alignment fault on legacy DPPS with unaligned [rdi]
	let (_, _, ex_ua) = assert_parity("dpps_unaligned_gp", &[0x66, 0x0F, 0x3A, 0x40, 0x07, 0xFF, 0x0F, 0x0B], 64, &init);
	assert_eq!(ex_ua, Exit::Fault(13));

	// VEX forms: VLDMXCSR/VSTMXCSR, VPINSR*/VPEXTR*, VINSERTPS/VEXTRACTPS, VROUNDSS/VROUNDSD/VROUNDPD,
	// VDPPD, VPCMPISTRM (zeroes ymmh0!), VPCMPESTRI, PCMPESTRI64/PCMPESTRM64
	let mut code_v = Vec::new();
	init.write_u32(0x2040, 0x1F80 | (2 << 13)); // round up
	init.write_u32(0x2044, 0x1F80); // round nearest
	code_v.extend_from_slice(&[0xC5, 0xF8, 0xAE, 0x56, 0x40]); // vldmxcsr [rsi+0x40]
	code_v.extend_from_slice(&[0xC5, 0xF8, 0xAE, 0x5F, 0x40]); // vstmxcsr [rdi+0x40]
	code_v.extend_from_slice(&vex3(true, false, 3, false, 1, false, 1, 0x0A, 0xC2)); // vroundss xmm8, xmm1, xmm2, 4
	code_v.push(0x04);
	code_v.extend_from_slice(&vex3(true, false, 3, false, 2, false, 1, 0x0B, 0x0E)); // vroundsd xmm9, xmm2, [rsi], 4
	code_v.push(0x04);
	code_v.extend_from_slice(&[0xC5, 0xF8, 0xAE, 0x56, 0x44]); // vldmxcsr [rsi+0x44] (restore RN)
	code_v.extend_from_slice(&vex3(true, false, 3, false, 0, true, 1, 0x09, 0xD2)); // vroundpd ymm10, ymm2, 3
	code_v.push(0x03);
	code_v.extend_from_slice(&vex3(true, false, 3, false, 1, false, 1, 0x41, 0xDA)); // vdppd xmm11, xmm1, xmm2, 0x33
	code_v.push(0x33);
	code_v.extend_from_slice(&vex3(true, false, 3, false, 1, false, 1, 0x21, 0xE0)); // vinsertps xmm12, xmm1, xmm0, 0x62
	code_v.push(0x62);
	code_v.extend_from_slice(&vex3(true, false, 3, false, 0, false, 1, 0x17, 0xE3)); // vextractps ebx, xmm12, 1
	code_v.push(0x01);
	code_v.extend_from_slice(&vex3(true, false, 3, false, 1, false, 1, 0x22, 0xE8)); // vpinsrd xmm13, xmm1, eax, 2
	code_v.push(0x02);
	code_v.extend_from_slice(&vex3(true, false, 3, false, 0, false, 1, 0x16, 0xED)); // vpextrd ebp, xmm13, 2
	code_v.push(0x02);
	code_v.extend_from_slice(&vex3(false, false, 3, false, 0, false, 1, 0x62, 0xE5)); // vpcmpistrm xmm4, xmm5, 0x40 (zeroes ymmh0!)
	code_v.push(0x40);
	code_v.extend_from_slice(&[0x66, 0x48, 0x0F, 0x3A, 0x61, 0xE5, 0x0C]); // pcmpestri64 xmm4, xmm5, 0x0C
	code_v.extend_from_slice(&[0x0F, 0x0B]); // ud2
	let (st_v, _, ex_v) = assert_parity("wave13b_vex_extra", &code_v, 64, &init);
	assert_eq!(ex_v, Exit::Fault(6));
	assert_eq!(st_v.ymmh[0], 0);
	assert_eq!(st_v.ymmh[8], 0);
	assert_eq!(st_v.ymmh[11], 0);
	assert_eq!(st_v.ymmh[12], 0);
	assert_eq!(st_v.ymmh[13], 0);
}
