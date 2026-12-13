//! Ring 3 `#UD` illegal instruction guard and fallback emulator.
//!
//! When user-mode code (`CS & 3 == 3`) hits `#UD` (vector 6), `UdInterceptor` inspects the
//! faulting instruction bytes at guest linear `CS:RIP` before vector 6 is delivered to the
//! guest IDT. Modern Windows 10/11 user-mode binaries (`dwm.exe`, `explorer.exe`,
//! `d3d11.dll`, `ucrtbase.dll`) emit newer ISA hints and scalar extensions (`ENDBR64`,
//! `ENDBR32`, `PREFETCHW`, `CLFLUSHOPT`, `CLWB`, `RDTSCP`, `XGETBV`, `RDRAND`, `RDSEED`,
//! `LFENCE`, `MFENCE`, `SFENCE`, `POPCNT`, `TZCNT`, `LZCNT`, `XSAVEOPT`, `XSAVEC`,
//! `MOVDIRI`, `WAITPKG`, multi-byte `NOP`). Emulating them in-place prevents spurious
//! `0xC000001D` (`STATUS_ILLEGAL_INSTRUCTION`) crashes in guest processes.
//!
//! Set `VIBE_LOG_UD=1` to log intercepted and forwarded Ring 3 `#UD` faults to stderr.

use vibe_cpu::{flags, Bus, Cpu, Mode, CS, DS, ES, FS, GS, SS};

const RAX: usize = 0;
const RCX: usize = 1;
const RDX: usize = 2;
const RBX: usize = 3;
const RSP: usize = 4;
const RBP: usize = 5;
const RSI: usize = 6;
const RDI: usize = 7;

const IA32_TSC_AUX: u32 = 0xC000_0103;
const MAX_RECORD_HISTORY: usize = 32;

/// Record of an intercepted or forwarded Ring 3 `#UD` instruction.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UdRecord {
	pub rip: u64,
	pub cs: u16,
	pub mnemonic: &'static str,
	pub bytes: Vec<u8>,
}

/// Snapshot of Ring 3 `#UD` interceptor counters for telemetry and tests.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UdInterceptTelemetry {
	pub ud_intercepted_count: u64,
	pub ud_forwarded_count: u64,
	pub last_intercepted: Vec<UdRecord>,
	pub last_forwarded: Vec<UdRecord>,
}

/// Stateful Ring 3 `#UD` guard attached to a [`crate::Machine`].
#[derive(Clone, Debug)]
pub struct UdInterceptor {
	pub ud_intercepted_count: u64,
	pub ud_forwarded_count: u64,
	last_intercepted: Vec<UdRecord>,
	last_forwarded: Vec<UdRecord>,
	log_enabled: bool,
	rng_state: u64,
}

impl Default for UdInterceptor {
	fn default() -> Self {
		Self::new()
	}
}

impl UdInterceptor {
	pub fn new() -> Self {
		let log_enabled = env_log_ud();
		Self::with_logging(log_enabled)
	}

	pub fn with_logging(log_enabled: bool) -> Self {
		Self {
			ud_intercepted_count: 0,
			ud_forwarded_count: 0,
			last_intercepted: Vec::new(),
			last_forwarded: Vec::new(),
			log_enabled,
			rng_state: 0x9E37_79B9_7F4A_7C15,
		}
	}

	pub fn telemetry(&self) -> UdInterceptTelemetry {
		UdInterceptTelemetry {
			ud_intercepted_count: self.ud_intercepted_count,
			ud_forwarded_count: self.ud_forwarded_count,
			last_intercepted: self.last_intercepted.clone(),
			last_forwarded: self.last_forwarded.clone(),
		}
	}

	pub fn last_intercepted_opcodes(&self) -> &[UdRecord] {
		&self.last_intercepted
	}

	pub fn last_forwarded_opcodes(&self) -> &[UdRecord] {
		&self.last_forwarded
	}

	/// Inspects a Ring 3 `#UD` fault at `CS:RIP` before vector 6 is delivered to the guest IDT.
	/// Returns `true` if the instruction was emulated in-place (with `RIP` advanced), or `false`
	/// if the `#UD` must be forwarded to the guest IDT.
	pub fn try_handle<B: Bus>(&mut self, cpu: &mut Cpu, bus: &mut B) -> bool {
		// Never intercept real mode, V86 mode (NTVDM/DOS), or Ring 0-2 faults.
		// In V86 mode CS is a 16-bit real-mode paragraph segment, not a protected-mode selector.
		if !cpu.sys.protected() || (cpu.rflags & vibe_cpu::system::FLAG_VM) != 0 {
			return false;
		}
		let cs = cpu.seg[CS].selector;
		if cpu.sys.cpl != 3 || (cs & 3) != 3 {
			return false;
		}
		let rip = cpu.rip;
		let lin = code_linear(cpu);
		let mut buf = [0u8; 15];
		let avail = fetch_code_bytes(cpu, bus, lin, &mut buf);
		if avail == 0 {
			self.record_forwarded(cs, rip, &[], "unreadable");
			return false;
		}

		match self.decode_and_emulate(cpu, bus, &buf[..avail]) {
			Some((mnemonic, inst_len)) => {
				advance_rip(cpu, inst_len);
				self.record_intercepted(cs, rip, &buf[..inst_len], mnemonic);
				true
			}
			None => {
				let preview = avail.min(8);
				self.record_forwarded(cs, rip, &buf[..preview], "unhandled");
				false
			}
		}
	}

	fn record_intercepted(&mut self, cs: u16, rip: u64, bytes: &[u8], mnemonic: &'static str) {
		self.ud_intercepted_count += 1;
		if self.log_enabled {
			log_ud("intercepted", cs, rip, mnemonic, bytes);
		}
		push_bounded(
			&mut self.last_intercepted,
			UdRecord { rip, cs, mnemonic, bytes: bytes.to_vec() },
		);
	}

	fn record_forwarded(&mut self, cs: u16, rip: u64, bytes: &[u8], mnemonic: &'static str) {
		self.ud_forwarded_count += 1;
		if self.log_enabled {
			log_ud("forwarded", cs, rip, mnemonic, bytes);
		}
		push_bounded(
			&mut self.last_forwarded,
			UdRecord { rip, cs, mnemonic, bytes: bytes.to_vec() },
		);
	}

	fn next_entropy(&mut self, cpu: &Cpu, salt: u64) -> u64 {
		let mut z = self
			.rng_state
			.wrapping_add(0x9E37_79B9_7F4A_7C15)
			^ cpu.sys.tsc
			^ cpu.sys.icount.rotate_left(13)
			^ cpu.rip.rotate_left(29)
			^ salt;
		self.rng_state = z;
		z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
		z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
		z ^ (z >> 31)
	}

	fn decode_and_emulate<B: Bus>(
		&mut self,
		cpu: &mut Cpu,
		bus: &mut B,
		bytes: &[u8],
	) -> Option<(&'static str, usize)> {
		let p = parse_prefixes(bytes, cpu.mode)?;
		let pos = p.opcode_pos;
		let op0 = *bytes.get(pos)?;

		// PAUSE (F3 90)
		if op0 == 0x90 && p.has_f3 {
			return Some(("PAUSE", pos + 1));
		}

		if op0 != 0x0F {
			return None;
		}
		let op1 = *bytes.get(pos + 1)?;
		let after_op1 = pos + 2;

		match op1 {
			// 0F 01: MONITOR (C8), MWAIT (C9), XGETBV (D0), SERIALIZE (E8), RDTSCP (F9)
			0x01 => {
				let op2 = *bytes.get(after_op1)?;
				match op2 {
					0xC8 => Some(("MONITOR", after_op1 + 1)),
					0xC9 => Some(("MWAIT", after_op1 + 1)),
					0xF9 => {
						let tsc = cpu.sys.tsc.wrapping_add(cpu.sys.icount);
						write_gpr(cpu, RAX, 32, tsc as u32 as u64);
						write_gpr(cpu, RDX, 32, (tsc >> 32) as u32 as u64);
						let aux = cpu
							.sys
							.msrs
							.get(&IA32_TSC_AUX)
							.copied()
							.unwrap_or(cpu.sys.apic_id as u64);
						write_gpr(cpu, RCX, 32, aux as u32 as u64);
						Some(("RDTSCP", after_op1 + 1))
					}
					0xD0 => {
						let ecx = cpu.gpr[RCX] as u32;
						if ecx != 0 && ecx != 1 {
							return None;
						}
						// Bit 0 (x87) is architecturally always 1 in XCR0.
						let xcr0 = if cpu.sys.xcr0 == 0 { 1 } else { cpu.sys.xcr0 };
						write_gpr(cpu, RAX, 32, xcr0 as u32 as u64);
						write_gpr(cpu, RDX, 32, (xcr0 >> 32) as u32 as u64);
						Some(("XGETBV", after_op1 + 1))
					}
					0xE8 => Some(("SERIALIZE", after_op1 + 1)),
					_ => None,
				}
			}

			// 0F 0D /r: PREFETCHW (/1), PREFETCHWT1 (/2), and 0F 0D prefetch hints
			0x0D => {
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				let name = match m.reg_field {
					1 => "PREFETCHW",
					2 => "PREFETCHWT1",
					_ => "PREFETCH_HINT",
				};
				Some((name, m.end_pos))
			}

			// 0F 18 /r: PREFETCHNTA/T0/T1/T2 and hint-NOPs
			0x18 => {
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				Some(("PREFETCH", m.end_pos))
			}

			// 0F 19..0F 1D: reserved multi-byte hint-NOPs
			0x19..=0x1D => {
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				Some(("HINT_NOP", m.end_pos))
			}

			// 0F 1E: ENDBR64 (F3 0F 1E FA), ENDBR32 (F3 0F 1E FB), RDSSP/HINT_NOP
			0x1E => {
				let b = *bytes.get(after_op1)?;
				if p.has_f3 && b == 0xFA {
					return Some(("ENDBR64", after_op1 + 1));
				}
				if p.has_f3 && b == 0xFB {
					return Some(("ENDBR32", after_op1 + 1));
				}
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				let name = if p.has_f3 && m.md == 3 && m.reg_field == 1 {
					"RDSSP"
				} else {
					"HINT_NOP"
				};
				Some((name, m.end_pos))
			}

			// 0F 1F /r: multi-byte NOP
			0x1F => {
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				Some(("NOP", m.end_pos))
			}

			// 0F 38 ...: three-byte opcode map
			0x38 => {
				let op2 = *bytes.get(after_op1)?;
				let after_op2 = after_op1 + 1;
				match op2 {
					// MOVDIRI m32/m64, r32/r64 (0F 38 F9 /r, no 66/F2/F3)
					0xF9 if !p.has_66 && !p.has_f2 && !p.has_f3 => {
						let m = decode_modrm(cpu, bytes, after_op2, &p)?;
						let ea = m.mem_linear?;
						let op_size = if cpu.mode == Mode::Bits64 && p.rex_w { 64 } else { 32 };
						let val = cpu.gpr[m.reg];
						if !write_mem_sized(cpu, bus, ea, op_size, val) {
							return None;
						}
						Some(("MOVDIRI", m.end_pos))
					}
					_ => None,
				}
			}

			// 0F AE /r: LFENCE, MFENCE, SFENCE, CLFLUSH, CLFLUSHOPT, CLWB, XSAVE, XSAVEOPT, WAITPKG
			0xAE => {
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				if m.md == 3 {
					match m.reg_field {
						5 if !p.has_66 && !p.has_f2 && !p.has_f3 => Some(("LFENCE", m.end_pos)),
						6 => {
							if p.has_f3 {
								Some(("UMONITOR", m.end_pos))
							} else if p.has_f2 {
								cpu.rflags &= !flags::CF;
								Some(("UMWAIT", m.end_pos))
							} else if p.has_66 {
								cpu.rflags &= !flags::CF;
								Some(("TPAUSE", m.end_pos))
							} else {
								Some(("MFENCE", m.end_pos))
							}
						}
						7 if !p.has_66 && !p.has_f2 && !p.has_f3 => Some(("SFENCE", m.end_pos)),
						_ => None,
					}
				} else {
					let ea = m.mem_linear?;
					match m.reg_field {
						4 if !p.has_66 && !p.has_f2 && !p.has_f3 => {
							write_xsave_header(cpu, bus, ea, false);
							Some(("XSAVE", m.end_pos))
						}
						5 if !p.has_66 && !p.has_f2 && !p.has_f3 => Some(("XRSTOR", m.end_pos)),
						6 => {
							if p.has_66 {
								Some(("CLWB", m.end_pos))
							} else if !p.has_f2 && !p.has_f3 {
								write_xsave_header(cpu, bus, ea, false);
								Some(("XSAVEOPT", m.end_pos))
							} else {
								None
							}
						}
						7 => {
							if p.has_66 {
								Some(("CLFLUSHOPT", m.end_pos))
							} else if !p.has_f2 && !p.has_f3 {
								Some(("CLFLUSH", m.end_pos))
							} else {
								None
							}
						}
						_ => None,
					}
				}
			}

			// F3 0F B8 /r: POPCNT r16/32/64, r/m16/32/64
			0xB8 if p.has_f3 => {
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				let op_size = operand_size(cpu.mode, &p);
				let src = read_rm_sized(cpu, bus, &m, op_size)?;
				let count = src.count_ones() as u64;
				write_gpr(cpu, m.reg, op_size, count);
				cpu.rflags &= !flags::ARITH;
				if src == 0 {
					cpu.rflags |= flags::ZF;
				}
				Some(("POPCNT", m.end_pos))
			}

			// F3 0F BC /r: TZCNT r16/32/64, r/m16/32/64
			0xBC if p.has_f3 => {
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				let op_size = operand_size(cpu.mode, &p);
				let src = read_rm_sized(cpu, bus, &m, op_size)?;
				let count = if src == 0 { op_size as u64 } else { src.trailing_zeros() as u64 };
				write_gpr(cpu, m.reg, op_size, count);
				cpu.rflags &= !flags::ARITH;
				if src == 0 {
					cpu.rflags |= flags::CF;
				}
				if count == 0 {
					cpu.rflags |= flags::ZF;
				}
				Some(("TZCNT", m.end_pos))
			}

			// F3 0F BD /r: LZCNT r16/32/64, r/m16/32/64
			0xBD if p.has_f3 => {
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				let op_size = operand_size(cpu.mode, &p);
				let src = read_rm_sized(cpu, bus, &m, op_size)?;
				let count = if src == 0 {
					op_size as u64
				} else {
					(src.leading_zeros() - (64 - op_size)) as u64
				};
				write_gpr(cpu, m.reg, op_size, count);
				cpu.rflags &= !flags::ARITH;
				if src == 0 {
					cpu.rflags |= flags::CF;
				}
				if count == 0 {
					cpu.rflags |= flags::ZF;
				}
				Some(("LZCNT", m.end_pos))
			}

			// 0F C7 /r: RDRAND (/6 reg), RDSEED (/7 reg), RDPID (F3 /7 reg), XSAVEC (/4 mem)
			0xC7 => {
				let m = decode_modrm(cpu, bytes, after_op1, &p)?;
				if m.md == 3 {
					match m.reg_field {
						6 if !p.has_f2 && !p.has_f3 => {
							let op_size = operand_size(cpu.mode, &p);
							let val = self.next_entropy(cpu, 0x5244_5241_4E44_0001);
							write_gpr(cpu, m.rm_reg, op_size, val);
							cpu.rflags = (cpu.rflags & !flags::ARITH) | flags::CF;
							Some(("RDRAND", m.end_pos))
						}
						7 if p.has_f3 => {
							let op_size = if cpu.mode == Mode::Bits64 { 64 } else { 32 };
							let aux = cpu
								.sys
								.msrs
								.get(&IA32_TSC_AUX)
								.copied()
								.unwrap_or(cpu.sys.apic_id as u64) as u32 as u64;
							write_gpr(cpu, m.rm_reg, op_size, aux);
							Some(("RDPID", m.end_pos))
						}
						7 if !p.has_f2 && !p.has_f3 => {
							let op_size = operand_size(cpu.mode, &p);
							let val = self.next_entropy(cpu, 0x5244_5345_4544_0002);
							write_gpr(cpu, m.rm_reg, op_size, val);
							cpu.rflags = (cpu.rflags & !flags::ARITH) | flags::CF;
							Some(("RDSEED", m.end_pos))
						}
						_ => None,
					}
				} else if m.reg_field == 1 && !p.has_66 && !p.has_f2 && !p.has_f3 {
					let ea = m.mem_linear?;
					if cpu.mode == Mode::Bits64 && p.rex_w {
						let mut raw = [0u8; 16];
						if !cpu.read_linear(bus, ea, &mut raw) {
							return None;
						}
						let mem_lo = u64::from_le_bytes(raw[0..8].try_into().unwrap());
						let mem_hi = u64::from_le_bytes(raw[8..16].try_into().unwrap());
						if cpu.gpr[RAX] == mem_lo && cpu.gpr[RDX] == mem_hi {
							let mut out = [0u8; 16];
							out[0..8].copy_from_slice(&cpu.gpr[RBX].to_le_bytes());
							out[8..16].copy_from_slice(&cpu.gpr[RCX].to_le_bytes());
							if !cpu.write_linear(bus, ea, &out) {
								return None;
							}
							cpu.rflags |= flags::ZF;
						} else {
							cpu.gpr[RAX] = mem_lo;
							cpu.gpr[RDX] = mem_hi;
							cpu.rflags &= !flags::ZF;
						}
						Some(("CMPXCHG16B", m.end_pos))
					} else {
						let mut raw = [0u8; 8];
						if !cpu.read_linear(bus, ea, &mut raw) {
							return None;
						}
						let mem_lo = u32::from_le_bytes(raw[0..4].try_into().unwrap());
						let mem_hi = u32::from_le_bytes(raw[4..8].try_into().unwrap());
						if (cpu.gpr[RAX] as u32) == mem_lo && (cpu.gpr[RDX] as u32) == mem_hi {
							let mut out = [0u8; 8];
							out[0..4].copy_from_slice(&(cpu.gpr[RBX] as u32).to_le_bytes());
							out[4..8].copy_from_slice(&(cpu.gpr[RCX] as u32).to_le_bytes());
							if !cpu.write_linear(bus, ea, &out) {
								return None;
							}
							cpu.rflags |= flags::ZF;
						} else {
							write_gpr(cpu, RAX, 32, mem_lo as u64);
							write_gpr(cpu, RDX, 32, mem_hi as u64);
							cpu.rflags &= !flags::ZF;
						}
						Some(("CMPXCHG8B", m.end_pos))
					}
				} else if m.reg_field == 4 && !p.has_66 && !p.has_f2 && !p.has_f3 {
					let ea = m.mem_linear?;
					write_xsave_header(cpu, bus, ea, true);
					Some(("XSAVEC", m.end_pos))
				} else {
					None
				}
			}

			_ => None,
		}
	}
}

struct Prefixes {
	opcode_pos: usize,
	seg_override: Option<usize>,
	has_66: bool,
	has_67: bool,
	has_f2: bool,
	has_f3: bool,
	rex_w: bool,
	rex_r: bool,
	rex_x: bool,
	rex_b: bool,
}

struct ModRm {
	md: u8,
	reg_field: u8,
	reg: usize,
	rm_reg: usize,
	mem_linear: Option<u64>,
	end_pos: usize,
}

fn parse_prefixes(bytes: &[u8], mode: Mode) -> Option<Prefixes> {
	let mut p = Prefixes {
		opcode_pos: 0,
		seg_override: None,
		has_66: false,
		has_67: false,
		has_f2: false,
		has_f3: false,
		rex_w: false,
		rex_r: false,
		rex_x: false,
		rex_b: false,
	};
	let mut pos = 0usize;
	while pos < bytes.len() {
		match bytes[pos] {
			0x26 => p.seg_override = Some(ES),
			0x2E => p.seg_override = Some(CS),
			0x36 => p.seg_override = Some(SS),
			0x3E => p.seg_override = Some(DS),
			0x64 => p.seg_override = Some(FS),
			0x65 => p.seg_override = Some(GS),
			0x66 => p.has_66 = true,
			0x67 => p.has_67 = true,
			0xF0 => {}
			0xF2 => p.has_f2 = true,
			0xF3 => p.has_f3 = true,
			b @ 0x40..=0x4F if mode == Mode::Bits64 => {
				p.rex_w = (b & 0x08) != 0;
				p.rex_r = (b & 0x04) != 0;
				p.rex_x = (b & 0x02) != 0;
				p.rex_b = (b & 0x01) != 0;
			}
			_ => break,
		}
		pos += 1;
	}
	if pos >= bytes.len() {
		return None;
	}
	p.opcode_pos = pos;
	Some(p)
}

fn operand_size(mode: Mode, p: &Prefixes) -> u32 {
	match mode {
		Mode::Bits64 => {
			if p.rex_w {
				64
			} else if p.has_66 {
				16
			} else {
				32
			}
		}
		Mode::Bits32 => {
			if p.has_66 { 16 } else { 32 }
		}
		Mode::Bits16 => {
			if p.has_66 { 32 } else { 16 }
		}
	}
}

fn address_size(mode: Mode, p: &Prefixes) -> u32 {
	match mode {
		Mode::Bits64 => {
			if p.has_67 { 32 } else { 64 }
		}
		Mode::Bits32 => {
			if p.has_67 { 16 } else { 32 }
		}
		Mode::Bits16 => {
			if p.has_67 { 32 } else { 16 }
		}
	}
}

fn decode_modrm(cpu: &Cpu, bytes: &[u8], modrm_pos: usize, p: &Prefixes) -> Option<ModRm> {
	let modrm = *bytes.get(modrm_pos)?;
	let md = modrm >> 6;
	let reg_field = (modrm >> 3) & 7;
	let rm_field = modrm & 7;
	let reg = (reg_field | if p.rex_r { 8 } else { 0 }) as usize;
	let rm_reg = (rm_field | if p.rex_b { 8 } else { 0 }) as usize;
	let mut pos = modrm_pos + 1;

	if md == 3 {
		return Some(ModRm { md, reg_field, reg, rm_reg, mem_linear: None, end_pos: pos });
	}

	let addr_bits = address_size(cpu.mode, p);
	let (offset, default_seg) = if addr_bits == 16 {
		if md == 0 && rm_field == 6 {
			let disp = read_u16_le(bytes, pos)? as u64;
			pos += 2;
			(disp, DS)
		} else {
			let (base, seg) = match rm_field {
				0 => (cpu.gpr[RBX].wrapping_add(cpu.gpr[RSI]), DS),
				1 => (cpu.gpr[RBX].wrapping_add(cpu.gpr[RDI]), DS),
				2 => (cpu.gpr[RBP].wrapping_add(cpu.gpr[RSI]), SS),
				3 => (cpu.gpr[RBP].wrapping_add(cpu.gpr[RDI]), SS),
				4 => (cpu.gpr[RSI], DS),
				5 => (cpu.gpr[RDI], DS),
				6 => (cpu.gpr[RBP], SS),
				7 => (cpu.gpr[RBX], DS),
				_ => unreachable!(),
			};
			let disp: i64 = match md {
				0 => 0,
				1 => {
					let d = *bytes.get(pos)? as i8 as i64;
					pos += 1;
					d
				}
				2 => {
					let d = read_u16_le(bytes, pos)? as i16 as i64;
					pos += 2;
					d
				}
				_ => unreachable!(),
			};
			(base.wrapping_add(disp as u64) & 0xFFFF, seg)
		}
	} else {
		let addr_mask = if addr_bits == 32 { 0xFFFF_FFFF } else { u64::MAX };
		if rm_field == 4 {
			let sib = *bytes.get(pos)?;
			pos += 1;
			let scale = 1u64 << (sib >> 6);
			let index_low = (sib >> 3) & 7;
			let base_low = sib & 7;
			let index_reg = (index_low | if p.rex_x { 8 } else { 0 }) as usize;
			let base_reg = (base_low | if p.rex_b { 8 } else { 0 }) as usize;

			let index_val = if index_reg == RSP {
				0
			} else {
				(cpu.gpr[index_reg] & addr_mask).wrapping_mul(scale)
			};

			if md == 0 && base_low == 5 {
				let disp = read_i32_le(bytes, pos)? as i64 as u64;
				pos += 4;
				(index_val.wrapping_add(disp) & addr_mask, DS)
			} else {
				let base_val = cpu.gpr[base_reg] & addr_mask;
				let disp: i64 = match md {
					0 => 0,
					1 => {
						let d = *bytes.get(pos)? as i8 as i64;
						pos += 1;
						d
					}
					2 => {
						let d = read_i32_le(bytes, pos)? as i64;
						pos += 4;
						d
					}
					_ => unreachable!(),
				};
				let seg = if base_reg == RSP || base_reg == RBP { SS } else { DS };
				(base_val.wrapping_add(index_val).wrapping_add(disp as u64) & addr_mask, seg)
			}
		} else if md == 0 && rm_field == 5 {
			let disp = read_i32_le(bytes, pos)? as i64 as u64;
			pos += 4;
			if cpu.mode == Mode::Bits64 {
				let next_rip = cpu.rip.wrapping_add(pos as u64);
				(next_rip.wrapping_add(disp) & addr_mask, DS)
			} else {
				(disp & addr_mask, DS)
			}
		} else {
			let base_val = cpu.gpr[rm_reg] & addr_mask;
			let disp: i64 = match md {
				0 => 0,
				1 => {
					let d = *bytes.get(pos)? as i8 as i64;
					pos += 1;
					d
				}
				2 => {
					let d = read_i32_le(bytes, pos)? as i64;
					pos += 4;
					d
				}
				_ => unreachable!(),
			};
			let seg = if rm_reg == RBP { SS } else { DS };
			(base_val.wrapping_add(disp as u64) & addr_mask, seg)
		}
	};

	let seg = p.seg_override.unwrap_or(default_seg);
	let linear = match cpu.mode {
		Mode::Bits64 => {
			if seg == FS || seg == GS {
				cpu.seg[seg].base.wrapping_add(offset)
			} else {
				offset
			}
		}
		Mode::Bits32 | Mode::Bits16 => cpu.seg[seg].base.wrapping_add(offset) & 0xFFFF_FFFF,
	};

	Some(ModRm { md, reg_field, reg, rm_reg, mem_linear: Some(linear), end_pos: pos })
}

fn read_u16_le(bytes: &[u8], pos: usize) -> Option<u16> {
	let s = bytes.get(pos..pos + 2)?;
	Some(u16::from_le_bytes([s[0], s[1]]))
}

fn read_i32_le(bytes: &[u8], pos: usize) -> Option<i32> {
	let s = bytes.get(pos..pos + 4)?;
	Some(i32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn code_linear(cpu: &Cpu) -> u64 {
	match cpu.mode {
		Mode::Bits64 => cpu.rip,
		Mode::Bits32 => cpu.seg[CS].base.wrapping_add(cpu.rip & 0xFFFF_FFFF) & 0xFFFF_FFFF,
		Mode::Bits16 => cpu.seg[CS].base.wrapping_add(cpu.rip & 0xFFFF) & 0xFFFF_FFFF,
	}
}

fn advance_rip(cpu: &mut Cpu, len: usize) {
	match cpu.mode {
		Mode::Bits64 => cpu.rip = cpu.rip.wrapping_add(len as u64),
		Mode::Bits32 => cpu.rip = cpu.rip.wrapping_add(len as u64) & 0xFFFF_FFFF,
		Mode::Bits16 => cpu.rip = cpu.rip.wrapping_add(len as u64) & 0xFFFF,
	}
}

fn fetch_code_bytes<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, buf: &mut [u8; 15]) -> usize {
	let first_page = (0x1000 - (lin & 0xFFF) as usize).min(buf.len());
	if !cpu.read_linear(bus, lin, &mut buf[..first_page]) {
		return 0;
	}
	if first_page == buf.len() {
		return buf.len();
	}
	let next_lin = lin.wrapping_add(first_page as u64);
	if cpu.read_linear(bus, next_lin, &mut buf[first_page..]) {
		buf.len()
	} else {
		first_page
	}
}

fn write_gpr(cpu: &mut Cpu, reg: usize, op_size: u32, val: u64) {
	match op_size {
		16 => cpu.gpr[reg] = (cpu.gpr[reg] & !0xFFFF) | (val & 0xFFFF),
		32 => cpu.gpr[reg] = val & 0xFFFF_FFFF,
		64 => cpu.gpr[reg] = val,
		_ => {}
	}
}

fn read_rm_sized<B: Bus>(cpu: &mut Cpu, bus: &mut B, m: &ModRm, op_size: u32) -> Option<u64> {
	let mask = flags::mask(op_size);
	match m.mem_linear {
		None => Some(cpu.gpr[m.rm_reg] & mask),
		Some(ea) => {
			let n = (op_size / 8) as usize;
			let mut raw = [0u8; 8];
			if !cpu.read_linear(bus, ea, &mut raw[..n]) {
				return None;
			}
			Some(u64::from_le_bytes(raw) & mask)
		}
	}
}

fn write_mem_sized<B: Bus>(cpu: &mut Cpu, bus: &mut B, ea: u64, op_size: u32, val: u64) -> bool {
	let n = (op_size / 8) as usize;
	let raw = val.to_le_bytes();
	cpu.write_linear(bus, ea, &raw[..n])
}

/// Writes a minimal valid 64-byte XSAVE header at `ea + 512` (best-effort) so a subsequent
/// `XRSTOR` sees a clean header with `XSTATE_BV = 0`.
fn write_xsave_header<B: Bus>(cpu: &mut Cpu, bus: &mut B, ea: u64, compacted: bool) {
	let mut header = [0u8; 64];
	if compacted {
		// XCOMP_BV bit 63 indicates compacted format.
		header[8..16].copy_from_slice(&(1u64 << 63).to_le_bytes());
	}
	let _ = cpu.write_linear(bus, ea.wrapping_add(512), &header);
}

fn push_bounded(list: &mut Vec<UdRecord>, rec: UdRecord) {
	if list.len() >= MAX_RECORD_HISTORY {
		list.remove(0);
	}
	list.push(rec);
}

fn env_log_ud() -> bool {
	#[cfg(not(target_arch = "wasm32"))]
	{
		std::env::var("VIBE_LOG_UD")
			.map(|v| !v.is_empty() && v != "0")
			.unwrap_or(false)
	}
	#[cfg(target_arch = "wasm32")]
	{
		false
	}
}

fn log_ud(action: &str, cs: u16, rip: u64, mnemonic: &str, bytes: &[u8]) {
	#[cfg(not(target_arch = "wasm32"))]
	{
		let hex: Vec<String> = bytes.iter().map(|b| format!("{:02X}", b)).collect();
		eprintln!(
			"[ud-intercept] {} {} at {:04X}:{:016X} [{}]",
			action,
			mnemonic,
			cs,
			rip,
			hex.join(" ")
		);
	}
	#[cfg(target_arch = "wasm32")]
	{
		let _ = (action, cs, rip, mnemonic, bytes);
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	struct FlatBus {
		mem: Vec<u8>,
	}

	impl FlatBus {
		fn new(size: usize) -> Self {
			Self { mem: vec![0u8; size] }
		}

		fn load(&mut self, addr: u64, data: &[u8]) {
			let start = addr as usize;
			self.mem[start..start + data.len()].copy_from_slice(data);
		}
	}

	impl Bus for FlatBus {
		fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			let start = addr as usize;
			if start.checked_add(buf.len()).map(|e| e <= self.mem.len()).unwrap_or(false) {
				buf.copy_from_slice(&self.mem[start..start + buf.len()]);
				true
			} else {
				false
			}
		}

		fn write(&mut self, addr: u64, data: &[u8]) -> bool {
			let start = addr as usize;
			if start.checked_add(data.len()).map(|e| e <= self.mem.len()).unwrap_or(false) {
				self.mem[start..start + data.len()].copy_from_slice(data);
				true
			} else {
				false
			}
		}
	}

	fn ring3_cpu(mode: Mode, rip: u64) -> Cpu {
		let mut cpu = Cpu::new(mode);
		cpu.seg[CS].selector = 0x33; // CPL 3
		cpu.sys.cpl = 3;
		cpu.rip = rip;
		cpu
	}

	#[test]
	fn emulates_endbr64_and_endbr32() {
		let mut bus = FlatBus::new(0x10000);
		bus.load(0x1000, &[0xF3, 0x0F, 0x1E, 0xFA, 0xF3, 0x0F, 0x1E, 0xFB]);
		let mut cpu = ring3_cpu(Mode::Bits64, 0x1000);
		let mut ud = UdInterceptor::with_logging(false);

		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x1004);
		assert_eq!(ud.ud_intercepted_count, 1);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "ENDBR64");

		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x1008);
		assert_eq!(ud.ud_intercepted_count, 2);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "ENDBR32");
		assert_eq!(ud.ud_forwarded_count, 0);
	}

	#[test]
	fn emulates_prefetchw_and_clflushopt_and_clwb() {
		let mut bus = FlatBus::new(0x10000);
		// PREFETCHW [rax + 0x10]: 0F 0D 48 10 (4 bytes)
		// CLFLUSHOPT [rbx]: 66 0F AE 3B (4 bytes)
		// CLWB [rcx + 0x20]: 66 0F AE 71 20 (5 bytes)
		bus.load(
			0x2000,
			&[
				0x0F, 0x0D, 0x48, 0x10,
				0x66, 0x0F, 0xAE, 0x3B,
				0x66, 0x0F, 0xAE, 0x71, 0x20,
			],
		);
		let mut cpu = ring3_cpu(Mode::Bits64, 0x2000);
		cpu.gpr[RAX] = 0x4000;
		cpu.gpr[RBX] = 0x5000;
		cpu.gpr[RCX] = 0x6000;
		let mut ud = UdInterceptor::with_logging(false);

		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x2004);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "PREFETCHW");

		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x2008);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "CLFLUSHOPT");

		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x200D);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "CLWB");
		assert_eq!(ud.ud_intercepted_count, 3);
	}

	#[test]
	fn emulates_rdtscp_and_xgetbv() {
		let mut bus = FlatBus::new(0x10000);
		// RDTSCP: 0F 01 F9
		// XGETBV: 0F 01 D0
		bus.load(0x1000, &[0x0F, 0x01, 0xF9, 0x0F, 0x01, 0xD0]);
		let mut cpu = ring3_cpu(Mode::Bits64, 0x1000);
		cpu.sys.tsc = 0x0000_0002_1234_5678;
		cpu.sys.icount = 0x10;
		cpu.sys.msrs.insert(IA32_TSC_AUX, 0x42);
		cpu.sys.xcr0 = 0x0000_0000_0000_0007;
		let mut ud = UdInterceptor::with_logging(false);

		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x1003);
		assert_eq!(cpu.gpr[RAX], 0x1234_5688);
		assert_eq!(cpu.gpr[RDX], 0x0000_0002);
		assert_eq!(cpu.gpr[RCX], 0x42);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "RDTSCP");

		cpu.gpr[RCX] = 0;
		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x1006);
		assert_eq!(cpu.gpr[RAX], 7);
		assert_eq!(cpu.gpr[RDX], 0);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "XGETBV");
	}

	#[test]
	fn emulates_rdrand_and_rdseed() {
		let mut bus = FlatBus::new(0x10000);
		// RDRAND rax: 48 0F C7 F0
		// RDSEED rbx: 48 0F C7 FB
		bus.load(0x1000, &[0x48, 0x0F, 0xC7, 0xF0, 0x48, 0x0F, 0xC7, 0xFB]);
		let mut cpu = ring3_cpu(Mode::Bits64, 0x1000);
		cpu.rflags = flags::ZF | flags::OF | flags::SF;
		let mut ud = UdInterceptor::with_logging(false);

		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x1004);
		assert_ne!(cpu.gpr[RAX], 0);
		assert_eq!(cpu.rflags & flags::ARITH, flags::CF);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "RDRAND");

		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x1008);
		assert_ne!(cpu.gpr[RBX], 0);
		assert_ne!(cpu.gpr[RBX], cpu.gpr[RAX]);
		assert_eq!(cpu.rflags & flags::ARITH, flags::CF);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "RDSEED");
	}

	#[test]
	fn emulates_popcnt_tzcnt_lzcnt_reg_and_mem() {
		let mut bus = FlatBus::new(0x10000);
		// POPCNT rax, rbx: F3 48 0F B8 C3
		// TZCNT rcx, rdx:  F3 48 0F BC CA
		// LZCNT rsi, [rdi]: F3 48 0F BD 37
		// TZCNT eax, ebx (zero input -> CF=1, ZF=0, res=32): F3 0F BC C3
		bus.load(
			0x1000,
			&[
				0xF3, 0x48, 0x0F, 0xB8, 0xC3,
				0xF3, 0x48, 0x0F, 0xBC, 0xCA,
				0xF3, 0x48, 0x0F, 0xBD, 0x37,
				0xF3, 0x0F, 0xBC, 0xC3,
			],
		);
		bus.load(0x5000, &0x0010_0000_0000_0000u64.to_le_bytes());

		let mut cpu = ring3_cpu(Mode::Bits64, 0x1000);
		cpu.gpr[RBX] = 0b1011_0100_0000_1111; // 8 ones
		cpu.gpr[RDX] = 0x80; // 7 trailing zeros
		cpu.gpr[RDI] = 0x5000; // 0x0010_0000_0000_0000 -> 11 leading zeros
		let mut ud = UdInterceptor::with_logging(false);

		// POPCNT rax, rbx
		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x1005);
		assert_eq!(cpu.gpr[RAX], 8);
		assert_eq!(cpu.rflags & flags::ZF, 0);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "POPCNT");

		// TZCNT rcx, rdx
		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x100A);
		assert_eq!(cpu.gpr[RCX], 7);
		assert_eq!(cpu.rflags & flags::CF, 0);
		assert_eq!(cpu.rflags & flags::ZF, 0);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "TZCNT");

		// LZCNT rsi, [rdi]
		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x100F);
		assert_eq!(cpu.gpr[RSI], 11);
		assert_eq!(cpu.rflags & flags::CF, 0);
		assert_eq!(cpu.rflags & flags::ZF, 0);
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "LZCNT");

		// TZCNT eax, ebx with ebx = 0
		cpu.gpr[RBX] = 0;
		cpu.gpr[RAX] = 0xFFFF_FFFF_FFFF_FFFF;
		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(cpu.rip, 0x1013);
		assert_eq!(cpu.gpr[RAX], 32); // 32-bit write zero-extends to 64-bit
		assert_eq!(cpu.rflags & flags::CF, flags::CF);
		assert_eq!(cpu.rflags & flags::ZF, 0);
	}

	#[test]
	fn emulates_fences_nop_waitpkg_movdiri_and_xsave() {
		let mut bus = FlatBus::new(0x10000);
		// LFENCE: 0F AE E8
		// MFENCE: 0F AE F0
		// SFENCE: 0F AE F8
		// NOP dword ptr [rax + rax*1 + 0]: 0F 1F 44 00 00
		// MOVDIRI [rsi], rdi: 48 0F 38 F9 3E
		// XSAVEC [rdx]: 0F C7 22
		// TPAUSE rcx: 66 0F AE F1
		bus.load(
			0x1000,
			&[
				0x0F, 0xAE, 0xE8,
				0x0F, 0xAE, 0xF0,
				0x0F, 0xAE, 0xF8,
				0x0F, 0x1F, 0x44, 0x00, 0x00,
				0x48, 0x0F, 0x38, 0xF9, 0x3E,
				0x0F, 0xC7, 0x22,
				0x66, 0x0F, 0xAE, 0xF1,
			],
		);
		let mut cpu = ring3_cpu(Mode::Bits64, 0x1000);
		cpu.gpr[RSI] = 0x4000;
		cpu.gpr[RDI] = 0xDEAD_BEEF_CAFE_BABE;
		cpu.gpr[RDX] = 0x6000;
		cpu.rflags |= flags::CF;
		let mut ud = UdInterceptor::with_logging(false);

		for expected in ["LFENCE", "MFENCE", "SFENCE", "NOP", "MOVDIRI", "XSAVEC", "TPAUSE"] {
			assert!(ud.try_handle(&mut cpu, &mut bus), "failed on {}", expected);
			assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, expected);
		}
		assert_eq!(cpu.rip, 0x101A);
		assert_eq!(
			u64::from_le_bytes(bus.mem[0x4000..0x4008].try_into().unwrap()),
			0xDEAD_BEEF_CAFE_BABE
		);
		// XSAVEC compacted bit 63 set in XCOMP_BV at +520
		assert_eq!(
			u64::from_le_bytes(bus.mem[0x6000 + 520..0x6000 + 528].try_into().unwrap()),
			1u64 << 63
		);
		assert_eq!(cpu.rflags & flags::CF, 0);
	}

	#[test]
	fn ignores_ring0_and_forwards_real_ud2() {
		let mut bus = FlatBus::new(0x10000);
		// UD2: 0F 0B
		bus.load(0x1000, &[0x0F, 0x0B]);
		let mut ud = UdInterceptor::with_logging(false);

		// Ring 0 is never intercepted
		let mut r0 = ring3_cpu(Mode::Bits64, 0x1000);
		r0.seg[CS].selector = 0x10;
		r0.sys.cpl = 0;
		assert!(!ud.try_handle(&mut r0, &mut bus));
		assert_eq!(ud.ud_intercepted_count, 0);
		assert_eq!(ud.ud_forwarded_count, 0);

		// Ring 3 UD2 is forwarded to guest IDT and counted
		let mut r3 = ring3_cpu(Mode::Bits64, 0x1000);
		assert!(!ud.try_handle(&mut r3, &mut bus));
		assert_eq!(r3.rip, 0x1000);
		assert_eq!(ud.ud_intercepted_count, 0);
		assert_eq!(ud.ud_forwarded_count, 1);
		assert!(ud.last_forwarded_opcodes().last().unwrap().bytes.starts_with(&[0x0F, 0x0B]));
	}

	#[test]
	fn never_swallows_ntvdm_bop_or_v86_faults() {
		let mut bus = FlatBus::new(0x10000);
		let mut ud = UdInterceptor::with_logging(false);

		// 1. NTVDM BOP (C4 C4 50) in Ring 3 32-bit and 16-bit protected mode must be forwarded
		bus.load(0x1000, &[0xC4, 0xC4, 0x50]);
		for mode in [Mode::Bits32, Mode::Bits16] {
			let mut cpu = ring3_cpu(mode, 0x1000);
			assert!(!ud.try_handle(&mut cpu, &mut bus));
			assert_eq!(cpu.rip, 0x1000);
			assert_eq!(ud.ud_intercepted_count, 0);
		}
		assert_eq!(ud.ud_forwarded_count, 2);

		// 2. V86 mode (EFLAGS.VM = 1) is never intercepted even if CS ends in 0b11
		bus.load(0x1730, &[0xF3, 0x0F, 0x1E, 0xFA]); // ENDBR64 bytes at CS=0x0073, IP=0x1000
		let mut v86 = Cpu::new(Mode::Bits16);
		v86.rflags |= vibe_cpu::system::FLAG_VM;
		v86.seg[CS].selector = 0x0073; // low 2 bits == 3 by coincidence
		v86.seg[CS].base = 0x0730;
		v86.sys.cpl = 3;
		v86.rip = 0x1000;
		assert!(!ud.try_handle(&mut v86, &mut bus));
		assert_eq!(v86.rip, 0x1000);
		assert_eq!(ud.ud_intercepted_count, 0);

		// 3. ARPL (0x63) and BIOS/DOS HLE trap (FE 38 41) are forwarded
		bus.load(0x2000, &[0x63, 0xC0]);
		bus.load(0x2100, &[0xFE, 0x38, 0x41]);
		let mut r3_arpl = ring3_cpu(Mode::Bits32, 0x2000);
		assert!(!ud.try_handle(&mut r3_arpl, &mut bus));
		assert_eq!(r3_arpl.rip, 0x2000);
		let mut r3_hle = ring3_cpu(Mode::Bits32, 0x2100);
		assert!(!ud.try_handle(&mut r3_hle, &mut bus));
		assert_eq!(r3_hle.rip, 0x2100);
		assert_eq!(ud.ud_intercepted_count, 0);
	}

	#[test]
	fn emulates_cmpxchg16b_xrstor_monitor_mwait() {
		let mut bus = FlatBus::new(0x10000);
		// 48 0F C7 0E : CMPXCHG16B [rsi]
		// 0F AE 2E    : XRSTOR [rsi]
		// 0F 01 C8    : MONITOR
		// 0F 01 C9    : MWAIT
		bus.load(
			0x1000,
			&[
				0x48, 0x0F, 0xC7, 0x0E,
				0x0F, 0xAE, 0x2E,
				0x0F, 0x01, 0xC8,
				0x0F, 0x01, 0xC9,
			],
		);
		bus.mem[0x4000..0x4008].copy_from_slice(&0x1111_2222_3333_4444u64.to_le_bytes());
		bus.mem[0x4008..0x4010].copy_from_slice(&0x5555_6666_7777_8888u64.to_le_bytes());

		let mut cpu = ring3_cpu(Mode::Bits64, 0x1000);
		cpu.gpr[RSI] = 0x4000;
		// Mismatch first: RAX/RDX != mem -> loads mem into RAX/RDX and clears ZF.
		cpu.gpr[RAX] = 0;
		cpu.gpr[RDX] = 0;
		cpu.gpr[RBX] = 0xAAAA_BBBB_CCCC_DDDD;
		cpu.gpr[RCX] = 0x9999_8888_7777_6666;
		cpu.rflags |= flags::ZF;
		let mut ud = UdInterceptor::with_logging(false);
		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, "CMPXCHG16B");
		assert_eq!(cpu.rflags & flags::ZF, 0);
		assert_eq!(cpu.gpr[RAX], 0x1111_2222_3333_4444);
		assert_eq!(cpu.gpr[RDX], 0x5555_6666_7777_8888);

		// Re-run CMPXCHG16B at 0x1000 now that RAX/RDX match -> stores RBX/RCX and sets ZF.
		cpu.rip = 0x1000;
		assert!(ud.try_handle(&mut cpu, &mut bus));
		assert_ne!(cpu.rflags & flags::ZF, 0);
		assert_eq!(
			u64::from_le_bytes(bus.mem[0x4000..0x4008].try_into().unwrap()),
			0xAAAA_BBBB_CCCC_DDDD
		);
		assert_eq!(
			u64::from_le_bytes(bus.mem[0x4008..0x4010].try_into().unwrap()),
			0x9999_8888_7777_6666
		);

		for expected in ["XRSTOR", "MONITOR", "MWAIT"] {
			assert!(ud.try_handle(&mut cpu, &mut bus), "failed on {}", expected);
			assert_eq!(ud.last_intercepted_opcodes().last().unwrap().mnemonic, expected);
		}
		assert_eq!(cpu.rip, 0x100D);
	}
}
