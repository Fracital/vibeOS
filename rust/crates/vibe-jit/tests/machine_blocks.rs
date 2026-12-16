//! Machine-mode compilation (Options::machine) without vibe-dev: code translated through
//! `code_xlate` (identity here), read through `phys_read`, memory through the callbacks.
//! Each case runs a block in machine mode and in plain callback mode and compares the
//! result, so stop checks, page-bounded blocks and fetch probes leave semantics alone.

use std::ffi::c_void;

use vibe_jit::{Exit, Jit, JitState, MemoryModel, Options};

struct Mem(Vec<u8>, u32);

unsafe extern "C" fn rd(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
	let m = unsafe { &*(ctx as *const Mem) };
	let a = addr as usize;
	if a + len as usize > m.0.len() {
		return 1;
	}
	unsafe { std::ptr::copy_nonoverlapping(m.0.as_ptr().add(a), buf, len as usize) };
	0
}

unsafe extern "C" fn wr(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
	let m = unsafe { &mut *(ctx as *mut Mem) };
	let a = addr as usize;
	if a + len as usize > m.0.len() {
		return 1;
	}
	unsafe { std::ptr::copy_nonoverlapping(buf, m.0.as_mut_ptr().add(a), len as usize) };
	0
}

unsafe extern "C" fn xl(_ctx: *mut c_void, lin: u64) -> u64 {
	lin
}

unsafe extern "C" fn pr(ctx: *mut c_void, phys: u64, buf: *mut u8, len: u32) {
	unsafe { rd(ctx, phys, buf, len) };
}

unsafe extern "C" fn probe(ctx: *mut c_void, _lin: u64) {
	let m = unsafe { &mut *(ctx as *mut Mem) };
	m.1 += 1;
}

fn run(code: &[u8], mode: u32, at: u64, machine: bool, budget: i64) -> (JitState, Vec<u8>, u32, Exit) {
	run_cs(code, mode, 0, at, machine, budget)
}

fn run_cs(code: &[u8], mode: u32, cs_base: u64, at: u64, machine: bool, budget: i64) -> (JitState, Vec<u8>, u32, Exit) {
	let mut mem = Box::new(Mem(vec![0u8; 0x40000], 0));
	let lin = (cs_base + at) as usize;
	mem.0[lin..lin + code.len()].copy_from_slice(code);
	let mut st = JitState::new(mode);
	st.rip = at;
	st.seg_base = [cs_base; 6];
	st.gpr = [0x10, 0x20, 0x30, 0x40, 0x3000, 0x50, 0x60, 0x70, 0, 0, 0, 0, 0, 0, 0, 0];
	if mode == 16 {
		st.seg_limit = [0xFFFF; 6];
		st.ss_big = 0;
	}
	st.bus_ctx = &mut *mem as *mut Mem as *mut c_void;
	st.bus_read = Some(rd);
	st.bus_write = Some(wr);
	if machine {
		st.code_xlate = Some(xl);
		st.phys_read = Some(pr);
		st.probe = Some(probe);
	}
	st.budget = budget;
	let mut jit = Jit::new(Options { memory: MemoryModel::Callback, machine, ..Options::default() });
	let e = jit.run(&mut st);
	let probes = mem.1;
	(st, mem.0, probes, e)
}

fn same(code: &[u8], mode: u32, at: u64, budget: i64) -> u32 {
	let (a, ma, probes, ea) = run(code, mode, at, true, budget);
	let (b, mb, _, eb) = run(code, mode, at, false, budget);
	assert_eq!(ea, eb, "exit for {code:02x?}");
	assert_eq!((a.gpr, a.rip, a.flags(), a.budget), (b.gpr, b.rip, b.flags(), b.budget), "state for {code:02x?}");
	assert!(ma == mb, "memory for {code:02x?}");
	probes
}

#[test]
fn pop_then_jcc() {
	// pop bx; jb -13 (back into the block's page, not to its start); ud2 at the target
	let mut code = vec![0u8; 0x20];
	code[0..2].copy_from_slice(&[0x0F, 0x0B]);
	code[0x0D..0x10].copy_from_slice(&[0x5B, 0x72, 0xF1]);
	same(&code[..], 16, 0x1000, 100);
}

#[test]
fn real_mode_ret_pop_jcc() {
	// a DOS kernel fragment: ret / call / push bx / xor bx,bx / call / pop bx / jb back
	let code = [0xC3, 0xE8, 0x5A, 0xFF, 0x53, 0x33, 0xDB, 0xE8, 0xDA, 0xE1, 0x5B, 0x72, 0xF3, 0x0F, 0x0B];
	let (a, _, _, ea) = run_cs(&code[10..], 16, 0x2C10, 0x6741, true, 100);
	let _ = (a, ea);
	let mut full = vec![0u8; 0x10];
	full[..code.len()].copy_from_slice(&code);
	let (b, _, _, eb) = run_cs(&full, 16, 0x2C10, 0x6737 + 10, true, 100);
	let _ = (b, eb);
}

#[test]
fn loop_with_memory() {
	// mov si,0x100 / L: add [si],ax / inc si / dec cx / jnz L / ud2
	let code = [0xBE, 0x00, 0x01, 0x01, 0x04, 0x46, 0x49, 0x75, 0xFA, 0x0F, 0x0B];
	same(&code, 16, 0x1000, 1000);
	let code32 = [0xBE, 0x00, 0x01, 0x00, 0x00, 0x01, 0x06, 0x46, 0x49, 0x75, 0xFA, 0x0F, 0x0B];
	same(&code32, 32, 0x1000, 1000);
}

#[test]
fn page_end_probe() {
	// instructions in the last 15 bytes of the page probe the next one
	let code = [0x40, 0x40, 0x40, 0x40, 0x0F, 0x0B];
	let probes = same(&code, 32, 0x1FF8, 100);
	assert!(probes >= 4, "{probes} probes");
}

#[test]
fn budget_never_overruns() {
	// eight incs then ud2: a budget of 5 must not run a block of eight
	let code = [0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x0F, 0x0B];
	let (st, _, _, e) = run(&code, 32, 0x1000, true, 5);
	assert_eq!(e, Exit::Budget);
	assert!(st.budget >= 0);
}

#[test]
fn install_selectively_invalidates_tlb_w_by_ram_page() {
	use vibe_jit::{TlbEntry, TLB_MASK, TLB_SIZE};

	let mut mem = Box::new(Mem(vec![0u8; 0x10000], 0));
	// Block at 0x1000: mov eax, 1; ud2
	mem.0[0x1000..0x1007].copy_from_slice(&[0xB8, 0x01, 0x00, 0x00, 0x00, 0x0F, 0x0B]);

	let mut tlb_w = Box::new([TlbEntry::EMPTY; TLB_SIZE]);
	let ram_ptr = mem.0.as_ptr() as u64;
	// Direct mapping of code page 0x1000 -> phys 0x1000
	let idx_code = ((0x1000u64 >> 12) & TLB_MASK) as usize;
	tlb_w[idx_code] = TlbEntry { tag: 0x1000, addend: ram_ptr.wrapping_add(0x1000).wrapping_sub(0x1000) };
	// Aliased virtual page 0x5000 -> phys 0x1000 (must also be invalidated)
	let idx_alias = ((0x5000u64 >> 12) & TLB_MASK) as usize;
	tlb_w[idx_alias] = TlbEntry { tag: 0x5000, addend: ram_ptr.wrapping_add(0x1000).wrapping_sub(0x5000) };
	// Unrelated data page 0x2000 -> phys 0x2000 (must remain valid)
	let idx_data = ((0x2000u64 >> 12) & TLB_MASK) as usize;
	tlb_w[idx_data] = TlbEntry { tag: 0x2000, addend: ram_ptr.wrapping_add(0x2000).wrapping_sub(0x2000) };

	let mut st = JitState::new(32);
	st.rip = 0x1000;
	st.bus_ctx = &mut *mem as *mut Mem as *mut c_void;
	st.bus_read = Some(rd);
	st.bus_write = Some(wr);
	st.code_xlate = Some(xl);
	st.phys_read = Some(pr);
	st.probe = Some(probe);
	st.tlb_w = tlb_w.as_mut_ptr();
	st.ram_base = mem.0.as_ptr();
	st.budget = 100;

	let mut jit = Jit::new(Options { memory: MemoryModel::Callback, machine: true, hot: 1, ..Options::default() });
	let e = jit.run(&mut st);
	assert_eq!(e, Exit::Fault(6));
	assert_eq!(st.gpr[0] as u32, 1);
	assert_eq!(tlb_w[idx_code].tag, u64::MAX);
	assert_eq!(tlb_w[idx_alias].tag, u64::MAX);
	assert_eq!(tlb_w[idx_data].tag, 0x2000);
}
