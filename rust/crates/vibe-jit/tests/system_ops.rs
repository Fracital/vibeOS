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


#[test]
fn machine_mode_sti_and_popf_yield_rules() {
	unsafe extern "C" fn rd(ctx: *mut std::ffi::c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
		let m = unsafe { &*(ctx as *const Vec<u8>) };
		let Some(a) = usize::try_from(addr).ok() else { return 1 };
		let Some(src) = a.checked_add(len as usize).and_then(|e| m.get(a..e)) else { return 1 };
		unsafe { std::ptr::copy_nonoverlapping(src.as_ptr(), buf, len as usize) };
		0
	}
	unsafe extern "C" fn wr(ctx: *mut std::ffi::c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
		let m = unsafe { &mut *(ctx as *mut Vec<u8>) };
		let Some(a) = usize::try_from(addr).ok() else { return 1 };
		let Some(dst) = a.checked_add(len as usize).and_then(|e| m.get_mut(a..e)) else { return 1 };
		unsafe { std::ptr::copy_nonoverlapping(buf, dst.as_mut_ptr(), len as usize) };
		0
	}
	unsafe extern "C" fn xl(_ctx: *mut std::ffi::c_void, lin: u64) -> u64 {
		lin
	}
	unsafe extern "C" fn pr(ctx: *mut std::ffi::c_void, phys: u64, buf: *mut u8, len: u32) {
		unsafe { rd(ctx, phys, buf, len) };
	}

	let run_machine = |code: &[u8], cpl: u32, rflags: u64, rsp_val: u64| -> (JitState, Exit) {
		let mut mem = Box::new(vec![0u8; 0x10000]);
		mem[0x1000..0x1000 + code.len()].copy_from_slice(code);
		mem[0x3000..0x3008].copy_from_slice(&rsp_val.to_le_bytes());
		let mut st = JitState::new(64);
		st.rip = 0x1000;
		st.cpl = cpl;
		st.gpr[4] = 0x3000;
		st.rflags = rflags;
		st.bus_ctx = &mut *mem as *mut Vec<u8> as *mut std::ffi::c_void;
		st.bus_read = Some(rd);
		st.bus_write = Some(wr);
		st.code_xlate = Some(xl);
		st.phys_read = Some(pr);
		st.budget = 64;
		let mut jit = Jit::new(Options { memory: MemoryModel::Callback, machine: true, ..Options::default() });
		let exit = jit.run(&mut st);
		(st, exit)
	};

	const IF_BIT: u64 = 1 << 9;
	const TF_BIT: u64 = 1 << 8;

	// STI at CPL=3, IOPL=0 raises #GP(13)
	let (_, exit) = run_machine(&[0xFB, 0x0F, 0x0B], 3, 0x002, 0);
	assert_eq!(exit, Exit::Fault(13));

	// STI with IF=0 -> 1 at CPL=0 yields Exit::Budget with st.inhibit == 1
	let (st, exit) = run_machine(&[0xFB, 0x0F, 0x0B], 0, 0x002, 0);
	assert_eq!(exit, Exit::Budget);
	assert_eq!(st.inhibit, 1);
	assert_ne!(st.flags() & IF_BIT, 0);
	assert_eq!(st.rip, 0x1001);

	// STI with IF=1 -> 1 stays in block and completes to UD2 with st.inhibit == 0
	let (st, exit) = run_machine(&[0xFB, 0x0F, 0x0B], 0, 0x002 | IF_BIT, 0);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.inhibit, 0);
	assert_eq!(st.rip, 0x1001);

	// POPFQ enabling IF (0 -> 1) yields Exit::Budget
	let (st, exit) = run_machine(&[0x9D, 0x0F, 0x0B], 0, 0x002, 0x002 | IF_BIT);
	assert_eq!(exit, Exit::Budget);
	assert_eq!(st.rip, 0x1001);
	assert_ne!(st.flags() & IF_BIT, 0);

	// POPFQ enabling TF yields Exit::Budget
	let (st, exit) = run_machine(&[0x9D, 0x0F, 0x0B], 0, 0x002, 0x002 | TF_BIT);
	assert_eq!(exit, Exit::Budget);
	assert_eq!(st.rip, 0x1001);
	assert_ne!(st.flags() & TF_BIT, 0);

	// POPFQ with IF staying 1->1 or dropping 1->0 stays in block and executes UD2
	let (st, exit) = run_machine(&[0x9D, 0x0F, 0x0B], 0, 0x002 | IF_BIT, 0x002);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.flags() & IF_BIT, 0);
}

#[test]
fn clts_xgetbv_stac_clac_and_crypto() {
	// clts; movaps xmm0, xmm1; xgetbv; stac; ud2
	let code = [
		0x0F, 0x06, // clts
		0x0F, 0x28, 0xC1, // movaps xmm0, xmm1
		0x0F, 0x01, 0xD0, // xgetbv
		0x0F, 0x01, 0xCB, // stac
		0x66, 0x0F, 0x38, 0xDC, 0xD3, // aesenc xmm2, xmm3
		0x0F, 0x0B, // ud2
	];
	let (st, _, exit) = run_flat(&code, 64, |st, _| {
		st.cpl = 0;
		st.cr0 |= 1 << 3; // CR0.TS = 1
		st.xcr0 = 0x0000_0005_0000_0007;
		st.gpr[1] = 0; // ECX = 0
		st.xmm[1] = 0xAAAA_BBBB_CCCC_DDDD_1111_2222_3333_4444;
		st.xmm[2] = u128::from_le_bytes([0x00, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90, 0xa0, 0xb0, 0xc0, 0xd0, 0xe0, 0xf0]);
		st.xmm[3] = u128::from_le_bytes([0xd6, 0xaa, 0x74, 0xfd, 0xd2, 0xaf, 0x72, 0xfa, 0xda, 0xa6, 0x78, 0xf1, 0xd6, 0xab, 0x76, 0xfe]);
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.cr0 & (1 << 3), 0);
	assert_eq!(st.xmm[0], 0xAAAA_BBBB_CCCC_DDDD_1111_2222_3333_4444);
	assert_eq!(st.gpr[0], 7);
	assert_eq!(st.gpr[2], 5);
	assert_ne!(st.flags() & (1 << 18), 0);
	assert_eq!(
		st.xmm[2].to_le_bytes(),
		[0x89, 0xd8, 0x10, 0xe8, 0x85, 0x5a, 0xce, 0x68, 0x2d, 0x18, 0x43, 0xd8, 0xcb, 0x12, 0x8f, 0xe4]
	);

	// CLTS at CPL 3 raises #GP(13)
	let (st, _, exit) = run_flat(&[0x0F, 0x06, 0x0F, 0x0B], 64, |st, _| {
		st.cpl = 3;
		st.cr0 |= 1 << 3;
	});
	assert_eq!(exit, Exit::Fault(13));
	assert_ne!(st.cr0 & (1 << 3), 0);
}

#[test]
fn cpl0_in8_out8_imm_and_dx_callbacks() {
	struct IoLog {
		out_ports: Vec<(u16, u8)>,
		in_ports: Vec<u16>,
		allow: bool,
	}
	unsafe extern "C" fn test_out8(ctx: *mut core::ffi::c_void, port: u16, val: u8) -> u32 {
		let log = unsafe { &mut *(ctx as *mut IoLog) };
		if !log.allow {
			return 0;
		}
		log.out_ports.push((port, val));
		1
	}
	unsafe extern "C" fn test_in8(ctx: *mut core::ffi::c_void, port: u16) -> u32 {
		let log = unsafe { &mut *(ctx as *mut IoLog) };
		if !log.allow {
			return 0;
		}
		log.in_ports.push(port);
		0x100 | ((port as u32) ^ 0x5A) & 0xFF
	}

	// out 0x70, al; in al, 0x71; out dx, al; in al, dx; ud2
	let code = [
		0xE6, 0x70, // out 0x70, al
		0xE4, 0x71, // in al, 0x71
		0xEE, // out dx, al
		0xEC, // in al, dx
		0x0F, 0x0B, // ud2
	];
	let mut mem = vec![0u8; 0x10000];
	mem[0x1000..0x1000 + code.len()].copy_from_slice(&code);
	let mut log = IoLog { out_ports: Vec::new(), in_ports: Vec::new(), allow: true };
	let mut st = JitState::new(32);
	st.rip = 0x1000;
	st.cpl = 0;
	st.gpr[0] = 0xAABB_CC0D; // AL = 0x0D
	st.gpr[2] = 0x03FD; // DX = 0x3FD
	st.mem_base = mem.as_mut_ptr();
	st.mem_size = mem.len() as u64;
	st.bus_ctx = &mut log as *mut IoLog as *mut core::ffi::c_void;
	st.out8_cb = Some(test_out8);
	st.in8_cb = Some(test_in8);
	st.budget = 64;
	let mut jit = Jit::new(Options { memory: MemoryModel::Flat, ..Options::default() });
	let exit = jit.run(&mut st);
	assert_eq!(exit, Exit::Fault(6)); // reached ud2
	assert_eq!(log.out_ports, vec![(0x70, 0x0D), (0x3FD, 0x71 ^ 0x5A)]);
	assert_eq!(log.in_ports, vec![0x71, 0x3FD]);
	assert_eq!(st.gpr[0], 0xAABB_CC00 | (((0x3FDu64) ^ 0x5A) & 0xFF));

	// When callback declines (returns 0), exit as Exit::Unsupported at exact RIP.
	log.allow = false;
	st.rip = 0x1000;
	st.budget = 64;
	let exit2 = jit.run(&mut st);
	assert_eq!(exit2, Exit::Unsupported);
	assert_eq!(st.rip, 0x1000);
}

#[test]
fn mov_cr3_mode32_machine_and_supports() {
	assert!(vibe_jit::supports(&[0x0F, 0x22, 0xD8], 32, false));
	assert!(vibe_jit::supports(&[0x0F, 0x22, 0xD8], 64, false));
	// Wave 14p enabled 16-bit MOV CR3, r32 in machine mode (bootmgr thunk 0x20000:0x8ac).
	assert!(vibe_jit::supports(&[0x0F, 0x22, 0xD8], 16, false));

	// mov cr3, eax; nop
	let code = [0x0F, 0x22, 0xD8, 0x90];
	let mut mem = Box::new(vec![0u8; 0x10000]);
	mem[0x1000..0x1000 + code.len()].copy_from_slice(&code);

	unsafe extern "C" fn xl(_ctx: *mut core::ffi::c_void, lin: u64) -> u64 {
		lin
	}
	unsafe extern "C" fn pr(ctx: *mut core::ffi::c_void, phys: u64, buf: *mut u8, len: u32) {
		let m = unsafe { &*(ctx as *const Vec<u8>) };
		let a = phys as usize;
		if let Some(src) = a.checked_add(len as usize).and_then(|e| m.get(a..e)) {
			unsafe { core::ptr::copy_nonoverlapping(src.as_ptr(), buf, len as usize) };
		}
	}

	let mut st = JitState::new(32);
	st.rip = 0x1000;
	st.cpl = 0;
	st.cr0 = 0x8000_0001;
	st.cr3 = 0x0010_0000;
	st.gpr[0] = 0xFFFF_FFFF_00A0_B000; // stale upper 32 bits must be masked in mode 32
	st.mem_base = mem.as_mut_ptr();
	st.mem_size = mem.len() as u64;
	st.bus_ctx = &mut *mem as *mut Vec<u8> as *mut core::ffi::c_void;
	st.code_xlate = Some(xl);
	st.phys_read = Some(pr);
	st.budget = 64;
	let mut jit = Jit::new(Options { memory: MemoryModel::Flat, machine: true, ..Options::default() });
	assert_eq!(jit.run(&mut st), Exit::Budget);
	assert_eq!(st.rip, 0x1003);
	assert_eq!(st.cr3, 0x00A0_B000);
	assert_eq!(st.cr3_dirty, 1);

	// CPL 3 must raise #GP(13) without mutating CR3.
	st.rip = 0x1000;
	st.cpl = 3;
	st.cr3 = 0x0010_0000;
	st.cr3_dirty = 0;
	st.budget = 64;
	assert_eq!(jit.run(&mut st), Exit::Fault(13));
	assert_eq!(st.rip, 0x1000);
	assert_eq!(st.cr3, 0x0010_0000);
	assert_eq!(st.cr3_dirty, 0);

	// Non-machine mode must reject MOV CR3 as Unsupported.
	st.rip = 0x1000;
	st.cpl = 0;
	st.cr3_dirty = 0;
	st.budget = 64;
	let mut jit_nomach = Jit::new(Options { memory: MemoryModel::Flat, machine: false, ..Options::default() });
	assert_eq!(jit_nomach.run(&mut st), Exit::Unsupported);
	assert_eq!(st.rip, 0x1000);
}
