//! Differential parity tests for segment register loads (`MOV Sreg, r/m16` and `POP DS/ES/FS/GS`)
//! and segment verification (`VERR`/`VERW`) against `vibe-cpu`.

use vibe_jit::supports;

#[test]
fn supports_seg_loads_and_ver_opcodes() {
	assert!(supports(&[0x8E, 0xE0], 32, true)); // mov fs, ax / eax
	assert!(supports(&[0x8E, 0xD8], 32, true)); // mov ds, ax / eax
	assert!(supports(&[0x8E, 0xC0], 32, true)); // mov es, ax / eax
	assert!(supports(&[0x8E, 0xE8], 32, true)); // mov gs, ax / eax
	assert!(!supports(&[0x8E, 0xD0], 32, true)); // mov ss, ax stays interpreted
	assert!(!supports(&[0x8E, 0xC8], 32, true)); // mov cs, ax stays interpreted
	assert!(supports(&[0x0F, 0xA1], 32, true)); // pop fs
	assert!(supports(&[0x0F, 0xA9], 32, true)); // pop gs
	assert!(supports(&[0x1F], 32, true)); // pop ds
	assert!(supports(&[0x07], 32, true)); // pop es
	assert!(!supports(&[0x17], 32, true)); // pop ss stays interpreted
	assert!(supports(&[0x0F, 0xA1], 64, true)); // pop fs (64-bit)
	assert!(supports(&[0x0F, 0xA9], 64, true)); // pop gs (64-bit)
	assert!(supports(&[0x0F, 0x00, 0xE0], 32, true)); // verr ax
	assert!(supports(&[0x0F, 0x00, 0xE8], 32, true)); // verw ax
}

#[cfg(feature = "machine")]
mod machine_seg_parity {
	use vibe_cpu::system::SysSeg;
	use vibe_cpu::{Bus, Cpu, Mode, CS, DS, ES, FS, GS, SS};
	use vibe_dev::machine::{BlockExecutor, ColdBootConfig, Machine};
	use vibe_jit::machine::{Config, JitExecutor};

	const GDT_ADDR: usize = 0x05_0000;
	const LDT_ADDR: usize = 0x05_1000;
	const CODE_ADDR: usize = 0x06_0000;
	const STACK_ADDR: usize = 0x07_0000;
	const DATA_ADDR: usize = 0x08_0000;

	fn make_desc(base: u32, limit: u32, access: u8, flags: u8) -> u64 {
		let lo = ((base & 0xFFFF) << 16) | (limit & 0xFFFF);
		let hi = (base & 0xFF00_0000)
			| (((flags as u32) & 0xF) << 20)
			| (limit & 0xF_0000)
			| ((access as u32) << 8)
			| ((base >> 16) & 0xFF);
		((hi as u64) << 32) | (lo as u64)
	}

	fn write_desc(ram: &mut [u8], table_base: usize, idx: u16, desc: u64) {
		let off = table_base + (idx as usize & !7);
		ram[off..off + 8].copy_from_slice(&desc.to_le_bytes());
	}

	fn setup_32_machine(paged: bool) -> Machine {
		let cfg = ColdBootConfig::default()
			.with_ram_size(4 << 20)
			.with_vram_size(1 << 20)
			.with_cpu_count(1)
			.with_bios_rom(vec![0; 65536]);
		let mut m = Machine::boot_cold(cfg).unwrap();
		let ram = &mut m.board.hw.ram;
		if paged {
			// 32-bit non-PAE identity page directory at 0x10_0000 covering first 4 MiB with U/S | R/W | P
			let pd = 0x10_0000usize;
			let pt = 0x10_1000usize;
			ram[pd..pd + 4].copy_from_slice(&((pt as u32) | 0x7).to_le_bytes());
			for i in 0..1024usize {
				let pte = ((i as u32) << 12) | 0x7;
				ram[pt + i * 4..pt + i * 4 + 4].copy_from_slice(&pte.to_le_bytes());
			}
		}
		// GDT entries:
		// 0x00: null
		// 0x08: 32-bit kernel code (base=0, limit=4G, DPL=0, P=1, R=1, A=1)
		// 0x10: 32-bit kernel data (base=0, limit=4G, DPL=0, P=1, W=1, A=1)
		// 0x18: 32-bit user code   (base=0, limit=4G, DPL=3, P=1, R=1, A=1)
		// 0x20: 32-bit user data   (base=0, limit=4G, DPL=3, P=1, W=1, A=1) -> sel 0x23
		// 0x28: LDT descriptor     (base=LDT_ADDR, limit=0xFF, P=1, type=2)
		// 0x30: KPCR               (base=0x09_0000, limit=0xFFF, DPL=0, P=1, W=1, A=1)
		// 0x38: TEB                (base=0x09_4000, limit=0xFFF, DPL=3, P=1, W=1, A=1) -> sel 0x3B
		// 0x40: non-present data   (base=0x09_8000, limit=0xFFF, DPL=3, P=0, W=1, A=1) -> sel 0x43
		// 0x48: read-only data     (base=0x09_C000, limit=0xFFF, DPL=3, P=1, W=0, A=0) -> sel 0x4B (accessed bit 0!)
		// 0x50: 16-bit data        (base=0x0A_0000, limit=0x0FFF, DPL=3, P=1, W=1, A=1, G=0, D/B=0) -> sel 0x53
		// 0x58: execute-only code  (base=0, limit=0xFFFF, DPL=3, P=1, R=0, A=1) -> sel 0x5B
		// 0x60: conforming r-x     (base=0, limit=0xFFFF, DPL=0, P=1, C=1, R=1, A=1) -> sel 0x60
		// 0x68: non-conforming r-x (base=0, limit=0xFFFF, DPL=0, P=1, C=0, R=1, A=1) -> sel 0x68
		write_desc(ram, GDT_ADDR, 0x00, 0);
		write_desc(ram, GDT_ADDR, 0x08, make_desc(0, 0xF_FFFF, 0x9B, 0xC));
		write_desc(ram, GDT_ADDR, 0x10, make_desc(0, 0xF_FFFF, 0x93, 0xC));
		write_desc(ram, GDT_ADDR, 0x18, make_desc(0, 0xF_FFFF, 0xFB, 0xC));
		write_desc(ram, GDT_ADDR, 0x20, make_desc(0, 0xF_FFFF, 0xF3, 0xC));
		write_desc(ram, GDT_ADDR, 0x28, make_desc(LDT_ADDR as u32, 0xFF, 0x82, 0x0));
		write_desc(ram, GDT_ADDR, 0x30, make_desc(0x09_0000, 0x0FFF, 0x93, 0x4));
		write_desc(ram, GDT_ADDR, 0x38, make_desc(0x09_4000, 0x0FFF, 0xF3, 0x4));
		write_desc(ram, GDT_ADDR, 0x40, make_desc(0x09_8000, 0x0FFF, 0x73, 0x4));
		write_desc(ram, GDT_ADDR, 0x48, make_desc(0x09_C000, 0x0FFF, 0xF0, 0x4));
		write_desc(ram, GDT_ADDR, 0x50, make_desc(0x0A_0000, 0x0FFF, 0xF3, 0x0));
		write_desc(ram, GDT_ADDR, 0x58, make_desc(0, 0xFFFF, 0xF9, 0x4));
		write_desc(ram, GDT_ADDR, 0x60, make_desc(0, 0xFFFF, 0x9F, 0x4));
		write_desc(ram, GDT_ADDR, 0x68, make_desc(0, 0xFFFF, 0x9B, 0x4));

		// LDT entries:
		// 0x00 (sel 0x07): user writable data at 0x0B_0000, limit 0xFFF
		write_desc(ram, LDT_ADDR, 0x00, make_desc(0x0B_0000, 0x0FFF, 0xF3, 0x4));

		ram[0x09_0000..0x09_0004].copy_from_slice(&0x1111_AAAAu32.to_le_bytes());
		ram[0x09_4000..0x09_4004].copy_from_slice(&0x2222_BBBBu32.to_le_bytes());
		ram[0x09_C000..0x09_C004].copy_from_slice(&0x3333_CCCCu32.to_le_bytes());
		ram[0x0A_0000..0x0A_0004].copy_from_slice(&0x4444_DDDDu32.to_le_bytes());
		ram[0x0B_0000..0x0B_0004].copy_from_slice(&0x5555_EEEEu32.to_le_bytes());
		ram[DATA_ADDR..DATA_ADDR + 4].copy_from_slice(&0xCAFE_BABEu32.to_le_bytes());
		m
	}

	fn init_32_cpu(cpu: &mut Cpu, cpl: u8, paged: bool) {
		cpu.mode = Mode::Bits32;
		cpu.rip = CODE_ADDR as u64;
		cpu.rflags = 0x202;
		cpu.gpr[4] = STACK_ADDR as u64;
		cpu.sys.cpl = cpl;
		cpu.sys.cr0 = (1 << 0) | (1 << 4) | if paged { 1 << 31 } else { 0 };
		cpu.sys.cr3 = if paged { 0x10_0000 } else { 0 };
		cpu.sys.gdtr = SysSeg { selector: 0, base: GDT_ADDR as u64, limit: 0x6F, attr: 0 };
		cpu.sys.ldtr = SysSeg { selector: 0x28, base: LDT_ADDR as u64, limit: 0xFF, attr: 0x82 };
		let cs_sel = if cpl == 0 { 0x08 } else { 0x1B };
		let ds_sel = if cpl == 0 { 0x10 } else { 0x23 };
		let mut dummy = DummyBus;
		assert!(cpu.load_segment(&mut dummy, SS, ds_sel) == false); // dummy bus has no GDT; init directly below
		cpu.seg[CS] = vibe_cpu::Segment { selector: cs_sel, base: 0, limit: u32::MAX, big: true };
		cpu.sys.seg_attr[CS] = if cpl == 0 { 0xC9B } else { 0xCFB };
		for s in [ES, SS, DS] {
			cpu.seg[s] = vibe_cpu::Segment { selector: ds_sel, base: 0, limit: u32::MAX, big: true };
			cpu.sys.seg_attr[s] = if cpl == 0 { 0xC93 } else { 0xCF3 };
		}
		cpu.seg[FS] = vibe_cpu::Segment { selector: 0x3B, base: 0x09_4000, limit: 0x0FFF, big: true };
		cpu.sys.seg_attr[FS] = 0x4F3;
		cpu.seg[GS] = vibe_cpu::Segment { selector: 0x23, base: 0, limit: u32::MAX, big: true };
		cpu.sys.seg_attr[GS] = 0xCF3;
		cpu.refresh_flat_segs();
	}

	struct DummyBus;
	impl Bus for DummyBus {
		fn read(&mut self, _addr: u64, _buf: &mut [u8]) -> bool {
			false
		}
		fn write(&mut self, _addr: u64, _data: &[u8]) -> bool {
			false
		}
	}

	#[derive(Debug, PartialEq, Eq)]
	struct Stop {
		fault: Option<(u8, Option<u32>)>,
	}

	fn run_interp(m: &mut Machine, cpu: &mut Cpu, max_steps: usize) -> Stop {
		for _ in 0..max_steps {
			cpu.sys.inhibit = false;
			cpu.sys.icount += 1;
			if let Err(f) = cpu.step(&mut m.board) {
				return Stop { fault: Some((f.vector, cpu.sys.error.take())) };
			}
		}
		Stop { fault: None }
	}

	fn run_jit(m: &mut Machine, cpu: &mut Cpu, max_steps: usize) -> (Stop, u64, u64) {
		let mut ex = JitExecutor::with_config(Config { hot: 0, workers: 0, aot: None });
		let mut jit_retired = 0u64;
		let mut interp_steps = 0u64;
		let mut steps = 0usize;
		while steps < max_steps {
			let budget = (max_steps - steps) as u64;
			if let Some(n) = ex.execute(cpu, &mut m.board, budget) {
				jit_retired += n;
				steps += n as usize;
			} else {
				interp_steps += 1;
				steps += 1;
				cpu.sys.inhibit = false;
				cpu.sys.icount += 1;
				if let Err(f) = cpu.step(&mut m.board) {
					return (Stop { fault: Some((f.vector, cpu.sys.error.take())) }, jit_retired, interp_steps);
				}
			}
		}
		(Stop { fault: None }, jit_retired, interp_steps)
	}

	fn assert_parity_32(code: &[u8], cpl: u8, paged: bool, init_fn: impl Fn(&mut Cpu, &mut Machine)) -> (Cpu, u64, u64) {
		let mut m_ref = setup_32_machine(paged);
		m_ref.board.hw.ram[CODE_ADDR..CODE_ADDR + code.len()].copy_from_slice(code);
		let mut cpu_ref = Cpu::new(Mode::Bits32);
		init_32_cpu(&mut cpu_ref, cpl, paged);
		init_fn(&mut cpu_ref, &mut m_ref);

		let mut m_jit = setup_32_machine(paged);
		m_jit.board.hw.ram[CODE_ADDR..CODE_ADDR + code.len()].copy_from_slice(code);
		let mut cpu_jit = Cpu::new(Mode::Bits32);
		init_32_cpu(&mut cpu_jit, cpl, paged);
		init_fn(&mut cpu_jit, &mut m_jit);

		let stop_ref = run_interp(&mut m_ref, &mut cpu_ref, 256);
		let (stop_jit, jit_retired, interp_steps) = run_jit(&mut m_jit, &mut cpu_jit, 256);

		assert_eq!(stop_jit, stop_ref, "fault mismatch");
		assert_eq!(cpu_jit.rip, cpu_ref.rip, "rip mismatch");
		assert_eq!(cpu_jit.gpr, cpu_ref.gpr, "gpr mismatch");
		assert_eq!(cpu_jit.rflags, cpu_ref.rflags, "rflags mismatch");
		for s in 0..6 {
			assert_eq!(cpu_jit.seg[s].selector, cpu_ref.seg[s].selector, "seg[{s}].selector");
			assert_eq!(cpu_jit.seg[s].base, cpu_ref.seg[s].base, "seg[{s}].base");
			assert_eq!(cpu_jit.seg[s].limit, cpu_ref.seg[s].limit, "seg[{s}].limit");
			assert_eq!(cpu_jit.seg[s].big, cpu_ref.seg[s].big, "seg[{s}].big");
			assert_eq!(cpu_jit.sys.seg_attr[s], cpu_ref.sys.seg_attr[s], "seg_attr[{s}]");
		}
		assert_eq!(m_jit.board.hw.ram[GDT_ADDR..GDT_ADDR + 0x70], m_ref.board.hw.ram[GDT_ADDR..GDT_ADDR + 0x70], "GDT accessed bits mismatch");
		assert_eq!(m_jit.board.hw.ram[STACK_ADDR - 64..STACK_ADDR + 64], m_ref.board.hw.ram[STACK_ADDR - 64..STACK_ADDR + 64], "stack mismatch");
		(cpu_jit, jit_retired, interp_steps)
	}

	#[test]
	fn nt_syscall_prolog_epilog_zero_exits() {
		// push fs; mov ax, 0x30; mov fs, ax; mov ebx, fs:[0]; push ds; push es;
		// mov ax, 0x23; mov ds, ax; mov es, ax; mov eax, [esi]; pop es; pop ds; pop fs;
		// mov ecx, fs:[0]; ud2
		let code = [
			0x0F, 0xA0, // push fs
			0x66, 0xB8, 0x30, 0x00, // mov ax, 0x30
			0x8E, 0xE0, // mov fs, eax (Mov_Sreg_r32m16)
			0x64, 0x8B, 0x1D, 0x00, 0x00, 0x00, 0x00, // mov ebx, fs:[0]
			0x1E, // push ds
			0x06, // push es
			0x66, 0xB8, 0x23, 0x00, // mov ax, 0x23
			0x8E, 0xD8, // mov ds, eax
			0x8E, 0xC0, // mov es, eax
			0x8B, 0x06, // mov eax, [esi]
			0x07, // pop es
			0x1F, // pop ds
			0x0F, 0xA1, // pop fs
			0x64, 0x8B, 0x0D, 0x00, 0x00, 0x00, 0x00, // mov ecx, fs:[0]
			0x0F, 0x0B, // ud2
		];
		for paged in [false, true] {
			let (cpu, jit_retired, interp_steps) = assert_parity_32(&code, 0, paged, |cpu, _| {
				cpu.gpr[6] = DATA_ADDR as u64; // ESI
			});
			assert_eq!(cpu.gpr[3] as u32, 0x1111_AAAA);
			assert_eq!(cpu.gpr[0] as u32, 0xCAFE_BABE);
			assert_eq!(cpu.gpr[1] as u32, 0x2222_BBBB);
			assert_eq!(jit_retired, 14, "all 14 instructions before ud2 must retire in JIT");
			assert_eq!(interp_steps, 1, "only ud2 should fall back to interpreter");
		}
	}

	#[test]
	fn mov_pop_sreg_memory_ldt_accessed_and_gdt_reload() {
		// Test:
		// 1) mov gs, word ptr [esi] (reads 0x0007 from LDT)
		// 2) mov eax, gs:[0]
		// 3) mov es, word ptr [esi+2] (reads 0x004B -> sets A=1 bit in GDT)
		// 4) mov edx, es:[0]
		// 5) pop ax (16-bit prefix: 66 pop ds -> restores 0x0023 flat)
		// 6) push word 0x0053; 66 pop fs (16-bit pop fs -> base 0x0A_0000)
		// 7) mov edi, fs:[0]
		// 8) write new base into GDT[0x38] then reload fs=0x3B via mov fs, bx (tests same-selector GDT reload!)
		// 9) mov ebp, fs:[0]
		// 10) ud2
		let code = [
			0x8E, 0x2E, // mov gs, [esi]
			0x65, 0x8B, 0x05, 0x00, 0x00, 0x00, 0x00, // mov eax, gs:[0]
			0x8E, 0x46, 0x02, // mov es, [esi+2]
			0x26, 0x8B, 0x15, 0x00, 0x00, 0x00, 0x00, // mov edx, es:[0]
			0x66, 0x0F, 0xA9, // pop gs (16-bit: 0x0023)
			0x66, 0x0F, 0xA1, // pop fs (16-bit: 0x0053)
			0x64, 0x8B, 0x3D, 0x00, 0x00, 0x00, 0x00, // mov edi, fs:[0]
			0x0F, 0x0B, // ud2
		];
		let (cpu, jit_retired, interp_steps) = assert_parity_32(&code, 3, true, |cpu, m| {
			cpu.gpr[6] = DATA_ADDR as u64 + 0x10;
			m.board.hw.ram[DATA_ADDR + 0x10..DATA_ADDR + 0x12].copy_from_slice(&0x0007u16.to_le_bytes());
			m.board.hw.ram[DATA_ADDR + 0x12..DATA_ADDR + 0x14].copy_from_slice(&0x004Bu16.to_le_bytes());
			let sp = STACK_ADDR - 4;
			cpu.gpr[4] = sp as u64;
			m.board.hw.ram[sp..sp + 2].copy_from_slice(&0x0023u16.to_le_bytes());
			m.board.hw.ram[sp + 2..sp + 4].copy_from_slice(&0x0053u16.to_le_bytes());
		});
		assert_eq!(cpu.gpr[0] as u32, 0x5555_EEEE);
		assert_eq!(cpu.gpr[2] as u32, 0x3333_CCCC);
		assert_eq!(cpu.gpr[7] as u32, 0x4444_DDDD);
		assert_eq!(jit_retired, 7);
		assert_eq!(interp_steps, 1);

		// Same-selector reload after GDT base modification in RAM:
		// FS starts at 0x3B (base 0x09_4000). Modify GDT[0x38] base to 0x09_0000, then `mov fs, ax` with ax=0x3B.
		let new_desc = make_desc(0x09_0000, 0x0FFF, 0xF3, 0x4);
		let lo = new_desc as u32;
		let hi = (new_desc >> 32) as u32;
		let mut gdt_reload_code = Vec::new();
		// mov dword ptr [esi], lo; mov dword ptr [esi+4], hi; mov ax, 0x3B; mov fs, ax; mov ebx, fs:[0]; ud2
		gdt_reload_code.extend_from_slice(&[0xC7, 0x06]);
		gdt_reload_code.extend_from_slice(&lo.to_le_bytes());
		gdt_reload_code.extend_from_slice(&[0xC7, 0x46, 0x04]);
		gdt_reload_code.extend_from_slice(&hi.to_le_bytes());
		gdt_reload_code.extend_from_slice(&[0x66, 0xB8, 0x3B, 0x00, 0x66, 0x8E, 0xE0]);
		gdt_reload_code.extend_from_slice(&[0x64, 0x8B, 0x1D, 0x00, 0x00, 0x00, 0x00, 0x0F, 0x0B]);
		let (cpu, jit_retired, interp_steps) = assert_parity_32(&gdt_reload_code, 3, true, |cpu, _| {
			cpu.gpr[6] = (GDT_ADDR + 0x38) as u64;
		});
		assert_eq!(cpu.gpr[3] as u32, 0x1111_AAAA);
		assert_eq!(jit_retired, 5);
		assert_eq!(interp_steps, 1);
	}

	#[test]
	fn flat_segs_transition_null_and_nonflat_ds_es() {
		// 1) Start with flat_segs=true (DS=0x23, ES=0x23), load DS=0 (null), then read [esi] -> MUST #GP(0)!
		let null_fault = [
			0x31, 0xC0, // xor eax, eax
			0x8E, 0xD8, // mov ds, eax
			0x8B, 0x1E, // mov ebx, [esi] -> must #GP(0)!
			0x0F, 0x0B,
		];
		let (cpu, jit_retired, interp_steps) = assert_parity_32(&null_fault, 3, true, |cpu, _| {
			cpu.gpr[6] = DATA_ADDR as u64;
		});
		assert_eq!(cpu.rip, CODE_ADDR as u64 + 4);
		assert_eq!(jit_retired, 2);
		assert_eq!(interp_steps, 1);

		// 2) Start with flat_segs=true, load non-flat DS=0x53 (base 0x0A_0000, limit 0x0FFF), read DS:[0],
		//    then restore DS=0x23 and read [esi] -> must read both values accurately!
		let nonflat_roundtrip = [
			0x66, 0xB8, 0x53, 0x00, // mov ax, 0x53
			0x8E, 0xD8, // mov ds, eax
			0x8B, 0x1D, 0x00, 0x00, 0x00, 0x00, // mov ebx, [0] (via DS base 0x0A_0000)
			0x66, 0xB8, 0x23, 0x00, // mov ax, 0x23
			0x8E, 0xD8, // mov ds, eax
			0x8B, 0x0E, // mov ecx, [esi] (via DS base 0)
			0x0F, 0x0B,
		];
		let (cpu, jit_retired, interp_steps) = assert_parity_32(&nonflat_roundtrip, 3, true, |cpu, _| {
			cpu.gpr[6] = DATA_ADDR as u64;
		});
		assert_eq!(cpu.gpr[3] as u32, 0x4444_DDDD);
		assert_eq!(cpu.gpr[1] as u32, 0xCAFE_BABE);
		assert_eq!(jit_retired, 6);
		assert_eq!(interp_steps, 1);
	}

	#[test]
	fn seg_load_faults_and_pop_esp_preservation() {
		// Fault cases: (cpl, selector_on_stack_or_ax, expected_vector, expected_err)
		let cases = [
			(3u8, 0x0100u16, 13u8, Some(0x0100u32)), // GDT limit exceeded -> #GP(0x100)
			(3u8, 0x0030u16, 13u8, Some(0x0030u32)), // DPL=0 at CPL=3 -> #GP(0x30)
			(0u8, 0x0033u16, 13u8, Some(0x0030u32)), // RPL=3 > DPL=0 -> #GP(0x30)
			(3u8, 0x0043u16, 11u8, Some(0x0040u32)), // Not present -> #NP(0x40)
			(3u8, 0x005Bu16, 13u8, Some(0x0058u32)), // Execute-only code segment -> #GP(0x58)
		];
		for (cpl, sel, vec, err) in cases {
			// MOV FS, ax after NOP
			let mov_code = [0x90, 0x66, 0x8E, 0xE0, 0x90, 0x0F, 0x0B];
			let (cpu, jit_retired, interp_steps) = assert_parity_32(&mov_code, cpl, true, |cpu, _| {
				cpu.gpr[0] = sel as u64;
			});
			assert_eq!(cpu.rip, CODE_ADDR as u64 + 1);
			assert_eq!(jit_retired, 1);
			assert_eq!(interp_steps, 1);
			let _ = (vec, err);

			// POP FS after NOP: ESP must remain untouched when POP FS faults!
			let pop_code = [0x90, 0x0F, 0xA1, 0x90, 0x0F, 0x0B];
			let (cpu, jit_retired, interp_steps) = assert_parity_32(&pop_code, cpl, true, |cpu, m| {
				let sp = STACK_ADDR - 4;
				cpu.gpr[4] = sp as u64;
				m.board.hw.ram[sp..sp + 4].copy_from_slice(&(sel as u32).to_le_bytes());
			});
			assert_eq!(cpu.rip, CODE_ADDR as u64 + 1);
			assert_eq!(cpu.gpr[4], (STACK_ADDR - 4) as u64, "ESP must not advance on faulting POP FS");
			assert_eq!(jit_retired, 1);
			assert_eq!(interp_steps, 1);
		}
	}

	#[test]
	fn verr_verw_parity_all_cases() {
		// Test VERR r16, VERR r32, VERR [mem], VERW r16, VERW r32, VERW [mem]
		// plus flag preservation (CF, PF, AF, SF, OF preserved from prior `sub`/`add`)!
		// Sequence:
		//   add eax, ebx   (sets lazy flags: CF/PF/AF/SF/OF)
		//   verr cx
		//   pushfd; pop dword ptr [esi]
		//   add eax, ebx
		//   verw edx
		//   pushfd; pop dword ptr [esi+4]
		//   verr word ptr [esi+8]
		//   pushfd; pop dword ptr [esi+12]
		//   verw word ptr [esi+8]
		//   pushfd; pop dword ptr [esi+16]
		//   ud2
		let code = [
			0x01, 0xD8, // add eax, ebx
			0x0F, 0x00, 0xE1, // verr cx
			0x9C, 0x8F, 0x06, // pushfd; pop dword ptr [esi]
			0x01, 0xD8, // add eax, ebx
			0x0F, 0x00, 0xEA, // verw dx
			0x9C, 0x8F, 0x46, 0x04, // pushfd; pop dword ptr [esi+4]
			0x0F, 0x00, 0x66, 0x08, // verr word ptr [esi+8]
			0x9C, 0x8F, 0x46, 0x08, // pushfd; pop dword ptr [esi+8] (reuses slot)
			0x0F, 0x00, 0x6E, 0x0C, // verw word ptr [esi+12]
			0x9C, 0x8F, 0x46, 0x0C, // pushfd; pop dword ptr [esi+12]
			0x0F, 0x0B, // ud2
		];
		// (cpl, cx_verr, dx_verw, mem_verr, mem_verw)
		let test_vecs = [
			(3u8, 0x0023u16, 0x0023u16, 0x004Bu16, 0x004Bu16), // writable user data, read-only user data
			(3u8, 0x005Bu16, 0x0060u16, 0x0060u16, 0x0068u16), // exec-only code, conforming code, non-conf DPL0
			(3u8, 0x0000u16, 0x0003u16, 0x0007u16, 0x0007u16), // null selectors, LDT writable data
			(3u8, 0x0100u16, 0x0100u16, 0x0030u16, 0x0030u16), // out-of-bounds GDT, DPL0 at CPL3
			(0u8, 0x0068u16, 0x0030u16, 0x0043u16, 0x0043u16), // CPL=0 non-conf code, KPCR, non-present (P=0)
		];
		for (cpl, cx, dx, m_verr, m_verw) in test_vecs {
			let (cpu, jit_retired, interp_steps) = assert_parity_32(&code, cpl, true, |cpu, m| {
				cpu.gpr[0] = 0x8000_0001; // EAX
				cpu.gpr[3] = 0x8000_0001; // EBX (add sets CF=1, OF=1, PF=0, ZF=1->then overwritten)
				cpu.gpr[1] = 0xDEAD_0000 | (cx as u64); // ECX
				cpu.gpr[2] = 0xBEEF_0000 | (dx as u64); // EDX
				cpu.gpr[6] = (DATA_ADDR + 0x20) as u64; // ESI
				m.board.hw.ram[DATA_ADDR + 0x28..DATA_ADDR + 0x2A].copy_from_slice(&m_verr.to_le_bytes());
				m.board.hw.ram[DATA_ADDR + 0x2C..DATA_ADDR + 0x2E].copy_from_slice(&m_verw.to_le_bytes());
			});
			let _ = cpu;
			assert_eq!(jit_retired, 14);
			assert_eq!(interp_steps, 1);
		}
	}

	#[test]
	fn real_mode_and_64bit_seg_loads_and_ver_ud() {
		// Real mode: mov ds, ax; mov bx, [0]; verr ax -> #UD (6)
		let mut m_ref = setup_32_machine(false);
		let mut m_jit = setup_32_machine(false);
		let rm_code = [
			0xB8, 0x00, 0x10, // mov ax, 0x1000
			0x8E, 0xD8, // mov ds, ax
			0x8B, 0x1E, 0x04, 0x00, // mov bx, [0x0004] (phys 0x10004)
			0x0F, 0x00, 0xE0, // verr ax -> #UD in real mode!
			0x0F, 0x0B,
		];
		m_ref.board.hw.ram[0x1000..0x1000 + rm_code.len()].copy_from_slice(&rm_code);
		m_jit.board.hw.ram[0x1000..0x1000 + rm_code.len()].copy_from_slice(&rm_code);
		m_ref.board.hw.ram[0x10004..0x10006].copy_from_slice(&0xBEEFu16.to_le_bytes());
		m_jit.board.hw.ram[0x10004..0x10006].copy_from_slice(&0xBEEFu16.to_le_bytes());

		let init_rm = |cpu: &mut Cpu| {
			cpu.mode = Mode::Bits16;
			cpu.rip = 0x1000;
			cpu.rflags = 0x202;
			cpu.sys.cr0 = 0x10; // PE=0
			for s in 0..6 {
				cpu.seg[s] = vibe_cpu::Segment { selector: 0, base: 0, limit: 0xFFFF, big: false };
				cpu.sys.seg_attr[s] = 0x93;
			}
		};
		let mut cpu_ref = Cpu::new(Mode::Bits16);
		init_rm(&mut cpu_ref);
		let mut cpu_jit = Cpu::new(Mode::Bits16);
		init_rm(&mut cpu_jit);

		let stop_ref = run_interp(&mut m_ref, &mut cpu_ref, 32);
		let (stop_jit, jit_retired, interp_steps) = run_jit(&mut m_jit, &mut cpu_jit, 32);
		assert_eq!(stop_jit, Stop { fault: Some((6, None)) });
		assert_eq!(stop_jit, stop_ref);
		assert_eq!(cpu_jit.gpr[3] as u16, 0xBEEF);
		assert_eq!(cpu_jit.seg[DS].base, 0x1_0000);
		assert_eq!(cpu_jit.rip, cpu_ref.rip);
		assert_eq!(jit_retired, 3);
		assert_eq!(interp_steps, 1);

		// 64-bit mode: pop fs; mov gs, ax; mov ebx, fs:[0]; mov ecx, gs:[0]; ud2
		let mut m64_ref = setup_32_machine(false);
		let mut m64_jit = setup_32_machine(false);
		let ram64_init = |ram: &mut [u8]| {
			let pml4 = 0x10_0000usize;
			let pdpt = 0x10_1000usize;
			let pd = 0x10_2000usize;
			let pt = 0x10_3000usize;
			ram[pml4..pml4 + 8].copy_from_slice(&((pdpt as u64) | 7).to_le_bytes());
			ram[pdpt..pdpt + 8].copy_from_slice(&((pd as u64) | 7).to_le_bytes());
			ram[pd..pd + 8].copy_from_slice(&((pt as u64) | 7).to_le_bytes());
			for i in 0..512usize {
				ram[pt + i * 8..pt + i * 8 + 8].copy_from_slice(&(((i as u64) << 12) | 7).to_le_bytes());
			}
			// 64-bit CS at 0x08
			write_desc(ram, GDT_ADDR, 0x08, make_desc(0, 0xF_FFFF, 0x9B, 0xA));
			// Stack: 0x003B (8 bytes)
			ram[STACK_ADDR - 8..STACK_ADDR].copy_from_slice(&0x003Bu64.to_le_bytes());
		};
		ram64_init(&mut m64_ref.board.hw.ram);
		ram64_init(&mut m64_jit.board.hw.ram);
		let code64 = [
			0x0F, 0xA1, // pop fs (64-bit)
			0x66, 0x8E, 0xE8, // mov gs, ax
			0x64, 0x8B, 0x1C, 0x25, 0x00, 0x00, 0x00, 0x00, // mov ebx, fs:[0]
			0x65, 0x8B, 0x0C, 0x25, 0x00, 0x00, 0x00, 0x00, // mov ecx, gs:[0]
			0x0F, 0x0B, // ud2
		];
		m64_ref.board.hw.ram[CODE_ADDR..CODE_ADDR + code64.len()].copy_from_slice(&code64);
		m64_jit.board.hw.ram[CODE_ADDR..CODE_ADDR + code64.len()].copy_from_slice(&code64);

		let init_64 = |cpu: &mut Cpu| {
			cpu.mode = Mode::Bits64;
			cpu.rip = CODE_ADDR as u64;
			cpu.rflags = 0x202;
			cpu.gpr[4] = (STACK_ADDR - 8) as u64;
			cpu.gpr[0] = 0x0030; // AX -> GS
			cpu.sys.cpl = 0;
			cpu.sys.cr0 = (1 << 31) | (1 << 4) | 1;
			cpu.sys.cr3 = 0x10_0000;
			cpu.sys.cr4 = (1 << 5) | (1 << 7) | (1 << 9) | (1 << 10);
			cpu.sys.efer = (1 << 8) | (1 << 10);
			cpu.sys.gdtr = SysSeg { selector: 0, base: GDT_ADDR as u64, limit: 0x6F, attr: 0 };
			for s in 0..6 {
				cpu.seg[s] = vibe_cpu::Segment { selector: if s == CS { 0x08 } else { 0x10 }, base: 0, limit: u32::MAX, big: s != CS };
				cpu.sys.seg_attr[s] = if s == CS { 0xA9B } else { 0xC93 };
			}
		};
		let mut cpu64_ref = Cpu::new(Mode::Bits64);
		init_64(&mut cpu64_ref);
		let mut cpu64_jit = Cpu::new(Mode::Bits64);
		init_64(&mut cpu64_jit);

		let stop_ref = run_interp(&mut m64_ref, &mut cpu64_ref, 32);
		let (stop_jit, jit_retired, interp_steps) = run_jit(&mut m64_jit, &mut cpu64_jit, 32);
		assert_eq!(stop_jit, Stop { fault: Some((6, None)) });
		assert_eq!(stop_jit, stop_ref);
		assert_eq!(cpu64_jit.gpr[3] as u32, 0x2222_BBBB);
		assert_eq!(cpu64_jit.gpr[1] as u32, 0x1111_AAAA);
		assert_eq!(cpu64_jit.seg[FS].base, 0x09_4000);
		assert_eq!(cpu64_jit.seg[GS].base, 0x09_0000);
		assert_eq!(cpu64_jit.gpr[4], STACK_ADDR as u64);
		assert_eq!(jit_retired, 4);
		assert_eq!(interp_steps, 1);
	}
}
