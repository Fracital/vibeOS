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

unsafe extern "C" fn noop_hle(_ctx: *mut c_void, _st: *mut JitState, _id: u8) -> u32 {
	0
}

fn run_rm_machine(
	code: &[u8],
	cs_sel: u16,
	ip: u64,
	init_rflags: u64,
	setup: impl FnOnce(&mut [u8]),
) -> (JitState, Vec<u8>, Exit) {
	let mut mem = Box::new(Mem(vec![0u8; 0x40000], 0));
	let cs_base = (cs_sel as u64) << 4;
	let lin = (cs_base + ip) as usize;
	mem.0[lin..lin + code.len()].copy_from_slice(code);
	setup(&mut mem.0);
	let mut st = JitState::new(16);
	st.rip = ip;
	st.cr0 = 0;
	st.rflags = init_rflags;
	st.seg_sel = [0; 6];
	st.seg_sel[vibe_jit::CS] = cs_sel;
	st.seg_base = [0; 6];
	st.seg_base[vibe_jit::CS] = cs_base;
	st.seg_limit = [0xFFFF; 6];
	st.ss_big = 0;
	st.gpr[4] = 0x3000;
	st.bus_ctx = &mut *mem as *mut Mem as *mut c_void;
	st.bus_read = Some(rd);
	st.bus_write = Some(wr);
	st.code_xlate = Some(xl);
	st.phys_read = Some(pr);
	st.probe = Some(probe);
	st.hle_cb = Some(noop_hle);
	st.budget = 100;
	let mut jit = Jit::new(Options {
		memory: MemoryModel::Callback,
		machine: true,
		hot: 1,
		link: true,
		..Options::default()
	});
	let exit = jit.run(&mut st);
	(st, mem.0, exit)
}

#[test]
fn real_mode_far_ops_preserve_rflags() {
	// Regression test for win203 0273:1ED0 (mov ax, 0xffff; stc; retf):
	// emit_pm_hle_step cleared rflags_dirty before compiling real_bb, so
	// store_state_mode skipped writing OFF_RFLAGS and silently dropped CF=1.
	let setup_retf = |mem: &mut [u8]| {
		mem[0x3000..0x3002].copy_from_slice(&0x0500u16.to_le_bytes()); // caller IP
		mem[0x3002..0x3004].copy_from_slice(&0x0200u16.to_le_bytes()); // caller CS
		mem[0x2500..0x2502].copy_from_slice(&[0x0F, 0x0B]); // ud2 at 0200:0500
	};

	// mov ax, 0xffff; stc; retf (CF must survive as 1)
	let (st, _, exit) = run_rm_machine(&[0xB8, 0xFF, 0xFF, 0xF9, 0xCB], 0x0273, 0x1ED0, 0x2, setup_retf);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.seg_sel[vibe_jit::CS], 0x0200);
	assert_eq!(st.rip, 0x0500);
	assert_eq!(st.gpr[0] & 0xFFFF, 0xFFFF);
	assert_eq!(st.gpr[4] & 0xFFFF, 0x3004);
	assert_eq!(st.flags() & 0x1, 0x1, "STC before RETF must preserve CF=1");

	// mov ax, 0; clc; retf (CF must be cleared while IF stays set)
	let (st, _, exit) = run_rm_machine(&[0xB8, 0x00, 0x00, 0xF8, 0xCB], 0x0273, 0x1ED0, 0x203, setup_retf);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.gpr[0] & 0xFFFF, 0x0000);
	assert_eq!(st.flags() & 0x201, 0x200, "CLC before RETF must clear CF and keep IF=1");

	// std; stc; retf (both DF and CF must survive)
	let (st, _, exit) = run_rm_machine(&[0xFD, 0xF9, 0xCB], 0x0273, 0x1ED0, 0x2, setup_retf);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.flags() & 0x401, 0x401, "STD; STC before RETF must preserve DF=1 and CF=1");

	// stc; jmp far 0200:0500
	let (st, _, exit) = run_rm_machine(&[0xF9, 0xEA, 0x00, 0x05, 0x00, 0x02], 0x0273, 0x1ED0, 0x2, setup_retf);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.rip, 0x0500);
	assert_eq!(st.flags() & 0x1, 0x1, "STC before JMP FAR must preserve CF=1");

	// stc; call far 0200:0500
	let (st, _, exit) = run_rm_machine(&[0xF9, 0x9A, 0x00, 0x05, 0x00, 0x02], 0x0273, 0x1ED0, 0x2, setup_retf);
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.rip, 0x0500);
	assert_eq!(st.gpr[4] & 0xFFFF, 0x2FFC);
	assert_eq!(st.flags() & 0x1, 0x1, "STC before CALL FAR must preserve CF=1");
}

#[test]
fn real_mode_int28_preserves_rflags() {
	// Verifies halt_bb in int_real_mode_op does not clobber flags/rflags_dirty
	// for push_bb when INT 28h is hooked by a non-IRET handler.
	let (st, mem, exit) = run_rm_machine(&[0xFB, 0xF9, 0xFD, 0xCD, 0x28], 0x0273, 0x1ED0, 0x2, |mem| {
		mem[0x28 * 4..0x28 * 4 + 2].copy_from_slice(&0x0600u16.to_le_bytes()); // IP
		mem[0x28 * 4 + 2..0x28 * 4 + 4].copy_from_slice(&0x0200u16.to_le_bytes()); // CS
		mem[0x2600..0x2602].copy_from_slice(&[0x0F, 0x0B]); // ud2 at 0200:0600
	});
	assert_eq!(exit, Exit::Fault(6));
	assert_eq!(st.seg_sel[vibe_jit::CS], 0x0200);
	assert_eq!(st.rip, 0x0600);
	assert_eq!(st.gpr[4] & 0xFFFF, 0x2FFA);
	let pushed_ip = u16::from_le_bytes([mem[0x2FFA], mem[0x2FFB]]);
	let pushed_cs = u16::from_le_bytes([mem[0x2FFC], mem[0x2FFD]]);
	let pushed_fl = u16::from_le_bytes([mem[0x2FFE], mem[0x2FFF]]);
	assert_eq!(pushed_ip, 0x1ED5);
	assert_eq!(pushed_cs, 0x0273);
	assert_eq!(pushed_fl & 0x601, 0x601, "pushed FLAGS must keep IF=1, DF=1, CF=1");
	assert_eq!(st.flags() & 0x601, 0x401, "handler entry must keep DF=1, CF=1 and clear IF");
}

#[cfg(feature = "machine")]
mod executor_cold_fast_path {
	use std::sync::atomic::Ordering;
	use vibe_cpu::{Cpu, Mode};
	use vibe_dev::machine::{BlockExecutor, ColdBootConfig, Machine};
	use vibe_jit::machine::{Config, JitExecutor, DEFAULT_HOT, STATS};

	fn setup_paged() -> Machine {
		let cfg = ColdBootConfig::default()
			.with_ram_size(4 << 20)
			.with_vram_size(1 << 20)
			.with_cpu_count(1)
			.with_bios_rom(vec![0; 65536]);
		let mut m = Machine::boot_cold(cfg).unwrap();
		let ram = &mut m.board.hw.ram;
		let write_u64 = |ram: &mut [u8], addr: usize, val: u64| {
			ram[addr..addr + 8].copy_from_slice(&val.to_le_bytes());
		};
		write_u64(ram, 0x10_0000, 0x10_1007);
		write_u64(ram, 0x10_1000, 0x10_2007);
		write_u64(ram, 0x10_2000, 0x10_3007);
		for i in 0..512usize {
			write_u64(ram, 0x10_3000 + i * 8, ((i as u64) << 12) | 0x7);
		}
		m
	}

	fn init_64(cpu: &mut Cpu, rip: u64) {
		cpu.mode = Mode::Bits64;
		cpu.rip = rip;
		cpu.rflags = 0x202;
		cpu.gpr[4] = 0x18_0000;
		cpu.sys.cr0 = (1 << 31) | (1 << 4) | (1 << 0);
		cpu.sys.cr3 = 0x10_0000;
		cpu.sys.cr4 = (1 << 5) | (1 << 7) | (1 << 9) | (1 << 10);
		cpu.sys.efer = (1 << 8) | (1 << 10);
		cpu.sys.cpl = 0;
		for i in 0..6 {
			cpu.seg[i].base = 0;
			cpu.seg[i].limit = u32::MAX;
			cpu.seg[i].big = i != vibe_cpu::CS;
			cpu.sys.seg_attr[i] = if i == vibe_cpu::CS { 0xA9B } else { 0xC93 };
		}
	}

	#[test]
	fn cold_block_fast_path_compiles_at_exact_hot_and_preserves_heat_across_gen_bump() {
		let mut m = setup_paged();
		// Block A at 0x11_0000: add eax, 1; add ecx, 2; add edx, 3; ud2
		let block_a = [0x83, 0xC0, 0x01, 0x83, 0xC1, 0x02, 0x83, 0xC2, 0x03, 0x0F, 0x0B];
		m.board.hw.ram[0x11_0000..0x11_0000 + block_a.len()].copy_from_slice(&block_a);
		// Block B at 0x11_2000: add ebx, 5; ud2
		let block_b = [0x83, 0xC3, 0x05, 0x0F, 0x0B];
		m.board.hw.ram[0x11_2000..0x11_2000 + block_b.len()].copy_from_slice(&block_b);

		let mut ex = JitExecutor::with_config(Config { hot: DEFAULT_HOT, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits64);
		init_64(&mut cpu, 0x11_0000);

		let blocks_start = STATS.blocks.load(Ordering::Relaxed);
		// Run 5 cold iterations of Block A (hits 1..=5): hit 1 populates misses_fast,
		// hits 2..=5 skip via misses_fast.
		for iter in 0..5u64 {
			cpu.rip = 0x11_0000;
			for _ in 0..3 {
				assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
				let _ = cpu.run_step(&mut m.board);
			}
			assert_eq!(cpu.gpr[0] as u32, (iter + 1) as u32);
			assert_eq!(cpu.gpr[1] as u32, ((iter + 1) * 2) as u32);
			assert_eq!(cpu.gpr[2] as u32, ((iter + 1) * 3) as u32);
		}
		assert_eq!(STATS.blocks.load(Ordering::Relaxed), blocks_start);

		// Compile Block B (16 calls) to bump Jit::generation() while Block A has skipped heat in misses_fast.
		for _ in 0..(DEFAULT_HOT - 1) {
			cpu.rip = 0x11_2000;
			assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
			let _ = cpu.run_step(&mut m.board);
		}
		cpu.rip = 0x11_2000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_eq!(cpu.gpr[3] as u32, DEFAULT_HOT * 5);

		// Run remaining cold iterations (hits 6..=15) of Block A: must stay interpreted.
		for iter in 5..(DEFAULT_HOT - 1) as u64 {
			cpu.rip = 0x11_0000;
			for _ in 0..3 {
				assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
				let _ = cpu.run_step(&mut m.board);
			}
			assert_eq!(cpu.gpr[0] as u32, (iter + 1) as u32);
		}

		// Hit 16 must compile and retire all 3 instructions of Block A at once.
		cpu.rip = 0x11_0000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(3));
		assert_eq!(cpu.gpr[0] as u32, DEFAULT_HOT);
		assert_eq!(cpu.gpr[1] as u32, DEFAULT_HOT * 2);
		assert_eq!(cpu.gpr[2] as u32, DEFAULT_HOT * 3);
	}

	#[test]
	fn cold_misses_fast_preserves_mov_cr3_tlb_invalidation() {
		let mut m = setup_paged();
		// 0x11_0000: mov eax, [0x12_0000]; ud2
		let load_code = [0x8B, 0x04, 0x25, 0x00, 0x00, 0x12, 0x00, 0x0F, 0x0B];
		m.board.hw.ram[0x11_0000..0x11_0000 + load_code.len()].copy_from_slice(&load_code);
		// 0x11_2000: mov cr3, rax; ud2
		let cr3_code = [0x0F, 0x22, 0xD8, 0x0F, 0x0B];
		m.board.hw.ram[0x11_2000..0x11_2000 + cr3_code.len()].copy_from_slice(&cr3_code);
		m.board.hw.ram[0x12_0000..0x12_0004].copy_from_slice(&0x1111_2222u32.to_le_bytes());

		let mut ex = JitExecutor::with_config(Config { hot: DEFAULT_HOT, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits64);
		init_64(&mut cpu, 0x11_0000);

		// Heat and compile load_code so TLB slot holds 0x12_0000.
		for _ in 0..(DEFAULT_HOT - 1) {
			cpu.rip = 0x11_0000;
			assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
			let _ = cpu.run_step(&mut m.board);
		}
		cpu.rip = 0x11_0000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_eq!(cpu.gpr[0] as u32, 0x1111_2222);

		// Remap 0x12_0000 -> physical 0x13_0000 in page table.
		m.board.hw.ram[0x13_0000..0x13_0004].copy_from_slice(&0x3333_4444u32.to_le_bytes());
		let pte_addr = 0x10_3000 + (0x120 * 8);
		m.board.hw.ram[pte_addr..pte_addr + 8].copy_from_slice(&(0x13_0000u64 | 0x7).to_le_bytes());

		// Execute cold MOV CR3 twice: call 1 populates misses_fast, call 2 hits misses_fast.
		for _ in 0..2 {
			cpu.rip = 0x11_2000;
			cpu.gpr[0] = 0x10_0000;
			assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
			let _ = cpu.run_step(&mut m.board);
		}

		// load_code must see the remapped physical page after the misses_fast MOV CR3 hit.
		cpu.rip = 0x11_0000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_eq!(cpu.gpr[0] as u32, 0x3333_4444);
	}

	#[test]
	fn mov_cr3_with_pge_invalidates_other_cpl_and_cr3_slots_parity() {
		let mut m = setup_paged();
		// Extra PML4 B at 0x10_4000 sharing PDPT 0x10_1000.
		m.board.hw.ram[0x10_4000..0x10_4008].copy_from_slice(&0x10_1007u64.to_le_bytes());

		// 0x11_0000: mov eax, [0x12_0000]; ud2
		let load_code = [0x8B, 0x04, 0x25, 0x00, 0x00, 0x12, 0x00, 0x0F, 0x0B];
		m.board.hw.ram[0x11_0000..0x11_0000 + load_code.len()].copy_from_slice(&load_code);
		// 0x11_2000: mov cr3, rax; ud2
		let cr3_code = [0x0F, 0x22, 0xD8, 0x0F, 0x0B];
		m.board.hw.ram[0x11_2000..0x11_2000 + cr3_code.len()].copy_from_slice(&cr3_code);
		m.board.hw.ram[0x12_0000..0x12_0004].copy_from_slice(&0x1111_2222u32.to_le_bytes());
		m.board.hw.ram[0x13_0000..0x13_0004].copy_from_slice(&0x3333_4444u32.to_le_bytes());
		m.board.hw.ram[0x14_0000..0x14_0004].copy_from_slice(&0x5555_6666u32.to_le_bytes());

		let mut m_ref = setup_paged();
		m_ref.board.hw.ram[0x10_4000..0x10_4008].copy_from_slice(&0x10_1007u64.to_le_bytes());
		m_ref.board.hw.ram[0x11_0000..0x11_0000 + load_code.len()].copy_from_slice(&load_code);
		m_ref.board.hw.ram[0x11_2000..0x11_2000 + cr3_code.len()].copy_from_slice(&cr3_code);
		m_ref.board.hw.ram[0x12_0000..0x12_0004].copy_from_slice(&0x1111_2222u32.to_le_bytes());
		m_ref.board.hw.ram[0x13_0000..0x13_0004].copy_from_slice(&0x3333_4444u32.to_le_bytes());
		m_ref.board.hw.ram[0x14_0000..0x14_0004].copy_from_slice(&0x5555_6666u32.to_le_bytes());

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu_jit = Cpu::new(Mode::Bits64);
		init_64(&mut cpu_jit, 0x11_0000);
		let mut cpu_ref = cpu_jit.clone();

		let set_cpl = |c: &mut Cpu, cpl: u8| {
			c.sys.cpl = cpl;
			c.sys.seg_attr[vibe_cpu::CS] = if cpl == 3 { 0xAFB } else { 0xA9B };
			for s in [vibe_cpu::ES, vibe_cpu::SS, vibe_cpu::DS, vibe_cpu::FS, vibe_cpu::GS] {
				c.sys.seg_attr[s] = if cpl == 3 { 0xCF3 } else { 0xC93 };
			}
		};

		// 1) Warm CPL=3 usermode slot and CPL=0 kernel slot with CR4.PGE=1.
		set_cpl(&mut cpu_jit, 3);
		set_cpl(&mut cpu_ref, 3);
		assert_eq!(ex.execute(&mut cpu_jit, &mut m.board, 100), Some(1));
		let _ = cpu_ref.run_step(&mut m_ref.board);
		assert_eq!(cpu_jit.gpr[0] as u32, cpu_ref.gpr[0] as u32);
		assert_eq!(cpu_jit.gpr[0] as u32, 0x1111_2222);

		set_cpl(&mut cpu_jit, 0);
		set_cpl(&mut cpu_ref, 0);
		cpu_jit.rip = 0x11_0000;
		cpu_ref.rip = 0x11_0000;
		assert_eq!(ex.execute(&mut cpu_jit, &mut m.board, 100), Some(1));
		let _ = cpu_ref.run_step(&mut m_ref.board);
		assert_eq!(cpu_jit.gpr[0] as u32, cpu_ref.gpr[0] as u32);

		// 2) Kernel remaps 0x12_0000 -> 0x13_0000 and flushes TLB via MOV CR3, 0x10_0000.
		let pte_addr = 0x10_3000 + (0x120 * 8);
		m.board.hw.ram[pte_addr..pte_addr + 8].copy_from_slice(&(0x13_0000u64 | 0x7).to_le_bytes());
		m_ref.board.hw.ram[pte_addr..pte_addr + 8].copy_from_slice(&(0x13_0000u64 | 0x7).to_le_bytes());

		cpu_jit.rip = 0x11_2000;
		cpu_jit.gpr[0] = 0x10_0000;
		cpu_ref.rip = 0x11_2000;
		cpu_ref.gpr[0] = 0x10_0000;
		assert_eq!(ex.execute(&mut cpu_jit, &mut m.board, 100), None);
		let _ = cpu_jit.run_step(&mut m.board);
		let _ = cpu_ref.run_step(&mut m_ref.board);

		// Return to CPL=3: usermode slot must have been invalidated by MOV CR3!
		set_cpl(&mut cpu_jit, 3);
		set_cpl(&mut cpu_ref, 3);
		cpu_jit.rip = 0x11_0000;
		cpu_ref.rip = 0x11_0000;
		assert_eq!(ex.execute(&mut cpu_jit, &mut m.board, 100), Some(1));
		let _ = cpu_ref.run_step(&mut m_ref.board);
		assert_eq!(cpu_jit.gpr[0] as u32, cpu_ref.gpr[0] as u32);
		assert_eq!(cpu_jit.gpr[0] as u32, 0x3333_4444);

		// 3) Switch CR3 -> 0x10_4000, remap 0x12_0000 -> 0x14_0000, switch CR3 -> 0x10_0000.
		set_cpl(&mut cpu_jit, 0);
		set_cpl(&mut cpu_ref, 0);
		cpu_jit.rip = 0x11_2000;
		cpu_jit.gpr[0] = 0x10_4000;
		cpu_ref.rip = 0x11_2000;
		cpu_ref.gpr[0] = 0x10_4000;
		assert_eq!(ex.execute(&mut cpu_jit, &mut m.board, 100), None);
		let _ = cpu_jit.run_step(&mut m.board);
		let _ = cpu_ref.run_step(&mut m_ref.board);

		m.board.hw.ram[pte_addr..pte_addr + 8].copy_from_slice(&(0x14_0000u64 | 0x7).to_le_bytes());
		m_ref.board.hw.ram[pte_addr..pte_addr + 8].copy_from_slice(&(0x14_0000u64 | 0x7).to_le_bytes());

		cpu_jit.rip = 0x11_2000;
		cpu_jit.gpr[0] = 0x10_0000;
		cpu_ref.rip = 0x11_2000;
		cpu_ref.gpr[0] = 0x10_0000;
		assert_eq!(ex.execute(&mut cpu_jit, &mut m.board, 100), None);
		let _ = cpu_jit.run_step(&mut m.board);
		let _ = cpu_ref.run_step(&mut m_ref.board);

		set_cpl(&mut cpu_jit, 3);
		set_cpl(&mut cpu_ref, 3);
		cpu_jit.rip = 0x11_0000;
		cpu_ref.rip = 0x11_0000;
		assert_eq!(ex.execute(&mut cpu_jit, &mut m.board, 100), Some(1));
		let _ = cpu_ref.run_step(&mut m_ref.board);
		assert_eq!(cpu_jit.gpr[0] as u32, cpu_ref.gpr[0] as u32);
		assert_eq!(cpu_jit.gpr[0] as u32, 0x5555_6666);
	}

	#[test]
	fn io_16_32_fast_path_executes_via_callbacks() {
		use std::sync::atomic::{AtomicU32, Ordering};
		use vibe_jit::{Jit, JitState, MemoryModel, Options};

		static LAST_OUT_PORT: AtomicU32 = AtomicU32::new(0);
		static LAST_OUT_SIZE: AtomicU32 = AtomicU32::new(0);
		static LAST_OUT_VAL: AtomicU32 = AtomicU32::new(0);
		static LAST_IN_PORT: AtomicU32 = AtomicU32::new(0);
		static LAST_IN_SIZE: AtomicU32 = AtomicU32::new(0);

		unsafe extern "C" fn test_out_n(_ctx: *mut core::ffi::c_void, port: u16, size: u8, val: u32) -> u32 {
			LAST_OUT_PORT.store(port as u32, Ordering::Relaxed);
			LAST_OUT_SIZE.store(size as u32, Ordering::Relaxed);
			LAST_OUT_VAL.store(val, Ordering::Relaxed);
			1
		}
		unsafe extern "C" fn test_in_n(_ctx: *mut core::ffi::c_void, port: u16, size: u8) -> u64 {
			LAST_IN_PORT.store(port as u32, Ordering::Relaxed);
			LAST_IN_SIZE.store(size as u32, Ordering::Relaxed);
			let val: u32 = if size == 2 { 0xBEEF } else { 0xCAFE_BABE };
			(1u64 << 32) | (val as u64)
		}

		// 32-bit: out dx, eax; in eax, dx; out dx, ax; in ax, dx; ret
		let mut mem = vec![0u8; 0x2000];
		let code: &[u8] = &[0xEF, 0xED, 0x66, 0xEF, 0x66, 0xED, 0xC3];
		mem[..code.len()].copy_from_slice(code);

		let opts = Options { memory: MemoryModel::Flat, max_insns: 16, hot: 1, machine: false, ..Options::default() };
		let mut jit = Jit::new(opts);
		let mut st = JitState::new(32);
		st.mem_base = mem.as_mut_ptr();
		st.mem_size = mem.len() as u64;
		st.cpl = 0;
		st.rflags = 0x2;
		st.gpr[0] = 0x1234_5678; // EAX
		st.gpr[2] = 0x0CF8; // DX
		st.gpr[4] = 0x1000; // ESP
		mem[0x1000..0x1004].copy_from_slice(&0x0500u32.to_le_bytes());
		st.out_n_cb = Some(test_out_n);
		st.in_n_cb = Some(test_in_n);

		st.budget = 16;
		let _ = jit.run(&mut st);
		assert_eq!(LAST_OUT_PORT.load(Ordering::Relaxed), 0x0CF8);
		assert_eq!(LAST_OUT_SIZE.load(Ordering::Relaxed), 2);
		assert_eq!(LAST_OUT_VAL.load(Ordering::Relaxed), 0xBABE);
		assert_eq!(LAST_IN_PORT.load(Ordering::Relaxed), 0x0CF8);
		assert_eq!(LAST_IN_SIZE.load(Ordering::Relaxed), 2);
		assert_eq!(st.gpr[0] as u32, 0xCAFE_BEEF);
	}
}
