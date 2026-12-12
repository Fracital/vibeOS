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
