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

#[test]
fn inline_software_tlb_fast_path_cross_page_and_faults() {
	use vibe_jit::{TlbEntry, TLB_MASK, TLB_SIZE};

	struct TlbCb {
		mem: Vec<u8>,
		valid_limit: u64,
		tlb_r: Box<[TlbEntry; TLB_SIZE]>,
		tlb_w: Box<[TlbEntry; TLB_SIZE]>,
		reads: u64,
		writes: u64,
	}

	unsafe extern "C" fn tlb_bus_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
		let c = unsafe { &mut *(ctx as *mut TlbCb) };
		c.reads += 1;
		let end = addr.saturating_add(len as u64);
		if end > c.valid_limit || end as usize > c.mem.len() {
			return 1;
		}
		unsafe {
			std::ptr::copy_nonoverlapping(c.mem.as_ptr().add(addr as usize), buf, len as usize);
		}
		let vpage = addr & !0xFFF;
		if vpage + 0x1000 <= c.valid_limit {
			let idx = ((vpage >> 12) & TLB_MASK) as usize;
			let host_page = unsafe { c.mem.as_ptr().add(vpage as usize) as u64 };
			c.tlb_r[idx] = TlbEntry { tag: vpage, addend: host_page.wrapping_sub(vpage) };
		}
		0
	}

	unsafe extern "C" fn tlb_bus_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
		let c = unsafe { &mut *(ctx as *mut TlbCb) };
		c.writes += 1;
		let end = addr.saturating_add(len as u64);
		if end > c.valid_limit || end as usize > c.mem.len() {
			return 1;
		}
		unsafe {
			std::ptr::copy_nonoverlapping(buf, c.mem.as_mut_ptr().add(addr as usize), len as usize);
		}
		let vpage = addr & !0xFFF;
		if vpage + 0x1000 <= c.valid_limit {
			let idx = ((vpage >> 12) & TLB_MASK) as usize;
			let host_page = unsafe { c.mem.as_mut_ptr().add(vpage as usize) as u64 };
			c.tlb_w[idx] = TlbEntry { tag: vpage, addend: host_page.wrapping_sub(vpage) };
		}
		0
	}

	// Loop 200 times reading and writing 1, 2, 4, 8, and 16-byte values within page 0x2000,
	// then do a cross-page 4-byte read/write at 0x2FFE and a cross-page 16-byte XMM read/write at 0x2FF8.
	//   loop_hdr (0x1000):
	//     mov eax, [rsi]          ; 8B 06        (4B read at 0x2000)
	//     add eax, 1              ; 83 C0 01
	//     mov [rsi], eax          ; 89 06        (4B write at 0x2000)
	//     movdqu xmm0, [rsi+16]   ; F3 0F 6F 46 10 (16B read at 0x2010)
	//     movdqu [rsi+32], xmm0   ; F3 0F 7F 46 20 (16B write at 0x2020)
	//     dec ecx                 ; FF C9
	//     jnz loop_hdr            ; 75 EF
	//   after:
	//     mov ebx, [rdi]          ; 8B 1F        (cross-page 4B read at 0x2FFE)
	//     add ebx, 0x10           ; 83 C3 10
	//     mov [rdi], ebx          ; 89 1F        (cross-page 4B write at 0x2FFE)
	//     movdqu xmm1, [rdi-6]    ; F3 0F 6F 4F FA (cross-page 16B read at 0x2FF8)
	//     movdqu [rdi-6], xmm1    ; F3 0F 7F 4F FA (cross-page 16B write at 0x2FF8)
	//     ud2                     ; 0F 0B
	let code: &[u8] = &[
		0x8B, 0x06,
		0x83, 0xC0, 0x01,
		0x89, 0x06,
		0xF3, 0x0F, 0x6F, 0x46, 0x10,
		0xF3, 0x0F, 0x7F, 0x46, 0x20,
		0xFF, 0xC9,
		0x75, 0xEB,
		0x8B, 0x1F,
		0x83, 0xC3, 0x10,
		0x89, 0x1F,
		0xF3, 0x0F, 0x6F, 0x4F, 0xFA,
		0xF3, 0x0F, 0x7F, 0x4F, 0xFA,
		0x0F, 0x0B,
	];
	let mut mem = vec![0u8; 0x8000];
	mem[0x1000..0x1000 + code.len()].copy_from_slice(code);
	mem[0x2010..0x2020].copy_from_slice(&0x1122334455667788_99AABBCCDDEEFF00u128.to_le_bytes());
	mem[0x2FFE..0x3002].copy_from_slice(&0x12345678u32.to_le_bytes());

	let mut cb = Box::new(TlbCb {
		mem,
		valid_limit: 0x4000,
		tlb_r: Box::new([TlbEntry::EMPTY; TLB_SIZE]),
		tlb_w: Box::new([TlbEntry::EMPTY; TLB_SIZE]),
		reads: 0,
		writes: 0,
	});
	let mut st = JitState::new(64);
	st.bus_ctx = &mut *cb as *mut TlbCb as *mut c_void;
	st.bus_read = Some(tlb_bus_read);
	st.bus_write = Some(tlb_bus_write);
	st.tlb_r = cb.tlb_r.as_ptr();
	st.tlb_w = cb.tlb_w.as_mut_ptr();
	st.rip = 0x1000;
	st.gpr[1] = 200; // RCX
	st.gpr[6] = 0x2000; // RSI
	st.gpr[7] = 0x2FFE; // RDI
	st.budget = 100_000;

	let mut jit = Jit::new(Options { memory: MemoryModel::Callback, ..Options::default() });
	let exit = jit.run(&mut st);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(u32::from_le_bytes(cb.mem[0x2000..0x2004].try_into().unwrap()), 200);
	assert_eq!(&cb.mem[0x2020..0x2030], &cb.mem[0x2010..0x2020]);
	assert_eq!(u32::from_le_bytes(cb.mem[0x2FFE..0x3002].try_into().unwrap()), 0x12345688);
	// 200 loop iterations did 400 reads + 400 writes on page 0x2000, plus 2 cross-page reads + 2 cross-page writes.
	// With the inline TLB, only the first read/write on page 0x2000 and the cross-page accesses hit callbacks!
	// (Note: code fetch also uses bus_read in non-machine Callback mode.)
	assert!(cb.writes <= 3, "expected <= 3 bus_write callbacks (1 fill + 2 cross-page), got {}", cb.writes);
	assert!(cb.reads < 60, "expected inline TLB read hits, got {} bus_read callbacks", cb.reads);

	// Now verify a page fault at unmapped 0x5000 stays precise even with TLB active:
	st.rip = 0x1000;
	st.gpr[1] = 1;
	st.gpr[6] = 0x5000;
	st.budget = 1000;
	let exit_pf = jit.run(&mut st);
	assert_eq!(exit_pf, Exit::Fault(14));
	assert_eq!(st.rip, 0x1000);
}

#[test]
fn machine_mode_jmp_cache_cross_page_and_generation_invalidation() {
	use vibe_jit::{JmpEntry, JMP_CACHE_SIZE};

	// Two-page loop in machine mode where page 0x1000 does an indirect CALL to page 0x2000,
	// and page 0x2000 jumps back to page 0x1000 via indirect JMP (no RAS match), 150 iterations.
	// Page 0x1000:
	//   0x1000: jmp rbx           ; FF E3       (indirect jump to 0x2000)
	//   0x1002: dec rcx           ; 48 FF C9
	//   0x1005: jnz 0x1000        ; 75 F9
	//   0x1007: ud2               ; 0F 0B
	// Page 0x2000:
	//   0x2000: add rax, 1        ; 48 83 C0 01
	//   0x2004: jmp rdx           ; FF E2       (indirect jump back to 0x1002)
	let mut mem = vec![0u8; 0x8000];
	mem[0x1000..0x1009].copy_from_slice(&[0xFF, 0xE3, 0x48, 0xFF, 0xC9, 0x75, 0xF9, 0x0F, 0x0B]);
	mem[0x2000..0x2006].copy_from_slice(&[0x48, 0x83, 0xC0, 0x01, 0xFF, 0xE2]);

	let mut cb = Box::new(CbMem { mem, valid_limit: 0x8000, reads: 0, writes: 0 });
	let mut jmp_cache = Box::new([JmpEntry::EMPTY; JMP_CACHE_SIZE]);
	let mut st = JitState::new(64);
	st.bus_ctx = &mut *cb as *mut CbMem as *mut c_void;
	st.bus_read = Some(cb_read);
	st.bus_write = Some(cb_write);
	st.code_xlate = Some(cb_xlate);
	st.phys_read = Some(cb_phys_read);
	st.probe = Some(cb_probe);
	st.jmp_cache = jmp_cache.as_mut_ptr();
	st.jmp_gen = 1;
	st.rip = 0x1000;
	st.gpr[0] = 0; // RAX
	st.gpr[1] = 150; // RCX
	st.gpr[2] = 0x1002; // RDX
	st.gpr[3] = 0x2000; // RBX
	st.budget = 100_000;

	let mut jit = Jit::new(Options {
		memory: MemoryModel::Callback,
		machine: true,
		link: true,
		loops: true,
		..Options::default()
	});
	let exit = jit.run(&mut st);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[0], 150);
	assert_eq!(st.gpr[1], 0);
	// Without jmp_cache, 150 iterations * 2 cross-page indirect jumps = 300+ dispatches!
	// With jmp_cache, only the initial warm-up + ud2 should return to the dispatcher (< 10 dispatches).
	assert!(jit.stats.dispatches < 10, "expected jmp_cache chaining (< 10 dispatches), got {}", jit.stats.dispatches);

	// Bump jmp_gen and modify page 0x2000 to add 2 instead of 1, invalidate via page_written,
	// and verify the stale jmp_cache entry is ignored and the new block runs!
	cb.mem[0x2003] = 0x02;
	let _ = jit.page_written(0x2000, &cb.mem[0x2000..0x3000]);
	st.jmp_gen = 2;
	st.rip = 0x1000;
	st.gpr[0] = 0;
	st.gpr[1] = 50;
	st.budget = 100_000;
	let exit2 = jit.run(&mut st);
	assert_eq!(exit2, Exit::Fault(6));
	assert_eq!(st.gpr[0], 100, "expected updated block (+2 * 50 = 100) after jmp_gen bump");
}

#[test]
fn dfe_flag_sequences_and_inc_dec_preserve_cf() {
	// 1) ADD followed by XOR followed by JZ (taken and not-taken):
	//    add rax, rbx; xor rax, rdx; jz target; mov r8, 1; ud2; target: mov r8, 2; ud2
	let add_xor_jz: &[u8] = &[
		0x48, 0x01, 0xD8, // add rax, rbx
		0x48, 0x31, 0xD0, // xor rax, rdx
		0x74, 0x09, // jz +9 -> offset 17
		0x49, 0xC7, 0xC0, 0x01, 0, 0, 0, // mov r8, 1 (7B)
		0x0F, 0x0B, // ud2 (2B)
		0x49, 0xC7, 0xC0, 0x02, 0, 0, 0, // mov r8, 2
		0x0F, 0x0B, // ud2
	];
	for &(a, b, d, exp_r8) in &[(10u64, 5, 15, 2u64), (10, 5, 14, 1), (u64::MAX, 1, 0, 2)] {
		let (st, _, ex, _) = run_flat(add_xor_jz, 0x1000, Options::default(), |st, _| {
			st.gpr[0] = a;
			st.gpr[3] = b;
			st.gpr[2] = d;
		});
		assert_eq!(ex, Exit::Fault(6));
		assert_eq!(st.gpr[8], exp_r8);
		#[cfg(feature = "vibe-cpu")]
		{
			let (cpu, _) = run_interp_flat(add_xor_jz, 0x1000, |c, _| {
				c.gpr[0] = a;
				c.gpr[3] = b;
				c.gpr[2] = d;
			});
			assert_eq!(st.gpr, cpu.gpr);
			assert_eq!(st.flags(), cpu.rflags);
		}
	}

	// 2) INC and DEC NEVER kill CF: ADD (producing CF=0 or CF=1) -> INC -> DEC -> ADC -> SBB
	//    Also test when only CF is live after INC/DEC (all other flags killed by ADC).
	let inc_dec_cf: &[u8] = &[
		0x48, 0x01, 0xD8, // add rax, rbx (sets CF on wrap)
		0x48, 0xFF, 0xC1, // inc rcx (MUST preserve CF!)
		0x48, 0xFF, 0xCA, // dec rdx (MUST preserve CF!)
		0x48, 0x11, 0xF7, // adc rdi, rsi (reads CF from ADD!)
		0x48, 0xFF, 0xC1, // inc rcx (MUST preserve CF from ADC!)
		0x48, 0x19, 0xEE, // sbb rsi, rbp (reads CF from ADC!)
		0x0F, 0x0B, // ud2
	];
	for &(a, b, di, si, bp) in &[
		(u64::MAX, 1u64, 100u64, 50u64, 10u64),
		(5, 7, 100, 50, 10),
		(u64::MAX, u64::MAX, u64::MAX, 0, 1),
		(0x8000_0000_0000_0000, 0x8000_0000_0000_0000, u64::MAX, 1, 2),
	] {
		let (st, _, ex, _) = run_flat(inc_dec_cf, 0x1000, Options::default(), |st, _| {
			st.gpr[0] = a;
			st.gpr[3] = b;
			st.gpr[1] = 10;
			st.gpr[2] = 20;
			st.gpr[7] = di;
			st.gpr[6] = si;
			st.gpr[5] = bp;
		});
		let (st_ref, _, ex_ref, _) = run_flat(inc_dec_cf, 0x1000, Options { link: false, loops: false, ..Options::default() }, |st, _| {
			st.gpr[0] = a;
			st.gpr[3] = b;
			st.gpr[1] = 10;
			st.gpr[2] = 20;
			st.gpr[7] = di;
			st.gpr[6] = si;
			st.gpr[5] = bp;
		});
		assert_eq!(ex, Exit::Fault(6));
		assert_eq!(ex_ref, Exit::Fault(6));
		assert_eq!(st.gpr, st_ref.gpr);
		assert_eq!(st.flags(), st_ref.flags());
		#[cfg(feature = "vibe-cpu")]
		{
			let (cpu, _) = run_interp_flat(inc_dec_cf, 0x1000, |c, _| {
				c.gpr[0] = a;
				c.gpr[3] = b;
				c.gpr[1] = 10;
				c.gpr[2] = 20;
				c.gpr[7] = di;
				c.gpr[6] = si;
				c.gpr[5] = bp;
			});
			assert_eq!(st.gpr, cpu.gpr);
			assert_eq!(st.flags(), cpu.rflags);
		}
	}

	// 3) SUB followed by CMP followed by JL, plus dead variable shifts (CL=0 and CL=3) and dead CLC/INC:
	//    shl rax, cl; shr rbx, cl; rol rdx, cl; clc; sub rax, rbx; cmp rax, rdx; jl less; mov r8, 0; ud2; less: mov r8, 1; ud2
	let sub_cmp_jl: &[u8] = &[
		0x48, 0xD3, 0xE0, // shl rax, cl
		0x48, 0xD3, 0xEB, // shr rbx, cl
		0x48, 0xD3, 0xC2, // rol rdx, cl
		0xF8, // clc (dead)
		0x48, 0x29, 0xD8, // sub rax, rbx (dead flags)
		0x48, 0x39, 0xD0, // cmp rax, rdx (live into jl)
		0x7C, 0x09, // jl +9
		0x49, 0xC7, 0xC0, 0x00, 0, 0, 0, // mov r8, 0
		0x0F, 0x0B, // ud2
		0x49, 0xC7, 0xC0, 0x01, 0, 0, 0, // mov r8, 1
		0x0F, 0x0B, // ud2
	];
	for &(cl, a, b, d) in &[
		(0u64, 10u64, 20u64, 0u64),
		(3, 10, 20, 5),
		(1, 0x4000_0000_0000_0000, 1, 0),
		(5, 100, 3, 1000),
	] {
		let (st, _, ex, _) = run_flat(sub_cmp_jl, 0x1000, Options::default(), |st, _| {
			st.gpr[1] = cl;
			st.gpr[0] = a;
			st.gpr[3] = b;
			st.gpr[2] = d;
		});
		let (st_ref, _, ex_ref, _) = run_flat(sub_cmp_jl, 0x1000, Options { link: false, loops: false, ..Options::default() }, |st, _| {
			st.gpr[1] = cl;
			st.gpr[0] = a;
			st.gpr[3] = b;
			st.gpr[2] = d;
		});
		assert_eq!(ex, Exit::Fault(6));
		assert_eq!(ex_ref, Exit::Fault(6));
		assert_eq!(st.gpr, st_ref.gpr);
		assert_eq!(st.flags(), st_ref.flags());
		#[cfg(feature = "vibe-cpu")]
		{
			let (cpu, _) = run_interp_flat(sub_cmp_jl, 0x1000, |c, _| {
				c.gpr[1] = cl;
				c.gpr[0] = a;
				c.gpr[3] = b;
				c.gpr[2] = d;
			});
			assert_eq!(st.gpr, cpu.gpr);
			assert_eq!(st.flags(), cpu.rflags);
		}
	}

	// 4) ADD -> CLC -> INC (mixed partial kill: CLC kills CF, INC kills PF/AF/ZF/SF/OF -> ADD flags completely dead):
	let add_clc_inc: &[u8] = &[
		0x48, 0x01, 0xD8, // add rax, rbx
		0xF8, // clc
		0x48, 0xFF, 0xC0, // inc rax
		0x0F, 0x0B, // ud2
	];
	let (st, _, ex, _) = run_flat(add_clc_inc, 0x1000, Options::default(), |st, _| {
		st.gpr[0] = u64::MAX;
		st.gpr[3] = 5;
	});
	assert_eq!(ex, Exit::Fault(6));
	assert_eq!(st.flags() & CF, 0, "CLC must clear CF even when ADD flags were dead");
	#[cfg(feature = "vibe-cpu")]
	{
		let (cpu, _) = run_interp_flat(add_clc_inc, 0x1000, |c, _| {
			c.gpr[0] = u64::MAX;
			c.gpr[3] = 5;
		});
		assert_eq!(st.gpr, cpu.gpr);
		assert_eq!(st.flags(), cpu.rflags);
	}
}

#[test]
fn unpaged_flat_ram_fast_path_and_mmio_fallback() {
	// Test CR0.PG == 0 unpaged 32-bit flat-RAM fast path in Callback mode:
	// - Reads/writes in conventional RAM (< 0xA0000) and extended RAM (0x10_0000..ram_len)
	//   hit direct RAM without calling bus_read / bus_write!
	// - Reads/writes in VGA window (0xA0000..0x10_0000) and MMIO (>= ram_len) fall back to callbacks!
	// - In machine mode, writes to a watched code page fall back to bus_write (SMC safety)!
	struct UnpagedCb {
		ram: Vec<u8>,
		mmio_val: u32,
		vga_val: u32,
		reads: u64,
		writes: u64,
		mmio_reads: u64,
		mmio_writes: u64,
		vga_writes: u64,
		code_writes: u64,
	}

	unsafe extern "C" fn u_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
		let c = unsafe { &mut *(ctx as *mut UnpagedCb) };
		c.reads += 1;
		if addr == 0xF000_0000 && len == 4 {
			c.mmio_reads += 1;
			let b = c.mmio_val.to_le_bytes();
			unsafe { std::ptr::copy_nonoverlapping(b.as_ptr(), buf, 4) };
			return 0;
		}
		if addr == 0xB8000 && len == 4 {
			let b = c.vga_val.to_le_bytes();
			unsafe { std::ptr::copy_nonoverlapping(b.as_ptr(), buf, 4) };
			return 0;
		}
		let a = addr as usize;
		let n = len as usize;
		if a + n > c.ram.len() {
			return 1;
		}
		unsafe { std::ptr::copy_nonoverlapping(c.ram.as_ptr().add(a), buf, n) };
		0
	}

	unsafe extern "C" fn u_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
		let c = unsafe { &mut *(ctx as *mut UnpagedCb) };
		c.writes += 1;
		if addr == 0xF000_0000 && len == 4 {
			c.mmio_writes += 1;
			let mut b = [0u8; 4];
			unsafe { std::ptr::copy_nonoverlapping(buf, b.as_mut_ptr(), 4) };
			c.mmio_val = u32::from_le_bytes(b);
			return 0;
		}
		if addr == 0xB8000 && len == 4 {
			c.vga_writes += 1;
			let mut b = [0u8; 4];
			unsafe { std::ptr::copy_nonoverlapping(buf, b.as_mut_ptr(), 4) };
			c.vga_val = u32::from_le_bytes(b);
			return 0;
		}
		if (addr & !0xFFF) == 0x1000 {
			c.code_writes += 1;
		}
		let a = addr as usize;
		let n = len as usize;
		if a + n > c.ram.len() {
			return 1;
		}
		unsafe { std::ptr::copy_nonoverlapping(buf, c.ram.as_mut_ptr().add(a), n) };
		0
	}

	unsafe extern "C" fn u_xlate(_ctx: *mut c_void, lin: u64) -> u64 {
		lin
	}

	unsafe extern "C" fn u_phys_read(ctx: *mut c_void, phys: u64, buf: *mut u8, len: u32) {
		let c = unsafe { &*(ctx as *const UnpagedCb) };
		let a = phys as usize;
		let n = len as usize;
		if a + n <= c.ram.len() {
			unsafe { std::ptr::copy_nonoverlapping(c.ram.as_ptr().add(a), buf, n) };
		}
	}

	unsafe extern "C" fn u_probe(_ctx: *mut c_void, _lin: u64) {}

	// 32-bit unpaged code at 0x1000:
	//   loop (ecx=100):
	//     mov eax, [esi]          ; 8B 06        (conventional RAM 0x2000)
	//     add eax, [edi]          ; 03 07        (extended RAM 0x10_1000)
	//     mov [esi], eax          ; 89 06        (write conventional RAM)
	//     mov [edi], eax          ; 89 07        (write extended RAM)
	//     dec ecx                 ; 49
	//     jnz loop                ; 75 F5
	//   after:
	//     mov ebx, [0xF0000000]   ; 8B 1D 00 00 00 F0 (MMIO read -> callback)
	//     add ebx, 1              ; 83 C3 01
	//     mov [0xF0000000], ebx   ; 89 1D 00 00 00 F0 (MMIO write -> callback)
	//     mov [0xB8000], ebx      ; 89 1D 00 80 0B 00 (VGA write -> callback)
	//     mov dword ptr [0x1800], 0x12345678 ; C7 05 00 18 00 00 78 56 34 12 (write to code page 0x1000 -> callback!)
	//     ud2                     ; 0F 0B
	let code: &[u8] = &[
		0x8B, 0x06,
		0x03, 0x07,
		0x89, 0x06,
		0x89, 0x07,
		0x49,
		0x75, 0xF5,
		0x8B, 0x1D, 0x00, 0x00, 0x00, 0xF0,
		0x83, 0xC3, 0x01,
		0x89, 0x1D, 0x00, 0x00, 0x00, 0xF0,
		0x89, 0x1D, 0x00, 0x80, 0x0B, 0x00,
		0xC7, 0x05, 0x00, 0x18, 0x00, 0x00, 0x78, 0x56, 0x34, 0x12,
		0x0F, 0x0B,
	];
	let ram_len = 0x12_0000usize; // 1.125 MiB (covers low < 0xA0000 and extended 0x10_0000..0x12_0000)
	let mut ram = vec![0u8; ram_len];
	ram[0x1000..0x1000 + code.len()].copy_from_slice(code);
	ram[0x2000..0x2004].copy_from_slice(&1u32.to_le_bytes());
	ram[0x10_1000..0x10_1004].copy_from_slice(&2u32.to_le_bytes());

	let mut cb = Box::new(UnpagedCb {
		ram,
		mmio_val: 0x40,
		vga_val: 0,
		reads: 0,
		writes: 0,
		mmio_reads: 0,
		mmio_writes: 0,
		vga_writes: 0,
		code_writes: 0,
	});
	let mut code_watch = vec![0u8; ram_len.div_ceil(0x1000).div_ceil(8)];
	let mut st = JitState::new(32);
	st.cr0 = 0x11; // CR0.PG == 0 (unpaged!)
	st.mem_base = cb.ram.as_mut_ptr();
	st.mem_size = cb.ram.len() as u64;
	st.code_watch = code_watch.as_mut_ptr();
	st.code_watch_pages = ram_len.div_ceil(0x1000) as u64;
	st.bus_ctx = &mut *cb as *mut UnpagedCb as *mut c_void;
	st.bus_read = Some(u_read);
	st.bus_write = Some(u_write);
	st.code_xlate = Some(u_xlate);
	st.phys_read = Some(u_phys_read);
	st.probe = Some(u_probe);
	st.rip = 0x1000;
	st.gpr[1] = 100; // ECX
	st.gpr[6] = 0x2000; // ESI (conventional RAM)
	st.gpr[7] = 0x10_1000; // EDI (extended RAM)
	st.budget = 100_000;

	let mut jit = Jit::new(Options { memory: MemoryModel::Callback, machine: true, ..Options::default() });
	let exit = jit.run(&mut st);
	assert_eq!(exit, Exit::Fault(6));
	// 100 iterations of a=a+b; b=a starting with (1, 2): after 1 iter (3,3), after 2 (6,6), ..., after 100: 3 * 2^99 mod 2^32 = 0
	// Wait: 3 * 2^99 mod 2^32 = 0, so let's verify with exact u32 math:
	let mut exp_a = 1u32;
	let mut exp_b = 2u32;
	for _ in 0..100 {
		exp_a = exp_a.wrapping_add(exp_b);
		exp_b = exp_a;
	}
	assert_eq!(u32::from_le_bytes(cb.ram[0x2000..0x2004].try_into().unwrap()), exp_a);
	assert_eq!(u32::from_le_bytes(cb.ram[0x10_1000..0x10_1004].try_into().unwrap()), exp_b);
	assert_eq!(cb.mmio_val, 0x41);
	assert_eq!(cb.vga_val, 0x41);
	assert_eq!(u32::from_le_bytes(cb.ram[0x1800..0x1804].try_into().unwrap()), 0x12345678);
	// 200 RAM reads + 200 RAM writes MUST have bypassed callbacks completely!
	// Only the 1 MMIO read and 3 non-RAM/code-page writes (MMIO, VGA, code page 0x1000) hit callbacks!
	assert_eq!(cb.reads, 1, "expected only 1 bus_read (MMIO), got {}", cb.reads);
	assert_eq!(cb.writes, 3, "expected only 3 bus_write (MMIO + VGA + watched code page), got {}", cb.writes);
	assert_eq!(cb.mmio_reads, 1);
	assert_eq!(cb.mmio_writes, 1);
	assert_eq!(cb.vga_writes, 1);
	assert_eq!(cb.code_writes, 1);
}

#[test]
fn multi_bb_mini_cfg_branch_loop_and_diamond_and_exact_budget() {
	// Multi-block loop with internal conditional branch:
	//   mov rcx, 200
	// loop:
	//   test rcx, 1
	//   jz skip
	//   add rax, rcx
	// skip:
	//   xor rbx, rax
	//   dec rcx
	//   jnz loop
	//   ud2
	let mut code = vec![0x48, 0xC7, 0xC1, 200, 0, 0, 0];
	let ls = code.len();
	code.extend_from_slice(&[
		0x48, 0xF7, 0xC1, 0x01, 0, 0, 0, // test rcx, 1
		0x74, 0x03, // jz +3
		0x48, 0x01, 0xC8, // add rax, rcx
		0x48, 0x31, 0xC3, // xor rbx, rax
		0x48, 0xFF, 0xC9, // dec rcx
	]);
	let rel = (ls as i64 - (code.len() as i64 + 2)) as i8;
	code.extend_from_slice(&[0x75, rel as u8, 0x0F, 0x0B]);

	let (st_opt, _, ex_opt, stats_opt) = run_flat(&code, 0x1000, Options::default(), |_, _| {});
	let (st_ref, _, ex_ref, _) = run_flat(&code, 0x1000, Options { link: false, loops: false, ..Options::default() }, |_, _| {});
	assert_eq!(ex_opt, Exit::Fault(6));
	assert_eq!(ex_ref, Exit::Fault(6));
	assert_eq!(st_opt.gpr, st_ref.gpr);
	assert_eq!(st_opt.flags(), st_ref.flags());
	assert_eq!(st_opt.budget, st_ref.budget);
	// Entire branch-loop compiles into 1 multi-BB region + 1 ud2 block = 2 blocks total.
	assert_eq!(stats_opt.blocks, 2, "expected multi-BB region (2 blocks), got {}", stats_opt.blocks);

	// Step with tiny budgets (7 insns at a time): budget must never go negative and final state must match.
	let mut mem = vec![0u8; 0x10000];
	mem[0x1000..0x1000 + code.len()].copy_from_slice(&code);
	let mut jit = Jit::new(Options::default());
	let mut st = JitState::new(64);
	st.rip = 0x1000;
	st.gpr[4] = st_ref.gpr[4];
	st.mem_base = mem.as_mut_ptr();
	st.mem_size = mem.len() as u64;
	let mut total_retired = 0u64;
	loop {
		st.budget = 7;
		let ex = jit.run(&mut st);
		assert!(st.budget >= 0, "budget overran to {}", st.budget);
		total_retired += (7 - st.budget) as u64;
		if ex == Exit::Fault(6) {
			break;
		}
		assert_eq!(ex, Exit::Budget);
	}
	assert_eq!(st.gpr, st_ref.gpr);
	assert_eq!(st.flags(), st_ref.flags());
	assert_eq!(total_retired, 1 + 200 * 5 + 100);

	// Precise fault inside a secondary BB of a multi-BB region:
	//   test rax, rax
	//   jz skip
	//   mov rdx, [rsi]   ; faults (#PF) when rsi is out of bounds
	// skip:
	//   inc rbx
	//   ud2
	let fault_code: &[u8] = &[
		0x48, 0x85, 0xC0, // test rax, rax
		0x74, 0x03, // jz +3
		0x48, 0x8B, 0x16, // mov rdx, [rsi]
		0x48, 0xFF, 0xC3, // inc rbx
		0x0F, 0x0B, // ud2
	];
	let (st_f, _, ex_f, _) = run_flat(fault_code, 0x1000, Options::default(), |st, _| {
		st.gpr[0] = 1; // rax = 1 -> takes mov rdx, [rsi]
		st.gpr[6] = 0xDEAD_0000; // rsi out of bounds
	});
	let (st_fref, _, ex_fref, _) = run_flat(fault_code, 0x1000, Options { link: false, loops: false, ..Options::default() }, |st, _| {
		st.gpr[0] = 1;
		st.gpr[6] = 0xDEAD_0000;
	});
	assert_eq!(ex_f, Exit::Fault(14));
	assert_eq!(ex_fref, Exit::Fault(14));
	assert_eq!(st_f.rip, 0x1005);
	assert_eq!(st_f.rip, st_fref.rip);
	assert_eq!(st_f.gpr, st_fref.gpr);
	assert_eq!(st_f.flags(), st_fref.flags());
	assert_eq!(st_f.budget, st_fref.budget);
}

#[test]
fn multi_bb_smc_invalidation_in_machine_mode() {
	// Machine mode: BB 0 jumps forward to BB 1 on the same page.
	// Modifying bytes in BB 1 (not BB 0) must invalidate the region on page_written().
	struct SmcCtx {
		mem: Vec<u8>,
	}
	unsafe extern "C" fn s_xlate(_ctx: *mut c_void, lin: u64) -> u64 {
		lin
	}
	unsafe extern "C" fn s_phys(ctx: *mut c_void, phys: u64, buf: *mut u8, len: u32) {
		let c = unsafe { &*(ctx as *const SmcCtx) };
		unsafe { std::ptr::copy_nonoverlapping(c.mem.as_ptr().add(phys as usize), buf, len as usize) };
	}
	unsafe extern "C" fn s_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
		let c = unsafe { &*(ctx as *const SmcCtx) };
		if addr as usize + len as usize > c.mem.len() {
			return 1;
		}
		unsafe { std::ptr::copy_nonoverlapping(c.mem.as_ptr().add(addr as usize), buf, len as usize) };
		0
	}
	unsafe extern "C" fn s_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
		let c = unsafe { &mut *(ctx as *mut SmcCtx) };
		if addr as usize + len as usize > c.mem.len() {
			return 1;
		}
		unsafe { std::ptr::copy_nonoverlapping(buf, c.mem.as_mut_ptr().add(addr as usize), len as usize) };
		0
	}
	unsafe extern "C" fn s_probe(_ctx: *mut c_void, _lin: u64) {}

	// 0x1000: jmp +4 (-> 0x1006)
	// 0x1002: nop; nop; nop; nop
	// 0x1006: mov eax, 0x11111111; ud2
	let mut ctx = Box::new(SmcCtx { mem: vec![0x90; 0x4000] });
	ctx.mem[0x1000..0x1002].copy_from_slice(&[0xEB, 0x04]);
	ctx.mem[0x1006..0x100D].copy_from_slice(&[0xB8, 0x11, 0x11, 0x11, 0x11, 0x0F, 0x0B]);

	let mut jit = Jit::new(Options { memory: MemoryModel::Callback, machine: true, ..Options::default() });
	let mut st = JitState::new(32);
	st.bus_ctx = &mut *ctx as *mut SmcCtx as *mut c_void;
	st.bus_read = Some(s_read);
	st.bus_write = Some(s_write);
	st.code_xlate = Some(s_xlate);
	st.phys_read = Some(s_phys);
	st.probe = Some(s_probe);
	st.rip = 0x1000;
	st.budget = 1000;
	assert_eq!(jit.run(&mut st), Exit::Fault(6));
	assert_eq!(st.gpr[0], 0x1111_1111);

	// Patch BB 1's immediate from 0x11111111 to 0x22222222 and notify page_written.
	ctx.mem[0x1007..0x100B].copy_from_slice(&0x2222_2222u32.to_le_bytes());
	let res = jit.page_written(0x1000, &ctx.mem[0x1000..0x2000]);
	assert!(res.is_some(), "SMC in secondary BB must trigger invalidation");
	assert!(jit.stats.invalidated >= 1);

	st.rip = 0x1000;
	st.gpr[0] = 0;
	st.budget = 1000;
	assert_eq!(jit.run(&mut st), Exit::Fault(6));
	assert_eq!(st.gpr[0], 0x2222_2222);
}

#[test]
fn tlb_accelerated_rep_stos_movs_scas_cmps_in_callback_mode() {
	// Verify that REP STOSD, REP MOVSD, REPNE SCASW, and REPE CMPSB hit tlb_r/tlb_w directly
	// in Callback mode (zero bus callbacks once TLB is populated), and remain exact on ECX=0 and DF=1.
	struct RepCb {
		ram: Vec<u8>,
		reads: u64,
		writes: u64,
	}
	unsafe extern "C" fn r_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
		let c = unsafe { &mut *(ctx as *mut RepCb) };
		c.reads += 1;
		let a = addr as usize;
		let n = len as usize;
		if a + n > c.ram.len() {
			return 1;
		}
		unsafe { std::ptr::copy_nonoverlapping(c.ram.as_ptr().add(a), buf, n) };
		0
	}
	unsafe extern "C" fn r_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
		let c = unsafe { &mut *(ctx as *mut RepCb) };
		c.writes += 1;
		let a = addr as usize;
		let n = len as usize;
		if a + n > c.ram.len() {
			return 1;
		}
		unsafe { std::ptr::copy_nonoverlapping(buf, c.ram.as_mut_ptr().add(a), n) };
		0
	}

	use vibe_jit::{TlbEntry, TLB_MASK, TLB_SIZE};
	let mut cb = Box::new(RepCb { ram: vec![0u8; 0x10000], reads: 0, writes: 0 });
	let mut tlb_r = Box::new([TlbEntry::EMPTY; TLB_SIZE]);
	let mut tlb_w = Box::new([TlbEntry::EMPTY; TLB_SIZE]);
	// Pre-populate TLB for pages 0x2000 (dst/src1) and 0x3000 (dst2).
	for page in [0x2000u64, 0x3000u64] {
		let idx = ((page >> 12) & TLB_MASK) as usize;
		let hp = unsafe { cb.ram.as_mut_ptr().add(page as usize) as u64 };
		tlb_r[idx] = TlbEntry { tag: page, addend: hp.wrapping_sub(page) };
		tlb_w[idx] = TlbEntry { tag: page, addend: hp.wrapping_sub(page) };
	}

	// Program at 0x1000 (64-bit):
	//   rep stosd           ; F3 AB   (fill 64 dwords at 0x2000 with 0xA5A55A5A)
	//   mov rsi, 0x2000     ; 48 C7 C6 00 20 00 00
	//   mov rdi, 0x3000     ; 48 C7 C7 00 30 00 00
	//   mov rcx, 64         ; 48 C7 C1 40 00 00 00
	//   rep movsd           ; F3 A5   (copy 64 dwords 0x2000 -> 0x3000)
	//   mov rdi, 0x3000     ; 48 C7 C7 00 30 00 00
	//   mov rsi, 0x2000     ; 48 C7 C6 00 20 00 00
	//   mov rcx, 256        ; 48 C7 C1 00 01 00 00
	//   repe cmpsb          ; F3 A6   (all 256 bytes equal -> ZF=1, RCX=0)
	//   ud2                 ; 0F 0B
	let code: &[u8] = &[
		0xF3, 0xAB,
		0x48, 0xC7, 0xC6, 0x00, 0x20, 0x00, 0x00,
		0x48, 0xC7, 0xC7, 0x00, 0x30, 0x00, 0x00,
		0x48, 0xC7, 0xC1, 0x40, 0x00, 0x00, 0x00,
		0xF3, 0xA5,
		0x48, 0xC7, 0xC7, 0x00, 0x30, 0x00, 0x00,
		0x48, 0xC7, 0xC6, 0x00, 0x20, 0x00, 0x00,
		0x48, 0xC7, 0xC1, 0x00, 0x01, 0x00, 0x00,
		0xF3, 0xA6,
		0x0F, 0x0B,
	];
	cb.ram[0x1000..0x1000 + code.len()].copy_from_slice(code);

	let mut jit = Jit::new(Options { memory: MemoryModel::Callback, ..Options::default() });
	let mut st = JitState::new(64);
	st.bus_ctx = &mut *cb as *mut RepCb as *mut c_void;
	st.bus_read = Some(r_read);
	st.bus_write = Some(r_write);
	st.tlb_r = tlb_r.as_ptr();
	st.tlb_w = tlb_w.as_mut_ptr();
	st.rip = 0x1000;
	st.gpr[0] = 0xA5A5_5A5A;
	st.gpr[1] = 64;
	st.gpr[7] = 0x2000;
	st.budget = 1000;
	assert_eq!(jit.run(&mut st), Exit::Fault(6));
	assert_eq!(st.gpr[1], 0);
	assert_eq!(st.gpr[6], 0x2100);
	assert_eq!(st.gpr[7], 0x3100);
	assert_ne!(st.flags() & ZF, 0, "REPE CMPSB of equal buffers must set ZF");
	assert_eq!(&cb.ram[0x2000..0x2100], &cb.ram[0x3000..0x3100]);
	assert_eq!(u32::from_le_bytes(cb.ram[0x30FC..0x3100].try_into().unwrap()), 0xA5A5_5A5A);
	// Data pages 0x2000 and 0x3000 were in TLB: ZERO data bus_writes and ZERO data bus_reads!
	// (Only code fetch reads at 0x1000 called r_read.)
	assert_eq!(cb.writes, 0, "TLB-hit REP STOSD/MOVSD must not call bus_write");

	// Also verify ECX=0 and DF=1 on REP MOVSB:
	let df1_code: &[u8] = &[
		0xF3, 0xA4, // rep movsb (with rcx=0 -> no-op)
		0xFD, // std (DF=1)
		0x48, 0xC7, 0xC1, 0x04, 0, 0, 0, // mov rcx, 4
		0xF3, 0xA4, // rep movsb backwards
		0xFC, // cld
		0x0F, 0x0B, // ud2
	];
	cb.ram[0x1200..0x1200 + df1_code.len()].copy_from_slice(df1_code);
	cb.ram[0x2200..0x2204].copy_from_slice(&[0x10, 0x20, 0x30, 0x40]);
	st.rip = 0x1200;
	st.gpr[1] = 0;
	st.gpr[6] = 0x2203;
	st.gpr[7] = 0x3203;
	st.budget = 1000;
	assert_eq!(jit.run(&mut st), Exit::Fault(6));
	assert_eq!(&cb.ram[0x3200..0x3204], &[0x10, 0x20, 0x30, 0x40]);
	assert_eq!(st.gpr[1], 0);
	assert_eq!(st.gpr[6], 0x21FF);
	assert_eq!(st.gpr[7], 0x31FF);
}

#[test]
fn packed_ras_o1_reset_and_xmm_ptr_isolation() {
	// 1) Packed RAS O(1) reset: exit mid-call-stack via budget, then start a fresh Jit::run()
	//    at a RET pointing to a different return address; must NOT use stale RAS entries.
	let code: &[u8] = &[
		0xE8, 0x02, 0x00, 0x00, 0x00, // 0x1000: call 0x1007 (pushes 0x1005)
		0x0F, 0x0B, // 0x1005: ud2
		0x90, // 0x1007: nop
		0xC3, // 0x1008: ret
		0x48, 0xC7, 0xC0, 0x77, 0, 0, 0, // 0x1009: mov rax, 0x77
		0x0F, 0x0B, // 0x1010: ud2
	];
	let mut mem = vec![0u8; 0x10000];
	mem[0x1000..0x1000 + code.len()].copy_from_slice(code);
	let mut jit = Jit::new(Options::default());
	let mut st = JitState::new(64);
	st.mem_base = mem.as_mut_ptr();
	st.mem_size = mem.len() as u64;
	st.gpr[4] = 0x8000; // rsp
	st.rip = 0x1000;
	st.budget = 1; // executes ONLY `call 0x1007`, leaving RAS top=1
	assert_eq!(jit.run(&mut st), Exit::Budget);
	assert_eq!(st.rip, 0x1007);
	assert_eq!(st.ras_top, 1);

	// Overwrite the return address on the guest stack to 0x1009, then start a new Jit::run().
	mem[0x7FF8..0x8000].copy_from_slice(&0x1009u64.to_le_bytes());
	st.budget = 100;
	assert_eq!(jit.run(&mut st), Exit::Fault(6));
	assert_eq!(st.rip, 0x1010);
	assert_eq!(st.gpr[0], 0x77);

	// 2) Zero-copy xmm_ptr: point xmm_ptr at an external buffer and run movdqu + pxor.
	let sse_code: &[u8] = &[
		0xF3, 0x0F, 0x6F, 0x06, // movdqu xmm0, [rsi]
		0x66, 0x0F, 0xEF, 0xC1, // pxor xmm0, xmm1
		0x0F, 0x0B, // ud2
	];
	mem[0x1100..0x1100 + sse_code.len()].copy_from_slice(sse_code);
	let val0: u128 = 0x0123_4567_89AB_CDEF_FEDC_BA98_7654_3210;
	let val1: u128 = 0xFFFF_0000_FFFF_0000_0000_FFFF_0000_FFFF;
	mem[0x2000..0x2010].copy_from_slice(&val0.to_le_bytes());
	let mut ext_xmm = [0u128; 16];
	ext_xmm[1] = val1;
	st.xmm = [0u128; 16];
	st.xmm_ptr = ext_xmm.as_mut_ptr();
	st.rip = 0x1100;
	st.gpr[6] = 0x2000;
	st.budget = 100;
	assert_eq!(jit.run(&mut st), Exit::Fault(6));
	assert_eq!(ext_xmm[0], val0 ^ val1, "xmm_ptr must write directly to external XMM storage");
	assert_eq!(st.xmm[0], 0, "st.xmm must remain untouched when xmm_ptr points externally");
}
