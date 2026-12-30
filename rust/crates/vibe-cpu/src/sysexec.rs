//! System instructions and events, as a child of exec so they share its decode context:
//! segment register loads in real, V86 and protected mode, far transfers, INT and IRET,
//! exception and IRQ delivery, port I/O with the TSS permission bitmap, flags with IF and
//! IOPL semantics, control and debug registers, descriptor tables, CPUID, MSRs and the TSC.

use iced_x86::{CpuidFeature, Instruction, MemorySize, Mnemonic, OpKind, Register};

use super::*;
use crate::system::*;
use crate::fpu::FpCtx;
use crate::Segment;

#[path = "sysint.rs"]
mod sysint;
#[path = "sysmisc.rs"]
mod sysmisc;

/// How an interrupt was raised, which decides the return address, the gate DPL check and
/// whether an error code is pushed.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Event {
	External,
	Software,
	Exception(Option<u32>),
}

/// Vectors whose exceptions push an error code in protected mode.
fn contributory(v: u8) -> bool {
	matches!(v, 0 | 10 | 11 | 12 | 13)
}

type Saved = ([u64; 16], u64, u64, [Segment; 6], [u16; 6], Mode, u8);

fn save(cpu: &Cpu) -> Saved {
	(cpu.gpr, cpu.rip, cpu.rflags, cpu.seg, cpu.sys.seg_attr, cpu.mode, cpu.sys.cpl)
}

fn restore(cpu: &mut Cpu, s: Saved) {
	(cpu.gpr, cpu.rip, cpu.rflags, cpu.seg, cpu.sys.seg_attr, cpu.mode, cpu.sys.cpl) = s;
	// Keep cached flat-segment mask coherent after rolling back segment state.
	cpu.refresh_flat_segs();
}

fn bare<'a, B: Bus>(cpu: &'a mut Cpu, bus: &'a mut B) -> Ctx<'a, B> {
	let ip = cpu.rip;
	Ctx { cpu, bus, ins: Instruction::default(), asz: 32, next: ip, ip, ea: std::cell::Cell::new(None), raw: [0; 15] }
}

/// Delivers an exception or external interrupt between instructions. A fault while
/// delivering a contributory exception or page fault becomes #DF; a fault while delivering
/// #DF resets the machine.
#[cold]
#[inline(never)]
pub(crate) fn deliver<B: Bus>(cpu: &mut Cpu, bus: &mut B, vector: u8, ev: Event) {
	let mut v = vector;
	let mut ev = ev;
	for _ in 0..3 {
		let saved = save(cpu);
		cpu.journal.clear();
		cpu.sys.error = None;
		let r = {
			let mut x = bare(cpu, bus);
			let r = x.interrupt(v, ev);
			let next = x.next;
			r.map(|_| next)
		};
		match r {
			Ok(next) => {
				cpu.rip = next;
				cpu.journal.clear();
				cpu.update_mode();
				return;
			}
			Err(f) => {
				cpu.undo(bus);
				restore(cpu, saved);
				let second = f.vector;
				let err = cpu.sys.error.take();
				if v == vector::DF {
					cpu.sys.exit = Some(Exit::Reset);
					return;
				}
				let first_bad = contributory(v) || v == vector::PF;
				let second_bad = contributory(second) || (second == vector::PF && v == vector::PF);
				if first_bad && second_bad {
					v = vector::DF;
					ev = Event::Exception(Some(0));
				} else {
					v = second;
					ev = Event::Exception(err);
				}
			}
		}
	}
	cpu.sys.exit = Some(Exit::Reset);
}

/// The instruction at CS:RIP, for logging an unimplemented one.
#[cold]
#[inline(never)]
pub(crate) fn describe<B: Bus>(cpu: &mut Cpu, bus: &mut B) -> String {
	let ip = cpu.rip & ip_mask(cpu.mode);
	let lin = cpu.seg[CS].base.wrapping_add(ip);
	let mut buf = [0u8; 15];
	cpu.read_linear(bus, lin, &mut buf);
	let mut dec = Decoder::with_ip(cpu.mode.bitness(), &buf, ip, DecoderOptions::NONE);
	let ins = dec.decode();
	let n = ins.len().max(1);
	format!("{:04X}:{:08X} {:?} [{}]", cpu.seg[CS].selector, ip, ins.code(), buf[..n].iter().map(|b| format!("{:02X}", b)).collect::<Vec<_>>().join(" "))
}

pub(crate) fn load_segment<B: Bus>(cpu: &mut Cpu, bus: &mut B, sreg: usize, sel: u16) -> Result<(), Fault> {
	let mut x = bare(cpu, bus);
	x.load_sreg(sreg, sel)
}

fn is_fp(ins: &Instruction) -> bool {
	ins.cpuid_features().iter().any(|f| {
		matches!(
			f,
			CpuidFeature::FPU
				| CpuidFeature::FPU287
				| CpuidFeature::FPU287XL_ONLY
				| CpuidFeature::FPU387
				| CpuidFeature::FPU387SL_ONLY
				| CpuidFeature::MMX
				| CpuidFeature::SSE
				| CpuidFeature::SSE2
				| CpuidFeature::SSE3
				| CpuidFeature::SSSE3
				| CpuidFeature::SSE4_1
				| CpuidFeature::SSE4_2
				| CpuidFeature::FXSR
				| CpuidFeature::XSAVE
				| CpuidFeature::XSAVEOPT
				| CpuidFeature::XSAVEC
				| CpuidFeature::XSAVES
				| CpuidFeature::SHA
				| CpuidFeature::AES
				| CpuidFeature::PCLMULQDQ
				| CpuidFeature::AVX
				| CpuidFeature::AVX2
				| CpuidFeature::FMA
				| CpuidFeature::F16C
		)
	})
}

/// Features advertised by cpuid.rs (plus baseline x86/x64/x87).
fn advertised_feature(f: CpuidFeature) -> bool {
	use CpuidFeature::*;
	matches!(
		f,
		INTEL8086
			| INTEL8086_ONLY
			| INTEL186
			| INTEL286
			| INTEL286_ONLY
			| INTEL386
			| INTEL386_ONLY
			| INTEL486
			| MULTIBYTENOP
			| CPUID
			| CMOV
			| CX8
			| CMPXCHG16B
			| TSC
			| RDTSCP
			| MSR
			| SEP
			| SYSCALL
			| PAUSE
			| CLFSH
			| CLFLUSHOPT
			| CLWB
			| FXSR
			| XSAVE
			| XSAVEOPT
			| XSAVEC
			| XSAVES
			| FPU
			| FPU287
			| FPU287XL_ONLY
			| FPU387
			| FPU387SL_ONLY
			| MMX
			| SSE
			| SSE2
			| SSE3
			| SSSE3
			| SSE4_1
			| SSE4_2
			| POPCNT
			| LZCNT
			| MOVBE
			| BMI1
			| BMI2
			| ADX
			| AES
			| PCLMULQDQ
			| SHA
			| AVX
			| AVX2
			| FMA
			| F16C
			| RDRAND
			| RDSEED
			| RDPID
			| FSGSBASE
			| INVPCID
			| SMAP
			| PREFETCHW
			| X64
			| MONITOR
	)
}

/// Extensions cpuid.rs does not report (AVX-512 and its VEX opmask instructions, VAES and
/// VPCLMULQDQ on YMM, GFNI, FMA4, XOP, 3DNow, RTM/HLE, PKU, VMX, SGX, WAITPKG, SVM,
/// MONITORX, CLZERO, SSE4A, CET shadow stacks, AMX, etc.): the modelled CPU raises a plain
/// #UD for them, which is not an interpreter gap.
fn not_advertised(ins: &Instruction) -> bool {
	matches!(
		ins.encoding(),
		iced_x86::EncodingKind::EVEX | iced_x86::EncodingKind::XOP | iced_x86::EncodingKind::D3NOW
	) || ins.cpuid_features().iter().any(|&f| !advertised_feature(f))
}

impl<'a, B: Bus> Ctx<'a, B> {
	// ---- faults and implicit accesses ----

	#[cold]
	#[inline(never)]
	pub(super) fn fault_code(&mut self, v: u8, code: u32) -> Fault {
		self.cpu.sys.error = Some(code);
		fault(v)
	}

	#[cold]
	#[inline(never)]
	pub(super) fn gp(&mut self, code: u32) -> Fault {
		self.fault_code(vector::GP, code)
	}

	#[inline(always)]
	pub(super) fn xlate(&mut self, lin: u64, acc: Access) -> Result<u64, Fault> {
		let cpl = self.cpu.sys.cpl;
		if self.cpu.sys.cr4 & CR4_SMAP == 0 {
			return self.cpu.sys.translate(self.bus, lin, acc, cpl);
		}
		self.xlate_smap(lin, acc, cpl)
	}

	#[cold]
	#[inline(never)]
	fn xlate_smap(&mut self, lin: u64, acc: Access, cpl: u8) -> Result<u64, Fault> {
		// SMAP lets EFLAGS.AC open user pages to explicit supervisor accesses, and to implicit
		// ones (descriptor tables, TSS) below CPL 3 only
		self.cpu.sys.smap_ok = self.cpu.rflags & FLAG_AC != 0 && !(self.cpu.sys.supervisor && cpl == 3);
		let r = self.cpu.sys.translate(self.bus, lin, acc, cpl);
		self.cpu.sys.smap_ok = true;
		r
	}

	#[inline(always)]
	pub(super) fn read_paged(&mut self, lin: u64, out: &mut [u8]) -> Result<(), Fault> {
		if (lin & 0xFFF) + out.len() as u64 <= 0x1000 {
			let p0 = self.xlate(lin, Access::Read)?;
			self.bus.read(p0, out);
			return Ok(());
		}
		self.read_paged_cross(lin, out)
	}

	#[cold]
	#[inline(never)]
	fn read_paged_cross(&mut self, lin: u64, out: &mut [u8]) -> Result<(), Fault> {
		let first = 0x1000 - (lin & 0xFFF) as usize;
		let p0 = self.xlate(lin, Access::Read)?;
		let p1 = self.xlate(lin.wrapping_add(first as u64), Access::Read)?;
		self.bus.read(p0, &mut out[..first]);
		self.bus.read(p1, &mut out[first..]);
		Ok(())
	}

	#[inline(always)]
	pub(super) fn write_paged(&mut self, lin: u64, data: &[u8]) -> Result<(), Fault> {
		if (lin & 0xFFF) + data.len() as u64 <= 0x1000 {
			let p0 = self.xlate(lin, Access::Write)?;
			let mut old = [0u8; 16];
			let old = &mut old[..data.len()];
			let journaled = self.bus.peek(p0, old);
			self.bus.write(p0, data);
			if journaled {
				self.cpu.journal.record(p0, old);
			}
			return Ok(());
		}
		self.write_paged_cross(lin, data)
	}

	#[cold]
	#[inline(never)]
	fn write_paged_cross(&mut self, lin: u64, data: &[u8]) -> Result<(), Fault> {
		let first = 0x1000 - (lin & 0xFFF) as usize;
		let p0 = self.xlate(lin, Access::Write)?;
		let p1 = self.xlate(lin.wrapping_add(first as u64), Access::Write)?;
		for (p, d) in [(p0, &data[..first]), (p1, &data[first..])] {
			let mut old = [0u8; 16];
			let old = &mut old[..d.len()];
			let journaled = self.bus.peek(p, old);
			self.bus.write(p, d);
			if journaled {
				self.cpu.journal.record(p, old);
			}
		}
		Ok(())
	}

	/// Reads descriptor tables and the TSS: supervisor accesses whatever the CPL.
	pub(super) fn sys_read(&mut self, lin: u64, size: usize) -> Result<u64, Fault> {
		self.cpu.sys.supervisor = true;
		let r = self.read_mem(lin, size);
		self.cpu.sys.supervisor = false;
		r
	}

	pub(super) fn sys_write(&mut self, lin: u64, size: usize, v: u64) -> Result<(), Fault> {
		self.cpu.sys.supervisor = true;
		let r = self.write_mem(lin, size, v);
		self.cpu.sys.supervisor = false;
		r
	}

	pub(super) fn v86(&self) -> bool {
		self.cpu.rflags & FLAG_VM != 0
	}

	pub(super) fn protected(&self) -> bool {
		self.cpu.sys.protected()
	}

	pub(super) fn iopl(&self) -> u8 {
		((self.cpu.rflags >> 12) & 3) as u8
	}

	// ---- segments ----

	pub(super) fn set_seg(&mut self, s: usize, sel: u16, base: u64, limit: u32, attr: u16) {
		self.cpu.seg[s] = Segment { selector: sel, base, limit, big: attr & ATTR_DB != 0 };
		self.cpu.sys.seg_attr[s] = attr;
		if s == CS {
			self.cpu.update_mode();
		} else if self.cpu.mode != Mode::Bits64 {
			let real_or_vm = !self.cpu.sys.protected() || (self.cpu.rflags & FLAG_VM != 0);
			let bit = 1u8 << s;
			let is_up = (attr & 0x1C != 0x14) && (real_or_vm || (attr & ATTR_P != 0));
			if is_up {
				self.cpu.up_segs_mask |= bit;
			} else {
				self.cpu.up_segs_mask &= !bit;
			}
			let is_flat = is_up && self.cpu.mode == Mode::Bits32 && !real_or_vm && base == 0 && limit == 0xFFFF_FFFF;
			if is_flat {
				self.cpu.flat_segs_mask |= bit;
			} else {
				self.cpu.flat_segs_mask &= !bit;
			}
		}
	}

	/// Real and V86 mode load: base = selector * 16. Real mode keeps the cached limit and
	/// attributes (unreal mode), V86 mode forces a 64 KiB DPL 3 segment.
	pub(super) fn load_real(&mut self, s: usize, sel: u16) {
		if self.v86() {
			let attr = if s == CS { 0xFB } else { 0xF3 };
			self.set_seg(s, sel, (sel as u64) << 4, 0xFFFF, attr);
		} else {
			let (limit, attr) = (self.cpu.seg[s].limit, self.cpu.sys.seg_attr[s]);
			self.set_seg(s, sel, (sel as u64) << 4, limit, attr);
		}
	}

	pub(super) fn fetch_desc(&mut self, sel: u16) -> Result<(Descriptor, u64), Fault> {
		let idx = (sel & !7) as u64;
		let t = if sel & 4 != 0 { self.cpu.sys.ldtr } else { self.cpu.sys.gdtr };
		if idx + 7 > t.limit as u64 {
			return Err(self.gp((sel & !3) as u32));
		}
		let addr = t.base.wrapping_add(idx);
		let raw = self.sys_read(addr, 8)?;
		Ok((Descriptor::parse(raw), addr))
	}

	pub(super) fn set_accessed(&mut self, d: &Descriptor, addr: u64) -> Result<(), Fault> {
		if d.is_segment() && d.attr & 1 == 0 {
			let b = (d.attr & 0xFF) as u64 | 1;
			self.sys_write(addr + 5, 1, b)?;
		}
		Ok(())
	}

	/// MOV, POP, LxS and the HRT: load a data or stack segment register.
	pub(super) fn load_sreg(&mut self, s: usize, sel: u16) -> Result<(), Fault> {
		if !self.protected() || self.v86() {
			self.load_real(s, sel);
			return Ok(());
		}
		if s == CS {
			// CS is only loaded by far transfers; a direct load keeps the CPL
			let (d, _) = self.fetch_desc(sel)?;
			let cpl = self.cpu.sys.cpl;
			self.set_seg(CS, (sel & !3) | cpl as u16, d.base, d.limit, d.attr);
			return Ok(());
		}
		let rpl = (sel & 3) as u8;
		let cpl = self.cpu.sys.cpl;
		if sel & !3 == 0 {
			if s == SS && !(self.is64() && cpl != 3) {
				return Err(self.gp(0));
			}
			self.set_seg(s, sel, 0, 0, 0);
			return Ok(());
		}
		let (d, addr) = self.fetch_desc(sel)?;
		let code = (sel & !3) as u32;
		if s == SS {
			if rpl != cpl || !d.writable_data() || d.dpl() != cpl {
				return Err(self.gp(code));
			}
			if !d.present() {
				return Err(self.fault_code(vector::SS, code));
			}
		} else {
			if !d.is_segment() || !d.readable() {
				return Err(self.gp(code));
			}
			if !d.conforming() && rpl.max(cpl) > d.dpl() {
				return Err(self.gp(code));
			}
			if !d.present() {
				return Err(self.fault_code(vector::NP, code));
			}
		}
		self.set_accessed(&d, addr)?;
		self.set_seg(s, sel, d.base, d.limit, d.attr);
		Ok(())
	}

	/// After a return to an outer ring, data segments the new CPL may not use become null.
	pub(super) fn invalidate_data_segs(&mut self) {
		let cpl = self.cpu.sys.cpl;
		for s in [ES, DS, FS, GS] {
			let attr = self.cpu.sys.seg_attr[s];
			let dpl = ((attr >> 5) & 3) as u8;
			let conforming_code = attr & 0x1C == 0x1C;
			if attr & ATTR_S != 0 && !conforming_code && dpl < cpl {
				self.set_seg(s, 0, 0, 0, 0);
			}
		}
	}

	fn sreg_of(r: Register) -> usize {
		seg_index(r)
	}

	// ---- cold system / FP dispatch ----

	#[cold]
	#[inline(never)]
	pub(super) fn mov_sys(&mut self, r0: Register, r1: Register) -> Result<(), Fault> {
		if r0.is_segment_register() {
			self.mov_to_sreg(r0)
		} else if r1.is_segment_register() {
			let v = self.cpu.seg[Self::sreg_of(r1)].selector as u64;
			self.write_op(0, v)
		} else if r0.is_cr() || r1.is_cr() || r0.is_dr() || r1.is_dr() || r0.is_tr() || r1.is_tr() {
			self.mov_control(r0, r1)
		} else {
			let v = self.read_op(1)?;
			self.write_op(0, v)
		}
	}

	#[cold]
	#[inline(never)]
	pub(super) fn push_sreg(&mut self, r: Register) -> Result<(), Fault> {
		let size = (-self.ins.stack_pointer_increment()) as usize;
		let v = self.cpu.seg[Self::sreg_of(r)].selector as u64;
		self.push(v, size)
	}

	#[cold]
	#[inline(never)]
	pub(super) fn pop_sreg(&mut self, r: Register) -> Result<(), Fault> {
		let size = self.ins.stack_pointer_increment() as usize;
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb);
		let v = self.pop(size)?;
		let s = Self::sreg_of(r);
		match self.load_sreg(s, v as u16) {
			Ok(()) => {
				if s == SS {
					self.cpu.sys.inhibit = true;
				}
				Ok(())
			}
			Err(e) => {
				self.gset(RSP, sb, sp);
				Err(e)
			}
		}
	}

	/// Cold fallback for system instructions, FPU/MMX/SSE/AVX, and unimplemented opcodes.
	#[cold]
	#[inline(never)]
	pub(super) fn sys_or_fp_cold(&mut self) -> Result<(), Fault> {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		match m {
			Lds | Les | Lss | Lfs | Lgs => self.load_far_pointer(m),
			Retf => self.retf(),
			Int => {
				let v = self.ins.immediate8();
				self.soft_int(v)
			}
			Int3 => self.interrupt(3, Event::Software),
			Into => {
				if self.flag(OF) {
					self.interrupt(4, Event::Software)
				} else {
					Ok(())
				}
			}
			Int1 => self.interrupt(1, Event::External),
			Iret | Iretd | Iretq => self.iret(),
			In | Out | Insb | Insw | Insd | Outsb | Outsw | Outsd => self.port_io(m),
			Cli | Sti | Hlt | Pushf | Pushfd | Pushfq | Popf | Popfd | Popfq => self.flag_ops(m),
			Lgdt | Lidt | Sgdt | Sidt | Lldt | Sldt | Ltr | Str | Lmsw | Smsw | Clts | Invlpg | Wbinvd | Wbnoinvd | Invd | Clflush | Clflushopt
			| Lar | Lsl | Verr | Verw | Arpl => self.desc_ops(m),
			Cpuid | Rdtsc | Rdtscp | Rdmsr | Wrmsr | Rdpmc | Sysenter | Sysexit | Sysexitq | Syscall | Sysret | Sysretq | Swapgs | Xgetbv | Xsetbv
			| Bound | Enter | Ud0 | Ud1 | Ud2 | Rdrand | Rdseed | Rdpid | Monitor | Mwait | Stac | Clac | Invpcid | Rdfsbase | Rdgsbase
			| Wrfsbase | Wrgsbase => self.misc_ops(m),
			_ => self.fp_or_unimplemented(),
		}
	}

	/// The last arm of exec's dispatch: FPU, MMX and SSE instructions go to the FPU module,
	/// anything else is unimplemented.
	#[cold]
	#[inline(never)]
	pub(super) fn fp_or_unimplemented(&mut self) -> Result<(), Fault> {
		if not_advertised(&self.ins) {
			Err(fault(vector::UD))
		} else if is_fp(&self.ins) {
			self.fp_exec()
		} else {
			Err(unimplemented())
		}
	}

	#[inline(always)]
	pub(super) fn is_far(&self) -> bool {
		match self.ins.op_kind(0) {
			OpKind::FarBranch16 | OpKind::FarBranch32 => true,
			OpKind::Memory => matches!(self.ins.memory_size(), MemorySize::SegPtr16 | MemorySize::SegPtr32 | MemorySize::SegPtr64),
			_ => false,
		}
	}

	fn mov_to_sreg(&mut self, r: Register) -> Result<(), Fault> {
		let v = self.read_op(1)? as u16;
		let s = Self::sreg_of(r);
		if s == CS {
			return Err(fault(vector::UD));
		}
		self.load_sreg(s, v)?;
		if s == SS {
			self.cpu.sys.inhibit = true;
		}
		Ok(())
	}

	fn load_far_pointer(&mut self, m: Mnemonic) -> Result<(), Fault> {
		use Mnemonic::*;
		let n = self.ins.memory_size().size();
		let a = self.mem_lin(n as u64)?;
		let off = self.read_mem(a, n - 2)?;
		let sel = self.read_mem(a.wrapping_add(n as u64 - 2), 2)? as u16;
		let s = match m {
			Lds => DS,
			Les => ES,
			Lss => SS,
			Lfs => FS,
			_ => GS,
		};
		self.load_sreg(s, sel)?;
		self.write_op(0, off)
	}

	/// The FPU, MMX and SSE units live in fpu_exec; until a group is implemented it is #UD.
	fn fp_exec(&mut self) -> Result<(), Fault> {
		if self.cpu.sys.cr0 & CR0_EM != 0 && !matches!(self.ins.mnemonic(), Mnemonic::Wait) {
			// with EM set x87 traps to a software emulator, while MMX and SSE simply do not exist
			let x87 = self.ins.cpuid_features().iter().any(|f| matches!(f, CpuidFeature::FPU | CpuidFeature::FPU287 | CpuidFeature::FPU387));
			return Err(fault(if x87 { vector::NM } else { vector::UD }));
		}
		crate::fpu::exec(self)
	}
}

impl<'a, B: Bus> FpCtx for Ctx<'a, B> {
	fn instruction(&self) -> &Instruction {
		&self.ins
	}
	fn cpu(&mut self) -> &mut Cpu {
		self.cpu
	}
	fn read_operand(&mut self, i: u32) -> Result<u64, Fault> {
		self.read_op(i)
	}
	fn write_operand(&mut self, i: u32, v: u64) -> Result<(), Fault> {
		self.write_op(i, v)
	}
	fn mem_address(&mut self, size: u64) -> Result<u64, Fault> {
		self.mem_lin(size)
	}
	fn read_bytes_at(&mut self, lin: u64, out: &mut [u8]) -> Result<(), Fault> {
		let mut i = 0;
		while i < out.len() {
			let n = (out.len() - i).min(16);
			self.read_bytes(lin.wrapping_add(i as u64), &mut out[i..i + n])?;
			i += n;
		}
		Ok(())
	}
	fn write_bytes_at(&mut self, lin: u64, data: &[u8]) -> Result<(), Fault> {
		let mut i = 0;
		while i < data.len() {
			let n = (data.len() - i).min(16);
			self.write_bytes(lin.wrapping_add(i as u64), &data[i..i + n])?;
			i += n;
		}
		Ok(())
	}
	fn effective_offset(&self) -> u64 {
		self.ea()
	}
	fn register_get(&self, r: Register) -> u64 {
		self.reg_get(r)
	}
	fn register_set(&mut self, r: Register, v: u64) {
		self.reg_set(r, v)
	}
	fn raw_bytes(&self) -> &[u8] {
		&self.raw[..self.ins.len()]
	}
	fn ip(&self) -> u64 {
		self.ip
	}
	fn address_bits(&self) -> u32 {
		self.asz
	}
	fn linear_address(&mut self, seg: usize, off: u64, size: u64) -> Result<u64, Fault> {
		self.linear(seg, off, size)
	}
}
