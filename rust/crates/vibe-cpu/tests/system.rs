//! Supervisor-mode behaviour the ptrace differential tester cannot reach (it runs every case
//! at CPL 3): SYSCALL/SYSRET, SWAPGS, the TLB with global and large pages, SMEP, SMAP,
//! reserved-bit page faults, INVPCID, FSGSBASE and the MSR bank defaults. Each test builds a
//! 64-bit CPL 0 machine with four-level page tables in a flat 16 MiB bus.

use vibe_cpu::system::*;
use vibe_cpu::{flags, vector, Bus, Cpu, Mode, Segment, CS, DS, ES, FS, GS, SS};

struct Flat(Vec<u8>);

impl Bus for Flat {
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		let a = addr as usize;
		if a + buf.len() > self.0.len() {
			return false;
		}
		buf.copy_from_slice(&self.0[a..a + buf.len()]);
		true
	}
	fn write(&mut self, addr: u64, data: &[u8]) -> bool {
		let a = addr as usize;
		if a + data.len() > self.0.len() {
			return false;
		}
		self.0[a..a + data.len()].copy_from_slice(data);
		true
	}
}

impl Flat {
	fn put32(&mut self, a: u64, v: u32) {
		self.write(a, &v.to_le_bytes());
	}
	fn put64(&mut self, a: u64, v: u64) {
		self.write(a, &v.to_le_bytes());
	}
	fn get64(&mut self, a: u64) -> u64 {
		let mut b = [0u8; 8];
		self.read(a, &mut b);
		u64::from_le_bytes(b)
	}
}

const PML4: u64 = 0x1000;
const PDPT: u64 = 0x2000;
const PD: u64 = 0x3000;
const PT: u64 = 0x4000;
const CODE: u64 = 0x10000;

const RAX: usize = 0;
const RCX: usize = 1;
const RDX: usize = 2;
const RBX: usize = 3;
const RSP: usize = 4;

/// 4 KiB supervisor identity map of 0-2 MiB through PT, a 2 MiB supervisor page at 2 MiB.
fn machine() -> (Cpu, Flat) {
	let mut bus = Flat(vec![0; 16 << 20]);
	bus.put64(PML4, PDPT | 7);
	bus.put64(PDPT, PD | 7);
	bus.put64(PD, PT | 7);
	bus.put64(PD + 8, 0x20_0000 | 0x83);
	for i in 0..512u64 {
		bus.put64(PT + i * 8, (i << 12) | 3);
	}
	let mut cpu = Cpu::new(Mode::Bits64);
	cpu.sys.cpl = 0;
	cpu.sys.seg_attr[CS] = 0xA9B;
	cpu.sys.seg_attr[SS] = 0xC93;
	cpu.sys.cr0 = CR0_PE | CR0_ET | CR0_WP | CR0_PG;
	cpu.sys.cr3 = PML4;
	cpu.sys.cr4 = CR4_PAE;
	cpu.sys.efer = EFER_LME | EFER_LMA | EFER_NXE | EFER_SCE;
	cpu.rip = CODE;
	cpu.gpr[4] = 0x9000;
	cpu.update_mode();
	(cpu, bus)
}

/// Makes the code page user-accessible, for tests that run at CPL 3.
fn user_code(bus: &mut Flat) {
	bus.put64(PT + (CODE >> 12) * 8, CODE | 7);
}

/// Runs one instruction placed at RIP.
fn run(cpu: &mut Cpu, bus: &mut Flat, code: &[u8]) -> Result<(), u8> {
	let rip = cpu.rip;
	bus.write(rip, code);
	cpu.step(bus).map_err(|f| {
		assert!(!f.unimplemented, "unimplemented: {code:02x?}");
		f.vector
	})
}

const MOV_RAX_MEM_RBX: &[u8] = &[0x48, 0x8B, 0x03];

fn load(cpu: &mut Cpu, bus: &mut Flat, addr: u64) -> Result<u64, u8> {
	cpu.rip = CODE;
	cpu.gpr[RBX] = addr;
	run(cpu, bus, MOV_RAX_MEM_RBX)?;
	Ok(cpu.gpr[RAX])
}

fn mov_cr3_rax(cpu: &mut Cpu, bus: &mut Flat, v: u64) {
	cpu.rip = CODE;
	cpu.gpr[RAX] = v;
	run(cpu, bus, &[0x0F, 0x22, 0xD8]).unwrap();
}

fn mov_cr4_rax(cpu: &mut Cpu, bus: &mut Flat, v: u64) {
	cpu.rip = CODE;
	cpu.gpr[RAX] = v;
	run(cpu, bus, &[0x0F, 0x22, 0xE0]).unwrap();
}

#[test]
fn syscall_sysret_round_trip() {
	let (mut cpu, mut bus) = machine();
	cpu.sys.star = (0x23u64 << 48) | (0x10u64 << 32);
	cpu.sys.lstar = 0x1234;
	cpu.sys.sfmask = 0x200 | 0x400;
	cpu.rflags = 0x10202 | 0x400 | 0x800;
	// enter from CPL 3 64-bit code
	user_code(&mut bus);
	cpu.sys.cpl = 3;
	cpu.sys.seg_attr[CS] = 0xAFB;
	cpu.update_mode();
	run(&mut cpu, &mut bus, &[0x0F, 0x05]).unwrap();
	assert_eq!(cpu.rip, 0x1234);
	assert_eq!(cpu.gpr[RCX], CODE + 2);
	assert_eq!(cpu.gpr[11], 0x202 | 0x400 | 0x800, "R11 holds RFLAGS with RF cleared");
	assert_eq!(cpu.rflags, 0x2 | 0x800, "IF and DF masked by SFMASK, RF cleared");
	assert_eq!(cpu.sys.cpl, 0);
	assert_eq!(cpu.seg[CS].selector, 0x10);
	assert_eq!(cpu.seg[SS].selector, 0x18);
	assert_eq!(cpu.mode, Mode::Bits64);

	// SYSRETQ back to RCX
	cpu.gpr[RCX] = 0x4000_0000;
	cpu.gpr[11] = 0x246 | 0x10000;
	run(&mut cpu, &mut bus, &[0x48, 0x0F, 0x07]).unwrap();
	assert_eq!(cpu.rip, 0x4000_0000);
	assert_eq!(cpu.rflags, 0x246, "RF is not restored from R11");
	assert_eq!(cpu.sys.cpl, 3);
	assert_eq!(cpu.seg[CS].selector, 0x33);
	assert_eq!(cpu.seg[SS].selector, 0x2B);
	assert_eq!(cpu.mode, Mode::Bits64);
}

#[test]
fn sysret_to_compatibility_mode_and_faults() {
	let (mut cpu, mut bus) = machine();
	cpu.sys.star = 0x23u64 << 48;
	cpu.gpr[RCX] = 0xFFFF_FFFF_0040_1000;
	cpu.gpr[11] = 0x202;
	run(&mut cpu, &mut bus, &[0x0F, 0x07]).unwrap();
	assert_eq!(cpu.rip, 0x0040_1000, "SYSRETD returns to ECX");
	assert_eq!(cpu.seg[CS].selector, 0x23);
	assert_eq!(cpu.mode, Mode::Bits32);

	// non-canonical RCX on SYSRETQ is #GP(0) at CPL 0
	let (mut cpu, mut bus) = machine();
	cpu.gpr[RCX] = 0x0000_8000_0000_0000;
	assert_eq!(run(&mut cpu, &mut bus, &[0x48, 0x0F, 0x07]), Err(vector::GP));
	assert_eq!(cpu.sys.cpl, 0);

	// SYSRET at CPL 3 is #GP, SYSCALL without EFER.SCE is #UD
	let (mut cpu, mut bus) = machine();
	user_code(&mut bus);
	cpu.sys.cpl = 3;
	assert_eq!(run(&mut cpu, &mut bus, &[0x48, 0x0F, 0x07]), Err(vector::GP));
	cpu.sys.efer &= !EFER_SCE;
	assert_eq!(run(&mut cpu, &mut bus, &[0x0F, 0x05]), Err(vector::UD));
}

#[test]
fn compat_syscall_enters_at_cstar() {
	let (mut cpu, mut bus) = machine();
	cpu.sys.star = 0x10u64 << 32;
	cpu.sys.lstar = 0x1111;
	cpu.sys.cstar = 0x2222;
	user_code(&mut bus);
	cpu.sys.cpl = 3;
	cpu.sys.seg_attr[CS] = 0xCFB;
	cpu.update_mode();
	assert_eq!(cpu.mode, Mode::Bits32);
	run(&mut cpu, &mut bus, &[0x0F, 0x05]).unwrap();
	assert_eq!(cpu.rip, 0x2222);
	assert_eq!(cpu.gpr[RCX], CODE + 2);
	assert_eq!(cpu.mode, Mode::Bits64);
}

#[test]
fn swapgs_and_fsgsbase() {
	let (mut cpu, mut bus) = machine();
	cpu.seg[GS].base = 0x1111;
	cpu.sys.kernel_gs_base = 0xFFFF_8000_0000_2222;
	run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xF8]).unwrap();
	assert_eq!(cpu.seg[GS].base, 0xFFFF_8000_0000_2222);
	assert_eq!(cpu.sys.kernel_gs_base, 0x1111);
	cpu.rip = CODE;
	user_code(&mut bus);
	cpu.sys.cpl = 3;
	assert_eq!(run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xF8]), Err(vector::GP));

	// RDFSBASE needs CR4.FSGSBASE
	cpu.seg[FS].base = 0x7777_0000;
	assert_eq!(run(&mut cpu, &mut bus, &[0xF3, 0x48, 0x0F, 0xAE, 0xC0]), Err(vector::UD));
	cpu.sys.cr4 |= CR4_FSGSBASE;
	run(&mut cpu, &mut bus, &[0xF3, 0x48, 0x0F, 0xAE, 0xC0]).unwrap();
	assert_eq!(cpu.gpr[RAX], 0x7777_0000);
	// WRGSBASE with a non-canonical value is #GP
	cpu.rip = CODE;
	cpu.gpr[RAX] = 0x0000_8000_0000_0000;
	assert_eq!(run(&mut cpu, &mut bus, &[0xF3, 0x48, 0x0F, 0xAE, 0xD8]), Err(vector::GP));
	cpu.gpr[RAX] = 0x1234_5678;
	run(&mut cpu, &mut bus, &[0xF3, 0x48, 0x0F, 0xAE, 0xD8]).unwrap();
	assert_eq!(cpu.seg[GS].base, 0x1234_5678);
}

#[test]
fn global_pages_survive_cr3_loads() {
	let (mut cpu, mut bus) = machine();
	bus.put64(0x5000, 0xAAAA);
	bus.put64(0x6000, 0xBBBB);
	bus.put64(0x7000, 0xCCCC);
	bus.put64(0x8000, 0xDDDD);
	mov_cr4_rax(&mut cpu, &mut bus, CR4_PAE | CR4_PGE);
	// linear 0x5000 global, linear 0x7000 not
	bus.put64(PT + 5 * 8, 0x5000 | 0x103);
	bus.put64(PT + 7 * 8, 0x7000 | 3);
	assert_eq!(load(&mut cpu, &mut bus, 0x5000), Ok(0xAAAA));
	assert_eq!(load(&mut cpu, &mut bus, 0x7000), Ok(0xCCCC));
	bus.put64(PT + 5 * 8, 0x6000 | 0x103);
	bus.put64(PT + 7 * 8, 0x8000 | 3);
	mov_cr3_rax(&mut cpu, &mut bus, PML4);
	assert_eq!(load(&mut cpu, &mut bus, 0x5000), Ok(0xAAAA), "global entry kept");
	assert_eq!(load(&mut cpu, &mut bus, 0x7000), Ok(0xDDDD), "non-global entry dropped");
	// clearing CR4.PGE drops the global entries too
	mov_cr4_rax(&mut cpu, &mut bus, CR4_PAE);
	assert_eq!(load(&mut cpu, &mut bus, 0x5000), Ok(0xBBBB));
	// INVLPG drops a global entry
	mov_cr4_rax(&mut cpu, &mut bus, CR4_PAE | CR4_PGE);
	assert_eq!(load(&mut cpu, &mut bus, 0x5000), Ok(0xBBBB));
	bus.put64(PT + 5 * 8, 0x5000 | 0x103);
	cpu.rip = CODE;
	cpu.gpr[RBX] = 0x5000;
	run(&mut cpu, &mut bus, &[0x0F, 0x01, 0x3B]).unwrap();
	assert_eq!(load(&mut cpu, &mut bus, 0x5000), Ok(0xAAAA));
}

#[test]
fn invlpg_drops_every_slot_of_a_large_page() {
	let (mut cpu, mut bus) = machine();
	bus.put64(0x20_0000, 1);
	bus.put64(0x20_1000, 2);
	bus.put64(0x40_0000, 3);
	bus.put64(0x40_1000, 4);
	assert_eq!(load(&mut cpu, &mut bus, 0x20_0000), Ok(1));
	assert_eq!(load(&mut cpu, &mut bus, 0x20_1000), Ok(2));
	bus.put64(PD + 8, 0x40_0000 | 0x83);
	cpu.rip = CODE;
	cpu.gpr[RBX] = 0x20_0000;
	run(&mut cpu, &mut bus, &[0x0F, 0x01, 0x3B]).unwrap();
	assert_eq!(load(&mut cpu, &mut bus, 0x20_1000), Ok(4), "the other 4 KiB slot of the 2 MiB page is gone");
}

#[test]
fn smep_and_smap() {
	let (mut cpu, mut bus) = machine();
	// a user page at linear 0x7000 holding RET
	bus.put64(PT + 7 * 8, 0x7000 | 7);
	bus.write(0x7000, &[0xC3]);
	bus.put64(0x7008, 0x5555);
	mov_cr4_rax(&mut cpu, &mut bus, CR4_PAE | CR4_SMEP | CR4_SMAP);
	cpu.rip = 0x7000;
	assert_eq!(cpu.step(&mut bus).map_err(|f| f.vector), Err(vector::PF));
	assert_eq!(cpu.sys.error, Some(0x11), "present, instruction fetch");
	assert_eq!(cpu.sys.cr2, 0x7000);

	assert_eq!(load(&mut cpu, &mut bus, 0x7008), Err(vector::PF));
	assert_eq!(cpu.sys.error, Some(0x1));
	// STAC opens user pages to supervisor data accesses, CLAC closes them again
	cpu.rip = CODE;
	run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xCB]).unwrap();
	assert_eq!(load(&mut cpu, &mut bus, 0x7008), Ok(0x5555));
	cpu.rip = CODE;
	run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xCA]).unwrap();
	assert_eq!(load(&mut cpu, &mut bus, 0x7008), Err(vector::PF), "refused again from the TLB entry");
	// STAC at CPL 3 is #UD
	cpu.rip = CODE;
	cpu.sys.cpl = 3;
	user_code(&mut bus);
	assert_eq!(run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xCB]), Err(vector::UD));
}

#[test]
fn reserved_bits_fault_with_rsvd() {
	let (mut cpu, mut bus) = machine();
	bus.put64(PT + 8 * 8, 0x8000 | (1 << 45) | 3);
	assert_eq!(load(&mut cpu, &mut bus, 0x8000), Err(vector::PF));
	assert_eq!(cpu.sys.error, Some(0x9));
	// NX set while EFER.NXE is clear
	cpu.sys.efer &= !EFER_NXE;
	bus.put64(PT + 8 * 8, 0x8000 | (1 << 63) | 3);
	assert_eq!(load(&mut cpu, &mut bus, 0x8000), Err(vector::PF));
	assert_eq!(cpu.sys.error, Some(0x9));
	// a 2 MiB page with address bit 13 set
	cpu.sys.efer |= EFER_NXE;
	bus.put64(PD + 8, 0x20_2000 | 0x83);
	assert_eq!(load(&mut cpu, &mut bus, 0x20_0000), Err(vector::PF));
	assert_eq!(cpu.sys.error, Some(0x9));
}

#[test]
fn invpcid_types() {
	let (mut cpu, mut bus) = machine();
	bus.put64(0x5000, 0xAAAA);
	bus.put64(0x6000, 0xBBBB);
	mov_cr4_rax(&mut cpu, &mut bus, CR4_PAE | CR4_PGE);
	bus.put64(PT + 5 * 8, 0x5000 | 0x103);
	assert_eq!(load(&mut cpu, &mut bus, 0x5000), Ok(0xAAAA));
	bus.put64(PT + 5 * 8, 0x6000 | 0x103);
	let invpcid = |cpu: &mut Cpu, bus: &mut Flat, typ: u64, pcid: u64, lin: u64| {
		bus.put64(0xA000, pcid);
		bus.put64(0xA008, lin);
		cpu.rip = CODE;
		cpu.gpr[RAX] = typ;
		cpu.gpr[RBX] = 0xA000;
		run(cpu, bus, &[0x66, 0x0F, 0x38, 0x82, 0x03])
	};
	assert_eq!(invpcid(&mut cpu, &mut bus, 4, 0, 0), Err(vector::GP), "type above 3");
	assert_eq!(invpcid(&mut cpu, &mut bus, 1, 5, 0), Err(vector::GP), "PCID without CR4.PCIDE");
	assert_eq!(invpcid(&mut cpu, &mut bus, 0, 0, 0x0000_8000_0000_0000), Err(vector::GP), "non-canonical");
	invpcid(&mut cpu, &mut bus, 3, 0, 0).unwrap();
	assert_eq!(load(&mut cpu, &mut bus, 0x5000), Ok(0xAAAA), "type 3 keeps global entries");
	invpcid(&mut cpu, &mut bus, 2, 0, 0).unwrap();
	assert_eq!(load(&mut cpu, &mut bus, 0x5000), Ok(0xBBBB), "type 2 drops them");
}

#[test]
fn msr_bank_defaults() {
	let (mut cpu, mut bus) = machine();
	let rdmsr = |cpu: &mut Cpu, bus: &mut Flat, idx: u32| {
		cpu.rip = CODE;
		cpu.gpr[RCX] = idx as u64;
		run(cpu, bus, &[0x0F, 0x32]).unwrap();
		cpu.gpr[RAX] | (cpu.gpr[RDX] << 32)
	};
	let wrmsr = |cpu: &mut Cpu, bus: &mut Flat, idx: u32, v: u64| {
		cpu.rip = CODE;
		cpu.gpr[RCX] = idx as u64;
		cpu.gpr[RAX] = v & 0xFFFF_FFFF;
		cpu.gpr[RDX] = v >> 32;
		run(cpu, bus, &[0x0F, 0x30]).unwrap();
	};
	assert_eq!(rdmsr(&mut cpu, &mut bus, 0x10A), 0x13B);
	assert_eq!(rdmsr(&mut cpu, &mut bus, 0xFE), 0x508);
	assert_eq!(rdmsr(&mut cpu, &mut bus, 0x2FF), 0xC06);
	assert_eq!(rdmsr(&mut cpu, &mut bus, 0x1A0), 0x4_0081);
	wrmsr(&mut cpu, &mut bus, 0x8B, 0);
	assert_eq!(rdmsr(&mut cpu, &mut bus, 0x8B), 0xEA_0000_0000);
	wrmsr(&mut cpu, &mut bus, 0x10A, 0);
	assert_eq!(rdmsr(&mut cpu, &mut bus, 0x10A), 0x13B, "read-only");
	wrmsr(&mut cpu, &mut bus, 0xC000_0084, u64::MAX);
	assert_eq!(rdmsr(&mut cpu, &mut bus, 0xC000_0084), 0xFFFF_FFFF);
	wrmsr(&mut cpu, &mut bus, 0xC000_0080, u64::MAX);
	assert_eq!(cpu.sys.efer, EFER_SCE | EFER_LME | EFER_NXE | EFER_LMA);
	// RDTSCP and RDPID return IA32_TSC_AUX
	wrmsr(&mut cpu, &mut bus, 0xC000_0103, 0x1_0000_0007);
	cpu.rip = CODE;
	run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xF9]).unwrap();
	assert_eq!(cpu.gpr[RCX], 7);
	cpu.rip = CODE;
	run(&mut cpu, &mut bus, &[0xF3, 0x0F, 0xC7, 0xF8]).unwrap();
	assert_eq!(cpu.gpr[RAX], 7);
}

#[test]
fn device_msrs_go_to_the_bus() {
	struct Dev(Flat, Vec<(u32, u64)>);
	impl Bus for Dev {
		fn read(&mut self, a: u64, b: &mut [u8]) -> bool {
			self.0.read(a, b)
		}
		fn write(&mut self, a: u64, d: &[u8]) -> bool {
			self.0.write(a, d)
		}
		fn msr_read(&mut self, idx: u32) -> Option<u64> {
			(idx == 0x802).then_some(0x0300_0000)
		}
		fn msr_write(&mut self, idx: u32, v: u64) -> bool {
			self.1.push((idx, v));
			idx == 0x80B
		}
	}
	let (mut cpu, bus) = machine();
	let mut dev = Dev(bus, Vec::new());
	dev.0.write(CODE, &[0x0F, 0x32]);
	cpu.gpr[RCX] = 0x802;
	cpu.step(&mut dev).unwrap();
	assert_eq!(cpu.gpr[RAX], 0x0300_0000);
	dev.0.write(CODE, &[0x0F, 0x30]);
	cpu.rip = CODE;
	cpu.gpr[RCX] = 0x80B;
	cpu.gpr[RAX] = 0;
	cpu.step(&mut dev).unwrap();
	assert_eq!(dev.1, vec![(0x80B, 0)]);
	assert_eq!(dev.0.get64(0), 0);
}

#[test]
fn sysenter_sysexit_in_long_mode() {
	let (mut cpu, mut bus) = machine();
	cpu.sys.sysenter_cs = 0x10;
	cpu.sys.sysenter_esp = 0xFFFF_8000_0000_9000;
	cpu.sys.sysenter_eip = 0xFFFF_8000_0000_1000;
	user_code(&mut bus);
	cpu.sys.cpl = 3;
	cpu.sys.seg_attr[CS] = 0xAFB;
	cpu.update_mode();
	run(&mut cpu, &mut bus, &[0x0F, 0x34]).unwrap();
	assert_eq!(cpu.rip, 0xFFFF_8000_0000_1000);
	assert_eq!(cpu.gpr[4], 0xFFFF_8000_0000_9000);
	assert_eq!(cpu.mode, Mode::Bits64);
	assert_eq!(cpu.sys.cpl, 0);
	// SYSEXITQ to 64-bit user code at SYSENTER_CS + 32
	cpu.rip = CODE;
	cpu.gpr[RCX] = 0x7FFF_0000;
	cpu.gpr[RDX] = 0x40_1000;
	run(&mut cpu, &mut bus, &[0x48, 0x0F, 0x35]).unwrap();
	assert_eq!(cpu.rip, 0x40_1000);
	assert_eq!(cpu.gpr[4], 0x7FFF_0000);
	assert_eq!(cpu.seg[CS].selector, 0x33);
	assert_eq!(cpu.seg[SS].selector, 0x3B);
	assert_eq!(cpu.mode, Mode::Bits64);
}

/// One vCPU per thread (native threads, or Web Workers sharing a wasm memory) needs the CPU
/// state to move between threads; a field that breaks this fails here at compile time.
#[test]
fn cpu_state_is_send_and_sync() {
	fn check<T: Send + Sync>() {}
	check::<Cpu>();
	check::<vibe_cpu::system::System>();
	check::<vibe_cpu::fpu::Fpu>();
}

fn setup_gdt_and_tss(cpu: &mut Cpu, bus: &mut Flat) {
	// GDT at 0x5000:
	// 0x10: 64-bit kernel code (DPL 0, L=1, D=0)
	// 0x18: kernel data (DPL 0, D=1)
	// 0x20 (sel 0x23): 32-bit user code (DPL 3, L=0, D=1, G=1, limit 4G)
	// 0x28 (sel 0x2B): user data/stack (DPL 3, D=1, G=1, limit 4G)
	// 0x30 (sel 0x33): 64-bit user code (DPL 3, L=1, D=0)
	// 0x38 (sel 0x3B): invalid 64-bit user code (DPL 3, L=1, D=1)
	let gdt = 0x5000u64;
	bus.put64(gdt + 0x10, 0x00AF_9B00_0000_FFFF);
	bus.put64(gdt + 0x18, 0x00CF_9300_0000_FFFF);
	bus.put64(gdt + 0x20, 0x00CF_FB00_0000_FFFF);
	bus.put64(gdt + 0x28, 0x00CF_F300_0000_FFFF);
	bus.put64(gdt + 0x30, 0x00AF_FB00_0000_FFFF);
	bus.put64(gdt + 0x38, 0x00EF_FB00_0000_FFFF);
	cpu.sys.gdtr = SysSeg { selector: 0, base: gdt, limit: 0x3F, attr: 0 };

	// 64-bit TSS at 0x6000 with RSP0 = 0x8800 and IST1 = 0x8400
	let tss = 0x6000u64;
	bus.put64(tss + 4, 0x8800);
	bus.put64(tss + 0x24, 0x8400);
	cpu.sys.tr = SysSeg { selector: 0x40, base: tss, limit: 0x67, attr: 0x8B };

	// Make user stack page 0x9000 and code page 0x10000 user-accessible
	bus.put64(PT + (0x9000 >> 12) * 8, 0x9000 | 7);
	bus.put64(PT + (CODE >> 12) * 8, CODE | 7);
}

#[test]
fn wow64_heavens_gate_far_call_and_retf() {
	let (mut cpu, mut bus) = machine();
	setup_gdt_and_tss(&mut cpu, &mut bus);
	// Start in 32-bit WOW64 compatibility mode (CS=0x23, SS=0x2B, CPL=3)
	cpu.sys.cpl = 3;
	cpu.seg[CS] = vibe_cpu::Segment { selector: 0x23, base: 0, limit: 0xFFFF_FFFF, big: true };
	cpu.sys.seg_attr[CS] = 0xCFB;
	cpu.seg[SS] = vibe_cpu::Segment { selector: 0x2B, base: 0, limit: 0xFFFF_FFFF, big: true };
	cpu.sys.seg_attr[SS] = 0xCF3;
	cpu.gpr[4] = 0x9800;
	cpu.update_mode();
	assert_eq!(cpu.mode, Mode::Bits32);

	// 32-bit CALL FAR 0x0033:0x0001_0100 (Heaven's Gate into 64-bit mode)
	// 9A 00 01 01 00 33 00
	run(&mut cpu, &mut bus, &[0x9A, 0x00, 0x01, 0x01, 0x00, 0x33, 0x00]).unwrap();
	assert_eq!(cpu.mode, Mode::Bits64);
	assert_eq!(cpu.seg[CS].selector, 0x33);
	assert_eq!(cpu.rip, 0x10100);
	assert_eq!(cpu.gpr[4], 0x97F8);

	// 64-bit RETF (32-bit operand size, CB) returns to 0x23:0x10007
	run(&mut cpu, &mut bus, &[0xCB]).unwrap();
	assert_eq!(cpu.mode, Mode::Bits32);
	assert_eq!(cpu.seg[CS].selector, 0x23);
	assert_eq!(cpu.rip, CODE + 7);
	assert_eq!(cpu.gpr[4], 0x9800);

	// Invalid 64-bit code descriptor with L=1 and D=1 (selector 0x3B) must raise #GP
	cpu.rip = CODE;
	assert_eq!(run(&mut cpu, &mut bus, &[0xEA, 0x00, 0x01, 0x01, 0x00, 0x3B, 0x00]), Err(vector::GP));
}

#[test]
fn compat_mode_interrupt64_and_iretq_round_trip() {
	let (mut cpu, mut bus) = machine();
	setup_gdt_and_tss(&mut cpu, &mut bus);
	// 64-bit IDT at 0x7000; vector 0x80 -> 0x10:0x0001_0200, DPL=3, IST=1
	let idt = 0x7000u64;
	let handler = 0x10200u64;
	let lo = (handler & 0xFFFF) | (0x10u64 << 16) | (1u64 << 32) | (0xEEu64 << 40) | (((handler >> 16) & 0xFFFF) << 48);
	let hi = handler >> 32;
	bus.put64(idt + 0x80 * 16, lo);
	bus.put64(idt + 0x80 * 16 + 8, hi);
	cpu.sys.idtr = SysSeg { selector: 0, base: idt, limit: 0xFFF, attr: 0 };

	// Enter from 32-bit WOW64 compatibility mode (CS=0x23, SS=0x2B, CPL=3)
	cpu.sys.cpl = 3;
	cpu.seg[CS] = vibe_cpu::Segment { selector: 0x23, base: 0, limit: 0xFFFF_FFFF, big: true };
	cpu.sys.seg_attr[CS] = 0xCFB;
	cpu.seg[SS] = vibe_cpu::Segment { selector: 0x2B, base: 0, limit: 0xFFFF_FFFF, big: true };
	cpu.sys.seg_attr[SS] = 0xCF3;
	cpu.gpr[4] = 0x9800;
	cpu.update_mode();
	assert_eq!(cpu.mode, Mode::Bits32);

	// INT 0x80 (CD 80) from compat mode switches to 64-bit CPL 0 on IST1 (0x8400)
	run(&mut cpu, &mut bus, &[0xCD, 0x80]).unwrap();
	assert_eq!(cpu.mode, Mode::Bits64);
	assert_eq!(cpu.sys.cpl, 0);
	assert_eq!(cpu.seg[CS].selector, 0x10);
	assert_eq!(cpu.rip, handler);
	assert_eq!(cpu.gpr[4], 0x8400 - 40);
	assert_eq!(bus.get64(cpu.gpr[4]), CODE + 2);
	assert_eq!(bus.get64(cpu.gpr[4] + 8), 0x23);
	assert_eq!(bus.get64(cpu.gpr[4] + 24), 0x9800);
	assert_eq!(bus.get64(cpu.gpr[4] + 32), 0x2B);

	// IRETQ (48 CF) back to 32-bit compatibility mode
	run(&mut cpu, &mut bus, &[0x48, 0xCF]).unwrap();
	assert_eq!(cpu.mode, Mode::Bits32);
	assert_eq!(cpu.sys.cpl, 3);
	assert_eq!(cpu.seg[CS].selector, 0x23);
	assert_eq!(cpu.seg[SS].selector, 0x2B);
	assert_eq!(cpu.rip, CODE + 2);
	assert_eq!(cpu.gpr[4], 0x9800);

	// IRETQ returning to compatibility mode with null SS must raise #GP
	cpu.sys.cpl = 0;
	cpu.seg[CS] = vibe_cpu::Segment { selector: 0x10, base: 0, limit: 0xFFFF_FFFF, big: false };
	cpu.sys.seg_attr[CS] = 0xA9B;
	cpu.update_mode();
	cpu.gpr[4] = 0x8400 - 40;
	bus.put64(cpu.gpr[4] + 32, 0);
	cpu.rip = handler;
	assert_eq!(run(&mut cpu, &mut bus, &[0x48, 0xCF]), Err(vector::GP));
}

#[test]
fn xsetbv_validation() {
	let (mut cpu, mut bus) = machine();
	// Without CR4.OSXSAVE, XSETBV raises #UD
	cpu.gpr[RCX] = 0;
	cpu.gpr[RAX] = 7;
	cpu.gpr[RDX] = 0;
	assert_eq!(run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xD1]), Err(vector::UD));

	// Enable CR4.OSXSAVE
	cpu.sys.cr4 |= 1 << 18;
	// Non-zero ECX raises #GP
	cpu.gpr[RCX] = 1;
	assert_eq!(run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xD1]), Err(vector::GP));
	// Clearing bit 0 (x87) raises #GP
	cpu.gpr[RCX] = 0;
	cpu.gpr[RAX] = 2;
	assert_eq!(run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xD1]), Err(vector::GP));
	// Setting AVX (bit 2) without SSE (bit 1) raises #GP
	cpu.gpr[RAX] = 5;
	assert_eq!(run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xD1]), Err(vector::GP));
	// Unsupported upper bits raise #GP
	cpu.gpr[RAX] = 0x1F;
	assert_eq!(run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xD1]), Err(vector::GP));
	// Valid XCR0 = 7 succeeds
	cpu.gpr[RAX] = 7;
	run(&mut cpu, &mut bus, &[0x0F, 0x01, 0xD1]).unwrap();
	assert_eq!(cpu.sys.xcr0, 7);
}

#[test]
fn large_global_pages_survive_unrelated_invlpg_and_cr3_switches() {
	let (mut cpu, mut bus) = machine();
	// Map a 2 MiB global kernel page at 0x20_0000 -> phys 0x20_0000 (P|W|PS|G)
	// and a 4 KiB non-global user page at 0x20000 -> phys 0x20000 (P|W|U)
	cpu.sys.cr4 |= CR4_PGE;
	bus.put64(PD + 8, 0x20_0000 | 0x183); // PDE[1]: 2 MiB large + Global
	bus.put64(PT + (0x20000 >> 12) * 8, 0x20000 | 7);
	bus.put64(0x20_0000, 0xDEAD_BEEF_CAFE_BABE);
	bus.put64(0x20000, 0x1111_2222_3333_4444);

	// Warm both entries in the TLB
	assert_eq!(cpu.sys.translate(&mut bus, 0x20_0000, Access::Read, 0).unwrap(), 0x20_0000);
	assert_eq!(cpu.sys.translate(&mut bus, 0x20000, Access::Read, 0).unwrap(), 0x20000);

	// Unmap both in the page tables behind the TLB's back
	bus.put64(PD + 8, 0);
	bus.put64(PT + (0x20000 >> 12) * 8, 0);

	// 1. INVLPG on the unrelated 4 KiB page drops 0x20000 but keeps the 2 MiB kernel page hot!
	cpu.sys.flush_page(0x20000);
	assert!(cpu.sys.translate(&mut bus, 0x20000, Access::Read, 0).is_err());
	assert_eq!(cpu.sys.translate(&mut bus, 0x20_0000, Access::Read, 0).unwrap(), 0x20_0000);

	// 2. Repeated CR3 reloads (context switches) also keep the 2 MiB global page hot!
	for _ in 0..16 {
		cpu.sys.flush_tlb_nonglobal();
	}
	assert_eq!(cpu.sys.translate(&mut bus, 0x20_0000, Access::Read, 0).unwrap(), 0x20_0000);

	// 3. INVLPG inside the 2 MiB page drops it immediately
	cpu.sys.flush_page(0x20_1234);
	assert!(cpu.sys.translate(&mut bus, 0x20_0000, Access::Read, 0).is_err());
}

#[test]
fn bulk_rep_stos_and_rep_movs_are_bit_exact() {
	let (mut cpu, mut bus) = machine();
	// Map 8 contiguous writable pages at 0x20000..0x28000 and 0x30000..0x38000
	for p in (0x20000u64..0x28000).step_by(0x1000) {
		bus.put64(PT + (p >> 12) * 8, p | 3);
	}
	for p in (0x30000u64..0x38000).step_by(0x1000) {
		bus.put64(PT + (p >> 12) * 8, p | 3);
	}
	// Make sure Flat has enough backing memory
	bus.0.resize(0x40000, 0);

	// 1. Unaligned multi-page REP STOSD (F3 AB): 2500 dwords (10000 bytes) starting at 0x20003
	cpu.gpr[RAX] = 0x1234_5678;
	cpu.gpr[7] = 0x20003; // RDI
	cpu.gpr[RCX] = 2500;
	let ic0 = cpu.sys.icount;
	run(&mut cpu, &mut bus, &[0xF3, 0xAB]).unwrap();
	assert_eq!(cpu.gpr[RCX], 0);
	assert_eq!(cpu.gpr[7], 0x20003 + 2500 * 4);
	assert_eq!(cpu.sys.icount, ic0); // step() doesn't bump icount; run_step() bumps by 1
	for i in 0..2500usize {
		let off = 0x20003 + i * 4;
		let v = u32::from_le_bytes(bus.0[off..off + 4].try_into().unwrap());
		assert_eq!(v, 0x1234_5678, "mismatch at dword {i}");
	}
	assert_eq!(bus.0[0x20002], 0);
	assert_eq!(bus.0[0x20003 + 10000], 0);

	// 2. Unaligned multi-page REP MOVSB (F3 A4): copy 10000 bytes from 0x20003 to 0x30005
	for i in 0..10000usize {
		bus.0[0x20003 + i] = ((i * 73 + 19) & 0xFF) as u8;
	}
	cpu.gpr[6] = 0x20003; // RSI
	cpu.gpr[7] = 0x30005; // RDI
	cpu.gpr[RCX] = 10000;
	run(&mut cpu, &mut bus, &[0xF3, 0xA4]).unwrap();
	assert_eq!(cpu.gpr[RCX], 0);
	assert_eq!(cpu.gpr[6], 0x20003 + 10000);
	assert_eq!(cpu.gpr[7], 0x30005 + 10000);
	assert_eq!(&bus.0[0x30005..0x30005 + 10000], &bus.0[0x20003..0x20003 + 10000]);

	// 3. Forward overlapping REP MOVSB (src=0x30000, dst=0x30001, count=32): must repeat byte 0!
	bus.0[0x30000] = 0xA5;
	for i in 1..33 {
		bus.0[0x30000 + i] = i as u8;
	}
	cpu.gpr[6] = 0x30000;
	cpu.gpr[7] = 0x30001;
	cpu.gpr[RCX] = 32;
	run(&mut cpu, &mut bus, &[0xF3, 0xA4]).unwrap();
	assert_eq!(cpu.gpr[RCX], 0);
	assert_eq!(&bus.0[0x30000..0x30021], &[0xA5u8; 33]);

	// 4. Precise page-fault commit on REP STOSB crossing into unmapped page 0x28000
	bus.put64(PT + (0x28000 >> 12) * 8, 0);
	cpu.sys.flush_page(0x28000);
	cpu.gpr[RAX] = 0xCC;
	cpu.gpr[7] = 0x27F00;
	cpu.gpr[RCX] = 0x200; // 0x100 bytes mapped, then 0x28000 unmapped -> #PF
	assert_eq!(run(&mut cpu, &mut bus, &[0xF3, 0xAA]), Err(vector::PF));
	assert_eq!(cpu.sys.cr2, 0x28000);
	assert_eq!(cpu.gpr[7], 0x28000);
	assert_eq!(cpu.gpr[RCX], 0x100);
	assert_eq!(&bus.0[0x27F00..0x28000], &[0xCCu8; 0x100]);
}

fn make_v86_cpu(iopl: u64, vme: bool) -> Cpu {
	let mut cpu = Cpu::new(Mode::Bits16);
	cpu.sys.cr0 = CR0_PE | CR0_ET;
	cpu.sys.cr4 = if vme { CR4_VME } else { 0 };
	cpu.sys.cpl = 3;
	cpu.rflags = FLAG_VM | (iopl << 12) | flags::IF | 2;
	cpu.seg[CS] = Segment { selector: 0x0100, base: 0x1000, limit: 0xFFFF, big: false };
	cpu.seg[SS] = Segment { selector: 0x0200, base: 0x2000, limit: 0xFFFF, big: false };
	cpu.seg[DS] = Segment { selector: 0x0300, base: 0x3000, limit: 0xFFFF, big: false };
	cpu.seg[ES] = Segment { selector: 0x0300, base: 0x3000, limit: 0xFFFF, big: false };
	cpu.sys.seg_attr = [0xF3, 0xFB, 0xF3, 0xF3, 0xF3, 0xF3];
	cpu.gpr[RSP] = 0x1000;
	cpu.rip = 0x0100;
	cpu.update_mode();
	cpu
}

#[test]
fn ntvdm_bop_c4_c4_raises_architectural_ud() {
	let mut bus = Flat(vec![0; 0x10000]);

	// 1. V86 mode: C4 C4 50 (NTVDM DOS BOP) and C4 C4 FE (BOP_UNSIMULATE)
	for bop in [&[0xC4u8, 0xC4, 0x50][..], &[0xC4, 0xC4, 0xFE][..]] {
		let mut cpu = make_v86_cpu(0, false);
		let lin = (cpu.seg[CS].base + cpu.rip) as usize;
		bus.0[lin..lin + bop.len()].copy_from_slice(bop);
		let err = cpu.step(&mut bus).unwrap_err();
		assert_eq!(err.vector, vector::UD);
		assert!(!err.unimplemented, "NTVDM BOP must be architectural #UD, not unimplemented");
		assert_eq!(cpu.rip, 0x0100, "fault EIP must point at 0xC4");
	}

	// 2. 16-bit protected mode and 32-bit protected mode
	for mode in [Mode::Bits16, Mode::Bits32] {
		let mut cpu = Cpu::new(mode);
		cpu.seg[CS] = Segment { selector: 0x1B, base: 0, limit: 0xFFFF, big: mode == Mode::Bits32 };
		cpu.rip = 0x1000;
		bus.0[0x1000..0x1003].copy_from_slice(&[0xC4, 0xC4, 0x50]);
		let err = cpu.step(&mut bus).unwrap_err();
		assert_eq!(err.vector, vector::UD);
		assert!(!err.unimplemented);
		assert_eq!(cpu.rip, 0x1000);
	}
}

#[test]
fn v86_iopl_less_than_3_without_vme_raises_gp0() {
	let mut bus = Flat(vec![0; 0x20000]);

	// INT 21h, CLI, STI, PUSHF, POPF, IRET must all raise #GP(0) in V86 with IOPL < 3 and VME=0
	let cases: &[(&str, &[u8])] = &[
		("INT 21h", &[0xCD, 0x21]),
		("CLI", &[0xFA]),
		("STI", &[0xFB]),
		("PUSHF", &[0x9C]),
		("POPF", &[0x9D]),
		("IRET", &[0xCF]),
	];
	for &(name, code) in cases {
		let mut cpu = make_v86_cpu(0, false);
		let lin = (cpu.seg[CS].base + cpu.rip) as usize;
		bus.0[lin..lin + code.len()].copy_from_slice(code);
		let err = cpu.step(&mut bus).unwrap_err();
		assert_eq!(err.vector, vector::GP, "{name} should raise #GP");
		assert_eq!(cpu.sys.error, Some(0), "{name} should push error code 0");
		assert_eq!(cpu.rip, 0x0100, "{name} fault EIP must not advance");
	}

	// INT3 (0xCC) is NOT IOPL-sensitive in V86 mode: it goes through the protected-mode IDT.
	let mut cpu = make_v86_cpu(0, false);
	const GDT: u64 = 0x5000;
	const IDT: u64 = 0x6000;
	const TSS: u64 = 0x7000;
	// GDT[1] = 0x08: 32-bit Ring 0 code (base 0, limit 4G)
	bus.put64(GDT + 0x08, 0x00CF_9A00_0000_FFFF);
	// GDT[2] = 0x10: 32-bit Ring 0 data (base 0, limit 4G)
	bus.put64(GDT + 0x10, 0x00CF_9200_0000_FFFF);
	// TSS ESP0 = 0x9000, SS0 = 0x10
	bus.put32(TSS + 4, 0x9000);
	bus.put32(TSS + 8, 0x10);
	// IDT[3]: 32-bit trap gate to 0x08:0x0000_8000 with DPL=3 (0xEF00)
	bus.put64(IDT + 3 * 8, 0x0000_EF00_0008_8000);
	cpu.sys.gdtr = SysSeg { selector: 0, base: GDT, limit: 0xFF, attr: 0 };
	cpu.sys.idtr = SysSeg { selector: 0, base: IDT, limit: 0x7FF, attr: 0 };
	cpu.sys.tr = SysSeg { selector: 0x18, base: TSS, limit: 0x67, attr: 0x8B };
	let lin = (cpu.seg[CS].base + cpu.rip) as usize;
	bus.0[lin] = 0xCC; // INT3
	cpu.step(&mut bus).expect("INT3 in V86 with IOPL=0 must enter IDT vector 3");
	assert_eq!(cpu.sys.cpl, 0);
	assert_eq!(cpu.rflags & FLAG_VM, 0);
	assert_eq!(cpu.rip, 0x8000);
}

#[test]
fn v86_cr4_vme_vif_vip_and_irb_redirection() {
	let mut bus = Flat(vec![0; 0x20000]);
	const TSS: u64 = 0x7000;
	const IOPB_OFF: u16 = 0x88; // 0x68 + 32-byte IRB at 0x68..0x87

	// 1. CLI clears VIF, STI sets VIF when VIP=0, STI faults #GP(0) when VIP=1
	let mut cpu = make_v86_cpu(0, true);
	cpu.rflags |= FLAG_VIF;
	let lin = (cpu.seg[CS].base + cpu.rip) as usize;
	bus.0[lin..lin + 2].copy_from_slice(&[0xFA, 0xFB]); // CLI; STI
	cpu.step(&mut bus).unwrap();
	assert_eq!(cpu.rflags & FLAG_VIF, 0);
	assert_ne!(cpu.rflags & flags::IF, 0, "real IF must stay untouched");
	cpu.step(&mut bus).unwrap();
	assert_ne!(cpu.rflags & FLAG_VIF, 0);

	// STI with VIP=1 -> #GP(0)
	cpu.rflags |= FLAG_VIP;
	cpu.rip = 0x0101;
	assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP);

	// 2. 16-bit PUSHF pushes IOPL=3 and IF=VIF; 32-bit PUSHFD still raises #GP(0)
	let mut cpu = make_v86_cpu(0, true);
	cpu.rflags &= !FLAG_VIF; // VIF=0 while real IF=1
	let lin = (cpu.seg[CS].base + cpu.rip) as usize;
	bus.0[lin..lin + 3].copy_from_slice(&[0x9C, 0x66, 0x9C]); // PUSHF; PUSHFD
	cpu.step(&mut bus).unwrap();
	let sp_lin = (cpu.seg[SS].base + cpu.gpr[RSP]) as usize;
	let pushed = u16::from_le_bytes(bus.0[sp_lin..sp_lin + 2].try_into().unwrap());
	assert_eq!(pushed & (IOPL_MASK as u16), IOPL_MASK as u16, "VME PUSHF must report IOPL=3");
	assert_eq!(pushed & (flags::IF as u16), 0, "VME PUSHF must reflect VIF=0 in IF");
	assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP, "32-bit PUSHFD in V86 IOPL<3 must #GP");

	// 3. 16-bit POPF updates VIF from popped IF; faults on TF=1 or (VIP=1 && IF=1)
	let mut cpu = make_v86_cpu(0, true);
	cpu.rflags &= !FLAG_VIF;
	let sp_lin = (cpu.seg[SS].base + cpu.gpr[RSP]) as usize;
	bus.0[sp_lin..sp_lin + 2].copy_from_slice(&(flags::IF as u16 | flags::ZF as u16 | 2).to_le_bytes());
	let lin = (cpu.seg[CS].base + cpu.rip) as usize;
	bus.0[lin] = 0x9D; // POPF
	cpu.step(&mut bus).unwrap();
	assert_ne!(cpu.rflags & FLAG_VIF, 0);
	assert_ne!(cpu.rflags & flags::ZF, 0);
	assert_eq!(cpu.rflags & IOPL_MASK, 0, "IOPL must remain 0");

	// POPF with VIP=1 and popped IF=1 -> #GP(0) with SP rolled back
	cpu.rip = 0x0100;
	cpu.gpr[RSP] = 0x1000;
	cpu.rflags |= FLAG_VIP;
	assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP);
	assert_eq!(cpu.gpr[RSP], 0x1000);

	// 4. VME INT n redirection via TSS IRB (bit 0x21 = 0 -> IVT; bit 0x22 = 1 -> #GP(0))
	let mut cpu = make_v86_cpu(0, true);
	cpu.rflags |= FLAG_VIF;
	cpu.sys.tr = SysSeg { selector: 0x18, base: TSS, limit: IOPB_OFF as u32 + 1, attr: 0x8B };
	bus.0[(TSS + 0x66) as usize..(TSS + 0x68) as usize].copy_from_slice(&IOPB_OFF.to_le_bytes());
	// Set IRB all 1s except vector 0x21 = 0 (byte 4, bit 1 clear)
	let irb_base = (TSS + IOPB_OFF as u64 - 32) as usize;
	bus.0[irb_base..irb_base + 32].fill(0xFF);
	bus.0[irb_base + (0x21 >> 3)] &= !(1 << (0x21 & 7));
	// Real-mode IVT[0x21] = 0x0400:0x0500
	bus.put32(0x21 * 4, (0x0400 << 16) | 0x0500);
	let lin = (cpu.seg[CS].base + cpu.rip) as usize;
	bus.0[lin..lin + 2].copy_from_slice(&[0xCD, 0x21]); // INT 21h
	cpu.step(&mut bus).unwrap();
	assert_eq!(cpu.seg[CS].selector, 0x0400);
	assert_eq!(cpu.rip, 0x0500);
	assert_eq!(cpu.rflags & FLAG_VIF, 0, "VME INT must clear VIF");
	assert_ne!(cpu.rflags & flags::IF, 0, "VME INT must keep real IF");

	// 16-bit IRET in V86 with VME restores CS:IP and VIF=1 from stacked frame
	let handler_lin = (cpu.seg[CS].base + cpu.rip) as usize;
	bus.0[handler_lin] = 0xCF; // IRET
	cpu.step(&mut bus).unwrap();
	assert_eq!(cpu.seg[CS].selector, 0x0100);
	assert_eq!(cpu.rip, 0x0102);
	assert_ne!(cpu.rflags & FLAG_VIF, 0, "VME IRET must restore VIF from stacked IF");

	// INT 22h has IRB bit 1 -> #GP(0)
	let lin2 = (cpu.seg[CS].base + cpu.rip) as usize;
	bus.0[lin2..lin2 + 2].copy_from_slice(&[0xCD, 0x22]);
	assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP);
	assert_eq!(cpu.sys.error, Some(0));
}

#[test]
fn protected_mode_null_segment_faults_at_offset_zero() {
	let mut bus = Flat(vec![0; 0x10000]);
	let mut cpu = Cpu::new(Mode::Bits32);
	cpu.seg[CS] = Segment { selector: 0x1B, base: 0, limit: 0xFFFF, big: true };
	// Null DS (attr = 0, limit = 0)
	cpu.seg[DS] = Segment { selector: 0, base: 0, limit: 0, big: false };
	cpu.sys.seg_attr[DS] = 0;
	cpu.rip = 0x1000;
	// A0 00 00 00 00: MOV AL, DS:[0x00000000]
	bus.0[0x1000..0x1005].copy_from_slice(&[0xA0, 0x00, 0x00, 0x00, 0x00]);
	let err = cpu.step(&mut bus).unwrap_err();
	assert_eq!(err.vector, vector::GP, "null DS access at offset 0 must raise #GP(0)");
}

#[test]
fn fast_tlb_page_interior_and_page_crossing_reads_and_writes() {
	let (mut cpu, mut bus) = machine();
	// Map virtual page 0x20000 -> physical 0x50000 (writable),
	// virtual page 0x21000 -> physical 0x70000 (writable, non-contiguous!).
	bus.put64(PT + 0x20 * 8, 0x50000 | 3);
	bus.put64(PT + 0x21 * 8, 0x70000 | 3);
	cpu.sys.flush_tlb();

	// 8-byte write inside page 0x20000: MOV [RBX], RAX (48 89 03)
	cpu.rip = CODE;
	cpu.gpr[RBX] = 0x20008;
	cpu.gpr[RAX] = 0x1122_3344_5566_7788;
	run(&mut cpu, &mut bus, &[0x48, 0x89, 0x03]).unwrap();
	assert_eq!(bus.get64(0x50008), 0x1122_3344_5566_7788);

	// 8-byte read back via FastOp MovRM: MOV RDX, [RBX] (48 8B 13)
	cpu.rip = CODE;
	run(&mut cpu, &mut bus, &[0x48, 0x8B, 0x13]).unwrap();
	assert_eq!(cpu.gpr[RDX], 0x1122_3344_5566_7788);

	// 8-byte write crossing 0x20FFC..0x21004 (4 bytes in phys 0x50FFC, 4 bytes in phys 0x70000)
	cpu.rip = CODE;
	cpu.gpr[RBX] = 0x20FFC;
	cpu.gpr[RAX] = 0xAABB_CCDD_EEFF_0011;
	run(&mut cpu, &mut bus, &[0x48, 0x89, 0x03]).unwrap();
	let mut lo4 = [0u8; 4];
	let mut hi4 = [0u8; 4];
	bus.read(0x50FFC, &mut lo4);
	bus.read(0x70000, &mut hi4);
	assert_eq!(u32::from_le_bytes(lo4), 0xEEFF_0011);
	assert_eq!(u32::from_le_bytes(hi4), 0xAABB_CCDD);

	// 8-byte crossing read back
	cpu.rip = CODE;
	cpu.gpr[RDX] = 0;
	run(&mut cpu, &mut bus, &[0x48, 0x8B, 0x13]).unwrap();
	assert_eq!(cpu.gpr[RDX], 0xAABB_CCDD_EEFF_0011);

	// Make second page read-only (CR0.WP=1): crossing write must #PF WITHOUT modifying first page!
	bus.put64(PT + 0x21 * 8, 0x70000 | 1);
	cpu.sys.flush_tlb();
	cpu.rip = CODE;
	cpu.gpr[RBX] = 0x20FFC;
	cpu.gpr[RAX] = 0xDEAD_BEEF_CAFE_BABE;
	assert_eq!(run(&mut cpu, &mut bus, &[0x48, 0x89, 0x03]), Err(vector::PF));
	assert_eq!(cpu.sys.cr2, 0x21000);
	bus.read(0x50FFC, &mut lo4);
	assert_eq!(u32::from_le_bytes(lo4), 0xEEFF_0011, "first page must remain untouched on crossing #PF");
}

#[test]
fn bulk_rep_scas_and_cmps_are_bit_exact() {
	let (mut cpu, mut bus) = machine();
	// Map two non-contiguous physical pages at 0x30000 (phys 0x60000) and 0x31000 (phys 0x90000)
	// and two more at 0x40000 (phys 0xA0000) and 0x41000 (phys 0xB0000).
	bus.put64(PT + 0x30 * 8, 0x60000 | 3);
	bus.put64(PT + 0x31 * 8, 0x90000 | 3);
	bus.put64(PT + 0x40 * 8, 0xA0000 | 3);
	bus.put64(PT + 0x41 * 8, 0xB0000 | 3);
	cpu.sys.flush_tlb();

	// 1. REPNE SCASB across page boundary: 0x30000..0x31500 filled with 'X', 0x00 at offset 0x1234
	bus.0[0x60000..0x61000].fill(b'X');
	bus.0[0x90000..0x91000].fill(b'X');
	bus.0[0x90234] = 0x00;
	cpu.rip = CODE;
	cpu.gpr[RAX] = 0x00;
	cpu.gpr[7] = 0x30000; // RDI
	cpu.gpr[RCX] = 0x2000;
	cpu.rflags &= !flags::DF;
	run(&mut cpu, &mut bus, &[0xF2, 0xAE]).unwrap();
	assert_eq!(cpu.gpr[7], 0x31235);
	assert_eq!(cpu.gpr[RCX], 0x2000 - 0x1235);
	let (_, exp_f) = flags::sub(0, 0, 0, 8);
	assert_eq!(cpu.rflags & flags::ARITH, exp_f);

	// 2. REPE SCASD stops at first element != 0x11223344 across page boundary
	for i in 0..1024usize {
		bus.put32(0x60000 + (i * 4) as u64, 0x1122_3344);
		bus.put32(0x90000 + (i * 4) as u64, 0x1122_3344);
	}
	bus.put32(0x90040, 0x1122_3399);
	cpu.rip = CODE;
	cpu.gpr[RAX] = 0x1122_3344;
	cpu.gpr[7] = 0x30000;
	cpu.gpr[RCX] = 1500;
	run(&mut cpu, &mut bus, &[0xF3, 0xAF]).unwrap();
	assert_eq!(cpu.gpr[7], 0x31044);
	assert_eq!(cpu.gpr[RCX], 1500 - 1041);
	let (_, exp_f) = flags::sub(0x1122_3344, 0x1122_3399, 0, 32);
	assert_eq!(cpu.rflags & flags::ARITH, exp_f);

	// 3. REPE CMPSB across page boundary: identical until offset 0x1337
	bus.0[0x60000..0x61000].fill(0x5A);
	bus.0[0x90000..0x91000].fill(0x5A);
	bus.0[0xA0000..0xA1000].fill(0x5A);
	bus.0[0xB0000..0xB1000].fill(0x5A);
	bus.0[0x90337] = 0x70;
	bus.0[0xB0337] = 0x20;
	cpu.rip = CODE;
	cpu.gpr[6] = 0x30000; // RSI
	cpu.gpr[7] = 0x40000; // RDI
	cpu.gpr[RCX] = 0x2000;
	run(&mut cpu, &mut bus, &[0xF3, 0xA6]).unwrap();
	assert_eq!(cpu.gpr[6], 0x31338);
	assert_eq!(cpu.gpr[7], 0x41338);
	assert_eq!(cpu.gpr[RCX], 0x2000 - 0x1338);
	let (_, exp_f) = flags::sub(0x70, 0x20, 0, 8);
	assert_eq!(cpu.rflags & flags::ARITH, exp_f);

	// 4. REPNE CMPSW stops at first equal 16-bit word
	for i in 0..2048usize {
		bus.0[0x60000 + i * 2..0x60000 + i * 2 + 2].copy_from_slice(&(i as u16).to_le_bytes());
		bus.0[0xA0000 + i * 2..0xA0000 + i * 2 + 2].copy_from_slice(&((i as u16) ^ 0xFFFF).to_le_bytes());
	}
	bus.0[0x60000 + 200..0x60000 + 202].copy_from_slice(&0x4242u16.to_le_bytes());
	bus.0[0xA0000 + 200..0xA0000 + 202].copy_from_slice(&0x4242u16.to_le_bytes());
	cpu.rip = CODE;
	cpu.gpr[6] = 0x30000;
	cpu.gpr[7] = 0x40000;
	cpu.gpr[RCX] = 500;
	run(&mut cpu, &mut bus, &[0xF2, 0x66, 0xA7]).unwrap();
	assert_eq!(cpu.gpr[6], 0x30000 + 202);
	assert_eq!(cpu.gpr[7], 0x40000 + 202);
	assert_eq!(cpu.gpr[RCX], 500 - 101);
	let (_, exp_f) = flags::sub(0x4242, 0x4242, 0, 16);
	assert_eq!(cpu.rflags & flags::ARITH, exp_f);
}

#[test]
fn flat_segment_cache_invalidation_and_bounds() {
	let mut bus = Flat(vec![0; 0x40000]);
	let mut cpu = Cpu::new(Mode::Bits32);
	for s in [ES, CS, SS, DS, FS, GS] {
		cpu.seg[s] = Segment { selector: 0x10, base: 0, limit: 0xFFFF_FFFF, big: true };
		cpu.sys.seg_attr[s] = if s == CS { 0xC9B } else { 0xC93 };
	}
	cpu.sys.cpl = 0;
	cpu.update_mode();
	assert!(cpu.is_flat32(), "all core segments are flat 32-bit");

	// Set up GDT at 0x1000 with:
	// 0x08: flat 32-bit data (base=0, limit=0xFFFFF*4K)
	// 0x10: non-zero base 32-bit data (base=0x20000, limit=0x0FFF)
	cpu.sys.gdtr = SysSeg { selector: 0, base: 0x1000, limit: 0x20, attr: 0 };
	bus.put64(0x1008, 0x00CF_9300_0000_FFFF);
	bus.put64(0x1010, 0x0040_9302_0000_0FFF);

	// Load DS = 0x10 (base 0x20000, limit 0x0FFF) via MOV DS, AX (8E D8)
	cpu.rip = 0x2000;
	cpu.gpr[RAX] = 0x10;
	run(&mut cpu, &mut bus, &[0x8E, 0xD8]).unwrap();
	assert!(!cpu.is_flat32(), "non-zero base DS must invalidate flat32 cache");
	assert_eq!(cpu.seg[DS].base, 0x20000);
	assert_eq!(cpu.seg[DS].limit, 0x0FFF);

	// Read DS:[0x10] -> must read physical 0x20010
	bus.put32(0x20010, 0x1357_2468);
	cpu.rip = 0x2000;
	cpu.gpr[RBX] = 0x10;
	run(&mut cpu, &mut bus, &[0x8B, 0x03]).unwrap(); // MOV EAX, [EBX]
	assert_eq!(cpu.gpr[RAX] as u32, 0x1357_2468);

	// Read DS:[0x1000] -> exceeds limit 0x0FFF -> must #GP
	cpu.rip = 0x2000;
	cpu.gpr[RBX] = 0x1000;
	assert_eq!(run(&mut cpu, &mut bus, &[0x8B, 0x03]), Err(vector::GP));

	// Reload flat DS = 0x08 -> flat32 restored
	cpu.rip = 0x2000;
	cpu.gpr[RAX] = 0x08;
	run(&mut cpu, &mut bus, &[0x8E, 0xD8]).unwrap();
	assert!(cpu.is_flat32(), "reloading flat DS must restore flat32 cache");

	// Direct external mutation of cpu.seg[DS] without refresh_flat_segs() must STILL be sound!
	cpu.seg[DS].limit = 0x00FF;
	cpu.rip = 0x2000;
	cpu.gpr[RBX] = 0x0200;
	assert_eq!(run(&mut cpu, &mut bus, &[0x8B, 0x03]), Err(vector::GP));
}

#[test]
fn code_page_and_decode_cache_invalidation_on_jmp_cr3_invlpg_and_smc() {
	let (mut cpu, mut bus) = machine();

	// 1. Self-modifying code (SMC) at the exact same IP:
	// First run ADD EAX, 1 (83 C0 01) twice to warm decode cache, then overwrite with ADD EAX, 10 (83 C0 0A).
	bus.write(CODE, &[0x83, 0xC0, 0x01]);
	cpu.gpr[RAX] = 0;
	cpu.rip = CODE;
	cpu.step(&mut bus).unwrap();
	cpu.rip = CODE;
	cpu.step(&mut bus).unwrap();
	assert_eq!(cpu.gpr[RAX], 2);

	// Guest itself overwrites CODE byte 2 from 0x01 -> 0x0A via MOV BYTE PTR [RBX], 0x0A
	bus.write(CODE + 0x10, &[0xC6, 0x03, 0x0A]);
	cpu.gpr[RBX] = CODE + 2;
	cpu.rip = CODE + 0x10;
	cpu.step(&mut bus).unwrap();

	// Re-execute CODE: decode cache must see modified byte and add 10!
	cpu.rip = CODE;
	cpu.step(&mut bus).unwrap();
	assert_eq!(cpu.gpr[RAX], 12);

	// 2. Instruction straddling a 4 KiB page boundary (0x10FFE..0x11001): ADD EAX, 5 (83 C0 05)
	bus.write(0x10FFE, &[0x83, 0xC0, 0x05]);
	cpu.rip = 0x10FFE;
	cpu.step(&mut bus).unwrap();
	assert_eq!(cpu.gpr[RAX], 17);
	assert_eq!(cpu.rip, 0x11001);

	// 3. CR3 switch remapping CODE (0x10000) to a different physical page (0x50000)
	let pml4_b = 0x80000u64;
	let pdpt_b = 0x81000u64;
	let pd_b = 0x82000u64;
	let pt_b = 0x83000u64;
	bus.put64(pml4_b, pdpt_b | 7);
	bus.put64(pdpt_b, pd_b | 7);
	bus.put64(pd_b, pt_b | 7);
	for i in 0..512u64 {
		bus.put64(pt_b + i * 8, (i << 12) | 3);
	}
	bus.put64(pt_b + (CODE >> 12) * 8, 0x50000 | 3);
	// Place ADD EAX, 42 (83 C0 2A) at phys 0x50000
	bus.write(0x50000, &[0x83, 0xC0, 0x2A]);
	// Warm code_cache on old CR3
	cpu.rip = CODE;
	cpu.step(&mut bus).unwrap();
	assert_eq!(cpu.gpr[RAX], 27);
	// Switch CR3 -> code_cache must invalidate and execute phys 0x50000 (+42)
	mov_cr3_rax(&mut cpu, &mut bus, pml4_b);
	cpu.gpr[RAX] = 100;
	cpu.rip = CODE;
	cpu.step(&mut bus).unwrap();
	assert_eq!(cpu.gpr[RAX], 142);

	// 4. INVLPG after remapping PT_B[CODE] -> phys 0x51000 (ADD EAX, 7)
	bus.write(0x51000, &[0x83, 0xC0, 0x07]);
	bus.put64(pt_b + (CODE >> 12) * 8, 0x51000 | 3);
	cpu.gpr[RBX] = CODE;
	bus.write(0x50020, &[0x0F, 0x01, 0x3B]); // INVLPG [RBX]
	cpu.rip = CODE + 0x20;
	cpu.step(&mut bus).unwrap();
	cpu.rip = CODE;
	cpu.step(&mut bus).unwrap();
	assert_eq!(cpu.gpr[RAX], 149);
}

#[test]
#[ignore]
fn bench_hot_paths() {
	use std::time::Instant;

	// 1. 32-bit flat protected mode with 2-level paging: tight ALU + memory + branch loop
	let mut bus = Flat(vec![0; 16 << 20]);
	// 32-bit identity page directory at 0x2000, page table at 0x3000 (covers 0..4 MiB)
	bus.put32(0x2000, 0x3000 | 7);
	for i in 0..1024u32 {
		bus.put32(0x3000 + (i as u64) * 4, (i << 12) | 7);
	}
	let mut cpu = Cpu::new(Mode::Bits32);
	for s in [ES, CS, SS, DS, FS, GS] {
		cpu.seg[s] = Segment { selector: 0x23, base: 0, limit: 0xFFFF_FFFF, big: true };
		cpu.sys.seg_attr[s] = if s == CS { 0xCFB } else { 0xCF3 };
	}
	cpu.sys.cr0 = CR0_PE | CR0_ET | CR0_WP | CR0_PG;
	cpu.sys.cr3 = 0x2000;
	cpu.sys.cr4 = 0;
	cpu.sys.cpl = 3;
	cpu.update_mode();

	// Loop at 0x10000:
	//   add eax, [ebx]       ; 03 03
	//   add [ebx], eax       ; 01 03
	//   xor eax, ecx         ; 31 C8
	//   dec ecx              ; 49
	//   jnz -8               ; 75 F8
	let loop_code: &[u8] = &[0x03, 0x03, 0x01, 0x03, 0x31, 0xC8, 0x49, 0x75, 0xF7];
	bus.write(0x10000, loop_code);
	cpu.rip = 0x10000;
	cpu.gpr[RAX] = 1;
	cpu.gpr[RBX] = 0x20000;
	cpu.gpr[RCX] = 200_000; // 200k * 5 = 1,000,000 instructions
	let t0 = Instant::now();
	let mut steps = 0u64;
	while cpu.rip < 0x10000 + loop_code.len() as u64 {
		cpu.step(&mut bus).unwrap();
		steps += 1;
	}
	let dt_alu_mem = t0.elapsed();
	let mips_alu_mem = (steps as f64) / dt_alu_mem.as_secs_f64() / 1e6;

	// 2. 64-bit long mode with 4-level paging: tight ALU + branch loop
	let (mut cpu64, mut bus64) = machine();
	// Loop at CODE:
	//   add rax, rdx         ; 48 01 D0
	//   xor rax, rcx         ; 48 31 C8
	//   dec rcx              ; 48 FF C9
	//   jnz -11              ; 75 F5
	let loop64: &[u8] = &[0x48, 0x01, 0xD0, 0x48, 0x31, 0xC8, 0x48, 0xFF, 0xC9, 0x75, 0xF5];
	bus64.write(CODE, loop64);
	cpu64.rip = CODE;
	cpu64.gpr[RAX] = 0x1234;
	cpu64.gpr[RDX] = 0x5678;
	cpu64.gpr[RCX] = 250_000; // 1,000,000 instructions
	let t1 = Instant::now();
	let mut steps64 = 0u64;
	while cpu64.rip < CODE + loop64.len() as u64 {
		cpu64.step(&mut bus64).unwrap();
		steps64 += 1;
	}
	let dt_alu64 = t1.elapsed();
	let mips_alu64 = (steps64 as f64) / dt_alu64.as_secs_f64() / 1e6;

	// 3. REPNE SCASB (strlen over 256 KiB, 100 times = 25.6 MiB scanned)
	bus64.0[0x80000..0xC0000].fill(b'A');
	bus64.0[0xBFFFF] = 0;
	// F2 AE = REPNE SCASB
	bus64.write(CODE, &[0xF2, 0xAE]);
	let t2 = Instant::now();
	for _ in 0..100 {
		cpu64.rip = CODE;
		cpu64.gpr[RAX] = 0;
		cpu64.gpr[7] = 0x80000; // RDI
		cpu64.gpr[RCX] = 0x40000;
		cpu64.rflags &= !flags::DF;
		cpu64.step(&mut bus64).unwrap();
		assert_eq!(cpu64.gpr[RCX], 0);
	}
	let dt_scasb = t2.elapsed();
	let gbs_scasb = (100.0 * 262144.0) / dt_scasb.as_secs_f64() / 1e9;

	// 4. REPE CMPSB (memcmp over 256 KiB, 100 times = 25.6 MiB compared)
	bus64.0[0x100000..0x140000].fill(b'A');
	bus64.0[0x13FFFF] = b'B';
	// F3 A6 = REPE CMPSB
	bus64.write(CODE, &[0xF3, 0xA6]);
	let t3 = Instant::now();
	for _ in 0..100 {
		cpu64.rip = CODE;
		cpu64.gpr[6] = 0x80000; // RSI
		cpu64.gpr[7] = 0x100000; // RDI
		cpu64.gpr[RCX] = 0x40000;
		cpu64.rflags &= !flags::DF;
		cpu64.step(&mut bus64).unwrap();
		assert_eq!(cpu64.gpr[RCX], 0);
	}
	let dt_cmpsb = t3.elapsed();
	let gbs_cmpsb = (100.0 * 262144.0) / dt_cmpsb.as_secs_f64() / 1e9;

	eprintln!(
		"BENCH: 32bit_paged_alu_mem={:.2} MIPS ({:?}), 64bit_paged_alu={:.2} MIPS ({:?}), repne_scasb={:.2} GB/s ({:?}), repe_cmpsb={:.2} GB/s ({:?})",
		mips_alu_mem, dt_alu_mem, mips_alu64, dt_alu64, gbs_scasb, dt_scasb, gbs_cmpsb, dt_cmpsb
	);
}

#[test]
fn rep_movsb_vga_write_mode_1_latch_order() {
	struct VgaLatchBus {
		ram: Vec<u8>,
		planes: Vec<u32>,
		latch: u32,
	}

	impl Bus for VgaLatchBus {
		fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			if addr >= 0xA0000 && addr + buf.len() as u64 <= 0xC0000 {
				let base = (addr - 0xA0000) as usize;
				for (i, slot) in buf.iter_mut().enumerate() {
					self.latch = self.planes[base + i];
					*slot = self.latch as u8;
				}
				return true;
			}
			let a = addr as usize;
			if a + buf.len() > self.ram.len() {
				return false;
			}
			buf.copy_from_slice(&self.ram[a..a + buf.len()]);
			true
		}

		fn write(&mut self, addr: u64, data: &[u8]) -> bool {
			if addr >= 0xA0000 && addr + data.len() as u64 <= 0xC0000 {
				let base = (addr - 0xA0000) as usize;
				for i in 0..data.len() {
					self.planes[base + i] = self.latch;
				}
				return true;
			}
			let a = addr as usize;
			if a + data.len() > self.ram.len() {
				return false;
			}
			self.ram[a..a + data.len()].copy_from_slice(data);
			true
		}

		fn peek(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			if addr >= 0xA0000 && addr + buf.len() as u64 <= 0xC0000 {
				let base = (addr - 0xA0000) as usize;
				for (i, slot) in buf.iter_mut().enumerate() {
					*slot = self.planes[base + i] as u8;
				}
				return true;
			}
			let a = addr as usize;
			if a + buf.len() > self.ram.len() {
				return false;
			}
			buf.copy_from_slice(&self.ram[a..a + buf.len()]);
			true
		}
	}

	let mut bus = VgaLatchBus {
		ram: vec![0; 0x100000],
		planes: vec![0; 0x20000],
		latch: 0,
	};
	for i in 0..16u32 {
		bus.planes[i as usize] = 0x1020_3000 | (i + 1);
	}
	// Real mode: CS=0, DS=0xA000, ES=0xA000, SI=0, DI=0x40, CX=16, REP MOVSB (F3 A4).
	let mut cpu = Cpu::new(Mode::Bits16);
	cpu.seg[CS] = Segment { selector: 0, base: 0, limit: 0xFFFF, big: false };
	cpu.seg[DS] = Segment { selector: 0xA000, base: 0xA0000, limit: 0xFFFF, big: false };
	cpu.seg[ES] = Segment { selector: 0xA000, base: 0xA0000, limit: 0xFFFF, big: false };
	cpu.rip = 0x1000;
	cpu.gpr[6] = 0x0000; // SI
	cpu.gpr[7] = 0x0040; // DI
	cpu.gpr[RCX] = 16;
	cpu.rflags &= !flags::DF;
	bus.ram[0x1000..0x1002].copy_from_slice(&[0xF3, 0xA4]);
	cpu.step(&mut bus).unwrap();

	assert_eq!(cpu.gpr[RCX], 0);
	assert_eq!(cpu.gpr[6], 0x0010);
	assert_eq!(cpu.gpr[7], 0x0050);
	for i in 0..16usize {
		let expected = 0x1020_3000 | (i as u32 + 1);
		assert_eq!(
			bus.planes[0x40 + i],
			expected,
			"VGA Write Mode 1 byte {i} smeared: got {:#010x}, expected {:#010x}",
			bus.planes[0x40 + i],
			expected
		);
	}
}
