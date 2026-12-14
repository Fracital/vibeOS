//! Comprehensive ISA coverage and regression tests for vibe-cpu:
//! - Exhaustive 16/32/64-bit opcode sweep verifying zero unimplemented advertised instructions
//! - Semantic tests for VMASKMOVDQU, WBNOINVD, unadvertised-extension plain #UD,
//!   PCMPISTRI, PCMPESTRI, PSHUFB, PBLENDVB, PMOVSX/PMOVZX, POPCNT/LZCNT/TZCNT,
//!   CRC32, ENDBR64/ENDBR32, 0F 1F multi-byte NOPs, CMPXCHG16B, RDTSCP, XGETBV.

use std::collections::BTreeMap;

use iced_x86::{Code, Decoder, DecoderOptions};
use vibe_cpu::{vector, Bus, Cpu, Mode, Segment, CS, DS, ES, FS, GS, SS};

struct FlatBus {
	mem: Vec<u8>,
}

impl FlatBus {
	fn new(size: usize) -> Self {
		Self { mem: vec![0; size] }
	}
}

impl Bus for FlatBus {
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		let mask = self.mem.len() - 1;
		let a = (addr as usize) & mask;
		for (i, b) in buf.iter_mut().enumerate() {
			*b = self.mem[(a + i) & mask];
		}
		true
	}
	fn write(&mut self, addr: u64, data: &[u8]) -> bool {
		let mask = self.mem.len() - 1;
		let a = (addr as usize) & mask;
		for (i, &b) in data.iter().enumerate() {
			self.mem[(a + i) & mask] = b;
		}
		true
	}
}

fn new_cpu(mode: Mode, cpl: u8) -> Cpu {
	let mut cpu = Cpu::new(mode);
	if mode == Mode::Bits32 {
		for s in [ES, CS, SS, DS, FS, GS] {
			cpu.seg[s] = Segment { selector: 0x23, base: 0, limit: 0xFFFF_FFFF, big: true };
		}
	}
	cpu.sys.cr0 = 0x0005_0033; // PE, MP, ET, NE, WP, AM, no PG
	cpu.sys.cr4 = (1 << 9) | (1 << 10) | (1 << 16) | (1 << 18); // OSFXSR | OSXMMEXCPT | FSGSBASE | OSXSAVE
	cpu.sys.xcr0 = 7;
	cpu.sys.cpl = cpl;
	cpu.sys.efer = (1 << 0) | (1 << 8) | (1 << 10); // SCE | LME | LMA
	cpu.rip = 0x1000;
	cpu
}

fn step_one(cpu: &mut Cpu, bus: &mut FlatBus, bytes: &[u8]) -> Result<(), vibe_cpu::Fault> {
	let ip = cpu.rip as usize;
	bus.mem[ip..ip + bytes.len()].copy_from_slice(bytes);
	cpu.step(bus)
}

#[test]
fn exhaustive_isa_sweep_has_no_unimplemented_opcodes() {
	let mut bus = FlatBus::new(1 << 20);
	let prefixes: &[Option<u8>] = &[None, Some(0x66), Some(0xF2), Some(0xF3)];
	let maps: &[&[u8]] = &[&[0x0F], &[0x0F, 0x38], &[0x0F, 0x3A]];

	for mode in [Mode::Bits16, Mode::Bits32, Mode::Bits64] {
		let mut seen: BTreeMap<Code, bool> = BTreeMap::new();
		let mut unimp: Vec<String> = Vec::new();
		let mut buf = [0u8; 15];

		let check = |bytes: &[u8], seen: &mut BTreeMap<Code, bool>, unimp: &mut Vec<String>, bus: &mut FlatBus| {
			let mut dec = Decoder::with_ip(mode.bitness(), bytes, 0x1000, DecoderOptions::NONE);
			let ins = dec.decode();
			if ins.is_invalid() || seen.contains_key(&ins.code()) {
				return;
			}
			seen.insert(ins.code(), true);
			let mut cpu = new_cpu(mode, 0);
			for g in cpu.gpr.iter_mut() {
				*g = 0x10000;
			}
			let len = ins.len();
			bus.mem[0x1000..0x1000 + len].copy_from_slice(&bytes[..len]);
			if let Err(f) = cpu.step(bus) {
				if f.unimplemented {
					let hex = bytes[..len].iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(" ");
					unimp.push(format!("{:?} [{hex}] {:?}", ins.code(), ins.cpuid_features()));
				}
			}
		};

		// 1-byte opcodes (all 256 modrm for x87 D8..DF)
		for &pfx in prefixes {
			for op in 0u8..=255 {
				if matches!(op, 0x0F | 0x26 | 0x2E | 0x36 | 0x3E | 0x64 | 0x65 | 0x66 | 0x67 | 0xF0 | 0xF2 | 0xF3) {
					continue;
				}
				let modrms: Vec<u8> = if (0xD8..=0xDF).contains(&op) && pfx.is_none() {
					(0u8..=255).collect()
				} else {
					vec![0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0xC0, 0xC8, 0xD0, 0xD8, 0xE0, 0xE8, 0xF0, 0xF8]
				};
				for &rex in if mode == Mode::Bits64 { [0x00, 0x48].as_slice() } else { [0x00].as_slice() } {
					for &modrm in &modrms {
						buf.fill(0);
						let mut i = 0;
						if let Some(p) = pfx {
							buf[i] = p;
							i += 1;
						}
						if rex != 0 {
							buf[i] = rex;
							i += 1;
						}
						buf[i] = op;
						buf[i + 1] = modrm;
						check(&buf, &mut seen, &mut unimp, &mut bus);
					}
				}
			}
		}

		// 2-byte 0F xx and 3-byte 0F 38 xx / 0F 3A xx
		for &pfx in prefixes {
			for &map in maps {
				for op in 0u8..=255 {
					if map.len() == 1 && matches!(op, 0x38 | 0x3A) {
						continue;
					}
					let modrms: Vec<u8> = if map.len() == 1 && matches!(op, 0x01 | 0x1E | 0xAE | 0xC7) {
						(0u8..=255).collect()
					} else {
						vec![0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0xC0, 0xC8, 0xD0, 0xD8, 0xE0, 0xE8, 0xF0, 0xF8]
					};
					for &rex in if mode == Mode::Bits64 { [0x00, 0x48].as_slice() } else { [0x00].as_slice() } {
						for &modrm in &modrms {
							buf.fill(0);
							let mut i = 0;
							if let Some(p) = pfx {
								buf[i] = p;
								i += 1;
							}
							if rex != 0 {
								buf[i] = rex;
								i += 1;
							}
							buf[i..i + map.len()].copy_from_slice(map);
							i += map.len();
							buf[i] = op;
							buf[i + 1] = modrm;
							check(&buf, &mut seen, &mut unimp, &mut bus);
						}
					}
				}
			}
		}

		// VEX 3-byte (C4) across maps 1..=3, pp 0..=3, L 0..=1, W 0..=1, vvvv in {0xF, 0xE}
		if mode != Mode::Bits16 {
			for mmmmm in 1u8..=3 {
				for pp in 0u8..=3 {
					for l in 0u8..=1 {
						for w in 0u8..=1 {
							for vvvv in [0xFu8, 0xEu8] {
								for op in 0u8..=255 {
									let b1 = 0xE0 | mmmmm;
									let b2 = (w << 7) | (vvvv << 3) | (l << 2) | pp;
									for modrm in [0x00u8, 0x04, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0xC2, 0xCA, 0xD2, 0xDA, 0xE2, 0xEA, 0xF2, 0xFA] {
										buf.fill(0);
										buf[0] = 0xC4;
										buf[1] = b1;
										buf[2] = b2;
										buf[3] = op;
										buf[4] = modrm;
										if modrm == 0x04 {
											buf[5] = 0x10;
										}
										check(&buf, &mut seen, &mut unimp, &mut bus);
									}
								}
							}
						}
					}
				}
			}
		}

		assert!(unimp.is_empty(), "mode {mode:?} had {} unimplemented opcodes:\n{}", unimp.len(), unimp.join("\n"));
	}
}

#[test]
fn hintable_nops_and_mpx_do_not_ud() {
	let mut bus = FlatBus::new(1 << 20);
	let cases: &[(&str, &[u8])] = &[
		// MPX BND* (0F 1A / 0F 1B) are architectural NOPs on CPUs without MPX
		("bndmk", &[0xF3, 0x0F, 0x1B, 0x00]),
		("bndmov_ld", &[0x66, 0x0F, 0x1A, 0x00]),
		("bndmov_st", &[0x66, 0x0F, 0x1B, 0x00]),
		("bndcl", &[0xF3, 0x0F, 0x1A, 0x00]),
		("bndcu", &[0xF2, 0x0F, 0x1A, 0x00]),
		("bndcn", &[0xF2, 0x0F, 0x1B, 0x00]),
		("bndldx", &[0x0F, 0x1A, 0x00]),
		("bndstx", &[0x0F, 0x1B, 0x00]),
		// Multi-byte NOPs in 0F 19..0F 1F
		("nop_0f19", &[0x0F, 0x19, 0x00]),
		("nop_0f1c", &[0x0F, 0x1C, 0x00]),
		("nop_0f1d", &[0x0F, 0x1D, 0x00]),
		("nop_0f1e", &[0x0F, 0x1E, 0x00]),
		("nop_0f1f", &[0x0F, 0x1F, 0x00]),
		("endbr64", &[0xF3, 0x0F, 0x1E, 0xFA]),
		("endbr32", &[0xF3, 0x0F, 0x1E, 0xFB]),
		("rdsspd", &[0xF3, 0x0F, 0x1E, 0xC8]),
	];
	for mode in [Mode::Bits32, Mode::Bits64] {
		for (name, bytes) in cases {
			let mut cpu = new_cpu(mode, 3);
			cpu.gpr[0] = 0x2000;
			let r = step_one(&mut cpu, &mut bus, bytes);
			assert!(r.is_ok(), "mode={mode:?} {name} faulted with {r:?}");
		}
	}
}

#[test]
fn advertised_instructions_never_spurious_ud() {
	use iced_x86::{CpuidFeature, EncodingKind, Mnemonic};
	let is_adv = |f: CpuidFeature| -> bool {
		use CpuidFeature::*;
		matches!(
			f,
			INTEL8086 | INTEL8086_ONLY | INTEL186 | INTEL286 | INTEL286_ONLY | INTEL386 | INTEL386_ONLY | INTEL486
				| MULTIBYTENOP | CPUID | CMOV | CX8 | CMPXCHG16B | TSC | RDTSCP | MSR | SEP | SYSCALL | PAUSE
				| CLFSH | CLFLUSHOPT | FXSR | XSAVE | XSAVEOPT | XSAVEC | XSAVES | FPU | FPU287 | FPU287XL_ONLY
				| FPU387 | FPU387SL_ONLY | MMX | SSE | SSE2 | SSE3 | SSSE3 | SSE4_1 | SSE4_2 | POPCNT | LZCNT
				| MOVBE | BMI1 | BMI2 | ADX | AES | PCLMULQDQ | SHA | AVX | AVX2 | FMA | F16C | RDRAND | RDSEED
				| RDPID | FSGSBASE | INVPCID | SMAP | PREFETCHW | X64 | MONITOR
		)
	};
	let mut bus = FlatBus::new(1 << 20);
	let prefixes: &[Option<u8>] = &[None, Some(0x66), Some(0xF2), Some(0xF3)];
	let maps: &[&[u8]] = &[&[0x0F], &[0x0F, 0x38], &[0x0F, 0x3A]];
	let mut spurious: Vec<String> = Vec::new();
	for mode in [Mode::Bits32, Mode::Bits64] {
		let mut seen: BTreeMap<Code, bool> = BTreeMap::new();
		let mut buf = [0u8; 15];
		let mut check = |bytes: &[u8]| {
			let mut dec = Decoder::with_ip(mode.bitness(), bytes, 0x1000, DecoderOptions::NONE);
			let ins = dec.decode();
			if ins.is_invalid() || seen.contains_key(&ins.code()) {
				return;
			}
			if matches!(ins.encoding(), EncodingKind::EVEX | EncodingKind::XOP | EncodingKind::D3NOW) {
				return;
			}
			if !ins.cpuid_features().iter().all(|&f| is_adv(f)) {
				return;
			}
			// Skip architectural #UD instructions
			if matches!(
				ins.mnemonic(),
				Mnemonic::Ud0 | Mnemonic::Ud1 | Mnemonic::Ud2
					| Mnemonic::Vpgatherdd | Mnemonic::Vpgatherdq | Mnemonic::Vpgatherqd | Mnemonic::Vpgatherqq
					| Mnemonic::Vgatherdps | Mnemonic::Vgatherdpd | Mnemonic::Vgatherqps | Mnemonic::Vgatherqpd
					| Mnemonic::Syscall | Mnemonic::Sysret | Mnemonic::Sysretq | Mnemonic::Swapgs
					| Mnemonic::Rdfsbase | Mnemonic::Rdgsbase | Mnemonic::Wrfsbase | Mnemonic::Wrgsbase
					| Mnemonic::Reservednop | Mnemonic::Mov
			) {
				return;
			}
			seen.insert(ins.code(), true);
			let mut cpu = new_cpu(mode, 0);
			for g in cpu.gpr.iter_mut() {
				*g = 0x10000;
			}
			let len = ins.len();
			bus.mem[0x1000..0x1000 + len].copy_from_slice(&bytes[..len]);
			if let Err(f) = cpu.step(&mut bus) {
				if f.vector == vector::UD {
					let hex = bytes[..len].iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(" ");
					spurious.push(format!("{mode:?} {:?} unimpl={} [{hex}] {:?}", ins.code(), f.unimplemented, ins.cpuid_features()));
				}
			}
		};
		for &pfx in prefixes {
			for &map in maps {
				for op in 0u8..=255 {
					if map.len() == 1 && matches!(op, 0x38 | 0x3A) {
						continue;
					}
					for &rex in if mode == Mode::Bits64 { [0x00, 0x48].as_slice() } else { [0x00].as_slice() } {
						for modrm in [0x00u8, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0xC0, 0xC8, 0xD0, 0xD8, 0xE0, 0xE8, 0xF0, 0xF8] {
							buf.fill(0);
							let mut i = 0;
							if let Some(p) = pfx { buf[i] = p; i += 1; }
							if rex != 0 { buf[i] = rex; i += 1; }
							buf[i..i + map.len()].copy_from_slice(map);
							i += map.len();
							buf[i] = op;
							buf[i + 1] = modrm;
							check(&buf);
						}
					}
				}
			}
		}
		// VEX 2-byte (C5) and 3-byte (C4)
		for pp in 0u8..=3 {
			for l in 0u8..=1 {
				for vvvv in [0xFu8, 0xEu8] {
					for op in 0u8..=255 {
						for modrm in [0x00u8, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0xC2, 0xCA, 0xD2, 0xDA, 0xE2, 0xEA, 0xF2, 0xFA] {
							buf.fill(0);
							buf[0] = 0xC5;
							buf[1] = 0x80 | (vvvv << 3) | (l << 2) | pp;
							buf[2] = op;
							buf[3] = modrm;
							check(&buf);
						}
					}
				}
			}
		}
		for mmmmm in 1u8..=3 {
			for pp in 0u8..=3 {
				for l in 0u8..=1 {
					for w in 0u8..=1 {
						for vvvv in [0xFu8, 0xEu8] {
							for op in 0u8..=255 {
								for modrm in [0x00u8, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0xC2, 0xCA, 0xD2, 0xDA, 0xE2, 0xEA, 0xF2, 0xFA] {
									buf.fill(0);
									buf[0] = 0xC4;
									buf[1] = 0xE0 | mmmmm;
									buf[2] = (w << 7) | (vvvv << 3) | (l << 2) | pp;
									buf[3] = op;
									buf[4] = modrm;
									check(&buf);
								}
							}
						}
					}
				}
			}
		}
	}
	assert!(spurious.is_empty(), "found {} spurious #UD on advertised instructions:\n{}", spurious.len(), spurious.join("\n"));
}

#[test]
fn vmaskmovdqu_writes_masked_bytes_only() {
	for mode in [Mode::Bits32, Mode::Bits64] {
		let mut bus = FlatBus::new(1 << 20);
		let mut cpu = new_cpu(mode, 3);
		cpu.gpr[7] = 0x2000; // RDI / EDI
		bus.mem[0x2000..0x2010].fill(0xAA);
		let src: [u8; 16] = [0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F];
		let msk: [u8; 16] = [0x80, 0x00, 0xFF, 0x7F, 0x80, 0x00, 0x00, 0x80, 0x01, 0x80, 0x00, 0x00, 0xFF, 0x00, 0x00, 0x80];
		cpu.fpu.xmm[1] = u128::from_le_bytes(src);
		cpu.fpu.xmm[2] = u128::from_le_bytes(msk);
		// C5 F9 F7 CA = vmaskmovdqu xmm1, xmm2
		step_one(&mut cpu, &mut bus, &[0xC5, 0xF9, 0xF7, 0xCA]).unwrap();
		for i in 0..16 {
			let expected = if msk[i] & 0x80 != 0 { src[i] } else { 0xAA };
			assert_eq!(bus.mem[0x2000 + i], expected, "mode={mode:?} byte {i}");
		}
	}
}

#[test]
fn wbnoinvd_matches_wbinvd_privilege() {
	let mut bus = FlatBus::new(1 << 20);
	let mut cpu0 = new_cpu(Mode::Bits64, 0);
	assert!(step_one(&mut cpu0, &mut bus, &[0xF3, 0x0F, 0x09]).is_ok());

	let mut cpu3 = new_cpu(Mode::Bits64, 3);
	let err = step_one(&mut cpu3, &mut bus, &[0xF3, 0x0F, 0x09]).unwrap_err();
	assert_eq!(err.vector, vector::GP);
	assert!(!err.unimplemented);
}

#[test]
fn unadvertised_extensions_raise_plain_ud_not_unimplemented() {
	let mut bus = FlatBus::new(1 << 20);
	let cases: &[(&str, &[u8])] = &[
		("xtest", &[0x0F, 0x01, 0xD6]),
		("xbegin", &[0xC7, 0xF8, 0x00, 0x00, 0x00, 0x00]),
		("rdpkru", &[0x0F, 0x01, 0xEE]),
		("vgf2p8mulb_avx", &[0xC4, 0xE2, 0x71, 0xCF, 0xC0]),
		("vaesenc_ymm", &[0xC4, 0xE2, 0x75, 0xDC, 0xC8]),
	];
	for (name, bytes) in cases {
		let mut cpu = new_cpu(Mode::Bits64, 3);
		let err = step_one(&mut cpu, &mut bus, bytes).unwrap_err();
		assert_eq!(err.vector, vector::UD, "{name} should raise #UD");
		assert!(!err.unimplemented, "{name} should be plain #UD, not unimplemented");
	}
}

#[test]
fn sse42_ssse3_cet_bmi_and_system_instructions() {
	let mut bus = FlatBus::new(1 << 20);
	let mut cpu = new_cpu(Mode::Bits64, 3);

	// ENDBR64 (F3 0F 1E FA) and ENDBR32 (F3 0F 1E FB) and 0F 1F multi-byte NOPs
	step_one(&mut cpu, &mut bus, &[0xF3, 0x0F, 0x1E, 0xFA]).unwrap();
	step_one(&mut cpu, &mut bus, &[0xF3, 0x0F, 0x1E, 0xFB]).unwrap();
	step_one(&mut cpu, &mut bus, &[0x0F, 0x1F, 0x44, 0x00, 0x00]).unwrap();
	step_one(&mut cpu, &mut bus, &[0x66, 0x0F, 0x1F, 0x84, 0x00, 0x00, 0x00, 0x00, 0x00]).unwrap();

	// PSHUFB xmm0, xmm1 (66 0F 38 00 C1)
	cpu.fpu.xmm[0] = u128::from_le_bytes(*b"0123456789abcdef");
	cpu.fpu.xmm[1] = u128::from_le_bytes([15, 14, 13, 12, 0x80, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0x80]);
	step_one(&mut cpu, &mut bus, &[0x66, 0x0F, 0x38, 0x00, 0xC1]).unwrap();
	assert_eq!(cpu.fpu.xmm[0].to_le_bytes(), [b'f', b'e', b'd', b'c', 0, b'0', b'1', b'2', b'3', b'4', b'5', b'6', b'7', b'8', b'9', 0]);

	// PBLENDVB xmm1, xmm2, xmm0 (66 0F 38 10 CA)
	cpu.fpu.xmm[1] = 0x1111_1111_1111_1111_1111_1111_1111_1111;
	cpu.fpu.xmm[2] = 0x2222_2222_2222_2222_2222_2222_2222_2222;
	cpu.fpu.xmm[0] = u128::from_le_bytes([0x80, 0, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x80]);
	step_one(&mut cpu, &mut bus, &[0x66, 0x0F, 0x38, 0x10, 0xCA]).unwrap();
	let b = cpu.fpu.xmm[1].to_le_bytes();
	assert_eq!((b[0], b[1], b[2], b[15]), (0x22, 0x11, 0x22, 0x22));

	// PMOVSXBW xmm0, xmm1 (66 0F 38 20 C1) and PMOVZXBD xmm0, xmm1 (66 0F 38 31 C1)
	cpu.fpu.xmm[1] = 0x0000_0000_0000_0000_0000_0000_0000_FE02;
	step_one(&mut cpu, &mut bus, &[0x66, 0x0F, 0x38, 0x20, 0xC1]).unwrap();
	assert_eq!(cpu.fpu.xmm[0] as u32, 0xFFFE_0002);
	step_one(&mut cpu, &mut bus, &[0x66, 0x0F, 0x38, 0x31, 0xC1]).unwrap();
	assert_eq!(cpu.fpu.xmm[0] as u64, 0x0000_00FE_0000_0002);

	// PCMPISTRI xmm0, xmm1, 0x08 (equal each, unsigned bytes: find first NUL -> strlen!)
	cpu.fpu.xmm[0] = 0; // searching for 0x00
	cpu.fpu.xmm[1] = u128::from_le_bytes(*b"hello\0world12345");
	step_one(&mut cpu, &mut bus, &[0x66, 0x0F, 0x3A, 0x63, 0xC1, 0x08]).unwrap();
	assert_eq!(cpu.gpr[1], 5); // RCX = index 5

	// PCMPESTRI xmm0, xmm1, 0x08 (explicit lengths RAX=3, RDX=16)
	cpu.fpu.xmm[0] = u128::from_le_bytes(*b"abc\0\0\0\0\0\0\0\0\0\0\0\0\0");
	cpu.fpu.xmm[1] = u128::from_le_bytes(*b"abXdefghijklmnop");
	cpu.gpr[0] = 3; // EAX
	cpu.gpr[2] = 16; // EDX
	// imm8 = 0x18 (equal each + negative polarity -> first mismatch!)
	step_one(&mut cpu, &mut bus, &[0x66, 0x0F, 0x3A, 0x61, 0xC1, 0x18]).unwrap();
	assert_eq!(cpu.gpr[1], 2);

	// POPCNT, LZCNT, TZCNT
	cpu.gpr[1] = 0x00F0_0000; // ECX
	step_one(&mut cpu, &mut bus, &[0xF3, 0x0F, 0xB8, 0xC1]).unwrap(); // popcnt eax, ecx
	assert_eq!(cpu.gpr[0], 4);
	step_one(&mut cpu, &mut bus, &[0xF3, 0x0F, 0xBD, 0xC1]).unwrap(); // lzcnt eax, ecx
	assert_eq!(cpu.gpr[0], 8);
	step_one(&mut cpu, &mut bus, &[0xF3, 0x0F, 0xBC, 0xC1]).unwrap(); // tzcnt eax, ecx
	assert_eq!(cpu.gpr[0], 20);

	// CRC32 eax, cl (F2 0F 38 F0 C1)
	cpu.gpr[0] = 0;
	cpu.gpr[1] = 0x31;
	step_one(&mut cpu, &mut bus, &[0xF2, 0x0F, 0x38, 0xF0, 0xC1]).unwrap();
	assert_ne!(cpu.gpr[0], 0);

	// CMPXCHG16B [rsi] (48 0F C7 0E)
	cpu.gpr[6] = 0x3000; // RSI (16-byte aligned)
	bus.mem[0x3000..0x3008].copy_from_slice(&0x1122_3344_5566_7788u64.to_le_bytes());
	bus.mem[0x3008..0x3010].copy_from_slice(&0x99AA_BBCC_DDEE_FF00u64.to_le_bytes());
	cpu.gpr[0] = 0x1122_3344_5566_7788; // RAX
	cpu.gpr[2] = 0x99AA_BBCC_DDEE_FF00; // RDX
	cpu.gpr[3] = 0xDEAD_BEEF_CAFE_BABE; // RBX
	cpu.gpr[1] = 0x0123_4567_89AB_CDEF; // RCX
	step_one(&mut cpu, &mut bus, &[0x48, 0x0F, 0xC7, 0x0E]).unwrap();
	assert_ne!(cpu.rflags & 0x40, 0); // ZF=1
	assert_eq!(u64::from_le_bytes(bus.mem[0x3000..0x3008].try_into().unwrap()), 0xDEAD_BEEF_CAFE_BABE);
	assert_eq!(u64::from_le_bytes(bus.mem[0x3008..0x3010].try_into().unwrap()), 0x0123_4567_89AB_CDEF);

	// RDTSCP (0F 01 F9) and XGETBV (0F 01 D0)
	step_one(&mut cpu, &mut bus, &[0x0F, 0x01, 0xF9]).unwrap();
	cpu.gpr[1] = 0; // ECX=0
	step_one(&mut cpu, &mut bus, &[0x0F, 0x01, 0xD0]).unwrap();
	assert_eq!(cpu.gpr[0], 7);
	assert_eq!(cpu.gpr[2], 0);
}
