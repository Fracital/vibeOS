// CIL opcode table (ECMA-335 partition III) and the decoder. Operand kinds follow the spec's
// InlineNone / ShortInlineI / InlineTok naming; the table matches src/nt/clr/opcodes.ts.

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Operand {
	None,
	// ShortInlineI (signed byte)
	I8,
	U8Var,
	U16Var,
	I32,
	I64,
	R4,
	R8,
	Br8,
	Br32,
	Tok,
	Switch,
	// unaligned. / no.
	U8,
}

#[derive(Clone, Copy, Debug)]
pub struct OpInfo {
	pub name: &'static str,
	// 0x00..0xff, or 0xfe00 | second byte
	pub code: u16,
	pub operand: Operand,
}

use Operand as K;

const ONE: &[(u8, &str, Operand)] = &[
	(0x00, "nop", K::None),
	(0x01, "break", K::None),
	(0x02, "ldarg.0", K::None),
	(0x03, "ldarg.1", K::None),
	(0x04, "ldarg.2", K::None),
	(0x05, "ldarg.3", K::None),
	(0x06, "ldloc.0", K::None),
	(0x07, "ldloc.1", K::None),
	(0x08, "ldloc.2", K::None),
	(0x09, "ldloc.3", K::None),
	(0x0a, "stloc.0", K::None),
	(0x0b, "stloc.1", K::None),
	(0x0c, "stloc.2", K::None),
	(0x0d, "stloc.3", K::None),
	(0x0e, "ldarg.s", K::U8Var),
	(0x0f, "ldarga.s", K::U8Var),
	(0x10, "starg.s", K::U8Var),
	(0x11, "ldloc.s", K::U8Var),
	(0x12, "ldloca.s", K::U8Var),
	(0x13, "stloc.s", K::U8Var),
	(0x14, "ldnull", K::None),
	(0x15, "ldc.i4.m1", K::None),
	(0x16, "ldc.i4.0", K::None),
	(0x17, "ldc.i4.1", K::None),
	(0x18, "ldc.i4.2", K::None),
	(0x19, "ldc.i4.3", K::None),
	(0x1a, "ldc.i4.4", K::None),
	(0x1b, "ldc.i4.5", K::None),
	(0x1c, "ldc.i4.6", K::None),
	(0x1d, "ldc.i4.7", K::None),
	(0x1e, "ldc.i4.8", K::None),
	(0x1f, "ldc.i4.s", K::I8),
	(0x20, "ldc.i4", K::I32),
	(0x21, "ldc.i8", K::I64),
	(0x22, "ldc.r4", K::R4),
	(0x23, "ldc.r8", K::R8),
	(0x25, "dup", K::None),
	(0x26, "pop", K::None),
	(0x27, "jmp", K::Tok),
	(0x28, "call", K::Tok),
	(0x29, "calli", K::Tok),
	(0x2a, "ret", K::None),
	(0x2b, "br.s", K::Br8),
	(0x2c, "brfalse.s", K::Br8),
	(0x2d, "brtrue.s", K::Br8),
	(0x2e, "beq.s", K::Br8),
	(0x2f, "bge.s", K::Br8),
	(0x30, "bgt.s", K::Br8),
	(0x31, "ble.s", K::Br8),
	(0x32, "blt.s", K::Br8),
	(0x33, "bne.un.s", K::Br8),
	(0x34, "bge.un.s", K::Br8),
	(0x35, "bgt.un.s", K::Br8),
	(0x36, "ble.un.s", K::Br8),
	(0x37, "blt.un.s", K::Br8),
	(0x38, "br", K::Br32),
	(0x39, "brfalse", K::Br32),
	(0x3a, "brtrue", K::Br32),
	(0x3b, "beq", K::Br32),
	(0x3c, "bge", K::Br32),
	(0x3d, "bgt", K::Br32),
	(0x3e, "ble", K::Br32),
	(0x3f, "blt", K::Br32),
	(0x40, "bne.un", K::Br32),
	(0x41, "bge.un", K::Br32),
	(0x42, "bgt.un", K::Br32),
	(0x43, "ble.un", K::Br32),
	(0x44, "blt.un", K::Br32),
	(0x45, "switch", K::Switch),
	(0x46, "ldind.i1", K::None),
	(0x47, "ldind.u1", K::None),
	(0x48, "ldind.i2", K::None),
	(0x49, "ldind.u2", K::None),
	(0x4a, "ldind.i4", K::None),
	(0x4b, "ldind.u4", K::None),
	(0x4c, "ldind.i8", K::None),
	(0x4d, "ldind.i", K::None),
	(0x4e, "ldind.r4", K::None),
	(0x4f, "ldind.r8", K::None),
	(0x50, "ldind.ref", K::None),
	(0x51, "stind.ref", K::None),
	(0x52, "stind.i1", K::None),
	(0x53, "stind.i2", K::None),
	(0x54, "stind.i4", K::None),
	(0x55, "stind.i8", K::None),
	(0x56, "stind.r4", K::None),
	(0x57, "stind.r8", K::None),
	(0x58, "add", K::None),
	(0x59, "sub", K::None),
	(0x5a, "mul", K::None),
	(0x5b, "div", K::None),
	(0x5c, "div.un", K::None),
	(0x5d, "rem", K::None),
	(0x5e, "rem.un", K::None),
	(0x5f, "and", K::None),
	(0x60, "or", K::None),
	(0x61, "xor", K::None),
	(0x62, "shl", K::None),
	(0x63, "shr", K::None),
	(0x64, "shr.un", K::None),
	(0x65, "neg", K::None),
	(0x66, "not", K::None),
	(0x67, "conv.i1", K::None),
	(0x68, "conv.i2", K::None),
	(0x69, "conv.i4", K::None),
	(0x6a, "conv.i8", K::None),
	(0x6b, "conv.r4", K::None),
	(0x6c, "conv.r8", K::None),
	(0x6d, "conv.u4", K::None),
	(0x6e, "conv.u8", K::None),
	(0x6f, "callvirt", K::Tok),
	(0x70, "cpobj", K::Tok),
	(0x71, "ldobj", K::Tok),
	(0x72, "ldstr", K::Tok),
	(0x73, "newobj", K::Tok),
	(0x74, "castclass", K::Tok),
	(0x75, "isinst", K::Tok),
	(0x76, "conv.r.un", K::None),
	(0x79, "unbox", K::Tok),
	(0x7a, "throw", K::None),
	(0x7b, "ldfld", K::Tok),
	(0x7c, "ldflda", K::Tok),
	(0x7d, "stfld", K::Tok),
	(0x7e, "ldsfld", K::Tok),
	(0x7f, "ldsflda", K::Tok),
	(0x80, "stsfld", K::Tok),
	(0x81, "stobj", K::Tok),
	(0x82, "conv.ovf.i1.un", K::None),
	(0x83, "conv.ovf.i2.un", K::None),
	(0x84, "conv.ovf.i4.un", K::None),
	(0x85, "conv.ovf.i8.un", K::None),
	(0x86, "conv.ovf.u1.un", K::None),
	(0x87, "conv.ovf.u2.un", K::None),
	(0x88, "conv.ovf.u4.un", K::None),
	(0x89, "conv.ovf.u8.un", K::None),
	(0x8a, "conv.ovf.i.un", K::None),
	(0x8b, "conv.ovf.u.un", K::None),
	(0x8c, "box", K::Tok),
	(0x8d, "newarr", K::Tok),
	(0x8e, "ldlen", K::None),
	(0x8f, "ldelema", K::Tok),
	(0x90, "ldelem.i1", K::None),
	(0x91, "ldelem.u1", K::None),
	(0x92, "ldelem.i2", K::None),
	(0x93, "ldelem.u2", K::None),
	(0x94, "ldelem.i4", K::None),
	(0x95, "ldelem.u4", K::None),
	(0x96, "ldelem.i8", K::None),
	(0x97, "ldelem.i", K::None),
	(0x98, "ldelem.r4", K::None),
	(0x99, "ldelem.r8", K::None),
	(0x9a, "ldelem.ref", K::None),
	(0x9b, "stelem.i", K::None),
	(0x9c, "stelem.i1", K::None),
	(0x9d, "stelem.i2", K::None),
	(0x9e, "stelem.i4", K::None),
	(0x9f, "stelem.i8", K::None),
	(0xa0, "stelem.r4", K::None),
	(0xa1, "stelem.r8", K::None),
	(0xa2, "stelem.ref", K::None),
	(0xa3, "ldelem", K::Tok),
	(0xa4, "stelem", K::Tok),
	(0xa5, "unbox.any", K::Tok),
	(0xb3, "conv.ovf.i1", K::None),
	(0xb4, "conv.ovf.u1", K::None),
	(0xb5, "conv.ovf.i2", K::None),
	(0xb6, "conv.ovf.u2", K::None),
	(0xb7, "conv.ovf.i4", K::None),
	(0xb8, "conv.ovf.u4", K::None),
	(0xb9, "conv.ovf.i8", K::None),
	(0xba, "conv.ovf.u8", K::None),
	(0xc2, "refanyval", K::Tok),
	(0xc3, "ckfinite", K::None),
	(0xc6, "mkrefany", K::Tok),
	(0xd0, "ldtoken", K::Tok),
	(0xd1, "conv.u2", K::None),
	(0xd2, "conv.u1", K::None),
	(0xd3, "conv.i", K::None),
	(0xd4, "conv.ovf.i", K::None),
	(0xd5, "conv.ovf.u", K::None),
	(0xd6, "add.ovf", K::None),
	(0xd7, "add.ovf.un", K::None),
	(0xd8, "mul.ovf", K::None),
	(0xd9, "mul.ovf.un", K::None),
	(0xda, "sub.ovf", K::None),
	(0xdb, "sub.ovf.un", K::None),
	(0xdc, "endfinally", K::None),
	(0xdd, "leave", K::Br32),
	(0xde, "leave.s", K::Br8),
	(0xdf, "stind.i", K::None),
	(0xe0, "conv.u", K::None),
];

const TWO: &[(u8, &str, Operand)] = &[
	(0x00, "arglist", K::None),
	(0x01, "ceq", K::None),
	(0x02, "cgt", K::None),
	(0x03, "cgt.un", K::None),
	(0x04, "clt", K::None),
	(0x05, "clt.un", K::None),
	(0x06, "ldftn", K::Tok),
	(0x07, "ldvirtftn", K::Tok),
	(0x09, "ldarg", K::U16Var),
	(0x0a, "ldarga", K::U16Var),
	(0x0b, "starg", K::U16Var),
	(0x0c, "ldloc", K::U16Var),
	(0x0d, "ldloca", K::U16Var),
	(0x0e, "stloc", K::U16Var),
	(0x0f, "localloc", K::None),
	(0x11, "endfilter", K::None),
	(0x12, "unaligned.", K::U8),
	(0x13, "volatile.", K::None),
	(0x14, "tail.", K::None),
	(0x15, "initobj", K::Tok),
	(0x16, "constrained.", K::Tok),
	(0x17, "cpblk", K::None),
	(0x18, "initblk", K::None),
	(0x19, "no.", K::U8),
	(0x1a, "rethrow", K::None),
	(0x1c, "sizeof", K::Tok),
	(0x1d, "refanytype", K::None),
	(0x1e, "readonly.", K::None),
];

pub struct Tables {
	pub one: [Option<OpInfo>; 256],
	pub two: [Option<OpInfo>; 256],
}

fn build() -> Tables {
	let mut one = [None; 256];
	let mut two = [None; 256];
	for &(b, name, operand) in ONE {
		one[b as usize] = Some(OpInfo { name, code: b as u16, operand });
	}
	for &(b, name, operand) in TWO {
		two[b as usize] = Some(OpInfo { name, code: 0xfe00 | b as u16, operand });
	}
	Tables { one, two }
}

thread_local! {
	static TABLES: Tables = build();
}

pub fn opcode_count() -> usize {
	ONE.len() + TWO.len()
}

pub fn all_names() -> Vec<&'static str> {
	ONE.iter().chain(TWO.iter()).map(|x| x.1).collect()
}

pub fn by_name(name: &str) -> Option<OpInfo> {
	ONE.iter().map(|&(b, n, o)| OpInfo { name: n, code: b as u16, operand: o }).chain(TWO.iter().map(|&(b, n, o)| OpInfo { name: n, code: 0xfe00 | b as u16, operand: o })).find(|i| i.name == name)
}

#[derive(Clone, Debug, PartialEq)]
pub enum Imm {
	None,
	I(i64),
	R(f64),
	Tok(u32),
	// absolute branch target offset
	Target(u32),
	Switch(Vec<u32>),
}

#[derive(Clone, Debug)]
pub struct Decoded {
	pub offset: u32,
	pub size: u32,
	pub info: OpInfo,
	pub imm: Imm,
}

impl Decoded {
	pub fn int(&self) -> i64 {
		match self.imm {
			Imm::I(v) => v,
			Imm::Tok(t) => t as i64,
			Imm::Target(t) => t as i64,
			_ => 0,
		}
	}

	pub fn tok(&self) -> u32 {
		match self.imm {
			Imm::Tok(t) => t,
			_ => 0,
		}
	}

	pub fn target(&self) -> u32 {
		match self.imm {
			Imm::Target(t) => t,
			_ => 0,
		}
	}
}

fn le(code: &[u8], p: usize, n: usize) -> Result<u64, String> {
	if p + n > code.len() {
		return Err(format!("truncated IL operand at IL_{p:04x}"));
	}
	let mut v = 0u64;
	for i in 0..n {
		v |= (code[p + i] as u64) << (8 * i);
	}
	Ok(v)
}

pub fn decode_il(code: &[u8]) -> Result<Vec<Decoded>, String> {
	TABLES.with(|tb| {
		let mut out = Vec::with_capacity(code.len() / 2);
		let mut p = 0usize;
		while p < code.len() {
			let start = p;
			let b = code[p];
			p += 1;
			let info = if b == 0xfe {
				let b2 = *code.get(p).ok_or_else(|| format!("truncated two-byte opcode at IL_{start:04x}"))?;
				p += 1;
				tb.two[b2 as usize]
			} else {
				tb.one[b as usize]
			};
			let Some(info) = info else { return Err(format!("invalid IL opcode 0x{b:x} at IL_{start:04x}")) };
			let imm = match info.operand {
				K::None => Imm::None,
				K::I8 => {
					let v = le(code, p, 1)? as u8 as i8 as i64;
					p += 1;
					Imm::I(v)
				}
				K::U8 | K::U8Var => {
					let v = le(code, p, 1)? as i64;
					p += 1;
					Imm::I(v)
				}
				K::U16Var => {
					let v = le(code, p, 2)? as i64;
					p += 2;
					Imm::I(v)
				}
				K::I32 => {
					let v = le(code, p, 4)? as u32 as i32 as i64;
					p += 4;
					Imm::I(v)
				}
				K::Tok => {
					let v = le(code, p, 4)? as u32;
					p += 4;
					Imm::Tok(v)
				}
				K::I64 => {
					let v = le(code, p, 8)? as i64;
					p += 8;
					Imm::I(v)
				}
				K::R4 => {
					let v = f32::from_bits(le(code, p, 4)? as u32) as f64;
					p += 4;
					Imm::R(v)
				}
				K::R8 => {
					let v = f64::from_bits(le(code, p, 8)?);
					p += 8;
					Imm::R(v)
				}
				K::Br8 => {
					let d = le(code, p, 1)? as u8 as i8 as i64;
					p += 1;
					Imm::Target((p as i64 + d) as u32)
				}
				K::Br32 => {
					let d = le(code, p, 4)? as u32 as i32 as i64;
					p += 4;
					Imm::Target((p as i64 + d) as u32)
				}
				K::Switch => {
					let n = le(code, p, 4)? as usize;
					p += 4;
					let end = p + n * 4;
					let mut targets = Vec::with_capacity(n);
					for i in 0..n {
						let d = le(code, p + i * 4, 4)? as u32 as i32 as i64;
						targets.push((end as i64 + d) as u32);
					}
					p = end;
					Imm::Switch(targets)
				}
			};
			out.push(Decoded { offset: start as u32, size: (p - start) as u32, info, imm });
		}
		Ok(out)
	})
}
