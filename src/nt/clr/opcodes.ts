// CIL opcode table (ECMA-335 partition III). Operand kinds follow the spec's
// InlineNone / ShortInlineI / InlineTok naming so the decoder and the test fixture
// assembler stay in sync with one source of truth.

export type OperandKind =
	| 'none'
	| 'i8' // ShortInlineI / ShortInlineVar
	| 'u8var'
	| 'u16var'
	| 'i32'
	| 'i64'
	| 'r4'
	| 'r8'
	| 'br8'
	| 'br32'
	| 'tok'
	| 'switch'
	| 'u8'; // unaligned.

export interface OpcodeInfo {
	name: string;
	code: number; // 0x00..0xff, or 0xfe00 | second byte
	operand: OperandKind;
}

const ONE: Array<[number, string, OperandKind]> = [
	[0x00, 'nop', 'none'],
	[0x01, 'break', 'none'],
	[0x02, 'ldarg.0', 'none'],
	[0x03, 'ldarg.1', 'none'],
	[0x04, 'ldarg.2', 'none'],
	[0x05, 'ldarg.3', 'none'],
	[0x06, 'ldloc.0', 'none'],
	[0x07, 'ldloc.1', 'none'],
	[0x08, 'ldloc.2', 'none'],
	[0x09, 'ldloc.3', 'none'],
	[0x0a, 'stloc.0', 'none'],
	[0x0b, 'stloc.1', 'none'],
	[0x0c, 'stloc.2', 'none'],
	[0x0d, 'stloc.3', 'none'],
	[0x0e, 'ldarg.s', 'u8var'],
	[0x0f, 'ldarga.s', 'u8var'],
	[0x10, 'starg.s', 'u8var'],
	[0x11, 'ldloc.s', 'u8var'],
	[0x12, 'ldloca.s', 'u8var'],
	[0x13, 'stloc.s', 'u8var'],
	[0x14, 'ldnull', 'none'],
	[0x15, 'ldc.i4.m1', 'none'],
	[0x16, 'ldc.i4.0', 'none'],
	[0x17, 'ldc.i4.1', 'none'],
	[0x18, 'ldc.i4.2', 'none'],
	[0x19, 'ldc.i4.3', 'none'],
	[0x1a, 'ldc.i4.4', 'none'],
	[0x1b, 'ldc.i4.5', 'none'],
	[0x1c, 'ldc.i4.6', 'none'],
	[0x1d, 'ldc.i4.7', 'none'],
	[0x1e, 'ldc.i4.8', 'none'],
	[0x1f, 'ldc.i4.s', 'i8'],
	[0x20, 'ldc.i4', 'i32'],
	[0x21, 'ldc.i8', 'i64'],
	[0x22, 'ldc.r4', 'r4'],
	[0x23, 'ldc.r8', 'r8'],
	[0x25, 'dup', 'none'],
	[0x26, 'pop', 'none'],
	[0x27, 'jmp', 'tok'],
	[0x28, 'call', 'tok'],
	[0x29, 'calli', 'tok'],
	[0x2a, 'ret', 'none'],
	[0x2b, 'br.s', 'br8'],
	[0x2c, 'brfalse.s', 'br8'],
	[0x2d, 'brtrue.s', 'br8'],
	[0x2e, 'beq.s', 'br8'],
	[0x2f, 'bge.s', 'br8'],
	[0x30, 'bgt.s', 'br8'],
	[0x31, 'ble.s', 'br8'],
	[0x32, 'blt.s', 'br8'],
	[0x33, 'bne.un.s', 'br8'],
	[0x34, 'bge.un.s', 'br8'],
	[0x35, 'bgt.un.s', 'br8'],
	[0x36, 'ble.un.s', 'br8'],
	[0x37, 'blt.un.s', 'br8'],
	[0x38, 'br', 'br32'],
	[0x39, 'brfalse', 'br32'],
	[0x3a, 'brtrue', 'br32'],
	[0x3b, 'beq', 'br32'],
	[0x3c, 'bge', 'br32'],
	[0x3d, 'bgt', 'br32'],
	[0x3e, 'ble', 'br32'],
	[0x3f, 'blt', 'br32'],
	[0x40, 'bne.un', 'br32'],
	[0x41, 'bge.un', 'br32'],
	[0x42, 'bgt.un', 'br32'],
	[0x43, 'ble.un', 'br32'],
	[0x44, 'blt.un', 'br32'],
	[0x45, 'switch', 'switch'],
	[0x46, 'ldind.i1', 'none'],
	[0x47, 'ldind.u1', 'none'],
	[0x48, 'ldind.i2', 'none'],
	[0x49, 'ldind.u2', 'none'],
	[0x4a, 'ldind.i4', 'none'],
	[0x4b, 'ldind.u4', 'none'],
	[0x4c, 'ldind.i8', 'none'],
	[0x4d, 'ldind.i', 'none'],
	[0x4e, 'ldind.r4', 'none'],
	[0x4f, 'ldind.r8', 'none'],
	[0x50, 'ldind.ref', 'none'],
	[0x51, 'stind.ref', 'none'],
	[0x52, 'stind.i1', 'none'],
	[0x53, 'stind.i2', 'none'],
	[0x54, 'stind.i4', 'none'],
	[0x55, 'stind.i8', 'none'],
	[0x56, 'stind.r4', 'none'],
	[0x57, 'stind.r8', 'none'],
	[0x58, 'add', 'none'],
	[0x59, 'sub', 'none'],
	[0x5a, 'mul', 'none'],
	[0x5b, 'div', 'none'],
	[0x5c, 'div.un', 'none'],
	[0x5d, 'rem', 'none'],
	[0x5e, 'rem.un', 'none'],
	[0x5f, 'and', 'none'],
	[0x60, 'or', 'none'],
	[0x61, 'xor', 'none'],
	[0x62, 'shl', 'none'],
	[0x63, 'shr', 'none'],
	[0x64, 'shr.un', 'none'],
	[0x65, 'neg', 'none'],
	[0x66, 'not', 'none'],
	[0x67, 'conv.i1', 'none'],
	[0x68, 'conv.i2', 'none'],
	[0x69, 'conv.i4', 'none'],
	[0x6a, 'conv.i8', 'none'],
	[0x6b, 'conv.r4', 'none'],
	[0x6c, 'conv.r8', 'none'],
	[0x6d, 'conv.u4', 'none'],
	[0x6e, 'conv.u8', 'none'],
	[0x6f, 'callvirt', 'tok'],
	[0x70, 'cpobj', 'tok'],
	[0x71, 'ldobj', 'tok'],
	[0x72, 'ldstr', 'tok'],
	[0x73, 'newobj', 'tok'],
	[0x74, 'castclass', 'tok'],
	[0x75, 'isinst', 'tok'],
	[0x76, 'conv.r.un', 'none'],
	[0x79, 'unbox', 'tok'],
	[0x7a, 'throw', 'none'],
	[0x7b, 'ldfld', 'tok'],
	[0x7c, 'ldflda', 'tok'],
	[0x7d, 'stfld', 'tok'],
	[0x7e, 'ldsfld', 'tok'],
	[0x7f, 'ldsflda', 'tok'],
	[0x80, 'stsfld', 'tok'],
	[0x81, 'stobj', 'tok'],
	[0x82, 'conv.ovf.i1.un', 'none'],
	[0x83, 'conv.ovf.i2.un', 'none'],
	[0x84, 'conv.ovf.i4.un', 'none'],
	[0x85, 'conv.ovf.i8.un', 'none'],
	[0x86, 'conv.ovf.u1.un', 'none'],
	[0x87, 'conv.ovf.u2.un', 'none'],
	[0x88, 'conv.ovf.u4.un', 'none'],
	[0x89, 'conv.ovf.u8.un', 'none'],
	[0x8a, 'conv.ovf.i.un', 'none'],
	[0x8b, 'conv.ovf.u.un', 'none'],
	[0x8c, 'box', 'tok'],
	[0x8d, 'newarr', 'tok'],
	[0x8e, 'ldlen', 'none'],
	[0x8f, 'ldelema', 'tok'],
	[0x90, 'ldelem.i1', 'none'],
	[0x91, 'ldelem.u1', 'none'],
	[0x92, 'ldelem.i2', 'none'],
	[0x93, 'ldelem.u2', 'none'],
	[0x94, 'ldelem.i4', 'none'],
	[0x95, 'ldelem.u4', 'none'],
	[0x96, 'ldelem.i8', 'none'],
	[0x97, 'ldelem.i', 'none'],
	[0x98, 'ldelem.r4', 'none'],
	[0x99, 'ldelem.r8', 'none'],
	[0x9a, 'ldelem.ref', 'none'],
	[0x9b, 'stelem.i', 'none'],
	[0x9c, 'stelem.i1', 'none'],
	[0x9d, 'stelem.i2', 'none'],
	[0x9e, 'stelem.i4', 'none'],
	[0x9f, 'stelem.i8', 'none'],
	[0xa0, 'stelem.r4', 'none'],
	[0xa1, 'stelem.r8', 'none'],
	[0xa2, 'stelem.ref', 'none'],
	[0xa3, 'ldelem', 'tok'],
	[0xa4, 'stelem', 'tok'],
	[0xa5, 'unbox.any', 'tok'],
	[0xb3, 'conv.ovf.i1', 'none'],
	[0xb4, 'conv.ovf.u1', 'none'],
	[0xb5, 'conv.ovf.i2', 'none'],
	[0xb6, 'conv.ovf.u2', 'none'],
	[0xb7, 'conv.ovf.i4', 'none'],
	[0xb8, 'conv.ovf.u4', 'none'],
	[0xb9, 'conv.ovf.i8', 'none'],
	[0xba, 'conv.ovf.u8', 'none'],
	[0xc2, 'refanyval', 'tok'],
	[0xc3, 'ckfinite', 'none'],
	[0xc6, 'mkrefany', 'tok'],
	[0xd0, 'ldtoken', 'tok'],
	[0xd1, 'conv.u2', 'none'],
	[0xd2, 'conv.u1', 'none'],
	[0xd3, 'conv.i', 'none'],
	[0xd4, 'conv.ovf.i', 'none'],
	[0xd5, 'conv.ovf.u', 'none'],
	[0xd6, 'add.ovf', 'none'],
	[0xd7, 'add.ovf.un', 'none'],
	[0xd8, 'mul.ovf', 'none'],
	[0xd9, 'mul.ovf.un', 'none'],
	[0xda, 'sub.ovf', 'none'],
	[0xdb, 'sub.ovf.un', 'none'],
	[0xdc, 'endfinally', 'none'],
	[0xdd, 'leave', 'br32'],
	[0xde, 'leave.s', 'br8'],
	[0xdf, 'stind.i', 'none'],
	[0xe0, 'conv.u', 'none'],
];

const TWO: Array<[number, string, OperandKind]> = [
	[0x00, 'arglist', 'none'],
	[0x01, 'ceq', 'none'],
	[0x02, 'cgt', 'none'],
	[0x03, 'cgt.un', 'none'],
	[0x04, 'clt', 'none'],
	[0x05, 'clt.un', 'none'],
	[0x06, 'ldftn', 'tok'],
	[0x07, 'ldvirtftn', 'tok'],
	[0x09, 'ldarg', 'u16var'],
	[0x0a, 'ldarga', 'u16var'],
	[0x0b, 'starg', 'u16var'],
	[0x0c, 'ldloc', 'u16var'],
	[0x0d, 'ldloca', 'u16var'],
	[0x0e, 'stloc', 'u16var'],
	[0x0f, 'localloc', 'none'],
	[0x11, 'endfilter', 'none'],
	[0x12, 'unaligned.', 'u8'],
	[0x13, 'volatile.', 'none'],
	[0x14, 'tail.', 'none'],
	[0x15, 'initobj', 'tok'],
	[0x16, 'constrained.', 'tok'],
	[0x17, 'cpblk', 'none'],
	[0x18, 'initblk', 'none'],
	[0x19, 'no.', 'u8'],
	[0x1a, 'rethrow', 'none'],
	[0x1c, 'sizeof', 'tok'],
	[0x1d, 'refanytype', 'none'],
	[0x1e, 'readonly.', 'none'],
];

export const OPCODES_ONE: Array<OpcodeInfo | undefined> = new Array(256);
export const OPCODES_TWO: Array<OpcodeInfo | undefined> = new Array(256);
export const OPCODES_BY_NAME = new Map<string, OpcodeInfo>();

for (const [b, name, operand] of ONE) {
	const info: OpcodeInfo = { name, code: b, operand };
	OPCODES_ONE[b] = info;
	OPCODES_BY_NAME.set(name, info);
}
for (const [b, name, operand] of TWO) {
	const info: OpcodeInfo = { name, code: 0xfe00 | b, operand };
	OPCODES_TWO[b] = info;
	OPCODES_BY_NAME.set(name, info);
}

export interface DecodedInstr {
	offset: number;
	size: number;
	info: OpcodeInfo;
	// immediate operand: number, bigint, token, branch target offset, or switch targets
	operand: number | bigint | number[];
}

export function decodeIl(code: Uint8Array): DecodedInstr[] {
	const out: DecodedInstr[] = [];
	const dv = new DataView(code.buffer, code.byteOffset, code.byteLength);
	let p = 0;
	while (p < code.length) {
		const start = p;
		let info: OpcodeInfo | undefined;
		const b = code[p++];
		if (b === 0xfe) {
			info = OPCODES_TWO[code[p++]];
		} else {
			info = OPCODES_ONE[b];
		}
		if (!info) throw new Error(`invalid IL opcode 0x${b.toString(16)} at IL_${start.toString(16).padStart(4, '0')}`);
		let operand: number | bigint | number[] = 0;
		switch (info.operand) {
			case 'none':
				break;
			case 'i8':
				operand = dv.getInt8(p);
				p += 1;
				break;
			case 'u8':
			case 'u8var':
				operand = code[p];
				p += 1;
				break;
			case 'u16var':
				operand = dv.getUint16(p, true);
				p += 2;
				break;
			case 'i32':
				operand = dv.getInt32(p, true);
				p += 4;
				break;
			case 'tok':
				operand = dv.getUint32(p, true);
				p += 4;
				break;
			case 'i64':
				operand = dv.getBigInt64(p, true);
				p += 8;
				break;
			case 'r4':
				operand = dv.getFloat32(p, true);
				p += 4;
				break;
			case 'r8':
				operand = dv.getFloat64(p, true);
				p += 8;
				break;
			case 'br8': {
				const d = dv.getInt8(p);
				p += 1;
				operand = p + d;
				break;
			}
			case 'br32': {
				const d = dv.getInt32(p, true);
				p += 4;
				operand = p + d;
				break;
			}
			case 'switch': {
				const n = dv.getUint32(p, true);
				p += 4;
				const end = p + n * 4;
				const targets: number[] = [];
				for (let i = 0; i < n; i++) targets.push(end + dv.getInt32(p + i * 4, true));
				p = end;
				operand = targets;
				break;
			}
		}
		out.push({ offset: start, size: p - start, info, operand });
	}
	return out;
}
