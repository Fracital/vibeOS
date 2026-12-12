//! Supervisor-mode behaviour the ptrace differential tester cannot reach (it runs every case
//! at CPL 3): SYSCALL/SYSRET, SWAPGS, the TLB with global and large pages, SMEP, SMAP,
//! reserved-bit page faults, INVPCID, FSGSBASE and the MSR bank defaults. Each test builds a
//! 64-bit CPL 0 machine with four-level page tables in a flat 16 MiB bus.

use vibe_cpu::system::*;
use vibe_cpu::{vector, Bus, Cpu, Mode, CS, FS, GS, SS};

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
