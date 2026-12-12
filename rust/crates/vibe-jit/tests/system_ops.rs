//! Tests for vibe-jit system, atomic and SSE comparison lowerings:
//! LOCK CMPXCHG8B/16B, SWAPGS, RDTSC/RDTSCP, FSGSBASE, LDMXCSR/STMXCSR, COMI/UCOMI.

use vibe_jit::{Exit, Jit, JitState, MemoryModel, Options, CF, FS, GS, PF, ZF};

fn run_flat(code: &[u8], mode: u32, init: impl FnOnce(&mut JitState, &mut [u8])) -> (JitState, Vec<u8>, Exit) {
	let mut mem = vec![0u8; 0x10000];
	mem[0x1000..0x1000 + code.len()].copy_from_slice(code);
	let mut st = JitState::new(mode);
	st.rip = 0x1000;
	st.mem_base = mem.as_mut_ptr();
	st.mem_size = mem.len() as u64;
	st.budget = 64;
	init(&mut st, &mut mem);
	let mut jit = Jit::new(Options { memory: MemoryModel::Flat, ..Options::default() });
	let exit = jit.run(&mut st);
	(st, mem, exit)
}

#[test]
fn cmpxchg16b_match_mismatch_and_alignment() {
	// lock cmpxchg16b [rsi]; ud2
	let code = [0xF0, 0x48, 0x0F, 0xC7, 0x0E, 0x0F, 0x0B];
	// Match case
	let (st, mem, exit) = run_flat(&code, 64, |st, mem| {
		st.gpr[6] = 0x2000; // RSI (16-byte aligned)
		mem[0x2000..0x2008].copy_from_slice(&0x1122_3344_5566_7788u64.to_le_bytes());
		mem[0x2008..0x2010].copy_from_slice(&0x99AA_BBCC_DDEE_FF00u64.to_le_bytes());
		st.gpr[0] = 0x1122_3344_5566_7788; // RAX
		st.gpr[2] = 0x99AA_BBCC_DDEE_FF00; // RDX
		st.gpr[3] = 0xDEAD_BEEF_CAFE_BABE; // RBX
		st.gpr[1] = 0x0123_4567_89AB_CDEF; // RCX
	});
	assert_eq!(exit, Exit::Fault(6)); // hit ud2
	assert_ne!(st.flags() & ZF, 0);
	assert_eq!(u64::from_le_bytes(mem[0x2000..0x2008].try_into().unwrap()), 0xDEAD_BEEF_CAFE_BABE);
	assert_eq!(u64::from_le_bytes(mem[0x2008..0x2010].try_into().unwrap()), 0x0123_4567_89AB_CDEF);

	// Mismatch case
	let (st, _, exit) = run_flat(&code, 64, |st, mem| {
		st.gpr[6] = 0x2000;
		mem[0x2000..0x2008].copy_from_slice(&0xAAAA_BBBB_CCCC_DDDDu64.to_le_bytes());
		mem[0x2008..0x2010].copy_from_slice(&0x1111_2222_3333_4444u64.to_le_bytes());
		st.gpr[0] = 0;
		st.gpr[2] = 0;
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.flags() & ZF, 0);
	assert_eq!(st.gpr[0], 0xAAAA_BBBB_CCCC_DDDD);
	assert_eq!(st.gpr[2], 0x1111_2222_3333_4444);

	// Unaligned 16-byte address raises #GP (13)
	let (st, _, exit) = run_flat(&code, 64, |st, _| {
		st.gpr[6] = 0x2008;
	});
	assert_eq!(exit, Exit::Fault(13));
	assert_eq!(st.rip, 0x1000);
}

#[test]
fn cmpxchg8b_match_and_mismatch() {
	// lock cmpxchg8b [rsi]; ud2
	let code = [0xF0, 0x0F, 0xC7, 0x0E, 0x0F, 0x0B];
	let (st, mem, exit) = run_flat(&code, 64, |st, mem| {
		st.gpr[6] = 0x2004;
		mem[0x2004..0x200C].copy_from_slice(&0x2222_3333_4444_5555u64.to_le_bytes());
		st.gpr[0] = 0x4444_5555; // EAX
		st.gpr[2] = 0x2222_3333; // EDX
		st.gpr[3] = 0xABCD_1234; // EBX
		st.gpr[1] = 0x5678_EF01; // ECX
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_ne!(st.flags() & ZF, 0);
	assert_eq!(u64::from_le_bytes(mem[0x2004..0x200C].try_into().unwrap()), 0x5678_EF01_ABCD_1234);

	// Mismatch zero-extends EAX/EDX in 64-bit mode
	let (st, _, exit) = run_flat(&code, 64, |st, mem| {
		st.gpr[6] = 0x2004;
		mem[0x2004..0x200C].copy_from_slice(&0x8765_4321_1234_5678u64.to_le_bytes());
		st.gpr[0] = 0xFFFF_FFFF_0000_0000;
		st.gpr[2] = 0xFFFF_FFFF_0000_0000;
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.flags() & ZF, 0);
	assert_eq!(st.gpr[0], 0x1234_5678);
	assert_eq!(st.gpr[2], 0x8765_4321);
}

#[test]
fn swapgs_and_fsgsbase() {
	// swapgs; rdfsbase rax; wrgsbase rbx; rdgsbase rcx; ud2
	let code = [
		0x0F, 0x01, 0xF8, // swapgs
		0xF3, 0x48, 0x0F, 0xAE, 0xC0, // rdfsbase rax
		0xF3, 0x48, 0x0F, 0xAE, 0xDB, // wrgsbase rbx
		0xF3, 0x48, 0x0F, 0xAE, 0xC9, // rdgsbase rcx
		0x0F, 0x0B, // ud2
	];
	let (st, _, exit) = run_flat(&code, 64, |st, _| {
		st.cpl = 0;
		st.cr4 |= 1 << 16; // CR4.FSGSBASE
		st.seg_base[FS] = 0x0000_7FFF_1234_0000;
		st.seg_base[GS] = 0x0000_7FFF_5678_0000;
		st.kernel_gs_base = 0xFFFF_F800_0010_0000;
		st.gpr[3] = 0xFFFF_F800_0020_0000; // RBX
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[0], 0x0000_7FFF_1234_0000);
	assert_eq!(st.gpr[1], 0xFFFF_F800_0020_0000);
	assert_eq!(st.seg_base[GS], 0xFFFF_F800_0020_0000);
	assert_eq!(st.kernel_gs_base, 0x0000_7FFF_5678_0000);

	// SWAPGS at CPL 3 raises #GP (13)
	let (_, _, exit) = run_flat(&[0x0F, 0x01, 0xF8], 64, |st, _| {
		st.cpl = 3;
	});
	assert_eq!(exit, Exit::Fault(13));

	// RDFSBASE without CR4.FSGSBASE raises #UD (6)
	let (st, _, exit) = run_flat(&[0xF3, 0x48, 0x0F, 0xAE, 0xC0, 0x90], 64, |st, _| {
		st.cr4 &= !(1 << 16);
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.rip, 0x1000);
}

#[test]
fn rdtsc_and_rdtscp_exact_icount_and_tsd() {
	// nop; rdtsc; mov r8, rax; rdtscp; ud2
	let code = [
		0x90, // idx 0 (icount 1)
		0x0F, 0x31, // idx 1 (icount 2)
		0x49, 0x89, 0xC0, // idx 2 (icount 3)
		0x0F, 0x01, 0xF9, // idx 3 (icount 4)
		0x0F, 0x0B, // ud2
	];
	let (st, _, exit) = run_flat(&code, 64, |st, _| {
		st.budget = 100;
		st.tsc_base = 0x0000_0001_0000_0000 + 100; // tsc=0x1_0000_0000, icount=0, initial_budget=100
		st.tsc_aux = 0x42;
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[8], 2); // first RDTSC saw low 32 = 2
	assert_eq!(st.gpr[0], 4); // RDTSCP saw low 32 = 4
	assert_eq!(st.gpr[2], 1); // high 32 = 1
	assert_eq!(st.gpr[1], 0x42); // ECX = TSC_AUX

	// CR4.TSD at CPL 3 raises #GP (13)
	let (_, _, exit) = run_flat(&[0x0F, 0x31], 64, |st, _| {
		st.cpl = 3;
		st.cr4 |= 1 << 2;
	});
	assert_eq!(exit, Exit::Fault(13));
}

#[test]
fn ldmxcsr_stmxcsr_and_ucomiss_ucomisd() {
	// ldmxcsr [rsi]; stmxcsr [rdi]; ucomiss xmm0, xmm1; seta al; ucomisd xmm2, [rbx]; setb dl; ud2
	let code = [
		0x0F, 0xAE, 0x16, // ldmxcsr [rsi]
		0x0F, 0xAE, 0x1F, // stmxcsr [rdi]
		0x0F, 0x2E, 0xC1, // ucomiss xmm0, xmm1
		0x0F, 0x97, 0xC0, // seta al (CF=0 && ZF=0 -> xmm0 > xmm1)
		0x66, 0x0F, 0x2E, 0x13, // ucomisd xmm2, [rbx]
		0x0F, 0x92, 0xC2, // setb dl (CF=1 -> xmm2 < mem)
		0x0F, 0x0B, // ud2
	];
	let (st, mem, exit) = run_flat(&code, 64, |st, mem| {
		st.gpr[6] = 0x2000; // RSI
		st.gpr[7] = 0x2010; // RDI
		st.gpr[3] = 0x2020; // RBX
		mem[0x2000..0x2004].copy_from_slice(&0x1F80u32.to_le_bytes());
		mem[0x2020..0x2028].copy_from_slice(&10.5f64.to_bits().to_le_bytes());
		st.xmm[0] = 3.5f32.to_bits() as u128;
		st.xmm[1] = 1.25f32.to_bits() as u128;
		st.xmm[2] = (-2.0f64).to_bits() as u128;
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(u32::from_le_bytes(mem[0x2010..0x2014].try_into().unwrap()), 0x1F80);
	assert_eq!(st.gpr[0] & 0xFF, 1); // 3.5 > 1.25
	assert_eq!(st.gpr[2] & 0xFF, 1); // -2.0 < 10.5

	// UCOMISS with NaN sets ZF=1, PF=1, CF=1
	let (st, _, exit) = run_flat(&[0x0F, 0x2E, 0xC1, 0x0F, 0x0B], 64, |st, _| {
		st.xmm[0] = f32::NAN.to_bits() as u128;
		st.xmm[1] = 1.0f32.to_bits() as u128;
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.flags() & (ZF | PF | CF), ZF | PF | CF);

	// COMISS with QNaN and unmasked IM (bit 7 = 0) raises #XM (19)
	let (_, _, exit) = run_flat(&[0x0F, 0x2F, 0xC1], 64, |st, _| {
		st.mxcsr = 0x1F00; // IM unmasked
		st.xmm[0] = f32::NAN.to_bits() as u128;
		st.xmm[1] = 1.0f32.to_bits() as u128;
	});
	assert_eq!(exit, Exit::Fault(19));

	// LDMXCSR with reserved bits raises #GP (13)
	let (_, _, exit) = run_flat(&[0x0F, 0xAE, 0x16], 64, |st, mem| {
		st.gpr[6] = 0x2000;
		mem[0x2000..0x2004].copy_from_slice(&0x0001_0000u32.to_le_bytes());
	});
	assert_eq!(exit, Exit::Fault(13));

	// CR0.TS set raises #NM (7)
	let (_, _, exit) = run_flat(&[0x0F, 0xAE, 0x1F], 64, |st, _| {
		st.cr0 |= 1 << 3;
		st.gpr[7] = 0x2010;
	});
	assert_eq!(exit, Exit::Fault(7));
}

#[test]
fn mov_cr0_cr4_cr8_and_cpl_check() {
	// mov rax, cr8; mov rbx, cr0; mov rcx, cr4; mov rdx, 0x1F; mov cr8, rdx; mov rsi, cr8; ud2
	let code = [
		0x44, 0x0F, 0x20, 0xC0, // mov rax, cr8
		0x0F, 0x20, 0xC3, // mov rbx, cr0
		0x0F, 0x20, 0xE1, // mov rcx, cr4
		0x48, 0xC7, 0xC2, 0x1F, 0x00, 0x00, 0x00, // mov rdx, 0x1F
		0x44, 0x0F, 0x22, 0xC2, // mov cr8, rdx
		0x44, 0x0F, 0x20, 0xC6, // mov rsi, cr8
		0x0F, 0x0B, // ud2
	];
	let (st, _, exit) = run_flat(&code, 64, |st, _| {
		st.cpl = 0;
		st.cr0 = 0x8005_0033;
		st.cr4 = 0x0000_06F8;
		st.cr8 = 2;
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[0], 2); // RAX = old CR8
	assert_eq!(st.gpr[3], 0x8005_0033); // RBX = CR0
	assert_eq!(st.gpr[1], 0x0000_06F8); // RCX = CR4
	assert_eq!(st.cr8, 0xF); // CR8 masked to 4 bits
	assert_eq!(st.gpr[6], 0xF); // RSI = new CR8

	// CPL 3 must raise #GP (13) on MOV RAX, CR8 and MOV CR8, RAX
	let (_, _, exit) = run_flat(&[0x44, 0x0F, 0x20, 0xC0], 64, |st, _| {
		st.cpl = 3;
	});
	assert_eq!(exit, Exit::Fault(13));
	let (_, _, exit) = run_flat(&[0x44, 0x0F, 0x22, 0xC0], 64, |st, _| {
		st.cpl = 3;
	});
	assert_eq!(exit, Exit::Fault(13));
}

#[test]
fn sse_moves_and_bitwise_ops_and_alignment() {
	// movdqu xmm0, [rsi]; pxor xmm1, xmm1; movq xmm2, rax; movd xmm3, ebx;
	// por xmm1, xmm0; pand xmm1, xmm2; movaps [rdi], xmm1; movq rdx, xmm1; movd ecx, xmm3; ud2
	let code = [
		0xF3, 0x0F, 0x6F, 0x06, // movdqu xmm0, [rsi]
		0x66, 0x0F, 0xEF, 0xC9, // pxor xmm1, xmm1
		0x66, 0x48, 0x0F, 0x6E, 0xD0, // movq xmm2, rax
		0x66, 0x0F, 0x6E, 0xDB, // movd xmm3, ebx
		0x66, 0x0F, 0xEB, 0xC8, // por xmm1, xmm0
		0x66, 0x0F, 0xDB, 0xCA, // pand xmm1, xmm2
		0x0F, 0x29, 0x0F, // movaps [rdi], xmm1
		0x66, 0x48, 0x0F, 0x7E, 0xCA, // movq rdx, xmm1
		0x66, 0x0F, 0x7E, 0xD9, // movd ecx, xmm3
		0x0F, 0x0B, // ud2
	];
	let (st, mem, exit) = run_flat(&code, 64, |st, mem| {
		st.gpr[6] = 0x2003; // RSI (unaligned!)
		st.gpr[7] = 0x2020; // RDI (16-byte aligned)
		st.gpr[0] = 0x00FF_00FF_00FF_00FF; // RAX
		st.gpr[3] = 0xCAFE_BABE; // RBX
		st.xmm[1] = u128::MAX;
		let src: u128 = 0x1122_3344_5566_7788_99AA_BBCC_DDEE_FF00;
		mem[0x2003..0x2013].copy_from_slice(&src.to_le_bytes());
	});
	assert_eq!(exit, Exit::Fault(6));
	let expected_lo = 0x99AA_BBCC_DDEE_FF00u64 & 0x00FF_00FF_00FF_00FFu64;
	assert_eq!(st.xmm[1], expected_lo as u128);
	assert_eq!(st.xmm[3], 0xCAFE_BABEu128);
	assert_eq!(st.gpr[2], expected_lo);
	assert_eq!(st.gpr[1], 0xCAFE_BABE);
	assert_eq!(u128::from_le_bytes(mem[0x2020..0x2030].try_into().unwrap()), expected_lo as u128);

	// Unaligned MOVAPS raises #GP (13)
	let (_, _, exit) = run_flat(&[0x0F, 0x28, 0x06], 64, |st, _| {
		st.gpr[6] = 0x2008;
	});
	assert_eq!(exit, Exit::Fault(13));

	// Unaligned MOVAPS succeeds when AMD MXCSR.MM (bit 17) is set
	let (st, _, exit) = run_flat(&[0x0F, 0x28, 0x06, 0x0F, 0x0B], 64, |st, mem| {
		st.gpr[6] = 0x2008;
		st.mxcsr |= 1 << 17;
		mem[0x2008..0x2018].copy_from_slice(&0xDEAD_BEEF_u128.to_le_bytes());
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.xmm[0], 0xDEAD_BEEF_u128);
}

#[test]
fn bulk_rep_stos_and_movs_in_jit() {
	// rep stosd (F3 AB); ud2
	let (st, mem, exit) = run_flat(&[0xF3, 0xAB, 0x0F, 0x0B], 64, |st, _| {
		st.gpr[0] = 0xA1B2_C3D4;
		st.gpr[7] = 0x2004;
		st.gpr[1] = 1500;
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[1], 0);
	assert_eq!(st.gpr[7], 0x2004 + 1500 * 4);
	for i in 0..1500usize {
		let off = 0x2004 + i * 4;
		assert_eq!(u32::from_le_bytes(mem[off..off + 4].try_into().unwrap()), 0xA1B2_C3D4);
	}

	// rep movsb (F3 A4) across multiple pages + forward overlap test
	let (st, mem, exit) = run_flat(&[0xF3, 0xA4, 0x0F, 0x0B], 64, |st, mem| {
		for i in 0..5000usize {
			mem[0x2003 + i] = ((i * 31 + 7) & 0xFF) as u8;
		}
		st.gpr[6] = 0x2003;
		st.gpr[7] = 0x4005;
		st.gpr[1] = 5000;
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[1], 0);
	assert_eq!(&mem[0x4005..0x4005 + 5000], &mem[0x2003..0x2003 + 5000]);

	// Forward overlap (src=0x2000, dst=0x2001, count=16) must repeat byte 0
	let (st, mem, exit) = run_flat(&[0xF3, 0xA4, 0x0F, 0x0B], 64, |st, mem| {
		mem[0x2000] = 0x5A;
		for i in 1..17 {
			mem[0x2000 + i] = i as u8;
		}
		st.gpr[6] = 0x2000;
		st.gpr[7] = 0x2001;
		st.gpr[1] = 16;
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[1], 0);
	assert_eq!(&mem[0x2000..0x2011], &[0x5Au8; 17]);
}
