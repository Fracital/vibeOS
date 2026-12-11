//! The reference CPU: the host processor itself. A forked child is traced with ptrace and
//! each case runs natively in it, one PTRACE_SINGLESTEP per instruction.
//!
//! - 64-bit cases run with CS=0x33 (long mode).
//! - 32-bit cases run with CS=0x23, the compatibility mode code segment every x86_64 Linux
//!   process has; DS/ES/SS=0x2B, FS/GS=0x17 (an LDT data segment at FS32_BASE).
//! - 16-bit cases run in LDT segments the child installs with modify_ldt before it stops:
//!   CS=0x07 (16-bit code, base SEG16_BASE, limit 0xFFFF), DS/ES/SS=0x0F (16-bit data, same
//!   base). The kernel returns to them through IRET, as it does for any 16-bit segment.
//!
//! The parent drives the child by remote syscalls: a stub page at STUB_ADDR holds
//! `syscall; int3`, the parent loads rax/rdi/.. with ptrace and continues to the int3.
//! Case pages are mapped there with mmap(MAP_FIXED_NOREPLACE) and written with
//! process_vm_writev. Faults arrive as signal-delivery stops, which are recorded and
//! suppressed, so the child survives every case.

#![allow(clippy::missing_safety_doc)]

use std::collections::BTreeMap;
use std::io;

use iced_x86::{CpuidFeature, Decoder, DecoderOptions, Mnemonic};

use crate::case::{f64_to_f80, Case, FpuOut, State};
use crate::layout::*;

const NT_X86_XSTATE: libc::c_int = 0x202;
const XSAVE_MAX: usize = 16384;
const PAGE: u64 = 4096;

/// Undo everything the generated code may have set in the user-changeable flags; IF is
/// forced on by the kernel anyway.
const FLAGS_USER_MASK: u64 = 0x0024_0DD5 | 0x0000_4000 | 0x0001_0000;

#[repr(C)]
struct UserDesc {
	entry_number: u32,
	base_addr: u32,
	limit: u32,
	flags: u32,
}

fn ldt_entry(entry: u32, base: u32, limit: u32, seg32: bool, code: bool) -> UserDesc {
	// bit 0 seg_32bit, bits 1-2 contents (0 data, 2 code), bit 4 limit_in_pages, bit 6 useable
	let mut flags = 1 << 6;
	if seg32 {
		flags |= 1;
	}
	if code {
		flags |= 2 << 1;
	}
	UserDesc { entry_number: entry, base_addr: base, limit, flags }
}

pub struct RefOutput {
	pub states: Vec<State>,
	pub err: Option<String>,
}

pub struct Reference {
	pid: libc::pid_t,
	mapped: Vec<u64>,
	xsave: Vec<u8>,
	xsave_len: usize,
}

fn errno_str(what: &str) -> String {
	format!("{what}: {}", io::Error::last_os_error())
}

impl Reference {
	/// Forks the traced child. Safe to call from any thread: the child only issues raw
	/// syscalls between fork and its first stop.
	pub fn spawn() -> Result<Reference, String> {
		let ldt = [
			ldt_entry(0, SEG16_BASE as u32, 0xFFFF, false, true),
			ldt_entry(1, SEG16_BASE as u32, 0xFFFF, false, false),
			ldt_entry(2, FS32_BASE as u32, 0xFFFF, true, false),
		];
		let stub: [u8; 4] = [0x0F, 0x05, 0xCC, 0xCC];
		// SAFETY: the child branch only makes raw syscalls and never returns
		let pid = unsafe { libc::fork() };
		if pid < 0 {
			return Err(errno_str("fork"));
		}
		if pid == 0 {
			unsafe {
				libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
				let mut ok = true;
				for e in &ldt {
					if libc::syscall(libc::SYS_modify_ldt, 0x11, e as *const UserDesc, std::mem::size_of::<UserDesc>()) != 0 {
						ok = false;
					}
				}
				let p = libc::mmap(
					STUB_ADDR as *mut libc::c_void,
					PAGE as usize,
					libc::PROT_READ | libc::PROT_WRITE | libc::PROT_EXEC,
					libc::MAP_PRIVATE | libc::MAP_ANONYMOUS | libc::MAP_FIXED_NOREPLACE,
					-1,
					0,
				);
				if p as u64 != STUB_ADDR {
					ok = false;
				} else {
					std::ptr::copy_nonoverlapping(stub.as_ptr(), p as *mut u8, stub.len());
				}
				libc::ptrace(libc::PTRACE_TRACEME, 0, 0, 0);
				libc::kill(libc::getpid(), if ok { libc::SIGSTOP } else { libc::SIGUSR1 });
				loop {
					libc::pause();
				}
			}
		}
		let mut status = 0;
		unsafe { libc::waitpid(pid, &mut status, 0) };
		if !libc::WIFSTOPPED(status) {
			return Err("reference child did not stop".into());
		}
		if libc::WSTOPSIG(status) != libc::SIGSTOP {
			unsafe { libc::kill(pid, libc::SIGKILL) };
			unsafe { libc::waitpid(pid, &mut status, 0) };
			return Err("reference child setup failed (modify_ldt or stub mmap)".into());
		}
		let mut r = Reference { pid, mapped: Vec::new(), xsave: vec![0u8; XSAVE_MAX], xsave_len: 0 };
		r.xsave_len = r.get_xstate()?;
		Ok(r)
	}

	fn get_regs(&self) -> Result<libc::user_regs_struct, String> {
		let mut regs: libc::user_regs_struct = unsafe { std::mem::zeroed() };
		if unsafe { libc::ptrace(libc::PTRACE_GETREGS, self.pid, 0, &mut regs as *mut _) } != 0 {
			return Err(errno_str("PTRACE_GETREGS"));
		}
		Ok(regs)
	}

	fn set_regs(&self, regs: &libc::user_regs_struct) -> Result<(), String> {
		if unsafe { libc::ptrace(libc::PTRACE_SETREGS, self.pid, 0, regs as *const _) } != 0 {
			return Err(errno_str("PTRACE_SETREGS"));
		}
		Ok(())
	}

	fn get_xstate(&mut self) -> Result<usize, String> {
		let mut iov = libc::iovec { iov_base: self.xsave.as_mut_ptr() as *mut libc::c_void, iov_len: XSAVE_MAX };
		if unsafe { libc::ptrace(libc::PTRACE_GETREGSET, self.pid, NT_X86_XSTATE, &mut iov as *mut _) } != 0 {
			return Err(errno_str("PTRACE_GETREGSET xstate"));
		}
		Ok(iov.iov_len)
	}

	fn set_xstate(&mut self) -> Result<(), String> {
		let mut iov = libc::iovec { iov_base: self.xsave.as_mut_ptr() as *mut libc::c_void, iov_len: self.xsave_len };
		if unsafe { libc::ptrace(libc::PTRACE_SETREGSET, self.pid, NT_X86_XSTATE, &mut iov as *mut _) } != 0 {
			return Err(errno_str("PTRACE_SETREGSET xstate"));
		}
		Ok(())
	}

	/// Waits for the next stop. Returns the stop signal.
	fn wait(&self) -> Result<i32, String> {
		let mut status = 0;
		if unsafe { libc::waitpid(self.pid, &mut status, 0) } != self.pid {
			return Err(errno_str("waitpid"));
		}
		if libc::WIFSTOPPED(status) {
			return Ok(libc::WSTOPSIG(status));
		}
		Err(format!("reference child exited (status 0x{status:x})"))
	}

	fn siginfo(&self) -> Option<libc::siginfo_t> {
		let mut si: libc::siginfo_t = unsafe { std::mem::zeroed() };
		if unsafe { libc::ptrace(libc::PTRACE_GETSIGINFO, self.pid, 0, &mut si as *mut _) } != 0 {
			return None;
		}
		Some(si)
	}

	fn remote_syscall(&self, nr: i64, args: [u64; 6]) -> Result<u64, String> {
		let mut regs = self.get_regs()?;
		regs.rax = nr as u64;
		regs.orig_rax = u64::MAX;
		regs.rdi = args[0];
		regs.rsi = args[1];
		regs.rdx = args[2];
		regs.r10 = args[3];
		regs.r8 = args[4];
		regs.r9 = args[5];
		regs.rip = STUB_ADDR;
		regs.cs = SEL_CODE64 as u64;
		regs.ss = SEL_DATA as u64;
		regs.ds = 0;
		regs.es = 0;
		regs.fs = 0;
		regs.gs = 0;
		regs.eflags = 0x202;
		self.set_regs(&regs)?;
		if unsafe { libc::ptrace(libc::PTRACE_CONT, self.pid, 0, 0) } != 0 {
			return Err(errno_str("PTRACE_CONT"));
		}
		let sig = self.wait()?;
		if sig != libc::SIGTRAP {
			return Err(format!("remote syscall {nr} stopped with signal {sig}"));
		}
		Ok(self.get_regs()?.rax)
	}

	fn sync_pages(&mut self, want: &[u64]) -> Result<(), String> {
		let keep: Vec<u64> = self.mapped.iter().copied().filter(|a| want.contains(a)).collect();
		for &a in &self.mapped {
			if !want.contains(&a) {
				let r = self.remote_syscall(libc::SYS_munmap, [a, PAGE, 0, 0, 0, 0])?;
				if r != 0 {
					return Err(format!("remote munmap 0x{a:x} failed ({})", r as i64));
				}
			}
		}
		self.mapped = keep;
		for &a in want {
			if self.mapped.contains(&a) {
				continue;
			}
			if page_forbidden(a) {
				return Err(format!("case page 0x{a:x} is in a forbidden range"));
			}
			let prot = (libc::PROT_READ | libc::PROT_WRITE | libc::PROT_EXEC) as u64;
			let flags = (libc::MAP_PRIVATE | libc::MAP_ANONYMOUS | libc::MAP_FIXED_NOREPLACE) as u64;
			let r = self.remote_syscall(libc::SYS_mmap, [a, PAGE, prot, flags, u64::MAX, 0])?;
			if r != a {
				return Err(format!("remote mmap 0x{a:x} returned 0x{r:x}"));
			}
			self.mapped.push(a);
		}
		Ok(())
	}

	fn write_mem(&self, addr: u64, data: &[u8]) -> Result<(), String> {
		let local = libc::iovec { iov_base: data.as_ptr() as *mut libc::c_void, iov_len: data.len() };
		let remote = libc::iovec { iov_base: addr as *mut libc::c_void, iov_len: data.len() };
		let n = unsafe { libc::process_vm_writev(self.pid, &local, 1, &remote, 1, 0) };
		if n != data.len() as isize {
			return Err(errno_str(&format!("process_vm_writev 0x{addr:x}")));
		}
		Ok(())
	}

	fn read_pages(&self, pages: &[u64], out: &mut [u8]) -> Result<(), String> {
		let local = libc::iovec { iov_base: out.as_mut_ptr() as *mut libc::c_void, iov_len: out.len() };
		let remote: Vec<libc::iovec> =
			pages.iter().map(|&a| libc::iovec { iov_base: a as *mut libc::c_void, iov_len: PAGE as usize }).collect();
		let n = unsafe { libc::process_vm_readv(self.pid, &local, 1, remote.as_ptr(), remote.len() as libc::c_ulong, 0) };
		if n != out.len() as isize {
			return Err(errno_str("process_vm_readv"));
		}
		Ok(())
	}

	fn load_xstate(&mut self, c: &Case) {
		let x = &mut self.xsave;
		x[..512].fill(0);
		let (cw, sw, tw) = match &c.fpu {
			Some(f) => (f.cw, f.sw, f.tw),
			None => (0x037F, 0, 0),
		};
		x[0..2].copy_from_slice(&cw.to_le_bytes());
		x[2..4].copy_from_slice(&sw.to_le_bytes());
		x[4] = tw;
		x[24..28].copy_from_slice(&c.mxcsr.to_le_bytes());
		x[28..32].copy_from_slice(&0xFFFFu32.to_le_bytes());
		if let Some(f) = &c.fpu {
			for i in 0..8 {
				let v = f64_to_f80(f.st[i]);
				x[32 + i * 16..32 + i * 16 + 10].copy_from_slice(&v);
			}
		}
		if let Some(mm) = &c.mm {
			// MMX registers alias the physical x87 registers; with TOP=0 slot i is MMi
			x[2..4].copy_from_slice(&(sw & !0x3800).to_le_bytes());
			for i in 0..8 {
				x[32 + i * 16..32 + i * 16 + 8].copy_from_slice(&mm[i].to_le_bytes());
				x[32 + i * 16 + 8] = 0xFF;
				x[32 + i * 16 + 9] = 0xFF;
			}
			x[4] = 0xFF;
		}
		let nvec = if c.mode == 64 { 16 } else { 8 };
		x[576..576 + 256].fill(0);
		if let Some(v) = &c.vec {
			for r in 0..nvec.min(v.len() / 32) {
				x[160 + r * 16..176 + r * 16].copy_from_slice(&v[r * 32..r * 32 + 16]);
				x[576 + r * 16..592 + r * 16].copy_from_slice(&v[r * 32 + 16..r * 32 + 32]);
			}
		}
		// header: x87, SSE and AVX state are all explicitly given (standard format)
		let bv = u64::from_le_bytes(x[512..520].try_into().unwrap()) | 7;
		x[512..520].copy_from_slice(&bv.to_le_bytes());
		x[520..528].fill(0);
	}

	fn capture(&mut self, c: &Case, regs: &libc::user_regs_struct, pages: &[u64], prev: &mut [u8], cur: &mut [u8]) -> Result<State, String> {
		let full = [
			regs.rax, regs.rcx, regs.rdx, regs.rbx, regs.rsp, regs.rbp, regs.rsi, regs.rdi, regs.r8, regs.r9, regs.r10, regs.r11,
			regs.r12, regs.r13, regs.r14, regs.r15,
		];
		let (ngpr, mask) = if c.mode == 64 { (16, u64::MAX) } else { (8, 0xFFFF_FFFF) };
		let mut st = State {
			rip: regs.rip & mask,
			rflags: regs.eflags,
			gpr: full[..ngpr].iter().map(|v| v & mask).collect(),
			sreg: [regs.es as u16, regs.cs as u16, regs.ss as u16, regs.ds as u16, regs.fs as u16, regs.gs as u16],
			..Default::default()
		};
		if !c.cmp.is_empty() {
			self.get_xstate()?;
			let x = &self.xsave;
			if c.cmp.contains('v') {
				let nvec = if c.mode == 64 { 16 } else { 8 };
				let mut v = vec![0u8; nvec * 32];
				for r in 0..nvec {
					v[r * 32..r * 32 + 16].copy_from_slice(&x[160 + r * 16..176 + r * 16]);
					v[r * 32 + 16..r * 32 + 32].copy_from_slice(&x[576 + r * 16..592 + r * 16]);
				}
				// AVX state in its init configuration reads as zeros in the standard format
				let bv = u64::from_le_bytes(x[512..520].try_into().unwrap());
				if bv & 4 == 0 {
					for r in 0..nvec {
						v[r * 32 + 16..r * 32 + 32].fill(0);
					}
				}
				if bv & 2 == 0 {
					for r in 0..nvec {
						v[r * 32..r * 32 + 16].fill(0);
					}
				}
				st.vec = Some(v);
				st.mxcsr = Some(u32::from_le_bytes(x[24..28].try_into().unwrap()));
			}
			if c.cmp.contains('f') || c.cmp.contains('m') {
				let mut f = FpuOut {
					cw: u16::from_le_bytes([x[0], x[1]]),
					sw: u16::from_le_bytes([x[2], x[3]]),
					tw: x[4],
					st: Vec::with_capacity(8),
				};
				for i in 0..8 {
					let mut s = [0u8; 10];
					s.copy_from_slice(&x[32 + i * 16..42 + i * 16]);
					f.st.push(s);
				}
				let top = ((f.sw >> 11) & 7) as usize;
				let mut mm = [0u64; 8];
				for (p, m) in mm.iter_mut().enumerate() {
					let slot = (p + 8 - top) & 7;
					*m = u64::from_le_bytes(x[32 + slot * 16..40 + slot * 16].try_into().unwrap());
				}
				st.fpu = Some(f);
				st.mm = Some(mm);
			}
		}
		self.read_pages(pages, cur)?;
		let mut mem = BTreeMap::new();
		for (pi, &a) in pages.iter().enumerate() {
			let o = pi * PAGE as usize;
			let (p, q) = (&prev[o..o + PAGE as usize], &cur[o..o + PAGE as usize]);
			if p != q {
				for i in 0..PAGE as usize {
					if p[i] != q[i] {
						mem.insert(a + i as u64, q[i]);
					}
				}
			}
		}
		prev.copy_from_slice(cur);
		st.mem = mem;
		Ok(st)
	}

	fn fault_vector(&self, sig: i32, si: Option<&libc::siginfo_t>, x87: bool) -> u32 {
		let code = si.map(|s| s.si_code).unwrap_or(0);
		match sig {
			libc::SIGILL => 6,
			libc::SIGFPE => match code {
				1 | 2 => 0,
				_ if x87 => 16,
				_ => 19,
			},
			libc::SIGSEGV => {
				if code == 1 || code == 2 || code == 4 {
					14
				} else {
					13
				}
			}
			libc::SIGBUS => {
				if code == 1 {
					17
				} else {
					12
				}
			}
			libc::SIGTRAP => 3,
			_ => 0x200 | sig as u32,
		}
	}

	/// Runs a case to completion (n instructions or the first fault).
	pub fn run(&mut self, c: &Case) -> RefOutput {
		match self.run_inner(c) {
			Ok(states) => RefOutput { states, err: None },
			Err((states, e)) => RefOutput { states, err: Some(e) },
		}
	}

	fn run_inner(&mut self, c: &Case) -> Result<Vec<State>, (Vec<State>, String)> {
		let mut states = Vec::new();
		macro_rules! tryx {
			($e:expr) => {
				match $e {
					Ok(v) => v,
					Err(e) => return Err((states, e)),
				}
			};
		}
		let pages: Vec<u64> = c.pages.iter().map(|p| p.addr).collect();
		tryx!(self.sync_pages(&pages));
		let mut prev = vec![0u8; pages.len() * PAGE as usize];
		for (i, p) in c.pages.iter().enumerate() {
			let b = p.bytes();
			tryx!(self.write_mem(p.addr, &b));
			prev[i * PAGE as usize..(i + 1) * PAGE as usize].copy_from_slice(&b);
		}
		let mut cur = vec![0u8; prev.len()];
		self.load_xstate(c);
		tryx!(self.set_xstate());

		let mut regs = tryx!(self.get_regs());
		let g = &c.gpr;
		regs.rax = g[0];
		regs.rcx = g[1];
		regs.rdx = g[2];
		regs.rbx = g[3];
		regs.rsp = g[4];
		regs.rbp = g[5];
		regs.rsi = g[6];
		regs.rdi = g[7];
		regs.r8 = g[8];
		regs.r9 = g[9];
		regs.r10 = g[10];
		regs.r11 = g[11];
		regs.r12 = g[12];
		regs.r13 = g[13];
		regs.r14 = g[14];
		regs.r15 = g[15];
		regs.orig_rax = u64::MAX;
		regs.rip = c.rip;
		regs.eflags = (c.rflags & FLAGS_USER_MASK) | 0x202;
		match c.mode {
			64 => {
				regs.cs = SEL_CODE64 as u64;
				regs.ss = SEL_DATA as u64;
				regs.ds = 0;
				regs.es = 0;
				regs.fs = 0;
				regs.gs = 0;
				regs.fs_base = c.fs_base;
				regs.gs_base = c.gs_base;
			}
			32 => {
				regs.cs = SEL_CODE32 as u64;
				regs.ss = SEL_DATA as u64;
				regs.ds = SEL_DATA as u64;
				regs.es = SEL_DATA as u64;
				regs.fs = SEL_LDT_FS32 as u64;
				regs.gs = SEL_LDT_FS32 as u64;
				regs.fs_base = FS32_BASE;
				regs.gs_base = FS32_BASE;
			}
			_ => {
				regs.cs = SEL_LDT_CODE16 as u64;
				regs.ss = SEL_LDT_DATA16 as u64;
				regs.ds = SEL_LDT_DATA16 as u64;
				regs.es = SEL_LDT_DATA16 as u64;
				regs.fs = SEL_LDT_FS32 as u64;
				regs.gs = SEL_LDT_FS32 as u64;
				regs.fs_base = FS32_BASE;
				regs.gs_base = FS32_BASE;
			}
		}
		tryx!(self.set_regs(&regs));

		let bitness = c.mode as u32;
		for _ in 0..c.n {
			let regs_before = tryx!(self.get_regs());
			let ip = regs_before.rip;
			let off = ip.wrapping_sub(c.rip) as usize;
			let mut x87 = false;
			let mut rep = false;
			let mut pushf = false;
			let mut pushf_size = 0i32;
			if off < c.code.len() {
				let mut d = Decoder::with_ip(bitness, &c.code[off..], ip, DecoderOptions::NONE);
				let ins = d.decode();
				let m = ins.mnemonic();
				if matches!(m, Mnemonic::Syscall | Mnemonic::Sysenter | Mnemonic::Int | Mnemonic::Int3 | Mnemonic::Into | Mnemonic::Int1 | Mnemonic::Sysexit | Mnemonic::Sysret) {
					let mut st = tryx!(self.capture(c, &regs_before, &pages, &mut prev, &mut cur));
					st.fault = Some(0x100 | if m == Mnemonic::Int { ins.immediate8() as u32 } else { 0xFF });
					states.push(st);
					return Ok(states);
				}
				x87 = ins.cpuid_features().contains(&CpuidFeature::FPU);
				rep = ins.has_rep_prefix() || ins.has_repne_prefix();
				pushf = matches!(m, Mnemonic::Pushf | Mnemonic::Pushfd | Mnemonic::Pushfq);
				pushf_size = (-ins.stack_pointer_increment()).max(0);
			}
			let mut guard = 0;
			loop {
				if unsafe { libc::ptrace(libc::PTRACE_SINGLESTEP, self.pid, 0, 0) } != 0 {
					return Err((states, errno_str("PTRACE_SINGLESTEP")));
				}
				let sig = tryx!(self.wait());
				let regs = tryx!(self.get_regs());
				if sig == libc::SIGTRAP {
					let si = self.siginfo();
					// TRAP_TRACE (2) or TRAP_BRKPT on some kernels for single-step
					let step = si.map(|s| s.si_code == 2 || s.si_code == 1 || s.si_code == 4).unwrap_or(true);
					if step {
						if rep && regs.rip == ip && guard < 100_000 {
							guard += 1;
							continue;
						}
						let mut st = tryx!(self.capture(c, &regs, &pages, &mut prev, &mut cur));
						if pushf {
							// single-stepping sets TF, and pushf stores it; the program never sees that
							let sp = if c.mode == 16 { SEG16_BASE + (regs.rsp & 0xFFFF) } else if c.mode == 32 { regs.rsp & 0xFFFF_FFFF } else { regs.rsp };
							// ptrace cannot set or clear ID (bit 21) either, so the child keeps whatever an
							// earlier case's POPF left there; store the case's own ID instead
							let mut fixes = vec![(sp + 1, 0xFEu8, 0u8)];
							if pushf_size >= 4 {
								fixes.push((sp + 2, 0xDF, (((c.rflags >> 21) & 1) as u8) << 5));
							}
							for (a, keep, set) in fixes {
								if let Some(pi) = pages.iter().position(|&p| p == a & !0xFFF) {
									let o = pi * PAGE as usize + (a & 0xFFF) as usize;
									let fixed = (prev[o] & keep) | set;
									if fixed != prev[o] {
										tryx!(self.write_mem(a, &[fixed]));
										prev[o] = fixed;
									}
									if fixed == cur_initial_byte(c, a) {
										st.mem.remove(&a);
									} else {
										st.mem.insert(a, fixed);
									}
								}
							}
						}
						states.push(st);
						break;
					}
				}
				let si = self.siginfo();
				let mut st = tryx!(self.capture(c, &regs, &pages, &mut prev, &mut cur));
				st.fault = Some(self.fault_vector(sig, si.as_ref(), x87));
				states.push(st);
				return Ok(states);
			}
		}
		Ok(states)
	}
}

impl Drop for Reference {
	fn drop(&mut self) {
		unsafe {
			libc::kill(self.pid, libc::SIGKILL);
			let mut status = 0;
			libc::waitpid(self.pid, &mut status, 0);
		}
	}
}

thread_local! {
	static TLS_REF: std::cell::RefCell<Option<Reference>> = const { std::cell::RefCell::new(None) };
}

/// Runs a case on this thread's reference child, spawning (or respawning after a crash) it.
pub fn run_on_thread(c: &Case) -> RefOutput {
	TLS_REF.with(|cell| {
		let mut slot = cell.borrow_mut();
		if slot.is_none() {
			match Reference::spawn() {
				Ok(r) => *slot = Some(r),
				Err(e) => return RefOutput { states: Vec::new(), err: Some(e) },
			}
		}
		let out = slot.as_mut().unwrap().run(c);
		if let Some(e) = &out.err {
			if e.contains("exited") || e.contains("waitpid") || e.contains("ESRCH") || e.contains("No such process") {
				*slot = None;
			}
		}
		out
	})
}

/// The byte a case page held before the case ran.
fn cur_initial_byte(c: &Case, a: u64) -> u8 {
	for p in &c.pages {
		if p.addr == a & !0xFFF {
			return p.bytes()[(a & 0xFFF) as usize];
		}
	}
	0
}
