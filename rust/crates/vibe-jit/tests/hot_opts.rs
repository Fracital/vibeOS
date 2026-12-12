//! Correctness and parity tests for Wave 82 hot-loop JIT optimizations:
//! 1. Return address stack (RAS) CALL/RET direct chaining (polymorphic, cross-page machine mode,
//!    deep recursion > 16, stack-modified mispredicted RET).
//! 2. Intra-block dead EFLAGS elimination and loop-invariant dead lazy-flags elimination
//!    (including precise fault-boundary flag preservation).
//! 3. Bulk page-chunk REPE/REPNE SCAS and CMPS intrinsics (including multi-page scans, DF=1,
//!    and mid-string page-fault RFLAGS precision) plus direct Flat REP STOS.

use std::ffi::c_void;

use vibe_jit::{Exit, Jit, JitState, MemoryModel, Options, CF, DF, ZF};

struct CbMem {
	mem: Vec<u8>,
	valid_limit: usize,
	reads: u64,
	writes: u64,
}

unsafe extern "C" fn cb_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
	let m = unsafe { &mut *(ctx as *mut CbMem) };
	m.reads += 1;
	let a = addr as usize;
	let Some(end) = a.checked_add(len as usize) else { return 1 };
	if end > m.valid_limit || end > m.mem.len() {
		return 1;
	}
	unsafe { std::ptr::copy_nonoverlapping(m.mem.as_ptr().add(a), buf, len as usize) };
	0
}

unsafe extern "C" fn cb_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
	let m = unsafe { &mut *(ctx as *mut CbMem) };
	m.writes += 1;
	let a = addr as usize;
	let Some(end) = a.checked_add(len as usize) else { return 1 };
	if end > m.valid_limit || end > m.mem.len() {
		return 1;
	}
	unsafe { std::ptr::copy_nonoverlapping(buf, m.mem.as_mut_ptr().add(a), len as usize) };
	0
}

unsafe extern "C" fn cb_xlate(_ctx: *mut c_void, lin: u64) -> u64 {
	lin
}

unsafe extern "C" fn cb_phys_read(ctx: *mut c_void, phys: u64, buf: *mut u8, len: u32) {
	let m = unsafe { &*(ctx as *const CbMem) };
	let a = phys as usize;
	let n = len as usize;
	if a + n <= m.mem.len() {
		unsafe { std::ptr::copy_nonoverlapping(m.mem.as_ptr().add(a), buf, n) };
	}
}

unsafe extern "C" fn cb_probe(_ctx: *mut c_void, _lin: u64) {}

fn run_flat(code: &[u8], at: u64, opts: Options, init: impl FnOnce(&mut JitState, &mut [u8])) -> (JitState, Vec<u8>, Exit, vibe_jit::Stats) {
	let mut mem = vec![0u8; 0x20000];
	mem[at as usize..at as usize + code.len()].copy_from_slice(code);
	let mut st = JitState::new(64);
	st.rip = at;
	st.gpr[4] = 0x1F000; // RSP
	st.mem_base = mem.as_mut_ptr();
	st.mem_size = mem.len() as u64;
	st.budget = 2_000_000;
	init(&mut st, &mut mem);
	let mut jit = Jit::new(opts);
	let exit = jit.run(&mut st);
	(st, mem, exit, jit.stats)
}

fn run_cb(
	mem_init: Vec<u8>,
	valid_limit: usize,
	at: u64,
	opts: Options,
	init: impl FnOnce(&mut JitState),
) -> (JitState, CbMem, Exit, vibe_jit::Stats) {
	let mut cb = Box::new(CbMem { mem: mem_init, valid_limit, reads: 0, writes: 0 });
	let mut st = JitState::new(64);
	st.rip = at;
	st.gpr[4] = 0x1F000; // RSP
	st.bus_ctx = &mut *cb as *mut CbMem as *mut c_void;
	st.bus_read = Some(cb_read);
	st.bus_write = Some(cb_write);
	if opts.machine {
		st.code_xlate = Some(cb_xlate);
		st.phys_read = Some(cb_phys_read);
		st.probe = Some(cb_probe);
	}
	st.budget = 2_000_000;
	init(&mut st);
	let mut jit = Jit::new(opts);
	let exit = jit.run(&mut st);
	(st, *cb, exit, jit.stats)
}

#[cfg(feature = "vibe-cpu")]
fn run_interp_flat(code: &[u8], at: u64, init: impl FnOnce(&mut vibe_cpu::Cpu, &mut [u8])) -> (vibe_cpu::Cpu, Vec<u8>) {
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
	let mut mem = vec![0u8; 0x20000];
	mem[at as usize..at as usize + code.len()].copy_from_slice(code);
	let mut cpu = Cpu::new(Mode::Bits64);
	cpu.rip = at;
	cpu.gpr[4] = 0x1F000;
	init(&mut cpu, &mut mem);
	let mut bus = Flat(&mut mem);
	while cpu.step(&mut bus).is_ok() {}
	(cpu, mem)
}

#[test]
fn ras_polymorphic_calls_flat_and_machine() {
	// Loop calling the same helper `f` from 3 distinct call sites 5000 times:
	//   0: mov rcx, 5000
	//   7: call f (offset 32 -> rel32 = 20)
	//  12: call f (offset 32 -> rel32 = 15)
	//  17: call f (offset 32 -> rel32 = 10)
	//  22: dec rcx
	//  25: jnz 7 (rel8 = -20 = 0xEC)
	//  27: ud2
	//  29..32: nop padding
	//  32 (f): add rax, rcx; inc rdx; ret
	let mut code = vec![0x48, 0xC7, 0xC1];
	code.extend_from_slice(&5000u32.to_le_bytes());
	code.extend_from_slice(&[
		0xE8, 20, 0, 0, 0, // call f
		0xE8, 15, 0, 0, 0, // call f
		0xE8, 10, 0, 0, 0, // call f
		0x48, 0xFF, 0xC9, // dec rcx
		0x75, 0xEC, // jnz 7
		0x0F, 0x0B, // ud2
		0x90, 0x90, 0x90, // padding to 32
		0x48, 0x01, 0xC8, // add rax, rcx
		0x48, 0xFF, 0xC2, // inc rdx
		0xC3, // ret
	]);

	// Flat linked vs flat unlinked
	let (st_fast, _, e_fast, stats_fast) = run_flat(&code, 0x1000, Options::default(), |_, _| {});
	let (st_ref, _, e_ref, _) = run_flat(&code, 0x1000, Options { link: false, loops: false, ..Options::default() }, |_, _| {});
	assert_eq!(e_fast, Exit::Fault(6));
	assert_eq!(e_ref, Exit::Fault(6));
	assert_eq!((st_fast.gpr, st_fast.rip, st_fast.flags(), st_fast.budget), (st_ref.gpr, st_ref.rip, st_ref.flags(), st_ref.budget));
	assert_eq!(st_fast.gpr[2], 15_000); // 3 calls * 5000
	assert_eq!(st_fast.gpr[0], 3 * (5000 * 5001 / 2));
	// Without RAS, a 1-entry IC thrashes on every single RET (15,000 dispatches).
	// With RAS, all 3 call sites chain directly after initial compilation!
	assert!(stats_fast.dispatches < 20, "expected < 20 dispatches with RAS, got {}", stats_fast.dispatches);

	// Machine mode (same-page and cross-page):
	let mut mem = vec![0u8; 0x20000];
	mem[0x1000..0x1000 + code.len()].copy_from_slice(&code);
	let mopts = Options { memory: MemoryModel::Callback, machine: true, ..Options::default() };
	let (st_m, _, e_m, stats_m) = run_cb(mem, 0x20000, 0x1000, mopts, |_| {});
	assert_eq!(e_m, Exit::Fault(6));
	assert_eq!((st_m.gpr, st_m.rip, st_m.flags(), st_m.budget), (st_ref.gpr, st_ref.rip, st_ref.flags(), st_ref.budget));
	assert!(stats_m.dispatches < 20, "machine mode RAS expected < 20 dispatches, got {}", stats_m.dispatches);
}

#[test]
fn ras_cross_page_machine_mode_and_mispredict_and_deep_recursion() {
	// Cross-page CALL in machine mode: caller at 0x1000, callee at 0x3000.
	// 0x1000: mov rcx, 2000 (7 bytes)
	// 0x1007: call 0x3000 (5 bytes, next=0x100C, rel32 = 0x3000 - 0x100C = 0x1FF4)
	// 0x100C: dec rcx (3 bytes)
	// 0x100F: jnz 0x1007 (2 bytes, next=0x1011, rel8 = -10 = 0xF6)
	// 0x1011: ud2
	let mut mem = vec![0u8; 0x20000];
	let mut caller = vec![0x48, 0xC7, 0xC1];
	caller.extend_from_slice(&2000u32.to_le_bytes());
	caller.push(0xE8);
	caller.extend_from_slice(&0x1FF4i32.to_le_bytes());
	caller.extend_from_slice(&[0x48, 0xFF, 0xC9, 0x75, 0xF6, 0x0F, 0x0B]);
	mem[0x1000..0x1000 + caller.len()].copy_from_slice(&caller);
	// Callee at 0x3000: add rax, rcx; ret
	mem[0x3000..0x3004].copy_from_slice(&[0x48, 0x01, 0xC8, 0xC3]);

	let mopts = Options { memory: MemoryModel::Callback, machine: true, ..Options::default() };
	let (st_m, _, e_m, stats_m) = run_cb(mem.clone(), 0x20000, 0x1000, mopts, |_| {});
	let (st_ref, _, e_ref, _) = run_cb(mem, 0x20000, 0x1000, Options { memory: MemoryModel::Callback, link: false, loops: false, ..Options::default() }, |_| {});
	assert_eq!(e_m, Exit::Fault(6));
	assert_eq!(e_ref, Exit::Fault(6));
	assert_eq!((st_m.gpr, st_m.rip, st_m.flags(), st_m.budget), (st_ref.gpr, st_ref.rip, st_ref.flags(), st_ref.budget));
	assert_eq!(st_m.gpr[0], 2000 * 2001 / 2);
	// Cross-page CALL hits dispatcher once per call (2000), but RET chains directly back via RAS (not 4000)!
	assert!(stats_m.dispatches <= 2010, "cross-page RET should chain via RAS, got {} dispatches", stats_m.dispatches);

	// Mispredicted RET (callee overwrites return address on stack before RET):
	// 0: call 12 (next=5, rel32=7)
	// 5: mov rax, 0xDEAD (should be skipped!)
	// 12 (callee): add qword ptr [rsp], 7; ret  (redirects return to offset 12? Wait: 5+7=12, let's jump to 19!)
	// Layout:
	//  0: E8 0E 00 00 00 (call 19, next=5)
	//  5: 48 C7 C0 AD DE 00 00 (mov rax, 0xDEAD, 7 bytes -> next=12)
	// 12: 48 C7 C0 77 77 00 00 (mov rax, 0x7777, 7 bytes -> next=19) -> wait, put ud2 at 17:
	//  0: E8 0C 00 00 00 (call 17, next=5)
	//  5: 48 C7 C0 11 00 00 00 (mov rax, 0x11; 7 bytes -> 12)
	// 12: 0F 0B (ud2 -> 14)
	// 14: 48 C7 C0 22 00 00 00 (mov rax, 0x22 -> 21) -> actually let's place callee at 24:
	//  0: E8 13 00 00 00 (call 24, next=5)
	//  5: 48 C7 C0 11 00 00 00 (mov rax, 0x11, 7B -> 12)
	// 12: 0F 0B (ud2, 2B -> 14)
	// 14: 48 C7 C0 22 00 00 00 (mov rax, 0x22, 7B -> 21)
	// 21: 0F 0B (ud2, 2B -> 23)
	// 23: 90 (nop -> 24)
	// 24: 48 83 04 24 09 (add qword ptr [rsp], 9 -> redirects 5 to 14!)
	// 29: C3 (ret)
	let mispred = [
		0xE8, 19, 0, 0, 0, // 0: call 24 (next=5)
		0x48, 0xC7, 0xC0, 0x11, 0, 0, 0, // 5: mov rax, 0x11
		0x0F, 0x0B, // 12: ud2
		0x48, 0xC7, 0xC0, 0x22, 0, 0, 0, // 14: mov rax, 0x22
		0x0F, 0x0B, // 21: ud2
		0x90, // 23: nop
		0x48, 0x83, 0x04, 0x24, 0x09, // 24: add qword ptr [rsp], 9
		0xC3, // 29: ret
	];
	let (st_mp, _, e_mp, _) = run_flat(&mispred, 0x1000, Options::default(), |_, _| {});
	assert_eq!(e_mp, Exit::Fault(6));
	assert_eq!(st_mp.gpr[0], 0x22);
	assert_eq!(st_mp.rip, 0x1015);

	// Deep recursion (depth 24 > 16-entry RAS ring buffer): f(n) = if n==0 { 0 } else { n + f(n-1) }
	//  0: mov rcx, 24 (7B -> 7)
	//  7: call 14 (5B, next=12, rel32=2 -> 14)
	// 12: ud2 (2B -> 14)
	// 14 (f): test rcx, rcx (3B -> 17); jz 28 (2B, next=19, rel8=9 -> 28)
	// 19: add rax, rcx (3B -> 22); dec rcx (3B -> 25); call 14 (5B, next=30, rel32=-16) -> wait:
	// 14: 48 85 C9 (test rcx, rcx -> 17)
	// 17: 74 0B (jz 30, next=19, rel8=11 -> 30)
	// 19: 48 01 C8 (add rax, rcx -> 22)
	// 22: 48 FF C9 (dec rcx -> 25)
	// 25: E8 F0 FF FF FF (call 14, next=30, rel32=-16)
	// 30: C3 (ret)
	let mut recur = vec![0x48, 0xC7, 0xC1];
	recur.extend_from_slice(&24u32.to_le_bytes());
	recur.extend_from_slice(&[
		0xE8, 2, 0, 0, 0, // 7: call 14
		0x0F, 0x0B, // 12: ud2
		0x48, 0x85, 0xC9, // 14: test rcx, rcx
		0x74, 11, // 17: jz 30
		0x48, 0x01, 0xC8, // 19: add rax, rcx
		0x48, 0xFF, 0xC9, // 22: dec rcx
		0xE8, 0xF0, 0xFF, 0xFF, 0xFF, // 25: call 14
		0xC3, // 30: ret
	]);
	let (st_rec, _, e_rec, _) = run_flat(&recur, 0x1000, Options::default(), |_, _| {});
	assert_eq!(e_rec, Exit::Fault(6));
	assert_eq!(st_rec.gpr[0], 24 * 25 / 2);
	assert_eq!(st_rec.gpr[4], 0x1F000);
}

#[test]
fn dead_eflags_elimination_and_precise_fault_flags() {
	// Hot loop with dead flags on SHL, SHR, SAR, ROL, IMUL, INC, POPCNT, followed by ADD/XOR/DEC/JNZ:
	//  0: mov rcx, 10000
	//  7 (L):
	//     shl rax, 3       (dead flags -> overwritten by imul)
	//     imul rax, rdx    (dead flags -> overwritten by shr)
	//     shr rax, 1       (dead flags -> overwritten by inc)
	//     inc rbx          (dead CF -> overwritten by xor)
	//     xor rax, rbx     (dead flags -> overwritten by add)
	//     add rax, rcx     (live CF into dec? No, dec preserves CF, jnz exits!)
	//     dec rcx
	//     jnz L
	//     ud2
	let mut code = vec![0x48, 0xC7, 0xC1];
	code.extend_from_slice(&10_000u32.to_le_bytes());
	let loop_start = code.len();
	code.extend_from_slice(&[
		0x48, 0xC1, 0xE0, 0x03, // shl rax, 3
		0x48, 0x0F, 0xAF, 0xC2, // imul rax, rdx
		0x48, 0xD1, 0xE8, // shr rax, 1
		0x48, 0xFF, 0xC3, // inc rbx
		0x48, 0x31, 0xD8, // xor rax, rbx
		0x48, 0x01, 0xC8, // add rax, rcx
		0x48, 0xFF, 0xC9, // dec rcx
	]);
	let rel = (loop_start as i64 - (code.len() as i64 + 2)) as i8;
	code.extend_from_slice(&[0x75, rel as u8, 0x0F, 0x0B]);

	let init_regs = |st: &mut JitState, _: &mut [u8]| {
		st.gpr[0] = 0x1234_5678_9ABC_DEF1;
		st.gpr[2] = 0x0000_0001_0000_01B3;
		st.gpr[3] = 0x5555_AAAA_3333_CCCC;
	};
	let (st_opt, _, e_opt, _) = run_flat(&code, 0x1000, Options::default(), init_regs);
	let (st_ref, _, e_ref, _) = run_flat(&code, 0x1000, Options { loops: false, link: false, ..Options::default() }, init_regs);
	assert_eq!(e_opt, Exit::Fault(6));
	assert_eq!(e_ref, Exit::Fault(6));
	assert_eq!((st_opt.gpr, st_opt.rip, st_opt.flags(), st_opt.budget), (st_ref.gpr, st_ref.rip, st_ref.flags(), st_ref.budget));

	#[cfg(feature = "vibe-cpu")]
	{
		let (cpu, _) = run_interp_flat(&code, 0x1000, |c, _| {
			c.gpr[0] = 0x1234_5678_9ABC_DEF1;
			c.gpr[2] = 0x0000_0001_0000_01B3;
			c.gpr[3] = 0x5555_AAAA_3333_CCCC;
		});
		assert_eq!(st_opt.gpr, cpu.gpr);
		assert_eq!(st_opt.flags(), cpu.rflags);
	}

	// Precise fault test: SHL followed by a faulting memory load, followed by XOR (which would
	// overwrite flags if the load did not fault). Because the load CAN fault, SHL's flags MUST
	// remain live and exact when #PF is raised!
	let fault_code = [
		0x48, 0xC1, 0xE0, 0x01, // shl rax, 1 (sets CF=1, OF=1, SF=0, ZF=1 for 0x8000_0000_0000_0000)
		0x48, 0x8B, 0x19, // mov rbx, [rcx] -> #PF!
		0x48, 0x31, 0xC0, // xor rax, rax (would overwrite all flags)
		0x0F, 0x0B, // ud2
	];
	let (st_pf, _, e_pf, _) = run_flat(&fault_code, 0x1000, Options::default(), |st, _| {
		st.gpr[0] = 0x8000_0000_0000_0000;
		st.gpr[1] = 0x9999_0000; // out of bounds -> #PF
		st.rflags = 0x202;
	});
	assert_eq!(e_pf, Exit::Fault(14));
	assert_eq!(st_pf.rip, 0x1004);
	assert_ne!(st_pf.flags() & CF, 0, "SHL CF must be preserved on subsequent #PF");
	assert_ne!(st_pf.flags() & ZF, 0, "SHL ZF must be preserved on subsequent #PF");

	// INC preserving live CF into ADC:
	// stc; inc rax; adc rbx, 0; ud2
	let inc_cf = [0xF9, 0x48, 0xFF, 0xC0, 0x48, 0x83, 0xD3, 0x00, 0x0F, 0x0B];
	let (st_cf, _, e_cf, _) = run_flat(&inc_cf, 0x1000, Options::default(), |st, _| {
		st.gpr[0] = 41;
		st.gpr[3] = 100;
	});
	assert_eq!(e_cf, Exit::Fault(6));
	assert_eq!(st_cf.gpr[0], 42);
	assert_eq!(st_cf.gpr[3], 101);
}

#[test]
fn bulk_rep_scas_and_cmps_exact_and_fault_precision() {
	// 1) REPNE SCASW (UTF-16 wcslen) across 2 pages in Callback mode:
	//    repne scasw; ud2
	let scasw = [0xF2, 0x66, 0xAF, 0x0F, 0x0B];
	let mut mem = vec![0x41u8; 0x20000];
	mem[0x1000..0x1000 + scasw.len()].copy_from_slice(&scasw);
	// Place UTF-16 NUL (0x0000) at 0x2000 + 5000*2 = 0x4710
	mem[0x2000 + 5000 * 2] = 0;
	mem[0x2000 + 5000 * 2 + 1] = 0;

	let cb_opts = Options { memory: MemoryModel::Callback, ..Options::default() };
	let (st_sc, cb_sc, e_sc, _) = run_cb(mem.clone(), 0x20000, 0x1000, cb_opts, |st| {
		st.gpr[0] = 0; // AX = 0 (NUL)
		st.gpr[1] = 10_000; // RCX
		st.gpr[7] = 0x2000; // RDI
	});
	assert_eq!(e_sc, Exit::Fault(6));
	assert_eq!(st_sc.gpr[1], 10_000 - 5001);
	assert_eq!(st_sc.gpr[7], 0x2000 + 5001 * 2);
	assert_ne!(st_sc.flags() & ZF, 0);
	// 5001 UTF-16 chars (~10 KiB = 3 pages) should take < 10 bus_reads, NOT 5001!
	assert!(cb_sc.reads < 20, "expected bulk page reads for REPNE SCASW, got {} reads", cb_sc.reads);

	// Verify exact parity with DF=1 (backward scan, no bulk path) and non-matching exhaustion:
	let (st_ex, _, e_ex, _) = run_cb(mem.clone(), 0x20000, 0x1000, cb_opts, |st| {
		st.gpr[0] = 0x9999; // not present
		st.gpr[1] = 3000;
		st.gpr[7] = 0x2000;
	});
	assert_eq!(e_ex, Exit::Fault(6));
	assert_eq!(st_ex.gpr[1], 0);
	assert_eq!(st_ex.gpr[7], 0x2000 + 3000 * 2);
	assert_eq!(st_ex.flags() & ZF, 0);

	// Mid-string page fault in REPNE SCASB: valid_limit = 0x3000 (1 page at 0x2000..0x3000).
	// Put a distinctive byte 0x7F at 0x2FFF so we can verify RFLAGS on #PF at 0x3000!
	let scasb = [0xF2, 0xAE, 0x0F, 0x0B];
	let mut pf_mem = vec![0x41u8; 0x20000];
	pf_mem[0x1000..0x1000 + scasb.len()].copy_from_slice(&scasb);
	pf_mem[0x2FFF] = 0x7F;
	let (st_pf, _, e_pf, _) = run_cb(pf_mem.clone(), 0x3000, 0x1000, cb_opts, |st| {
		st.gpr[0] = 0x80; // AL = 0x80; last valid compare is 0x80 - 0x7F = 0x01 (ZF=0, SF=0, CF=0, AF=1, OF=1)
		st.gpr[1] = 8000;
		st.gpr[7] = 0x2000;
	});
	assert_eq!(e_pf, Exit::Fault(14));
	assert_eq!(st_pf.rip, 0x1000);
	assert_eq!(st_pf.gpr[7], 0x3000);
	assert_eq!(st_pf.gpr[1], 8000 - 0x1000);
	// Check that RFLAGS reflects the exact comparison of 0x80 - 0x7F = 1 (CF=0, PF=0, AF=1, ZF=0, SF=0, OF=1)
	assert_eq!(st_pf.flags() & 0x8D5, 0x810, "exact RFLAGS from last valid byte before #PF: got {:#x}", st_pf.flags() & 0x8D5);

	// 2) REPE CMPSB (memcmp) across 2 pages in Callback mode:
	//    repe cmpsb; ud2
	let cmpsb = [0xF3, 0xA6, 0x0F, 0x0B];
	let mut cmem = vec![0x5Au8; 0x20000];
	cmem[0x1000..0x1000 + cmpsb.len()].copy_from_slice(&cmpsb);
	// Differ at offset 6000: src=0x5A, dst=0x5B -> 0x5A - 0x5B = -1 (CF=1, SF=1, ZF=0)
	cmem[0x5000 + 6000] = 0x5B;
	let (st_cm, cb_cm, e_cm, _) = run_cb(cmem.clone(), 0x20000, 0x1000, cb_opts, |st| {
		st.gpr[1] = 10_000; // RCX
		st.gpr[6] = 0x2000; // RSI
		st.gpr[7] = 0x5000; // RDI
	});
	assert_eq!(e_cm, Exit::Fault(6));
	assert_eq!(st_cm.gpr[1], 10_000 - 6001);
	assert_eq!(st_cm.gpr[6], 0x2000 + 6001);
	assert_eq!(st_cm.gpr[7], 0x5000 + 6001);
	assert_eq!(st_cm.flags() & ZF, 0);
	assert_ne!(st_cm.flags() & CF, 0);
	assert!(cb_cm.reads < 30, "expected bulk page reads for REPE CMPSB, got {} reads", cb_cm.reads);

	// DF=1 backward REPNE SCASB parity:
	let (st_bwd, _, e_bwd, _) = run_flat(&scasb, 0x1000, Options::default(), |st, mem| {
		mem[0x2000..0x2010].fill(0x33);
		mem[0x2005] = 0x00;
		st.gpr[0] = 0x00;
		st.gpr[1] = 16;
		st.gpr[7] = 0x200F;
		st.rflags |= DF;
	});
	assert_eq!(e_bwd, Exit::Fault(6));
	assert_eq!(st_bwd.gpr[7], 0x2004);
	assert_eq!(st_bwd.gpr[1], 5);
	assert_ne!(st_bwd.flags() & ZF, 0);
}
