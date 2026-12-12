// Ahead-of-time (AOT) x86-32 PE32 (.text) to WebAssembly binary (.wasm) compiler.
// Discovers basic blocks from PE entry point, exports, TLS callbacks, standard Win32
// prologues, and recursive CFG traversal, then compiles all translatable blocks into
// a single self-contained WebAssembly module with:
//   - Imported GuestMemory linear memory (env.mem) + high-address fallback helpers
//   - Relocation-aware imageBase parameter so relocated DLLs/EXEs execute at any loadBase
//   - Chunked br_table dispatchers (<= 256 blocks/chunk) with intra-chunk local loops
//     and cross-chunk chaining via call_indirect inside exported dispatch(blockIdx, maxSteps, imageBase)
//   - Embedded custom section "vibeos.aot.v1" carrying the sorted (startRva, endRva) block table

import { parsePeImage, rvaToFileOffset } from '../pe';
import { PeMachine } from '../types';
import { CPU_STATE_ADDR, CPU_STATE_OFFSETS } from './memory';
import { EFLAGS } from './cpu';

export const AOT_CUSTOM_SECTION_NAME = 'vibeos.aot.v1';
export const AOT_CUSTOM_MAGIC = 0x544f4156; // 'VAOT' LE
export const AOT_CUSTOM_VERSION = 1;

const IMAGE_SCN_MEM_EXECUTE = 0x2000_0000;
const IMAGE_DIRECTORY_ENTRY_EXPORT = 0;
const IMAGE_DIRECTORY_ENTRY_BASERELOC = 5;
const IMAGE_DIRECTORY_ENTRY_TLS = 9;
const IMAGE_REL_BASED_HIGHLOW = 3;

const MAX_BLOCK_INSNS = 64;
const MAX_BLOCK_BYTES = 512;
const CHUNK_SIZE = 256;
const DEFAULT_MAX_BLOCKS = 32768;

// Inline EFLAGS bitmasks to avoid circular TDZ when cpu.ts imports aotWasmLoader.ts.
const ARITH_FLAGS_MASK = 0x0001 | 0x0004 | 0x0010 | 0x0040 | 0x0080 | 0x0800; // CF|PF|AF|ZF|SF|OF
const ZSP_FLAGS_MASK = 0x0040 | 0x0080 | 0x0004; // ZF|SF|PF

// WebAssembly binary opcodes
const OP = {
	UNREACHABLE: 0x00,
	NOP: 0x01,
	BLOCK: 0x02,
	LOOP: 0x03,
	IF: 0x04,
	ELSE: 0x05,
	END: 0x0b,
	BR: 0x0c,
	BR_IF: 0x0d,
	BR_TABLE: 0x0e,
	RETURN: 0x0f,
	CALL: 0x10,
	CALL_INDIRECT: 0x11,
	DROP: 0x1a,
	SELECT: 0x1b,
	LOCAL_GET: 0x20,
	LOCAL_SET: 0x21,
	LOCAL_TEE: 0x22,
	GLOBAL_GET: 0x23,
	GLOBAL_SET: 0x24,
	I32_LOAD: 0x28,
	I32_LOAD8_S: 0x2c,
	I32_LOAD8_U: 0x2d,
	I32_LOAD16_S: 0x2e,
	I32_LOAD16_U: 0x2f,
	I32_STORE: 0x36,
	I32_STORE8: 0x3a,
	I32_STORE16: 0x3b,
	MEMORY_SIZE: 0x3f,
	I32_CONST: 0x41,
	I32_EQZ: 0x45,
	I32_EQ: 0x46,
	I32_NE: 0x47,
	I32_LT_S: 0x48,
	I32_LT_U: 0x49,
	I32_GT_S: 0x4a,
	I32_GT_U: 0x4b,
	I32_LE_S: 0x4c,
	I32_LE_U: 0x4d,
	I32_GE_S: 0x4e,
	I32_GE_U: 0x4f,
	I64_NE: 0x52,
	I32_POPCNT: 0x69,
	I32_ADD: 0x6a,
	I32_SUB: 0x6b,
	I32_MUL: 0x6c,
	I32_AND: 0x71,
	I32_OR: 0x72,
	I32_XOR: 0x73,
	I32_SHL: 0x74,
	I32_SHR_S: 0x75,
	I32_SHR_U: 0x76,
	I64_MUL: 0x7e,
	I64_SHR_S: 0x87,
	I32_WRAP_I64: 0xa7,
	I64_EXTEND_I32_S: 0xac,
	I64_EXTEND_I32_U: 0xad,
	I64_ADD: 0x7c,
	I64_SUB: 0x7d,
	I64_GT_U: 0x56,
	I64_LT_S: 0x53,
	I64_CONST: 0x42,
	TYPE_I32: 0x7f,
	TYPE_I64: 0x7e,
	TYPE_FUNCREF: 0x70,
	BLOCK_VOID: 0x40,
} as const;

// Global indices
const GLOB_EFLAGS = 0;
const GLOB_NEXT_BLOCK = 1;

// Function index layout:
// 0..5: imported env helpers
const FN_ENV_R8 = 0;
const FN_ENV_R16 = 1;
const FN_ENV_R32 = 2;
const FN_ENV_W8 = 3;
const FN_ENV_W16 = 4;
const FN_ENV_W32 = 5;

// Internal helper functions (6..34)
const FN_R8 = 6;
const FN_R16 = 7;
const FN_R32 = 8;
const FN_W8 = 9;
const FN_W16 = 10;
const FN_W32 = 11;
const FN_ADD32 = 12;
const FN_ADC32 = 13;
const FN_SUB32 = 14;
const FN_SBB32 = 15;
const FN_LOGIC32 = 16;
const FN_INC32 = 17;
const FN_DEC32 = 18;
const FN_ADD16 = 19;
const FN_ADC16 = 20;
const FN_SUB16 = 21;
const FN_SBB16 = 22;
const FN_LOGIC16 = 23;
const FN_INC16 = 24;
const FN_DEC16 = 25;
const FN_ADD8 = 26;
const FN_ADC8 = 27;
const FN_SUB8 = 28;
const FN_SBB8 = 29;
const FN_LOGIC8 = 30;
const FN_INC8 = 31;
const FN_DEC8 = 32;
const FN_SHL32 = 33;
const FN_SHR32 = 34;
const FN_SAR32 = 35;
const FN_SHL16 = 36;
const FN_SHR16 = 37;
const FN_SAR16 = 38;
const FN_SHL8 = 39;
const FN_SHR8 = 40;
const FN_SAR8 = 41;
const FN_COND = 42;
const FN_IMUL32 = 43;
const FN_DISPATCH = 44;
const FN_CHUNKS_BASE = 45;

// Type indices
const TYPE_I32_TO_I32 = 0;         // (i32) -> i32
const TYPE_I32_I32_TO_VOID = 1;    // (i32, i32) -> ()
const TYPE_I32_I32_TO_I32 = 2;     // (i32, i32) -> i32
const TYPE_CHUNK = 3;              // (i32, i32, i32) -> i32

// Chunk function local indices:
// params: 0 = localBlockIdx, 1 = maxSteps, 2 = imageBase
const CLOC = {
	BLK: 0,
	MAX_STEPS: 1,
	IMG_BASE: 2,
	EAX: 3,
	ECX: 4,
	EDX: 5,
	EBX: 6,
	ESP: 7,
	EBP: 8,
	ESI: 9,
	EDI: 10,
	FS_BASE: 11,
	STEPS: 12,
	NEXT_EIP: 13,
	TMP0: 14,
	TMP1: 15,
	TMP_ADDR: 16,
} as const;
const CLOC_EXTRA_COUNT = 14; // locals 3..16

export interface AotBlockMeta {
	startRva: number;
	endRva: number;
	insnCount: number;
}

export interface AotCompileResult {
	wasmBytes: Uint8Array;
	preferredImageBase: number;
	hasRelocs: boolean;
	blockCount: number;
	totalInsns: number;
	codeRvaStart: number;
	codeRvaEnd: number;
	// base relocations pointing into code, and how many passed plausibleCodeTrace
	relocCandidates: number;
	relocCandidatesKept: number;
	blocks: AotBlockMeta[];
	// set when the block list was split into several modules (options.partBlocks): each part is
	// a complete module covering a contiguous RVA range, and wasmBytes above is parts[0]'s
	parts?: AotCompilePart[];
}

export interface AotCompilePart {
	wasmBytes: Uint8Array;
	blockCount: number;
	totalInsns: number;
	codeRvaStart: number;
	codeRvaEnd: number;
}

export interface AotCustomSectionData {
	version: number;
	preferredImageBase: number;
	hasRelocs: boolean;
	blockCount: number;
	totalInsns: number;
	codeRvaStart: number;
	codeRvaEnd: number;
	startRvas: Uint32Array;
	endRvas: Uint32Array;
}

export function parseAotCustomSection(sectionBytes: Uint8Array): AotCustomSectionData | null {
	if (sectionBytes.byteLength < 32) return null;
	const view = new DataView(sectionBytes.buffer, sectionBytes.byteOffset, sectionBytes.byteLength);
	const magic = view.getUint32(0, true);
	if (magic !== AOT_CUSTOM_MAGIC) return null;
	const version = view.getUint32(4, true);
	if (version !== AOT_CUSTOM_VERSION) return null;
	const preferredImageBase = view.getUint32(8, true);
	const hasRelocs = view.getUint32(12, true) !== 0;
	const blockCount = view.getUint32(16, true);
	const totalInsns = view.getUint32(20, true);
	const codeRvaStart = view.getUint32(24, true);
	const codeRvaEnd = view.getUint32(28, true);
	if (sectionBytes.byteLength < 32 + blockCount * 8) return null;

	const startRvas = new Uint32Array(blockCount);
	const endRvas = new Uint32Array(blockCount);
	for (let i = 0; i < blockCount; i++) {
		const off = 32 + i * 8;
		startRvas[i] = view.getUint32(off, true);
		endRvas[i] = view.getUint32(off + 4, true);
	}
	return {
		version,
		preferredImageBase,
		hasRelocs,
		blockCount,
		totalInsns,
		codeRvaStart,
		codeRvaEnd,
		startRvas,
		endRvas,
	};
}

function pushU32Leb(out: number[], val: number): void {
	let v = val >>> 0;
	do {
		let b = v & 0x7f;
		v >>>= 7;
		if (v !== 0) b |= 0x80;
		out.push(b);
	} while (v !== 0);
}

function pushI32Leb(out: number[], val: number): void {
	let v = val | 0;
	while (true) {
		const b = v & 0x7f;
		v >>= 7;
		if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
			out.push(b);
			break;
		}
		out.push(b | 0x80);
	}
}

function pushI64Leb(out: number[], val: bigint): void {
	let v = val;
	while (true) {
		const b = Number(v & 0x7fn);
		v >>= 7n;
		if ((v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0)) {
			out.push(b);
			break;
		}
		out.push(b | 0x80);
	}
}

function pushAscii(out: number[], str: string): void {
	pushU32Leb(out, str.length);
	for (let i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0x7f);
}

function pushSection(out: number[], id: number, payload: number[]): void {
	out.push(id);
	pushU32Leb(out, payload.length);
	for (let i = 0; i < payload.length; i++) out.push(payload[i]);
}

function wrapFuncBody(localDecls: Array<[number, number]>, body: number[]): number[] {
	const raw: number[] = [];
	pushU32Leb(raw, localDecls.length);
	for (const [count, type] of localDecls) {
		pushU32Leb(raw, count);
		raw.push(type);
	}
	for (let i = 0; i < body.length; i++) raw.push(body[i]);
	raw.push(OP.END);
	const out: number[] = [];
	pushU32Leb(out, raw.length);
	for (let i = 0; i < raw.length; i++) out.push(raw[i]);
	return out;
}

class WasmEmitter {
	readonly code: number[] = [];

	op(b: number): void { this.code.push(b); }
	i32Const(v: number): void { this.code.push(OP.I32_CONST); pushI32Leb(this.code, v | 0); }
	i64Const(v: bigint): void { this.code.push(OP.I64_CONST); pushI64Leb(this.code, v); }
	localGet(i: number): void { this.code.push(OP.LOCAL_GET); pushU32Leb(this.code, i); }
	localSet(i: number): void { this.code.push(OP.LOCAL_SET); pushU32Leb(this.code, i); }
	localTee(i: number): void { this.code.push(OP.LOCAL_TEE); pushU32Leb(this.code, i); }
	globalGet(i: number): void { this.code.push(OP.GLOBAL_GET); pushU32Leb(this.code, i); }
	globalSet(i: number): void { this.code.push(OP.GLOBAL_SET); pushU32Leb(this.code, i); }
	call(fnIdx: number): void { this.code.push(OP.CALL); pushU32Leb(this.code, fnIdx); }
	br(depth: number): void { this.code.push(OP.BR); pushU32Leb(this.code, depth); }
	brIf(depth: number): void { this.code.push(OP.BR_IF); pushU32Leb(this.code, depth); }
	i32Load(offset = 0, align = 0): void { this.code.push(OP.I32_LOAD, align); pushU32Leb(this.code, offset >>> 0); }
	i32Load8U(offset = 0): void { this.code.push(OP.I32_LOAD8_U, 0); pushU32Leb(this.code, offset >>> 0); }
	i32Load16U(offset = 0): void { this.code.push(OP.I32_LOAD16_U, 0); pushU32Leb(this.code, offset >>> 0); }
	i32Store(offset = 0, align = 0): void { this.code.push(OP.I32_STORE, align); pushU32Leb(this.code, offset >>> 0); }
	i32Store8(offset = 0): void { this.code.push(OP.I32_STORE8, 0); pushU32Leb(this.code, offset >>> 0); }
	i32Store16(offset = 0): void { this.code.push(OP.I32_STORE16, 0); pushU32Leb(this.code, offset >>> 0); }
	regGet(r: number): void { this.localGet(CLOC.EAX + r); }
	regSet(r: number): void { this.localSet(CLOC.EAX + r); }

	emitReadReg8(r: number): void {
		if (r < 4) {
			this.regGet(r);
			this.i32Const(0xff);
			this.op(OP.I32_AND);
		} else {
			this.regGet(r - 4);
			this.i32Const(8);
			this.op(OP.I32_SHR_U);
			this.i32Const(0xff);
			this.op(OP.I32_AND);
		}
	}

	// Pops value from stack and writes into 8-bit register r (0..7) using TMP0.
	emitWriteReg8FromStack(r: number): void {
		this.localSet(CLOC.TMP0);
		if (r < 4) {
			this.regGet(r);
			this.i32Const(-256);
			this.op(OP.I32_AND);
			this.localGet(CLOC.TMP0);
			this.i32Const(0xff);
			this.op(OP.I32_AND);
			this.op(OP.I32_OR);
			this.regSet(r);
		} else {
			this.regGet(r - 4);
			this.i32Const(-65281);
			this.op(OP.I32_AND);
			this.localGet(CLOC.TMP0);
			this.i32Const(0xff);
			this.op(OP.I32_AND);
			this.i32Const(8);
			this.op(OP.I32_SHL);
			this.op(OP.I32_OR);
			this.regSet(r - 4);
		}
	}

	emitReadReg16(r: number): void {
		this.regGet(r);
		this.i32Const(0xffff);
		this.op(OP.I32_AND);
	}

	emitWriteReg16FromStack(r: number): void {
		this.localSet(CLOC.TMP0);
		this.regGet(r);
		this.i32Const(-65536);
		this.op(OP.I32_AND);
		this.localGet(CLOC.TMP0);
		this.i32Const(0xffff);
		this.op(OP.I32_AND);
		this.op(OP.I32_OR);
		this.regSet(r);
	}
}

// --- Internal helper function builders ---

function buildMemReadHelper(width: 1 | 2 | 4, envFn: number): number[] {
	// (param addr: i32) -> i32
	// Fast path: if addr <= (memory.size << 16) - width, direct native load.
	const e = new WasmEmitter();
	e.localGet(0);
	e.op(OP.MEMORY_SIZE);
	e.code.push(0x00);
	e.i32Const(16);
	e.op(OP.I32_SHL);
	e.i32Const(width);
	e.op(OP.I32_SUB);
	e.op(OP.I32_LE_U);
	e.op(OP.IF);
	e.op(OP.TYPE_I32);
	e.localGet(0);
	if (width === 1) e.i32Load8U(0);
	else if (width === 2) e.i32Load16U(0);
	else e.i32Load(0, 0); // align=1 safe for unaligned x86 loads
	e.op(OP.ELSE);
	e.localGet(0);
	e.call(envFn);
	e.op(OP.END);
	return wrapFuncBody([], e.code);
}

function buildMemWriteHelper(width: 1 | 2 | 4, envFn: number): number[] {
	// (param addr: i32, val: i32) -> void
	const e = new WasmEmitter();
	e.localGet(0);
	e.op(OP.MEMORY_SIZE);
	e.code.push(0x00);
	e.i32Const(16);
	e.op(OP.I32_SHL);
	e.i32Const(width);
	e.op(OP.I32_SUB);
	e.op(OP.I32_LE_U);
	e.op(OP.IF);
	e.op(OP.BLOCK_VOID);
	e.localGet(0);
	e.localGet(1);
	if (width === 1) e.i32Store8(0);
	else if (width === 2) e.i32Store16(0);
	else e.i32Store(0, 0);
	e.op(OP.ELSE);
	e.localGet(0);
	e.localGet(1);
	e.call(envFn);
	e.op(OP.END);
	return wrapFuncBody([], e.code);
}

// Emit Z/S/P bits onto stack for local `resLoc` of width `bits`.
function emitZspBits(e: WasmEmitter, resLoc: number, bits: 8 | 16 | 32): void {
	// ZF = (res == 0) ? 0x40 : 0
	e.localGet(resLoc);
	e.op(OP.I32_EQZ);
	e.i32Const(6);
	e.op(OP.I32_SHL);
	// SF = ((res >>> (bits - 1)) & 1) << 7
	e.localGet(resLoc);
	if (bits === 8) {
		e.i32Const(EFLAGS.SF);
		e.op(OP.I32_AND);
	} else if (bits === 16) {
		e.i32Const(8);
		e.op(OP.I32_SHR_U);
		e.i32Const(EFLAGS.SF);
		e.op(OP.I32_AND);
	} else {
		e.i32Const(31);
		e.op(OP.I32_SHR_U);
		e.i32Const(7);
		e.op(OP.I32_SHL);
	}
	e.op(OP.I32_OR);
	// PF = (((popcnt(res & 0xff) & 1) ^ 1) << 2)
	e.localGet(resLoc);
	e.i32Const(0xff);
	e.op(OP.I32_AND);
	e.op(OP.I32_POPCNT);
	e.i32Const(1);
	e.op(OP.I32_AND);
	e.i32Const(1);
	e.op(OP.I32_XOR);
	e.i32Const(2);
	e.op(OP.I32_SHL);
	e.op(OP.I32_OR);
}

function buildAluAddSubHelper(isSub: boolean, withCarry: boolean, bits: 8 | 16 | 32): number[] {
	// (param a: i32, b: i32) -> res: i32
	// locals: 2 = res (i32), 3 = cin (i32), 4 = full (i64)
	const e = new WasmEmitter();
	const mask = bits === 8 ? 0xff : bits === 16 ? 0xffff : -1;
	const signShift = bits === 8 ? 7 : bits === 16 ? 15 : 31;

	if (bits < 32) {
		e.localGet(0);
		e.i32Const(mask);
		e.op(OP.I32_AND);
		e.localSet(0);
		e.localGet(1);
		e.i32Const(mask);
		e.op(OP.I32_AND);
		e.localSet(1);
	}
	if (withCarry) {
		e.globalGet(GLOB_EFLAGS);
		e.i32Const(1);
		e.op(OP.I32_AND);
		e.localSet(3);
	} else {
		e.i32Const(0);
		e.localSet(3);
	}

	// full (i64) = u64(a) +/- u64(b) +/- u64(cin)
	e.localGet(0);
	e.op(OP.I64_EXTEND_I32_U);
	e.localGet(1);
	e.op(OP.I64_EXTEND_I32_U);
	e.op(isSub ? OP.I64_SUB : OP.I64_ADD);
	if (withCarry) {
		e.localGet(3);
		e.op(OP.I64_EXTEND_I32_U);
		e.op(isSub ? OP.I64_SUB : OP.I64_ADD);
	}
	e.localTee(4);
	e.op(OP.I32_WRAP_I64);
	if (bits < 32) {
		e.i32Const(mask);
		e.op(OP.I32_AND);
	}
	e.localSet(2); // res

	// eflags = (g_eflags & ~ARITH_FLAGS_MASK) | CF | OF | AF | ZF | SF | PF
	e.globalGet(GLOB_EFLAGS);
	e.i32Const(~ARITH_FLAGS_MASK);
	e.op(OP.I32_AND);

	// CF
	if (isSub) {
		e.localGet(4);
		e.i64Const(0n);
		e.op(OP.I64_LT_S);
	} else {
		e.localGet(4);
		e.i64Const(bits === 8 ? 0xffn : bits === 16 ? 0xffffn : 0xffff_ffffn);
		e.op(OP.I64_GT_U);
	}
	e.op(OP.I32_OR);

	// OF
	// add: ((~(a ^ b) & (a ^ res)) >>> signShift) & 1 << 11
	// sub: (((a ^ b) & (a ^ res)) >>> signShift) & 1 << 11
	e.localGet(0);
	e.localGet(1);
	e.op(OP.I32_XOR);
	if (!isSub) {
		e.i32Const(-1);
		e.op(OP.I32_XOR);
	}
	e.localGet(0);
	e.localGet(2);
	e.op(OP.I32_XOR);
	e.op(OP.I32_AND);
	e.i32Const(signShift);
	e.op(OP.I32_SHR_U);
	e.i32Const(1);
	e.op(OP.I32_AND);
	e.i32Const(11);
	e.op(OP.I32_SHL);
	e.op(OP.I32_OR);

	// AF = (a ^ b ^ res) & 0x10
	e.localGet(0);
	e.localGet(1);
	e.op(OP.I32_XOR);
	e.localGet(2);
	e.op(OP.I32_XOR);
	e.i32Const(EFLAGS.AF);
	e.op(OP.I32_AND);
	e.op(OP.I32_OR);

	// ZSP
	emitZspBits(e, 2, bits);
	e.op(OP.I32_OR);
	e.globalSet(GLOB_EFLAGS);

	e.localGet(2);
	return wrapFuncBody([[2, OP.TYPE_I32], [1, OP.TYPE_I64]], e.code);
}

function buildAluLogicHelper(bits: 8 | 16 | 32): number[] {
	// (param res: i32) -> res: i32
	const e = new WasmEmitter();
	if (bits < 32) {
		e.localGet(0);
		e.i32Const(bits === 8 ? 0xff : 0xffff);
		e.op(OP.I32_AND);
		e.localSet(0);
	}
	e.globalGet(GLOB_EFLAGS);
	e.i32Const(~ARITH_FLAGS_MASK);
	e.op(OP.I32_AND);
	emitZspBits(e, 0, bits);
	e.op(OP.I32_OR);
	e.globalSet(GLOB_EFLAGS);
	e.localGet(0);
	return wrapFuncBody([], e.code);
}

function buildIncDecHelper(isDec: boolean, bits: 8 | 16 | 32): number[] {
	// (param a: i32) -> res: i32 (preserves CF)
	// locals: 1 = savedCf, 2 = res
	const e = new WasmEmitter();
	const addSubFn = isDec
		? (bits === 8 ? FN_SUB8 : bits === 16 ? FN_SUB16 : FN_SUB32)
		: (bits === 8 ? FN_ADD8 : bits === 16 ? FN_ADD16 : FN_ADD32);
	e.globalGet(GLOB_EFLAGS);
	e.i32Const(EFLAGS.CF);
	e.op(OP.I32_AND);
	e.localSet(1);
	e.localGet(0);
	e.i32Const(1);
	e.call(addSubFn);
	e.localSet(2);
	e.globalGet(GLOB_EFLAGS);
	e.i32Const(~EFLAGS.CF);
	e.op(OP.I32_AND);
	e.localGet(1);
	e.op(OP.I32_OR);
	e.globalSet(GLOB_EFLAGS);
	e.localGet(2);
	return wrapFuncBody([[2, OP.TYPE_I32]], e.code);
}

function buildShiftHelper(kind: 'shl' | 'shr' | 'sar', bits: 8 | 16 | 32): number[] {
	// (param val: i32, rawCount: i32) -> res: i32
	// locals: 2 = count, 3 = res, 4 = cf, 5 = u
	const e = new WasmEmitter();
	const mask = bits === 8 ? 0xff : bits === 16 ? 0xffff : -1;
	const sign = bits === 8 ? 0x80 : bits === 16 ? 0x8000 : -0x8000_0000;

	e.localGet(1);
	e.i32Const(31);
	e.op(OP.I32_AND);
	e.localTee(2);
	e.op(OP.I32_EQZ);
	e.op(OP.IF);
	e.op(OP.BLOCK_VOID);
	e.localGet(0);
	if (bits < 32) {
		e.i32Const(mask);
		e.op(OP.I32_AND);
	}
	e.op(OP.RETURN);
	e.op(OP.END);

	// u = val & mask
	e.localGet(0);
	if (bits < 32) {
		e.i32Const(mask);
		e.op(OP.I32_AND);
	}
	e.localSet(5);

	if (kind === 'shl') {
		// if count > bits: res = 0, cf = 0; else res = (u << count) & mask, cf = (u >>> (bits - count)) & 1
		e.localGet(2);
		e.i32Const(bits);
		e.op(OP.I32_GT_U);
		e.op(OP.IF);
		e.op(OP.BLOCK_VOID);
		e.i32Const(0);
		e.localSet(3);
		e.i32Const(0);
		e.localSet(4);
		e.op(OP.ELSE);
		e.localGet(5);
		e.localGet(2);
		e.op(OP.I32_SHL);
		if (bits < 32) {
			e.i32Const(mask);
			e.op(OP.I32_AND);
		}
		e.localSet(3);
		e.localGet(5);
		e.i32Const(bits);
		e.localGet(2);
		e.op(OP.I32_SUB);
		e.op(OP.I32_SHR_U);
		e.i32Const(1);
		e.op(OP.I32_AND);
		e.localSet(4);
		e.op(OP.END);
	} else if (kind === 'shr') {
		e.localGet(2);
		e.i32Const(bits);
		e.op(OP.I32_GT_U);
		e.op(OP.IF);
		e.op(OP.BLOCK_VOID);
		e.i32Const(0);
		e.localSet(3);
		e.i32Const(0);
		e.localSet(4);
		e.op(OP.ELSE);
		e.localGet(5);
		e.localGet(2);
		e.i32Const(1);
		e.op(OP.I32_SUB);
		e.op(OP.I32_SHR_U);
		e.i32Const(1);
		e.op(OP.I32_AND);
		e.localSet(4);
		e.localGet(5);
		e.localGet(2);
		e.op(OP.I32_SHR_U);
		e.localSet(3);
		e.op(OP.END);
	} else {
		// SAR: sign-extend u into local 5
		if (bits === 8) {
			e.localGet(5);
			e.i32Const(24);
			e.op(OP.I32_SHL);
			e.i32Const(24);
			e.op(OP.I32_SHR_S);
			e.localSet(5);
		} else if (bits === 16) {
			e.localGet(5);
			e.i32Const(16);
			e.op(OP.I32_SHL);
			e.i32Const(16);
			e.op(OP.I32_SHR_S);
			e.localSet(5);
		}
		e.localGet(2);
		e.i32Const(bits);
		e.op(OP.I32_GE_U);
		e.op(OP.IF);
		e.op(OP.BLOCK_VOID);
		e.localGet(5);
		e.i32Const(0);
		e.op(OP.I32_LT_S);
		e.localTee(4);
		e.op(OP.IF);
		e.op(OP.BLOCK_VOID);
		e.i32Const(mask);
		e.localSet(3);
		e.op(OP.ELSE);
		e.i32Const(0);
		e.localSet(3);
		e.op(OP.END);
		e.op(OP.ELSE);
		e.localGet(5);
		e.localGet(2);
		e.i32Const(1);
		e.op(OP.I32_SUB);
		e.op(OP.I32_SHR_S);
		e.i32Const(1);
		e.op(OP.I32_AND);
		e.localSet(4);
		e.localGet(5);
		e.localGet(2);
		e.op(OP.I32_SHR_S);
		if (bits < 32) {
			e.i32Const(mask);
			e.op(OP.I32_AND);
		}
		e.localSet(3);
		e.op(OP.END);
	}

	// Set CF and ZSP
	e.globalGet(GLOB_EFLAGS);
	e.i32Const(~(EFLAGS.CF | ZSP_FLAGS_MASK));
	e.op(OP.I32_AND);
	e.localGet(4);
	e.op(OP.I32_OR);
	emitZspBits(e, 3, bits);
	e.op(OP.I32_OR);
	e.globalSet(GLOB_EFLAGS);

	// If count === 1, update OF
	e.localGet(2);
	e.i32Const(1);
	e.op(OP.I32_EQ);
	e.op(OP.IF);
	e.op(OP.BLOCK_VOID);
	e.globalGet(GLOB_EFLAGS);
	e.i32Const(~EFLAGS.OF);
	e.op(OP.I32_AND);
	if (kind === 'shl') {
		// OF = ((res & sign) != 0) ^ (cf != 0)
		e.localGet(3);
		e.i32Const(sign);
		e.op(OP.I32_AND);
		e.i32Const(0);
		e.op(OP.I32_NE);
		e.localGet(4);
		e.op(OP.I32_XOR);
		e.i32Const(11);
		e.op(OP.I32_SHL);
		e.op(OP.I32_OR);
	} else if (kind === 'shr') {
		// OF = (u & sign) != 0
		e.localGet(5);
		e.i32Const(sign);
		e.op(OP.I32_AND);
		e.i32Const(0);
		e.op(OP.I32_NE);
		e.i32Const(11);
		e.op(OP.I32_SHL);
		e.op(OP.I32_OR);
	}
	// SAR with count==1 clears OF (already cleared by ~EFLAGS.OF)
	e.globalSet(GLOB_EFLAGS);
	e.op(OP.END);

	e.localGet(3);
	return wrapFuncBody([[4, OP.TYPE_I32]], e.code);
}

function buildImul32Helper(): number[] {
	// (param a: i32, b: i32) -> res: i32; updates CF and OF if signed 64-bit product != sign-extended 32-bit
	// locals: 2 = res (i32), 3 = prod (i64)
	const e = new WasmEmitter();
	e.localGet(0);
	e.op(OP.I64_EXTEND_I32_S);
	e.localGet(1);
	e.op(OP.I64_EXTEND_I32_S);
	e.op(OP.I64_MUL);
	e.localTee(3);
	e.op(OP.I32_WRAP_I64);
	e.localSet(2);

	e.localGet(3);
	e.localGet(2);
	e.op(OP.I64_EXTEND_I32_S);
	e.op(OP.I64_NE);
	e.op(OP.IF);
	e.op(OP.BLOCK_VOID);
	e.globalGet(GLOB_EFLAGS);
	e.i32Const(EFLAGS.CF | EFLAGS.OF);
	e.op(OP.I32_OR);
	e.globalSet(GLOB_EFLAGS);
	e.op(OP.ELSE);
	e.globalGet(GLOB_EFLAGS);
	e.i32Const(~(EFLAGS.CF | EFLAGS.OF));
	e.op(OP.I32_AND);
	e.globalSet(GLOB_EFLAGS);
	e.op(OP.END);

	e.localGet(2);
	return wrapFuncBody([[1, OP.TYPE_I32], [1, OP.TYPE_I64]], e.code);
}

function buildCondHelper(): number[] {
	// (param cc: i32) -> 0|1
	// locals: 1 = f (g_eflags), 2 = base (0|1)
	const e = new WasmEmitter();
	e.globalGet(GLOB_EFLAGS);
	e.localSet(1);

	// Switch on (cc >>> 1) & 7 via nested blocks + br_table
	// 0: OF, 1: CF, 2: ZF, 3: CF|ZF, 4: SF, 5: PF, 6: SF!=OF, 7: ZF || (SF!=OF)
	e.op(OP.BLOCK); e.op(OP.BLOCK_VOID); // exit
	for (let i = 0; i < 8; i++) { e.op(OP.BLOCK); e.op(OP.BLOCK_VOID); }
	e.localGet(0);
	e.i32Const(1);
	e.op(OP.I32_SHR_U);
	e.i32Const(7);
	e.op(OP.I32_AND);
	e.code.push(OP.BR_TABLE);
	pushU32Leb(e.code, 8);
	for (let i = 0; i < 8; i++) pushU32Leb(e.code, i);
	pushU32Leb(e.code, 0);

	// case 0: OF
	e.op(OP.END);
	e.localGet(1); e.i32Const(EFLAGS.OF); e.op(OP.I32_AND); e.i32Const(0); e.op(OP.I32_NE); e.localSet(2); e.br(7);
	// case 1: CF
	e.op(OP.END);
	e.localGet(1); e.i32Const(EFLAGS.CF); e.op(OP.I32_AND); e.localSet(2); e.br(6);
	// case 2: ZF
	e.op(OP.END);
	e.localGet(1); e.i32Const(EFLAGS.ZF); e.op(OP.I32_AND); e.i32Const(0); e.op(OP.I32_NE); e.localSet(2); e.br(5);
	// case 3: CF | ZF
	e.op(OP.END);
	e.localGet(1); e.i32Const(EFLAGS.CF | EFLAGS.ZF); e.op(OP.I32_AND); e.i32Const(0); e.op(OP.I32_NE); e.localSet(2); e.br(4);
	// case 4: SF
	e.op(OP.END);
	e.localGet(1); e.i32Const(EFLAGS.SF); e.op(OP.I32_AND); e.i32Const(0); e.op(OP.I32_NE); e.localSet(2); e.br(3);
	// case 5: PF
	e.op(OP.END);
	e.localGet(1); e.i32Const(EFLAGS.PF); e.op(OP.I32_AND); e.i32Const(0); e.op(OP.I32_NE); e.localSet(2); e.br(2);
	// case 6: SF != OF
	e.op(OP.END);
	e.localGet(1); e.i32Const(7); e.op(OP.I32_SHR_U); e.localGet(1); e.i32Const(11); e.op(OP.I32_SHR_U); e.op(OP.I32_XOR); e.i32Const(1); e.op(OP.I32_AND); e.localSet(2); e.br(1);
	// case 7: ZF || (SF != OF)
	e.op(OP.END);
	e.localGet(1); e.i32Const(EFLAGS.ZF); e.op(OP.I32_AND); e.i32Const(0); e.op(OP.I32_NE);
	e.localGet(1); e.i32Const(7); e.op(OP.I32_SHR_U); e.localGet(1); e.i32Const(11); e.op(OP.I32_SHR_U); e.op(OP.I32_XOR); e.i32Const(1); e.op(OP.I32_AND);
	e.op(OP.I32_OR);
	e.localSet(2);
	e.op(OP.END); // exit

	// Invert if (cc & 1) != 0
	e.localGet(2);
	e.localGet(0);
	e.i32Const(1);
	e.op(OP.I32_AND);
	e.op(OP.I32_XOR);
	return wrapFuncBody([[2, OP.TYPE_I32]], e.code);
}

function buildDispatchFunc(numChunks: number): number[] {
	// (param blockIdx: i32, maxSteps: i32, imageBase: i32) -> totalSteps: i32
	// locals: 3 = total, 4 = ran, 5 = chunkIdx
	const e = new WasmEmitter();
	e.i32Const(0);
	e.localSet(3);

	e.op(OP.LOOP);
	e.op(OP.BLOCK_VOID);

	// Bounds check: if blockIdx < 0 || (blockIdx >>> 8) >= numChunks -> break
	e.localGet(0);
	e.i32Const(0);
	e.op(OP.I32_LT_S);
	e.op(OP.IF);
	e.op(OP.BLOCK_VOID);
	e.localGet(3);
	e.op(OP.RETURN);
	e.op(OP.END);

	e.localGet(0);
	e.i32Const(8);
	e.op(OP.I32_SHR_U);
	e.localTee(5);
	e.i32Const(numChunks);
	e.op(OP.I32_GE_U);
	e.op(OP.IF);
	e.op(OP.BLOCK_VOID);
	e.localGet(3);
	e.op(OP.RETURN);
	e.op(OP.END);

	// ran = call_indirect(blockIdx & 255, maxSteps - total, imageBase, chunkIdx)
	e.localGet(0);
	e.i32Const(255);
	e.op(OP.I32_AND);
	e.localGet(1);
	e.localGet(3);
	e.op(OP.I32_SUB);
	e.localGet(2);
	e.localGet(5);
	e.code.push(OP.CALL_INDIRECT);
	pushU32Leb(e.code, TYPE_CHUNK);
	e.code.push(0x00); // table 0
	e.localTee(4);

	// total += ran
	e.localGet(3);
	e.op(OP.I32_ADD);
	e.localSet(3);

	// if ran == 0 -> stop
	e.localGet(4);
	e.op(OP.I32_EQZ);
	e.op(OP.IF);
	e.op(OP.BLOCK_VOID);
	e.localGet(3);
	e.op(OP.RETURN);
	e.op(OP.END);

	// blockIdx = g_next_block; continue if blockIdx >= 0 && total < maxSteps
	e.globalGet(GLOB_NEXT_BLOCK);
	e.localTee(0);
	e.i32Const(0);
	e.op(OP.I32_GE_S);
	e.localGet(3);
	e.localGet(1);
	e.op(OP.I32_LT_S);
	e.op(OP.I32_AND);
	e.brIf(0);

	e.op(OP.END); // loop
	e.localGet(3);
	return wrapFuncBody([[3, OP.TYPE_I32]], e.code);
}

// --- Code image abstraction (reads executable bytes by RVA) ---

interface CodeRegion {
	rvaStart: number;
	rvaEnd: number;
	bytes: Uint8Array;
}

class CodeImage {
	readonly regions: CodeRegion[];
	readonly preferredImageBase: number;
	readonly relocRvas: Set<number>;
	readonly hasRelocs: boolean;
	readonly rvaStart: number;
	readonly rvaEnd: number;

	constructor(
		regions: CodeRegion[],
		preferredImageBase: number,
		relocRvas: Set<number>,
		hasRelocs: boolean,
	) {
		this.regions = regions;
		this.preferredImageBase = preferredImageBase >>> 0;
		this.relocRvas = relocRvas;
		this.hasRelocs = hasRelocs;
		let minRva = 0xffff_ffff;
		let maxRva = 0;
		for (const r of regions) {
			if (r.rvaStart < minRva) minRva = r.rvaStart;
			if (r.rvaEnd > maxRva) maxRva = r.rvaEnd;
		}
		this.rvaStart = regions.length > 0 ? minRva : 0;
		this.rvaEnd = regions.length > 0 ? maxRva : 0;
	}

	findRegion(rva: number): CodeRegion | null {
		const u = rva >>> 0;
		for (let i = 0; i < this.regions.length; i++) {
			const r = this.regions[i];
			if (u >= r.rvaStart && u < r.rvaEnd) return r;
		}
		return null;
	}

	contains(rva: number, len = 1): boolean {
		const u = rva >>> 0;
		for (let i = 0; i < this.regions.length; i++) {
			const r = this.regions[i];
			if (u >= r.rvaStart && u + len <= r.rvaEnd) return true;
		}
		return false;
	}

	readU8(rva: number): number {
		const r = this.findRegion(rva);
		if (!r) return 0;
		return r.bytes[rva - r.rvaStart];
	}
}

// --- Decoded x86-32 basic block IR ---

interface DecodedModRm {
	mod: number;
	reg: number;
	rm: number;
	isMem: boolean;
	hasSib: boolean;
	sibScale: number;
	sibIndex: number;
	sibBase: number;
	hasDisp: boolean;
	dispOnly: boolean;
	disp: number;
	dispReloc: boolean;
}

type BlockTerminator =
	| { kind: 'fallthrough'; nextRva: number }
	| { kind: 'jmp'; targetRva: number }
	| { kind: 'jcc'; cc: number; targetRva: number; fallthroughRva: number }
	| { kind: 'jecxz'; targetRva: number; fallthroughRva: number }
	| { kind: 'call'; targetRva: number; returnRva: number }
	| { kind: 'ret'; popBytes: number }
	| { kind: 'indirect_jmp' } // target already placed in CLOC.NEXT_EIP
	| { kind: 'indirect_call'; returnRva: number }; // target already placed in CLOC.NEXT_EIP

interface DecodedBlock {
	startRva: number;
	endRva: number;
	insnCount: number;
	bodyCode: number[];
	term: BlockTerminator;
	// instructions that start with 00 00 (add [eax],al): zero-filled data decodes as these
	zeroOps: number;
}

// Helper: check if any relocation overlaps [rva, rva + len) other than an exact 4-byte HIGHLOW at rva.
function hasPartialReloc(relocRvas: Set<number>, rva: number, len: number): boolean {
	if (relocRvas.size === 0) return false;
	for (let i = 0; i < len; i++) {
		if (relocRvas.has((rva + i) >>> 0)) return true;
	}
	return false;
}

class BlockDecoder {
	private readonly img: CodeImage;
	private readonly region: CodeRegion;
	private readonly bytes: Uint8Array;
	private readonly regStart: number;
	private readonly regEnd: number;
	private rva: number;
	private readonly startRva: number;
	private readonly e = new WasmEmitter();

	constructor(img: CodeImage, region: CodeRegion, startRva: number) {
		this.img = img;
		this.region = region;
		this.bytes = region.bytes;
		this.regStart = region.rvaStart;
		this.regEnd = region.rvaEnd;
		this.startRva = startRva >>> 0;
		this.rva = this.startRva;
	}

	private canRead(n: number): boolean {
		return this.rva + n <= this.regEnd;
	}

	private readU8(): number {
		const v = this.bytes[this.rva - this.regStart];
		this.rva++;
		return v;
	}

	private readI8(): number {
		return (this.readU8() << 24) >> 24;
	}

	private readU16(): number {
		const b0 = this.readU8();
		const b1 = this.readU8();
		return b0 | (b1 << 8);
	}

	private readU32(): { val: number; isReloc: boolean; badReloc: boolean } {
		const rva = this.rva;
		const b0 = this.readU8();
		const b1 = this.readU8();
		const b2 = this.readU8();
		const b3 = this.readU8();
		const val = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) | 0;
		const isReloc = this.img.relocRvas.has(rva);
		const badReloc =
			this.img.relocRvas.has(rva + 1) ||
			this.img.relocRvas.has(rva + 2) ||
			this.img.relocRvas.has(rva + 3);
		return { val, isReloc, badReloc };
	}

	private emitImm32(val: number, isReloc: boolean): void {
		if (isReloc) {
			// (val - preferredImageBase) + imageBase
			this.e.i32Const((val - this.img.preferredImageBase) | 0);
			this.e.localGet(CLOC.IMG_BASE);
			this.e.op(OP.I32_ADD);
		} else {
			this.e.i32Const(val | 0);
		}
	}

	private decodeModRm(): DecodedModRm | null {
		if (!this.canRead(1)) return null;
		const b = this.readU8();
		const mod = (b >>> 6) & 3;
		const reg = (b >>> 3) & 7;
		const rm = b & 7;
		if (mod === 3) {
			return {
				mod, reg, rm, isMem: false,
				hasSib: false, sibScale: 0, sibIndex: 4, sibBase: 0,
				hasDisp: false, dispOnly: false, disp: 0, dispReloc: false,
			};
		}
		let hasSib = false;
		let sibScale = 0;
		let sibIndex = 4;
		let sibBase = 0;
		let hasDisp = false;
		let dispOnly = false;
		let disp = 0;
		let dispReloc = false;

		if (rm === 4) {
			if (!this.canRead(1)) return null;
			const sib = this.readU8();
			hasSib = true;
			sibScale = (sib >>> 6) & 3;
			sibIndex = (sib >>> 3) & 7;
			sibBase = sib & 7;
			if (sibBase === 5 && mod === 0) {
				if (!this.canRead(4)) return null;
				const d = this.readU32();
				if (d.badReloc) return null;
				disp = d.val;
				dispReloc = d.isReloc;
				hasDisp = true;
				dispOnly = true;
			}
		} else if (mod === 0 && rm === 5) {
			if (!this.canRead(4)) return null;
			const d = this.readU32();
			if (d.badReloc) return null;
			disp = d.val;
			dispReloc = d.isReloc;
			hasDisp = true;
			dispOnly = true;
		}

		if (mod === 1) {
			if (!this.canRead(1)) return null;
			disp = this.readI8();
			hasDisp = true;
		} else if (mod === 2) {
			if (!this.canRead(4)) return null;
			const d = this.readU32();
			if (d.badReloc) return null;
			disp = d.val;
			dispReloc = d.isReloc;
			hasDisp = true;
		}

		return {
			mod, reg, rm, isMem: true,
			hasSib, sibScale, sibIndex, sibBase,
			hasDisp, dispOnly, disp, dispReloc,
		};
	}

	private emitAddr(m: DecodedModRm, useFs: boolean): void {
		let terms = 0;
		if (m.hasSib) {
			if (!m.dispOnly) {
				this.e.regGet(m.sibBase);
				terms++;
			}
			if (m.sibIndex !== 4) {
				this.e.regGet(m.sibIndex);
				if (m.sibScale > 0) {
					this.e.i32Const(m.sibScale);
					this.e.op(OP.I32_SHL);
				}
				if (terms > 0) this.e.op(OP.I32_ADD);
				terms++;
			}
		} else if (!m.dispOnly) {
			this.e.regGet(m.rm);
			terms++;
		}
		if (m.hasDisp && (m.disp !== 0 || m.dispReloc || terms === 0)) {
			this.emitImm32(m.disp, m.dispReloc);
			if (terms > 0) this.e.op(OP.I32_ADD);
			terms++;
		}
		if (useFs) {
			this.e.localGet(CLOC.FS_BASE);
			if (terms > 0) this.e.op(OP.I32_ADD);
			terms++;
		}
		if (terms === 0) {
			this.e.i32Const(0);
		}
	}

	private emitReadRm(m: DecodedModRm, bits: 8 | 16 | 32, useFs: boolean, saveAddr = false): void {
		if (!m.isMem) {
			if (bits === 8) this.e.emitReadReg8(m.rm);
			else if (bits === 16) this.e.emitReadReg16(m.rm);
			else this.e.regGet(m.rm);
			return;
		}
		this.emitAddr(m, useFs);
		if (saveAddr) this.e.localTee(CLOC.TMP_ADDR);
		this.e.call(bits === 8 ? FN_R8 : bits === 16 ? FN_R16 : FN_R32);
	}

	private emitWriteRmFromStack(m: DecodedModRm, bits: 8 | 16 | 32, useFs: boolean, useSavedAddr = false): void {
		if (!m.isMem) {
			if (bits === 8) this.e.emitWriteReg8FromStack(m.rm);
			else if (bits === 16) this.e.emitWriteReg16FromStack(m.rm);
			else this.e.regSet(m.rm);
			return;
		}
		this.e.localSet(CLOC.TMP1);
		if (useSavedAddr) this.e.localGet(CLOC.TMP_ADDR);
		else this.emitAddr(m, useFs);
		this.e.localGet(CLOC.TMP1);
		this.e.call(bits === 8 ? FN_W8 : bits === 16 ? FN_W16 : FN_W32);
	}

	private emitPush32FromStack(): void {
		this.e.localSet(CLOC.TMP1);
		this.e.regGet(4); // ESP
		this.e.i32Const(4);
		this.e.op(OP.I32_SUB);
		this.e.localTee(CLOC.EAX + 4);
		this.e.localGet(CLOC.TMP1);
		this.e.call(FN_W32);
	}

	private emitPop32ToStack(): void {
		this.e.regGet(4); // ESP
		this.e.call(FN_R32);
		this.e.regGet(4);
		this.e.i32Const(4);
		this.e.op(OP.I32_ADD);
		this.e.regSet(4);
	}

	private emitAluCall(aluOp: number, bits: 8 | 16 | 32): void {
		// Stack has [a, b]; leaves result on stack (or a for CMP, handled by caller).
		switch (aluOp) {
			case 0: // ADD
				this.e.call(bits === 8 ? FN_ADD8 : bits === 16 ? FN_ADD16 : FN_ADD32);
				break;
			case 1: // OR
				this.e.op(OP.I32_OR);
				this.e.call(bits === 8 ? FN_LOGIC8 : bits === 16 ? FN_LOGIC16 : FN_LOGIC32);
				break;
			case 2: // ADC
				this.e.call(bits === 8 ? FN_ADC8 : bits === 16 ? FN_ADC16 : FN_ADC32);
				break;
			case 3: // SBB
				this.e.call(bits === 8 ? FN_SBB8 : bits === 16 ? FN_SBB16 : FN_SBB32);
				break;
			case 4: // AND
				this.e.op(OP.I32_AND);
				this.e.call(bits === 8 ? FN_LOGIC8 : bits === 16 ? FN_LOGIC16 : FN_LOGIC32);
				break;
			case 5: // SUB
			case 7: // CMP
				this.e.call(bits === 8 ? FN_SUB8 : bits === 16 ? FN_SUB16 : FN_SUB32);
				break;
			case 6: // XOR
				this.e.op(OP.I32_XOR);
				this.e.call(bits === 8 ? FN_LOGIC8 : bits === 16 ? FN_LOGIC16 : FN_LOGIC32);
				break;
		}
	}

	decode(): DecodedBlock | null {
		let insnCount = 0;
		let term: BlockTerminator | null = null;

		let zeroOps = 0;
		while (insnCount < MAX_BLOCK_INSNS && this.rva - this.startRva < MAX_BLOCK_BYTES && this.canRead(1)) {
			const insnStartRva = this.rva;
			const codeMark = this.e.code.length;
			if (this.canRead(2) && this.bytes[this.rva - this.regStart] === 0 && this.bytes[this.rva - this.regStart + 1] === 0) zeroOps++;

			const res = this.decodeOneInsn();
			if (res === 'unsupported') {
				this.rva = insnStartRva;
				this.e.code.length = codeMark;
				break;
			}
			// Guard: if any non-disp/imm byte of the instruction overlapped a relocation, abort this insn.
			// (disp32/imm32 relocs are handled inline; opcode/prefix bytes should never be relocated.)
			if (this.img.relocRvas.has(insnStartRva)) {
				this.rva = insnStartRva;
				this.e.code.length = codeMark;
				break;
			}

			insnCount++;
			if (res !== 'continue') {
				term = res;
				break;
			}
		}

		if (insnCount === 0) return null;
		return {
			startRva: this.startRva,
			endRva: this.rva,
			insnCount,
			bodyCode: this.e.code,
			term: term ?? { kind: 'fallthrough', nextRva: this.rva },
			zeroOps,
		};
	}

	private decodeOneInsn(): 'continue' | 'unsupported' | BlockTerminator {
		let op16 = false;
		let useFs = false;
		let prefixCount = 0;

		while (prefixCount < 4 && this.canRead(1)) {
			const p = this.bytes[this.rva - this.regStart];
			if (p === 0x66) { op16 = true; this.rva++; prefixCount++; continue; }
			if (p === 0x64) { useFs = true; this.rva++; prefixCount++; continue; }
			if (p === 0x26 || p === 0x2e || p === 0x36 || p === 0x3e || p === 0xf0) {
				this.rva++; prefixCount++; continue;
			}
			break;
		}
		if (!this.canRead(1)) return 'unsupported';
		const op = this.readU8();
		const bits: 16 | 32 = op16 ? 16 : 32;

		// 0x00..0x3D: Standard ALU (ADD/OR/ADC/SBB/AND/SUB/XOR/CMP)
		if ((op & 0xc4) === 0x00 && (op & 7) <= 5) {
			const aluOp = (op >>> 3) & 7;
			const sub = op & 7;
			if (sub === 0) { // ALU r/m8, r8
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.emitReadRm(m, 8, useFs, true);
				this.e.emitReadReg8(m.reg);
				this.emitAluCall(aluOp, 8);
				if (aluOp === 7) this.e.op(OP.DROP);
				else this.emitWriteRmFromStack(m, 8, useFs, true);
				return 'continue';
			}
			if (sub === 1) { // ALU r/m32/16, r32/16
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.emitReadRm(m, bits, useFs, true);
				if (bits === 16) this.e.emitReadReg16(m.reg); else this.e.regGet(m.reg);
				this.emitAluCall(aluOp, bits);
				if (aluOp === 7) this.e.op(OP.DROP);
				else this.emitWriteRmFromStack(m, bits, useFs, true);
				return 'continue';
			}
			if (sub === 2) { // ALU r8, r/m8
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.e.emitReadReg8(m.reg);
				this.emitReadRm(m, 8, useFs, false);
				this.emitAluCall(aluOp, 8);
				if (aluOp === 7) this.e.op(OP.DROP);
				else this.e.emitWriteReg8FromStack(m.reg);
				return 'continue';
			}
			if (sub === 3) { // ALU r32/16, r/m32/16
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				if (bits === 16) this.e.emitReadReg16(m.reg); else this.e.regGet(m.reg);
				this.emitReadRm(m, bits, useFs, false);
				this.emitAluCall(aluOp, bits);
				if (aluOp === 7) this.e.op(OP.DROP);
				else if (bits === 16) this.e.emitWriteReg16FromStack(m.reg); else this.e.regSet(m.reg);
				return 'continue';
			}
			if (sub === 4) { // ALU AL, imm8
				if (!this.canRead(1)) return 'unsupported';
				const imm = this.readU8();
				this.e.emitReadReg8(0);
				this.e.i32Const(imm);
				this.emitAluCall(aluOp, 8);
				if (aluOp === 7) this.e.op(OP.DROP);
				else this.e.emitWriteReg8FromStack(0);
				return 'continue';
			}
			if (sub === 5) { // ALU EAX/AX, imm32/16
				if (bits === 16) {
					if (!this.canRead(2)) return 'unsupported';
					const imm = this.readU16();
					this.e.emitReadReg16(0);
					this.e.i32Const(imm);
					this.emitAluCall(aluOp, 16);
					if (aluOp === 7) this.e.op(OP.DROP);
					else this.e.emitWriteReg16FromStack(0);
				} else {
					if (!this.canRead(4)) return 'unsupported';
					const imm = this.readU32(); if (imm.badReloc) return 'unsupported';
					this.e.regGet(0);
					this.emitImm32(imm.val, imm.isReloc);
					this.emitAluCall(aluOp, 32);
					if (aluOp === 7) this.e.op(OP.DROP);
					else this.e.regSet(0);
				}
				return 'continue';
			}
		}

		// 0x40..0x47: INC r32/16
		if (op >= 0x40 && op <= 0x47) {
			const r = op & 7;
			if (bits === 16) {
				this.e.emitReadReg16(r);
				this.e.call(FN_INC16);
				this.e.emitWriteReg16FromStack(r);
			} else {
				this.e.regGet(r);
				this.e.call(FN_INC32);
				this.e.regSet(r);
			}
			return 'continue';
		}

		// 0x48..0x4F: DEC r32/16
		if (op >= 0x48 && op <= 0x4f) {
			const r = op & 7;
			if (bits === 16) {
				this.e.emitReadReg16(r);
				this.e.call(FN_DEC16);
				this.e.emitWriteReg16FromStack(r);
			} else {
				this.e.regGet(r);
				this.e.call(FN_DEC32);
				this.e.regSet(r);
			}
			return 'continue';
		}

		// 0x50..0x57: PUSH r32 (skip 16-bit push to keep stack exact)
		if (op >= 0x50 && op <= 0x57) {
			if (op16) return 'unsupported';
			const r = op & 7;
			this.e.regGet(r);
			this.emitPush32FromStack();
			return 'continue';
		}

		// 0x58..0x5F: POP r32
		if (op >= 0x58 && op <= 0x5f) {
			if (op16) return 'unsupported';
			const r = op & 7;
			this.emitPop32ToStack();
			this.e.regSet(r);
			return 'continue';
		}

		// 0x68: PUSH imm32
		if (op === 0x68) {
			if (op16 || !this.canRead(4)) return 'unsupported';
			const imm = this.readU32(); if (imm.badReloc) return 'unsupported';
			this.emitImm32(imm.val, imm.isReloc);
			this.emitPush32FromStack();
			return 'continue';
		}

		// 0x6A: PUSH imm8 (sign-extended)
		if (op === 0x6a) {
			if (op16 || !this.canRead(1)) return 'unsupported';
			const imm = this.readI8();
			this.e.i32Const(imm);
			this.emitPush32FromStack();
			return 'continue';
		}

		// 0x69 / 0x6B: IMUL r32, r/m32, imm32 / imm8
		if (op === 0x69 || op === 0x6b) {
			if (op16) return 'unsupported';
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			if (op === 0x69) {
				if (!this.canRead(4)) return 'unsupported';
				const imm = this.readU32(); if (imm.badReloc) return 'unsupported';
				this.emitReadRm(m, 32, useFs, false);
				this.emitImm32(imm.val, imm.isReloc);
			} else {
				if (!this.canRead(1)) return 'unsupported';
				const imm = this.readI8();
				this.emitReadRm(m, 32, useFs, false);
				this.e.i32Const(imm);
			}
			this.e.call(FN_IMUL32);
			this.e.regSet(m.reg);
			return 'continue';
		}

		// 0x70..0x7F: Jcc rel8
		if (op >= 0x70 && op <= 0x7f) {
			if (!this.canRead(1)) return 'unsupported';
			const rel = this.readI8();
			const fallthroughRva = this.rva;
			const targetRva = (fallthroughRva + rel) >>> 0;
			return { kind: 'jcc', cc: op & 0xf, targetRva, fallthroughRva };
		}

		// 0x80 / 0x82: ALU r/m8, imm8
		if (op === 0x80 || op === 0x82) {
			const m = this.decodeModRm(); if (!m || !this.canRead(1)) return 'unsupported';
			const imm = this.readU8();
			this.emitReadRm(m, 8, useFs, true);
			this.e.i32Const(imm);
			this.emitAluCall(m.reg, 8);
			if (m.reg === 7) this.e.op(OP.DROP);
			else this.emitWriteRmFromStack(m, 8, useFs, true);
			return 'continue';
		}

		// 0x81: ALU r/m32/16, imm32/16
		if (op === 0x81) {
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			if (bits === 16) {
				if (!this.canRead(2)) return 'unsupported';
				const imm = this.readU16();
				this.emitReadRm(m, 16, useFs, true);
				this.e.i32Const(imm);
			} else {
				if (!this.canRead(4)) return 'unsupported';
				const imm = this.readU32(); if (imm.badReloc) return 'unsupported';
				this.emitReadRm(m, 32, useFs, true);
				this.emitImm32(imm.val, imm.isReloc);
			}
			this.emitAluCall(m.reg, bits);
			if (m.reg === 7) this.e.op(OP.DROP);
			else this.emitWriteRmFromStack(m, bits, useFs, true);
			return 'continue';
		}

		// 0x83: ALU r/m32/16, sign-ext imm8
		if (op === 0x83) {
			const m = this.decodeModRm(); if (!m || !this.canRead(1)) return 'unsupported';
			const imm = this.readI8();
			this.emitReadRm(m, bits, useFs, true);
			this.e.i32Const(bits === 16 ? (imm & 0xffff) : imm);
			this.emitAluCall(m.reg, bits);
			if (m.reg === 7) this.e.op(OP.DROP);
			else this.emitWriteRmFromStack(m, bits, useFs, true);
			return 'continue';
		}

		// 0x84 / 0x85: TEST r/m, r
		if (op === 0x84 || op === 0x85) {
			const w: 8 | 16 | 32 = op === 0x84 ? 8 : bits;
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			this.emitReadRm(m, w, useFs, false);
			if (w === 8) this.e.emitReadReg8(m.reg);
			else if (w === 16) this.e.emitReadReg16(m.reg);
			else this.e.regGet(m.reg);
			this.e.op(OP.I32_AND);
			this.e.call(w === 8 ? FN_LOGIC8 : w === 16 ? FN_LOGIC16 : FN_LOGIC32);
			this.e.op(OP.DROP);
			return 'continue';
		}

		// 0x86 / 0x87: XCHG r/m, r
		if (op === 0x86 || op === 0x87) {
			const w: 8 | 16 | 32 = op === 0x86 ? 8 : bits;
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			this.emitReadRm(m, w, useFs, true);
			this.e.localSet(CLOC.TMP0); // old rm
			if (w === 8) this.e.emitReadReg8(m.reg);
			else if (w === 16) this.e.emitReadReg16(m.reg);
			else this.e.regGet(m.reg);
			this.emitWriteRmFromStack(m, w, useFs, true);
			this.e.localGet(CLOC.TMP0);
			if (w === 8) this.e.emitWriteReg8FromStack(m.reg);
			else if (w === 16) this.e.emitWriteReg16FromStack(m.reg);
			else this.e.regSet(m.reg);
			return 'continue';
		}

		// 0x88..0x8B: MOV
		if (op === 0x88) { // MOV r/m8, r8
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			this.e.emitReadReg8(m.reg);
			this.emitWriteRmFromStack(m, 8, useFs, false);
			return 'continue';
		}
		if (op === 0x89) { // MOV r/m32/16, r32/16
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			if (bits === 16) this.e.emitReadReg16(m.reg); else this.e.regGet(m.reg);
			this.emitWriteRmFromStack(m, bits, useFs, false);
			return 'continue';
		}
		if (op === 0x8a) { // MOV r8, r/m8
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			this.emitReadRm(m, 8, useFs, false);
			this.e.emitWriteReg8FromStack(m.reg);
			return 'continue';
		}
		if (op === 0x8b) { // MOV r32/16, r/m32/16
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			this.emitReadRm(m, bits, useFs, false);
			if (bits === 16) this.e.emitWriteReg16FromStack(m.reg); else this.e.regSet(m.reg);
			return 'continue';
		}

		// 0x8D: LEA r32, m
		if (op === 0x8d) {
			if (op16) return 'unsupported';
			const m = this.decodeModRm(); if (!m || !m.isMem) return 'unsupported';
			this.emitAddr(m, false); // LEA ignores segment override
			this.e.regSet(m.reg);
			return 'continue';
		}

		// 0x8F /0: POP r/m32
		if (op === 0x8f) {
			if (op16) return 'unsupported';
			const m = this.decodeModRm(); if (!m || m.reg !== 0) return 'unsupported';
			this.emitPop32ToStack();
			this.emitWriteRmFromStack(m, 32, useFs, false);
			return 'continue';
		}

		// 0x90: NOP
		if (op === 0x90) return 'continue';

		// 0x91..0x97: XCHG EAX, r32
		if (op >= 0x91 && op <= 0x97) {
			if (op16) return 'unsupported';
			const r = op & 7;
			this.e.regGet(0);
			this.e.localSet(CLOC.TMP0);
			this.e.regGet(r);
			this.e.regSet(0);
			this.e.localGet(CLOC.TMP0);
			this.e.regSet(r);
			return 'continue';
		}

		// 0x98: CBW / CWDE
		if (op === 0x98) {
			if (op16) {
				this.e.regGet(0);
				this.e.i32Const(24);
				this.e.op(OP.I32_SHL);
				this.e.i32Const(24);
				this.e.op(OP.I32_SHR_S);
				this.e.emitWriteReg16FromStack(0);
			} else {
				this.e.regGet(0);
				this.e.i32Const(16);
				this.e.op(OP.I32_SHL);
				this.e.i32Const(16);
				this.e.op(OP.I32_SHR_S);
				this.e.regSet(0);
			}
			return 'continue';
		}

		// 0x99: CDQ (32-bit)
		if (op === 0x99) {
			if (op16) return 'unsupported';
			this.e.regGet(0);
			this.e.i32Const(31);
			this.e.op(OP.I32_SHR_S);
			this.e.regSet(2); // EDX
			return 'continue';
		}

		// 0xA0..0xA3: MOV AL/EAX, moffs / moffs, AL/EAX
		if (op >= 0xa0 && op <= 0xa3) {
			if (!this.canRead(4)) return 'unsupported';
			const addr = this.readU32(); if (addr.badReloc) return 'unsupported';
			this.emitImm32(addr.val, addr.isReloc);
			if (useFs) {
				this.e.localGet(CLOC.FS_BASE);
				this.e.op(OP.I32_ADD);
			}
			if (op === 0xa0) {
				this.e.call(FN_R8);
				this.e.emitWriteReg8FromStack(0);
			} else if (op === 0xa1) {
				this.e.call(bits === 16 ? FN_R16 : FN_R32);
				if (bits === 16) this.e.emitWriteReg16FromStack(0); else this.e.regSet(0);
			} else if (op === 0xa2) {
				this.e.emitReadReg8(0);
				this.e.call(FN_W8);
			} else {
				if (bits === 16) this.e.emitReadReg16(0); else this.e.regGet(0);
				this.e.call(bits === 16 ? FN_W16 : FN_W32);
			}
			return 'continue';
		}

		// 0xA8 / 0xA9: TEST AL/EAX, imm
		if (op === 0xa8) {
			if (!this.canRead(1)) return 'unsupported';
			const imm = this.readU8();
			this.e.emitReadReg8(0);
			this.e.i32Const(imm);
			this.e.op(OP.I32_AND);
			this.e.call(FN_LOGIC8);
			this.e.op(OP.DROP);
			return 'continue';
		}
		if (op === 0xa9) {
			if (bits === 16) {
				if (!this.canRead(2)) return 'unsupported';
				const imm = this.readU16();
				this.e.emitReadReg16(0);
				this.e.i32Const(imm);
				this.e.op(OP.I32_AND);
				this.e.call(FN_LOGIC16);
			} else {
				if (!this.canRead(4)) return 'unsupported';
				const imm = this.readU32(); if (imm.badReloc) return 'unsupported';
				this.e.regGet(0);
				this.emitImm32(imm.val, imm.isReloc);
				this.e.op(OP.I32_AND);
				this.e.call(FN_LOGIC32);
			}
			this.e.op(OP.DROP);
			return 'continue';
		}

		// 0xB0..0xB7: MOV r8, imm8
		if (op >= 0xb0 && op <= 0xb7) {
			if (!this.canRead(1)) return 'unsupported';
			const imm = this.readU8();
			this.e.i32Const(imm);
			this.e.emitWriteReg8FromStack(op & 7);
			return 'continue';
		}

		// 0xB8..0xBF: MOV r32/16, imm32/16
		if (op >= 0xb8 && op <= 0xbf) {
			const r = op & 7;
			if (bits === 16) {
				if (!this.canRead(2)) return 'unsupported';
				const imm = this.readU16();
				this.e.i32Const(imm);
				this.e.emitWriteReg16FromStack(r);
			} else {
				if (!this.canRead(4)) return 'unsupported';
				const imm = this.readU32(); if (imm.badReloc) return 'unsupported';
				this.emitImm32(imm.val, imm.isReloc);
				this.e.regSet(r);
			}
			return 'continue';
		}

		// 0xC0 / 0xC1 / 0xD0 / 0xD1 / 0xD2 / 0xD3: SHL/SHR/SAR
		if (op === 0xc0 || op === 0xc1 || op === 0xd0 || op === 0xd1 || op === 0xd2 || op === 0xd3) {
			const w: 8 | 16 | 32 = (op & 1) === 0 ? 8 : bits;
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			if (m.reg !== 4 && m.reg !== 5 && m.reg !== 6 && m.reg !== 7) return 'unsupported';
			let immCount = -1;
			if (op === 0xc0 || op === 0xc1) {
				if (!this.canRead(1)) return 'unsupported';
				immCount = this.readU8();
			} else if (op === 0xd0 || op === 0xd1) {
				immCount = 1;
			}
			this.emitReadRm(m, w, useFs, true);
			if (immCount >= 0) this.e.i32Const(immCount);
			else this.e.emitReadReg8(1); // CL
			const shiftFn = (m.reg === 4 || m.reg === 6)
				? (w === 8 ? FN_SHL8 : w === 16 ? FN_SHL16 : FN_SHL32)
				: m.reg === 5
					? (w === 8 ? FN_SHR8 : w === 16 ? FN_SHR16 : FN_SHR32)
					: (w === 8 ? FN_SAR8 : w === 16 ? FN_SAR16 : FN_SAR32);
			this.e.call(shiftFn);
			this.emitWriteRmFromStack(m, w, useFs, true);
			return 'continue';
		}

		// 0xC2: RET imm16
		if (op === 0xc2) {
			if (op16 || !this.canRead(2)) return 'unsupported';
			const popBytes = this.readU16();
			return { kind: 'ret', popBytes };
		}

		// 0xC3: RET
		if (op === 0xc3) {
			if (op16) return 'unsupported';
			return { kind: 'ret', popBytes: 0 };
		}

		// 0xC6 /0: MOV r/m8, imm8
		if (op === 0xc6) {
			const m = this.decodeModRm(); if (!m || m.reg !== 0 || !this.canRead(1)) return 'unsupported';
			const imm = this.readU8();
			this.e.i32Const(imm);
			this.emitWriteRmFromStack(m, 8, useFs, false);
			return 'continue';
		}

		// 0xC7 /0: MOV r/m32/16, imm32/16
		if (op === 0xc7) {
			const m = this.decodeModRm(); if (!m || m.reg !== 0) return 'unsupported';
			if (bits === 16) {
				if (!this.canRead(2)) return 'unsupported';
				const imm = this.readU16();
				this.e.i32Const(imm);
				this.emitWriteRmFromStack(m, 16, useFs, false);
			} else {
				if (!this.canRead(4)) return 'unsupported';
				const imm = this.readU32(); if (imm.badReloc) return 'unsupported';
				this.emitImm32(imm.val, imm.isReloc);
				this.emitWriteRmFromStack(m, 32, useFs, false);
			}
			return 'continue';
		}

		// 0xC9: LEAVE
		if (op === 0xc9) {
			if (op16) return 'unsupported';
			this.e.regGet(5); // EBP
			this.e.regSet(4); // ESP = EBP
			this.emitPop32ToStack();
			this.e.regSet(5); // EBP = pop32()
			return 'continue';
		}

		// 0xE3: JECXZ rel8
		if (op === 0xe3) {
			if (op16 || !this.canRead(1)) return 'unsupported';
			const rel = this.readI8();
			const fallthroughRva = this.rva;
			const targetRva = (fallthroughRva + rel) >>> 0;
			return { kind: 'jecxz', targetRva, fallthroughRva };
		}

		// 0xE8: CALL rel32
		if (op === 0xe8) {
			if (op16 || !this.canRead(4)) return 'unsupported';
			const rel = this.readU32(); if (rel.isReloc || rel.badReloc) return 'unsupported';
			const returnRva = this.rva;
			const targetRva = (returnRva + rel.val) >>> 0;
			return { kind: 'call', targetRva, returnRva };
		}

		// 0xE9: JMP rel32
		if (op === 0xe9) {
			if (op16 || !this.canRead(4)) return 'unsupported';
			const rel = this.readU32(); if (rel.isReloc || rel.badReloc) return 'unsupported';
			const targetRva = (this.rva + rel.val) >>> 0;
			return { kind: 'jmp', targetRva };
		}

		// 0xEB: JMP rel8
		if (op === 0xeb) {
			if (!this.canRead(1)) return 'unsupported';
			const rel = this.readI8();
			const targetRva = (this.rva + rel) >>> 0;
			return { kind: 'jmp', targetRva };
		}

		// 0xF6 / 0xF7: TEST / NOT / NEG
		if (op === 0xf6 || op === 0xf7) {
			const w: 8 | 16 | 32 = op === 0xf6 ? 8 : bits;
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			if (m.reg === 0 || m.reg === 1) { // TEST r/m, imm
				this.emitReadRm(m, w, useFs, false);
				if (w === 8) {
					if (!this.canRead(1)) return 'unsupported';
					this.e.i32Const(this.readU8());
				} else if (w === 16) {
					if (!this.canRead(2)) return 'unsupported';
					this.e.i32Const(this.readU16());
				} else {
					if (!this.canRead(4)) return 'unsupported';
					const imm = this.readU32(); if (imm.badReloc) return 'unsupported';
					this.emitImm32(imm.val, imm.isReloc);
				}
				this.e.op(OP.I32_AND);
				this.e.call(w === 8 ? FN_LOGIC8 : w === 16 ? FN_LOGIC16 : FN_LOGIC32);
				this.e.op(OP.DROP);
				return 'continue';
			}
			if (m.reg === 2) { // NOT r/m
				this.emitReadRm(m, w, useFs, true);
				this.e.i32Const(-1);
				this.e.op(OP.I32_XOR);
				this.emitWriteRmFromStack(m, w, useFs, true);
				return 'continue';
			}
			if (m.reg === 3) { // NEG r/m (0 - r/m)
				this.e.i32Const(0);
				this.emitReadRm(m, w, useFs, true);
				this.e.call(w === 8 ? FN_SUB8 : w === 16 ? FN_SUB16 : FN_SUB32);
				this.emitWriteRmFromStack(m, w, useFs, true);
				return 'continue';
			}
			return 'unsupported';
		}

		// 0xF8 / 0xF9 / 0xFC / 0xFD: CLC, STC, CLD, STD
		if (op === 0xf8 || op === 0xf9 || op === 0xfc || op === 0xfd) {
			const flag = (op === 0xf8 || op === 0xf9) ? EFLAGS.CF : EFLAGS.DF;
			const set = op === 0xf9 || op === 0xfd;
			this.e.globalGet(GLOB_EFLAGS);
			if (set) {
				this.e.i32Const(flag);
				this.e.op(OP.I32_OR);
			} else {
				this.e.i32Const(~flag);
				this.e.op(OP.I32_AND);
			}
			this.e.globalSet(GLOB_EFLAGS);
			return 'continue';
		}

		// 0xFE: INC/DEC r/m8
		if (op === 0xfe) {
			const m = this.decodeModRm(); if (!m || (m.reg !== 0 && m.reg !== 1)) return 'unsupported';
			this.emitReadRm(m, 8, useFs, true);
			this.e.call(m.reg === 0 ? FN_INC8 : FN_DEC8);
			this.emitWriteRmFromStack(m, 8, useFs, true);
			return 'continue';
		}

		// 0xFF: INC/DEC/CALL/JMP/PUSH r/m32
		if (op === 0xff) {
			const m = this.decodeModRm(); if (!m) return 'unsupported';
			if (m.reg === 0 || m.reg === 1) {
				this.emitReadRm(m, bits, useFs, true);
				this.e.call(m.reg === 0 ? (bits === 16 ? FN_INC16 : FN_INC32) : (bits === 16 ? FN_DEC16 : FN_DEC32));
				this.emitWriteRmFromStack(m, bits, useFs, true);
				return 'continue';
			}
			if (m.reg === 2 && !op16) { // CALL r/m32
				this.emitReadRm(m, 32, useFs, false);
				this.e.localSet(CLOC.NEXT_EIP);
				return { kind: 'indirect_call', returnRva: this.rva };
			}
			if (m.reg === 4 && !op16) { // JMP r/m32
				this.emitReadRm(m, 32, useFs, false);
				this.e.localSet(CLOC.NEXT_EIP);
				return { kind: 'indirect_jmp' };
			}
			if (m.reg === 6 && !op16) { // PUSH r/m32
				this.emitReadRm(m, 32, useFs, false);
				this.emitPush32FromStack();
				return 'continue';
			}
			return 'unsupported';
		}

		// 0x0F two-byte opcodes
		if (op === 0x0f) {
			if (!this.canRead(1)) return 'unsupported';
			const op2 = this.readU8();

			// 0x0F 0x1F: multi-byte NOP
			if (op2 === 0x1f) {
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				return 'continue';
			}

			// 0x0F 0x40..0x4F: CMOVcc r32, r/m32
			if (op2 >= 0x40 && op2 <= 0x4f) {
				if (op16) return 'unsupported';
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.emitReadRm(m, 32, useFs, false);
				this.e.regGet(m.reg);
				this.e.i32Const(op2 & 0xf);
				this.e.call(FN_COND);
				this.e.op(OP.SELECT);
				this.e.regSet(m.reg);
				return 'continue';
			}

			// 0x0F 0x80..0x8F: Jcc rel32
			if (op2 >= 0x80 && op2 <= 0x8f) {
				if (op16 || !this.canRead(4)) return 'unsupported';
				const rel = this.readU32(); if (rel.isReloc || rel.badReloc) return 'unsupported';
				const fallthroughRva = this.rva;
				const targetRva = (fallthroughRva + rel.val) >>> 0;
				return { kind: 'jcc', cc: op2 & 0xf, targetRva, fallthroughRva };
			}

			// 0x0F 0x90..0x9F: SETcc r/m8
			if (op2 >= 0x90 && op2 <= 0x9f) {
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.e.i32Const(op2 & 0xf);
				this.e.call(FN_COND);
				this.emitWriteRmFromStack(m, 8, useFs, false);
				return 'continue';
			}

			// 0x0F 0xAF: IMUL r32, r/m32
			if (op2 === 0xaf) {
				if (op16) return 'unsupported';
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.e.regGet(m.reg);
				this.emitReadRm(m, 32, useFs, false);
				this.e.call(FN_IMUL32);
				this.e.regSet(m.reg);
				return 'continue';
			}

			// 0x0F 0xB6: MOVZX r32/16, r/m8
			if (op2 === 0xb6) {
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.emitReadRm(m, 8, useFs, false);
				if (bits === 16) this.e.emitWriteReg16FromStack(m.reg); else this.e.regSet(m.reg);
				return 'continue';
			}

			// 0x0F 0xB7: MOVZX r32, r/m16
			if (op2 === 0xb7) {
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.emitReadRm(m, 16, useFs, false);
				if (bits === 16) this.e.emitWriteReg16FromStack(m.reg); else this.e.regSet(m.reg);
				return 'continue';
			}

			// 0x0F 0xBE: MOVSX r32/16, r/m8
			if (op2 === 0xbe) {
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.emitReadRm(m, 8, useFs, false);
				this.e.i32Const(24);
				this.e.op(OP.I32_SHL);
				this.e.i32Const(24);
				this.e.op(OP.I32_SHR_S);
				if (bits === 16) this.e.emitWriteReg16FromStack(m.reg); else this.e.regSet(m.reg);
				return 'continue';
			}

			// 0x0F 0xBF: MOVSX r32, r/m16
			if (op2 === 0xbf) {
				const m = this.decodeModRm(); if (!m) return 'unsupported';
				this.emitReadRm(m, 16, useFs, false);
				this.e.i32Const(16);
				this.e.op(OP.I32_SHL);
				this.e.i32Const(16);
				this.e.op(OP.I32_SHR_S);
				if (bits === 16) this.e.emitWriteReg16FromStack(m.reg); else this.e.regSet(m.reg);
				return 'continue';
			}

			// 0x0F 0xC8..0xCF: BSWAP r32
			if (op2 >= 0xc8 && op2 <= 0xcf) {
				if (op16) return 'unsupported';
				const r = op2 & 7;
				this.e.regGet(r);
				this.e.localSet(CLOC.TMP0);
				// ((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24)
				this.e.localGet(CLOC.TMP0); this.e.i32Const(0xff); this.e.op(OP.I32_AND); this.e.i32Const(24); this.e.op(OP.I32_SHL);
				this.e.localGet(CLOC.TMP0); this.e.i32Const(0xff00); this.e.op(OP.I32_AND); this.e.i32Const(8); this.e.op(OP.I32_SHL);
				this.e.op(OP.I32_OR);
				this.e.localGet(CLOC.TMP0); this.e.i32Const(8); this.e.op(OP.I32_SHR_U); this.e.i32Const(0xff00); this.e.op(OP.I32_AND);
				this.e.op(OP.I32_OR);
				this.e.localGet(CLOC.TMP0); this.e.i32Const(24); this.e.op(OP.I32_SHR_U);
				this.e.op(OP.I32_OR);
				this.e.regSet(r);
				return 'continue';
			}

			return 'unsupported';
		}

		return 'unsupported';
	}
}

// --- Chunk function emission ---

function emitEdgeTransition(
	e: WasmEmitter,
	targetRva: number,
	targetBlockIdx: number,
	chunkStart: number,
	chunkEnd: number,
	loopDepth: number,
	exitDepth: number,
): void {
	if (targetBlockIdx >= chunkStart && targetBlockIdx < chunkEnd) {
		// Intra-chunk fast path: if steps < maxSteps, jump right to next block in WASM loop!
		e.localGet(CLOC.STEPS);
		e.localGet(CLOC.MAX_STEPS);
		e.op(OP.I32_LT_S);
		e.op(OP.IF);
		e.op(OP.BLOCK_VOID);
		e.i32Const(targetBlockIdx - chunkStart);
		e.localSet(CLOC.BLK);
		e.br(loopDepth + 1);
		e.op(OP.END);
		// Budget exhausted: exit with exact nextEip and g_next_block = -1
		e.localGet(CLOC.IMG_BASE);
		e.i32Const(targetRva | 0);
		e.op(OP.I32_ADD);
		e.localSet(CLOC.NEXT_EIP);
		e.i32Const(-1);
		e.globalSet(GLOB_NEXT_BLOCK);
		e.br(exitDepth);
	} else if (targetBlockIdx >= 0) {
		// Cross-chunk static edge: set g_next_block = targetBlockIdx and exit chunk so dispatch chains it!
		e.localGet(CLOC.IMG_BASE);
		e.i32Const(targetRva | 0);
		e.op(OP.I32_ADD);
		e.localSet(CLOC.NEXT_EIP);
		e.i32Const(targetBlockIdx);
		e.globalSet(GLOB_NEXT_BLOCK);
		e.br(exitDepth);
	} else {
		// Uncompiled target: exit back to JS/JIT/interpreter with exact nextEip
		e.localGet(CLOC.IMG_BASE);
		e.i32Const(targetRva | 0);
		e.op(OP.I32_ADD);
		e.localSet(CLOC.NEXT_EIP);
		e.i32Const(-1);
		e.globalSet(GLOB_NEXT_BLOCK);
		e.br(exitDepth);
	}
}

function buildChunkFunc(
	blocks: readonly DecodedBlock[],
	chunkStart: number,
	chunkEnd: number,
	rvaToBlockIdx: Map<number, number>,
): number[] {
	const count = chunkEnd - chunkStart;
	const e = new WasmEmitter();

	// Load CPU state from CPU_STATE_ADDR (0x1000) into locals
	for (let r = 0; r < 8; r++) {
		e.i32Const(CPU_STATE_ADDR + r * 4);
		e.i32Load(0, 2);
		e.regSet(r);
	}
	e.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	e.i32Load(0, 2);
	e.globalSet(GLOB_EFLAGS);
	e.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.FS_BASE);
	e.i32Load(0, 2);
	e.localSet(CLOC.FS_BASE);
	e.i32Const(0);
	e.localSet(CLOC.STEPS);
	e.i32Const(-1);
	e.globalSet(GLOB_NEXT_BLOCK);

	// block $exit { loop $loop { block $b_{count-1} { ... block $b_0 { br_table ... } ... } } }
	e.op(OP.BLOCK); e.op(OP.BLOCK_VOID); // $exit
	e.op(OP.LOOP); e.op(OP.BLOCK_VOID);  // $loop
	for (let i = 0; i < count; i++) {
		e.op(OP.BLOCK); e.op(OP.BLOCK_VOID);
	}

	e.localGet(CLOC.BLK);
	e.code.push(OP.BR_TABLE);
	pushU32Leb(e.code, count);
	for (let i = 0; i < count; i++) pushU32Leb(e.code, i);
	pushU32Leb(e.code, count + 1); // default -> $exit

	for (let i = 0; i < count; i++) {
		e.op(OP.END); // end block $b_i -> enter case i
		const blk = blocks[chunkStart + i];
		const remainingBlocks = count - 1 - i;
		const loopDepth = remainingBlocks;
		const exitDepth = remainingBlocks + 1;

		// Emit block instructions
		for (let j = 0; j < blk.bodyCode.length; j++) {
			e.code.push(blk.bodyCode[j]);
		}

		// Accumulate executed instructions
		e.localGet(CLOC.STEPS);
		e.i32Const(blk.insnCount);
		e.op(OP.I32_ADD);
		e.localSet(CLOC.STEPS);

		// Emit terminator
		const term = blk.term;
		switch (term.kind) {
			case 'fallthrough': {
				const nextIdx = rvaToBlockIdx.get(term.nextRva) ?? -1;
				emitEdgeTransition(e, term.nextRva, nextIdx, chunkStart, chunkEnd, loopDepth, exitDepth);
				break;
			}
			case 'jmp': {
				const tgtIdx = rvaToBlockIdx.get(term.targetRva) ?? -1;
				emitEdgeTransition(e, term.targetRva, tgtIdx, chunkStart, chunkEnd, loopDepth, exitDepth);
				break;
			}
			case 'jcc': {
				const tgtIdx = rvaToBlockIdx.get(term.targetRva) ?? -1;
				const ftIdx = rvaToBlockIdx.get(term.fallthroughRva) ?? -1;
				e.i32Const(term.cc);
				e.call(FN_COND);
				e.op(OP.IF); e.op(OP.BLOCK_VOID);
				emitEdgeTransition(e, term.targetRva, tgtIdx, chunkStart, chunkEnd, loopDepth + 1, exitDepth + 1);
				e.op(OP.ELSE);
				emitEdgeTransition(e, term.fallthroughRva, ftIdx, chunkStart, chunkEnd, loopDepth + 1, exitDepth + 1);
				e.op(OP.END);
				break;
			}
			case 'jecxz': {
				const tgtIdx = rvaToBlockIdx.get(term.targetRva) ?? -1;
				const ftIdx = rvaToBlockIdx.get(term.fallthroughRva) ?? -1;
				e.regGet(1); // ECX
				e.op(OP.I32_EQZ);
				e.op(OP.IF); e.op(OP.BLOCK_VOID);
				emitEdgeTransition(e, term.targetRva, tgtIdx, chunkStart, chunkEnd, loopDepth + 1, exitDepth + 1);
				e.op(OP.ELSE);
				emitEdgeTransition(e, term.fallthroughRva, ftIdx, chunkStart, chunkEnd, loopDepth + 1, exitDepth + 1);
				e.op(OP.END);
				break;
			}
			case 'call': {
				// push32(imageBase + returnRva)
				e.regGet(4);
				e.i32Const(4);
				e.op(OP.I32_SUB);
				e.localTee(CLOC.EAX + 4);
				e.localGet(CLOC.IMG_BASE);
				e.i32Const(term.returnRva | 0);
				e.op(OP.I32_ADD);
				e.call(FN_W32);
				const tgtIdx = rvaToBlockIdx.get(term.targetRva) ?? -1;
				emitEdgeTransition(e, term.targetRva, tgtIdx, chunkStart, chunkEnd, loopDepth, exitDepth);
				break;
			}
			case 'ret': {
				// nextEip = pop32(); esp += popBytes; exit to JS for dynamic dispatch
				e.regGet(4);
				e.call(FN_R32);
				e.localSet(CLOC.NEXT_EIP);
				e.regGet(4);
				e.i32Const(4 + term.popBytes);
				e.op(OP.I32_ADD);
				e.regSet(4);
				e.i32Const(-1);
				e.globalSet(GLOB_NEXT_BLOCK);
				e.br(exitDepth);
				break;
			}
			case 'indirect_jmp': {
				// CLOC.NEXT_EIP already set
				e.i32Const(-1);
				e.globalSet(GLOB_NEXT_BLOCK);
				e.br(exitDepth);
				break;
			}
			case 'indirect_call': {
				// CLOC.NEXT_EIP already set; push32(imageBase + returnRva)
				e.regGet(4);
				e.i32Const(4);
				e.op(OP.I32_SUB);
				e.localTee(CLOC.EAX + 4);
				e.localGet(CLOC.IMG_BASE);
				e.i32Const(term.returnRva | 0);
				e.op(OP.I32_ADD);
				e.call(FN_W32);
				e.i32Const(-1);
				e.globalSet(GLOB_NEXT_BLOCK);
				e.br(exitDepth);
				break;
			}
		}
	}

	e.op(OP.END); // end $loop
	e.op(OP.END); // end $exit

	// Store CPU state back to CPU_STATE_ADDR (0x1000)
	for (let r = 0; r < 8; r++) {
		e.i32Const(CPU_STATE_ADDR + r * 4);
		e.regGet(r);
		e.i32Store(0, 2);
	}
	e.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP);
	e.localGet(CLOC.NEXT_EIP);
	e.i32Store(0, 2);
	e.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	e.globalGet(GLOB_EFLAGS);
	e.i32Store(0, 2);

	e.localGet(CLOC.STEPS);
	return wrapFuncBody([[CLOC_EXTRA_COUNT, OP.TYPE_I32]], e.code);
}

// --- Assemble complete WebAssembly module ---

function assembleWasmModule(
	blocks: readonly DecodedBlock[],
	rvaToBlockIdx: Map<number, number>,
	preferredImageBase: number,
	hasRelocs: boolean,
	codeRvaStart: number,
	codeRvaEnd: number,
): Uint8Array {
	const numChunks = Math.max(1, Math.ceil(blocks.length / CHUNK_SIZE));
	const totalInsns = blocks.reduce((acc, b) => acc + b.insnCount, 0);

	const out: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

	// 1. Type section
	const typeSec: number[] = [];
	pushU32Leb(typeSec, 4);
	// TYPE_I32_TO_I32: (i32) -> i32
	typeSec.push(0x60, 1, OP.TYPE_I32, 1, OP.TYPE_I32);
	// TYPE_I32_I32_TO_VOID: (i32, i32) -> ()
	typeSec.push(0x60, 2, OP.TYPE_I32, OP.TYPE_I32, 0);
	// TYPE_I32_I32_TO_I32: (i32, i32) -> i32
	typeSec.push(0x60, 2, OP.TYPE_I32, OP.TYPE_I32, 1, OP.TYPE_I32);
	// TYPE_CHUNK: (i32, i32, i32) -> i32
	typeSec.push(0x60, 3, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, 1, OP.TYPE_I32);
	pushSection(out, 1, typeSec);

	// 2. Import section: env.mem + 6 fallback memory functions
	const impSec: number[] = [];
	pushU32Leb(impSec, 7);
	// env.mem (memory min=1, non-shared; patched at load time if GuestMemory is shared)
	pushAscii(impSec, 'env'); pushAscii(impSec, 'mem'); impSec.push(0x02, 0x00, 0x01);
	// env.readU8/16/32, env.writeU8/16/32
	const fnImports: Array<[string, number]> = [
		['readU8', TYPE_I32_TO_I32],
		['readU16', TYPE_I32_TO_I32],
		['readU32', TYPE_I32_TO_I32],
		['writeU8', TYPE_I32_I32_TO_VOID],
		['writeU16', TYPE_I32_I32_TO_VOID],
		['writeU32', TYPE_I32_I32_TO_VOID],
	];
	for (const [name, typeIdx] of fnImports) {
		pushAscii(impSec, 'env');
		pushAscii(impSec, name);
		impSec.push(0x00);
		pushU32Leb(impSec, typeIdx);
	}
	pushSection(out, 2, impSec);

	// 3. Function section (internal helpers + dispatch + chunks)
	const internalTypes: number[] = [
		TYPE_I32_TO_I32,     // FN_R8
		TYPE_I32_TO_I32,     // FN_R16
		TYPE_I32_TO_I32,     // FN_R32
		TYPE_I32_I32_TO_VOID, // FN_W8
		TYPE_I32_I32_TO_VOID, // FN_W16
		TYPE_I32_I32_TO_VOID, // FN_W32
		TYPE_I32_I32_TO_I32, // FN_ADD32
		TYPE_I32_I32_TO_I32, // FN_ADC32
		TYPE_I32_I32_TO_I32, // FN_SUB32
		TYPE_I32_I32_TO_I32, // FN_SBB32
		TYPE_I32_TO_I32,     // FN_LOGIC32
		TYPE_I32_TO_I32,     // FN_INC32
		TYPE_I32_TO_I32,     // FN_DEC32
		TYPE_I32_I32_TO_I32, // FN_ADD16
		TYPE_I32_I32_TO_I32, // FN_ADC16
		TYPE_I32_I32_TO_I32, // FN_SUB16
		TYPE_I32_I32_TO_I32, // FN_SBB16
		TYPE_I32_TO_I32,     // FN_LOGIC16
		TYPE_I32_TO_I32,     // FN_INC16
		TYPE_I32_TO_I32,     // FN_DEC16
		TYPE_I32_I32_TO_I32, // FN_ADD8
		TYPE_I32_I32_TO_I32, // FN_ADC8
		TYPE_I32_I32_TO_I32, // FN_SUB8
		TYPE_I32_I32_TO_I32, // FN_SBB8
		TYPE_I32_TO_I32,     // FN_LOGIC8
		TYPE_I32_TO_I32,     // FN_INC8
		TYPE_I32_TO_I32,     // FN_DEC8
		TYPE_I32_I32_TO_I32, // FN_SHL32
		TYPE_I32_I32_TO_I32, // FN_SHR32
		TYPE_I32_I32_TO_I32, // FN_SAR32
		TYPE_I32_I32_TO_I32, // FN_SHL16
		TYPE_I32_I32_TO_I32, // FN_SHR16
		TYPE_I32_I32_TO_I32, // FN_SAR16
		TYPE_I32_I32_TO_I32, // FN_SHL8
		TYPE_I32_I32_TO_I32, // FN_SHR8
		TYPE_I32_I32_TO_I32, // FN_SAR8
		TYPE_I32_TO_I32,     // FN_COND
		TYPE_I32_I32_TO_I32, // FN_IMUL32
		TYPE_CHUNK,          // FN_DISPATCH
	];
	for (let c = 0; c < numChunks; c++) internalTypes.push(TYPE_CHUNK);

	const funcSec: number[] = [];
	pushU32Leb(funcSec, internalTypes.length);
	for (let i = 0; i < internalTypes.length; i++) pushU32Leb(funcSec, internalTypes[i]);
	pushSection(out, 3, funcSec);

	// 4. Table section (funcref table of numChunks)
	const tableSec: number[] = [];
	pushU32Leb(tableSec, 1);
	tableSec.push(OP.TYPE_FUNCREF, 0x01);
	pushU32Leb(tableSec, numChunks);
	pushU32Leb(tableSec, numChunks);
	pushSection(out, 4, tableSec);

	// 6. Global section (g_eflags, g_next_block)
	const globSec: number[] = [];
	pushU32Leb(globSec, 2);
	globSec.push(OP.TYPE_I32, 0x01, OP.I32_CONST);
	pushI32Leb(globSec, 0x202);
	globSec.push(OP.END);
	globSec.push(OP.TYPE_I32, 0x01, OP.I32_CONST);
	pushI32Leb(globSec, -1);
	globSec.push(OP.END);
	pushSection(out, 6, globSec);

	// 7. Export section: dispatch
	const expSec: number[] = [];
	pushU32Leb(expSec, 1);
	pushAscii(expSec, 'dispatch');
	expSec.push(0x00);
	pushU32Leb(expSec, FN_DISPATCH);
	pushSection(out, 7, expSec);

	// 9. Element section: populate table[0..numChunks-1] with chunk functions
	const elemSec: number[] = [];
	pushU32Leb(elemSec, 1);
	elemSec.push(0x00, OP.I32_CONST, 0x00, OP.END); // active segment, table 0, offset 0
	pushU32Leb(elemSec, numChunks);
	for (let c = 0; c < numChunks; c++) {
		pushU32Leb(elemSec, FN_CHUNKS_BASE + c);
	}
	pushSection(out, 9, elemSec);

	// 10. Code section
	const bodies: number[][] = [
		buildMemReadHelper(1, FN_ENV_R8),
		buildMemReadHelper(2, FN_ENV_R16),
		buildMemReadHelper(4, FN_ENV_R32),
		buildMemWriteHelper(1, FN_ENV_W8),
		buildMemWriteHelper(2, FN_ENV_W16),
		buildMemWriteHelper(4, FN_ENV_W32),
		buildAluAddSubHelper(false, false, 32),
		buildAluAddSubHelper(false, true, 32),
		buildAluAddSubHelper(true, false, 32),
		buildAluAddSubHelper(true, true, 32),
		buildAluLogicHelper(32),
		buildIncDecHelper(false, 32),
		buildIncDecHelper(true, 32),
		buildAluAddSubHelper(false, false, 16),
		buildAluAddSubHelper(false, true, 16),
		buildAluAddSubHelper(true, false, 16),
		buildAluAddSubHelper(true, true, 16),
		buildAluLogicHelper(16),
		buildIncDecHelper(false, 16),
		buildIncDecHelper(true, 16),
		buildAluAddSubHelper(false, false, 8),
		buildAluAddSubHelper(false, true, 8),
		buildAluAddSubHelper(true, false, 8),
		buildAluAddSubHelper(true, true, 8),
		buildAluLogicHelper(8),
		buildIncDecHelper(false, 8),
		buildIncDecHelper(true, 8),
		buildShiftHelper('shl', 32),
		buildShiftHelper('shr', 32),
		buildShiftHelper('sar', 32),
		buildShiftHelper('shl', 16),
		buildShiftHelper('shr', 16),
		buildShiftHelper('sar', 16),
		buildShiftHelper('shl', 8),
		buildShiftHelper('shr', 8),
		buildShiftHelper('sar', 8),
		buildCondHelper(),
		buildImul32Helper(),
		buildDispatchFunc(numChunks),
	];
	for (let c = 0; c < numChunks; c++) {
		const start = c * CHUNK_SIZE;
		const end = Math.min(blocks.length, start + CHUNK_SIZE);
		bodies.push(buildChunkFunc(blocks, start, end, rvaToBlockIdx));
	}

	const codeSec: number[] = [];
	pushU32Leb(codeSec, bodies.length);
	for (let i = 0; i < bodies.length; i++) {
		const b = bodies[i];
		for (let j = 0; j < b.length; j++) codeSec.push(b[j]);
	}
	pushSection(out, 10, codeSec);

	// 0. Custom section "vibeos.aot.v1" containing sorted (startRva, endRva) table
	const customPayload = new Uint8Array(32 + blocks.length * 8);
	const cview = new DataView(customPayload.buffer);
	cview.setUint32(0, AOT_CUSTOM_MAGIC, true);
	cview.setUint32(4, AOT_CUSTOM_VERSION, true);
	cview.setUint32(8, preferredImageBase >>> 0, true);
	cview.setUint32(12, hasRelocs ? 1 : 0, true);
	cview.setUint32(16, blocks.length >>> 0, true);
	cview.setUint32(20, totalInsns >>> 0, true);
	cview.setUint32(24, codeRvaStart >>> 0, true);
	cview.setUint32(28, codeRvaEnd >>> 0, true);
	for (let i = 0; i < blocks.length; i++) {
		const off = 32 + i * 8;
		cview.setUint32(off, blocks[i].startRva >>> 0, true);
		cview.setUint32(off + 4, blocks[i].endRva >>> 0, true);
	}
	const customSec: number[] = [];
	pushAscii(customSec, AOT_CUSTOM_SECTION_NAME);
	for (let i = 0; i < customPayload.length; i++) customSec.push(customPayload[i]);
	pushSection(out, 0, customSec);

	return new Uint8Array(out);
}

// Length of the x86-32 instruction at `off`, or 0 when it cannot be sized. Discovery uses it to
// step over instructions the block compiler does not translate (DIV, x87, SSE, string ops):
// without it everything after the first such instruction in a function was unreachable, and
// WordPad's MFC42 hash lookups and message loops ran in the JIT instead of AOT.
const NO_MODRM_0F = new Set([0x05, 0x06, 0x07, 0x08, 0x09, 0x0b, 0x0e, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x77, 0xa0, 0xa1, 0xa2, 0xa8, 0xa9, 0xaa]);
const IMM8_0F = new Set([0x70, 0x71, 0x72, 0x73, 0xa4, 0xac, 0xba, 0xc2, 0xc4, 0xc5, 0xc6, 0x0f]);

function modrmLength(b: Uint8Array, p: number, addr16: boolean): number {
	if (p >= b.length) return -1;
	const m = b[p];
	const mod = m >> 6;
	const rm = m & 7;
	if (mod === 3) return 1;
	if (addr16) {
		if (mod === 0) return rm === 6 ? 3 : 1;
		return mod === 1 ? 2 : 3;
	}
	let n = 1;
	if (rm === 4) {
		if (p + 1 >= b.length) return -1;
		n++;
		if (mod === 0 && (b[p + 1] & 7) === 5) return n + 4;
	} else if (mod === 0 && rm === 5) {
		return n + 4;
	}
	return n + (mod === 1 ? 1 : mod === 2 ? 4 : 0);
}

export function x86InsnLength32(b: Uint8Array, off: number): number {
	let p = off;
	let op16 = false;
	let addr16 = false;
	for (let k = 0; k < 14 && p < b.length; k++) {
		const x = b[p];
		if (x === 0x66) op16 = true;
		else if (x === 0x67) addr16 = true;
		else if (!(x === 0x26 || x === 0x2e || x === 0x36 || x === 0x3e || x === 0x64 || x === 0x65 || x === 0xf0 || x === 0xf2 || x === 0xf3)) break;
		p++;
	}
	if (p >= b.length) return 0;
	const iv = op16 ? 2 : 4;
	const op = b[p++];
	const withModrm = (imm: number): number => {
		const n = modrmLength(b, p, addr16);
		return n < 0 ? 0 : p + n + imm - off;
	};
	if (op === 0x0f) {
		if (p >= b.length) return 0;
		const op2 = b[p++];
		if (op2 === 0x38) return p < b.length ? (p++, withModrm(0)) : 0;
		if (op2 === 0x3a) return p < b.length ? (p++, withModrm(1)) : 0;
		if (op2 >= 0x80 && op2 <= 0x8f) return p + iv - off;
		if (op2 >= 0xc8 && op2 <= 0xcf) return p - off;
		if (NO_MODRM_0F.has(op2)) return p - off;
		return withModrm(IMM8_0F.has(op2) ? 1 : 0);
	}
	if (op < 0x40) {
		const lo = op & 7;
		if (op === 0x26 || op === 0x2e || op === 0x36 || op === 0x3e) return 0;
		if (lo < 4) return withModrm(0);
		if (lo === 4) return p + 1 - off;
		if (lo === 5) return p + iv - off;
		return p - off;
	}
	if (op < 0x62) return p - off;
	if (op === 0x62 || op === 0x63) return withModrm(0);
	if (op === 0x68) return p + iv - off;
	if (op === 0x69) return withModrm(iv);
	if (op === 0x6a) return p + 1 - off;
	if (op === 0x6b) return withModrm(1);
	if (op < 0x70) return p - off;
	if (op < 0x80) return p + 1 - off;
	if (op === 0x81) return withModrm(iv);
	if (op === 0x80 || op === 0x82 || op === 0x83) return withModrm(1);
	if (op < 0x90) return withModrm(0);
	if (op === 0x9a) return p + iv + 2 - off;
	if (op < 0xa0) return p - off;
	if (op < 0xa4) return p + (addr16 ? 2 : 4) - off;
	if (op === 0xa8) return p + 1 - off;
	if (op === 0xa9) return p + iv - off;
	if (op < 0xb0) return p - off;
	if (op < 0xb8) return p + 1 - off;
	if (op < 0xc0) return p + iv - off;
	if (op === 0xc0 || op === 0xc1 || op === 0xc6) return withModrm(1);
	if (op === 0xc7) return withModrm(iv);
	if (op === 0xc2 || op === 0xca) return p + 2 - off;
	if (op === 0xc8) return p + 3 - off;
	if (op === 0xc4 || op === 0xc5) {
		// VEX when the next byte would be a register-form ModRM (not valid for LES/LDS)
		if (p < b.length && b[p] >= 0xc0) {
			const vexLen = op === 0xc5 ? 1 : 2;
			const map = op === 0xc5 ? 1 : b[p] & 0x1f;
			p += vexLen + 1;
			return withModrm(map === 3 ? 1 : 0);
		}
		return withModrm(0);
	}
	if (op === 0xcd || op === 0xd4 || op === 0xd5) return p + 1 - off;
	if (op < 0xd0) return p - off;
	if (op < 0xd4) return withModrm(0);
	if (op < 0xd8) return p - off;
	if (op < 0xe0) return withModrm(0);
	if (op < 0xe8) return p + 1 - off;
	if (op === 0xe8 || op === 0xe9) return p + iv - off;
	if (op === 0xea) return p + iv + 2 - off;
	if (op === 0xeb) return p + 1 - off;
	if (op < 0xf6) return p - off;
	if (op === 0xf6 || op === 0xf7) {
		if (p >= b.length) return 0;
		const reg = (b[p] >> 3) & 7;
		return withModrm(reg < 2 ? (op === 0xf6 ? 1 : iv) : 0);
	}
	if (op < 0xfe) return p - off;
	return withModrm(0);
}

// --- Seed discovery and CFG worklist ---

// A block that ends without a terminator before the size limits stopped at an instruction the
// decoder does not translate, a relocated opcode byte or the end of the section.
function stoppedEarly(blk: DecodedBlock): boolean {
	return blk.term.kind === 'fallthrough' && blk.insnCount < MAX_BLOCK_INSNS && blk.endRva - blk.startRva < MAX_BLOCK_BYTES - 16;
}

function successorRvas(blk: DecodedBlock): number[] {
	const t = blk.term;
	if (t.kind === 'jmp') return [t.targetRva];
	if (t.kind === 'jcc' || t.kind === 'jecxz') return [t.targetRva, t.fallthroughRva];
	if (t.kind === 'call') return [t.targetRva, t.returnRva];
	if (t.kind === 'indirect_call') return [t.returnRva];
	if (t.kind === 'fallthrough' && t.nextRva > blk.startRva) return [t.nextRva];
	return [];
}

// Relocated pointers into code are usually function addresses (vtables, callbacks, jump
// tables), but strings and data merged into .text decode too. A candidate is kept only when
// every block reachable from it within `limit` blocks ends in a real terminator and none
// decodes zero-filled bytes; anything else is treated as data and left to the run-time JIT.
function plausibleCodeTrace(img: CodeImage, rva: number, known: Set<number>, limit = 256): boolean {
	const local = new Set<number>();
	const stack = [rva >>> 0];
	let blocks = 0;
	while (stack.length > 0 && blocks < limit) {
		const r = stack.pop()! >>> 0;
		if (known.has(r) || local.has(r)) continue;
		local.add(r);
		const reg = img.findRegion(r);
		if (!reg) return false;
		const blk = new BlockDecoder(img, reg, r).decode();
		if (!blk || blk.zeroOps > 0 || stoppedEarly(blk)) return false;
		blocks++;
		for (const n of successorRvas(blk)) stack.push(n);
	}
	return blocks > 0;
}

function discoverAndCompileBlocks(
	img: CodeImage,
	seedRvas: number[],
	maxBlocks: number,
	candidateRvas: number[] = [],
	partBlocks = 0,
): AotCompileResult | null {
	const visited = new Set<number>();
	const worklist: number[] = [];
	const pushSeed = (rva: number): void => {
		const u = rva >>> 0;
		if (visited.has(u)) return;
		if (!img.contains(u, 1)) return;
		visited.add(u);
		worklist.push(u);
	};

	for (const rva of seedRvas) pushSeed(rva);
	let candidatesKept = 0;
	for (const rva of candidateRvas) {
		const u = rva >>> 0;
		if (visited.has(u) || !img.contains(u, 1)) continue;
		if (plausibleCodeTrace(img, u, visited)) {
			pushSeed(u);
			candidatesKept++;
		}
	}

	// Scan executable regions for Win32 x86-32 function prologues
	for (const reg of img.regions) {
		const bytes = reg.bytes;
		const len = bytes.length;
		for (let i = 0; i + 3 <= len; i++) {
			const b0 = bytes[i];
			const b1 = bytes[i + 1];
			const b2 = bytes[i + 2];
			// 55 8B EC (push ebp; mov ebp, esp) or 55 89 E5
			if (b0 === 0x55 && ((b1 === 0x8b && b2 === 0xec) || (b1 === 0x89 && b2 === 0xe5))) {
				pushSeed(reg.rvaStart + i);
				if (i >= 2 && bytes[i - 2] === 0x8b && bytes[i - 1] === 0xff) {
					// 8B FF 55 8B EC (Windows hot-patchable prologue)
					pushSeed(reg.rvaStart + i - 2);
				}
			}
		}
	}

	const decodedBlocks: DecodedBlock[] = [];
	let head = 0;
	while (head < worklist.length && decodedBlocks.length < maxBlocks) {
		const rva = worklist[head++];
		const reg = img.findRegion(rva);
		if (!reg) continue;
		const decoder = new BlockDecoder(img, reg, rva);
		const blk = decoder.decode();
		if (!blk) {
			// the block compiler stops at an untranslated instruction; the interpreter runs it
			// and resumes at the next one, so discovery continues there too
			const n = x86InsnLength32(reg.bytes, rva - reg.rvaStart);
			if (n > 0) pushSeed(rva + n);
			continue;
		}
		decodedBlocks.push(blk);

		const t = blk.term;
		if (t.kind === 'jmp') {
			pushSeed(t.targetRva);
		} else if (t.kind === 'jcc' || t.kind === 'jecxz') {
			pushSeed(t.targetRva);
			pushSeed(t.fallthroughRva);
		} else if (t.kind === 'call') {
			pushSeed(t.targetRva);
			pushSeed(t.returnRva);
		} else if (t.kind === 'indirect_call') {
			pushSeed(t.returnRva);
		} else if (t.kind === 'fallthrough') {
			// Only enqueue fallthrough if it isn't the same RVA
			if (t.nextRva > blk.startRva) pushSeed(t.nextRva);
		}
	}

	if (decodedBlocks.length === 0) return null;

	// Sort blocks by startRva ascending for O(log N) lookup and compact delta compression
	decodedBlocks.sort((a, b) => a.startRva - b.startRva);
	let totalInsns = 0;
	for (let i = 0; i < decodedBlocks.length; i++) totalInsns += decodedBlocks[i].insnCount;

	// Large images are split into modules of at most partBlocks blocks over contiguous RVA
	// ranges. A branch into another part has no block index here, so it leaves the module and
	// the JIT dispatch loop enters the part that owns the target.
	const split = partBlocks > 0 && decodedBlocks.length > partBlocks;
	const parts: AotCompilePart[] = [];
	for (let start = 0; start < decodedBlocks.length; start += split ? partBlocks : decodedBlocks.length) {
		const slice = decodedBlocks.slice(start, split ? start + partBlocks : decodedBlocks.length);
		const local = new Map<number, number>();
		let insns = 0;
		let endRva = 0;
		for (let i = 0; i < slice.length; i++) {
			local.set(slice[i].startRva, i);
			insns += slice[i].insnCount;
			if (slice[i].endRva > endRva) endRva = slice[i].endRva;
		}
		const rvaStart = split ? slice[0].startRva : img.rvaStart;
		const rvaEnd = split ? endRva : img.rvaEnd;
		parts.push({
			wasmBytes: assembleWasmModule(slice, local, img.preferredImageBase, img.hasRelocs, rvaStart, rvaEnd),
			blockCount: slice.length,
			totalInsns: insns,
			codeRvaStart: rvaStart,
			codeRvaEnd: rvaEnd,
		});
	}
	const wasmBytes = parts[0].wasmBytes;

	return {
		parts: split ? parts : undefined,
		wasmBytes,
		preferredImageBase: img.preferredImageBase,
		hasRelocs: img.hasRelocs,
		blockCount: decodedBlocks.length,
		totalInsns,
		codeRvaStart: img.rvaStart,
		codeRvaEnd: img.rvaEnd,
		relocCandidates: candidateRvas.length,
		relocCandidatesKept: candidatesKept,
		blocks: decodedBlocks.map((b) => ({
			startRva: b.startRva,
			endRva: b.endRva,
			insnCount: b.insnCount,
		})),
	};
}

export function compileCodeRegionToAotWasm(
	code: Uint8Array,
	options: {
		codeRva: number;
		entryRvas: number[];
		preferredImageBase?: number;
		relocRvas?: Set<number>;
		hasRelocs?: boolean;
		maxBlocks?: number;
	},
): AotCompileResult | null {
	const rvaStart = options.codeRva >>> 0;
	const region: CodeRegion = {
		rvaStart,
		rvaEnd: (rvaStart + code.byteLength) >>> 0,
		bytes: code,
	};
	const img = new CodeImage(
		[region],
		options.preferredImageBase ?? 0x0040_0000,
		options.relocRvas ?? new Set<number>(),
		options.hasRelocs ?? true,
	);
	return discoverAndCompileBlocks(img, options.entryRvas, options.maxBlocks ?? DEFAULT_MAX_BLOCKS);
}

export function compilePeToAotWasm(
	peBytes: Uint8Array,
	// relocSeeds: also start from base relocations whose target lies in executable code
	// (filtered by plausibleCodeTrace), which reaches vtable methods and callbacks that no
	// direct call or export names
	options: { maxBlocks?: number; relocSeeds?: boolean; partBlocks?: number } = {},
): AotCompileResult | null {
	let info;
	try {
		info = parsePeImage(peBytes);
	} catch {
		return null;
	}
	if (info.machine !== PeMachine.I386 || info.isPe32Plus) {
		return null;
	}

	const view = new DataView(peBytes.buffer, peBytes.byteOffset, peBytes.byteLength);
	const preferredImageBase = Number(info.imageBase) >>> 0;

	// Collect executable sections
	const regions: CodeRegion[] = [];
	for (const sec of info.sections) {
		const isExec = (sec.characteristics & IMAGE_SCN_MEM_EXECUTE) !== 0 ||
			sec.name.toLowerCase() === '.text' ||
			sec.name.toLowerCase() === 'code';
		if (!isExec || sec.sizeOfRawData === 0) continue;
		const startOff = sec.pointerToRawData;
		const rawLen = Math.min(sec.sizeOfRawData, Math.max(0, peBytes.byteLength - startOff));
		const span = sec.virtualSize > 0 ? Math.min(rawLen, sec.virtualSize) : rawLen;
		if (span <= 0) continue;
		regions.push({
			rvaStart: sec.virtualAddress >>> 0,
			rvaEnd: (sec.virtualAddress + span) >>> 0,
			bytes: peBytes.subarray(startOff, startOff + span),
		});
	}
	if (regions.length === 0) return null;

	// Parse .reloc directory for HIGHLOW base relocations
	const relocRvas = new Set<number>();
	const relocDir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_BASERELOC];
	const hasRelocs = !!(relocDir && relocDir.virtualAddress > 0 && relocDir.size >= 8);
	if (hasRelocs) {
		const relocOff = rvaToFileOffset(relocDir.virtualAddress, info.sections);
		if (relocOff !== null) {
			let cur = relocOff;
			const end = Math.min(peBytes.byteLength, relocOff + relocDir.size);
			while (cur + 8 <= end) {
				const pageRva = view.getUint32(cur, true);
				const blockSize = view.getUint32(cur + 4, true);
				if (blockSize < 8 || cur + blockSize > end) break;
				const entryCount = (blockSize - 8) >>> 1;
				for (let i = 0; i < entryCount; i++) {
					const entry = view.getUint16(cur + 8 + i * 2, true);
					const type = (entry >>> 12) & 0xf;
					const offset = entry & 0xfff;
					if (type === IMAGE_REL_BASED_HIGHLOW) {
						relocRvas.add((pageRva + offset) >>> 0);
					}
				}
				cur += blockSize;
			}
		}
	}

	// Collect seed RVAs: entry point, export table functions, TLS callbacks
	const seeds: number[] = [];
	if (info.entryPointRva > 0) {
		seeds.push(info.entryPointRva >>> 0);
	}

	const exportDir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_EXPORT];
	if (exportDir && exportDir.virtualAddress > 0 && exportDir.size >= 40) {
		const expOff = rvaToFileOffset(exportDir.virtualAddress, info.sections);
		if (expOff !== null && expOff + 40 <= peBytes.byteLength) {
			const numFuncs = Math.min(view.getUint32(expOff + 20, true), 16384);
			const funcsRva = view.getUint32(expOff + 28, true);
			const funcsOff = rvaToFileOffset(funcsRva, info.sections);
			const expStart = exportDir.virtualAddress >>> 0;
			const expEnd = (expStart + exportDir.size) >>> 0;
			if (funcsOff !== null) {
				for (let i = 0; i < numFuncs && funcsOff + (i + 1) * 4 <= peBytes.byteLength; i++) {
					const fnRva = view.getUint32(funcsOff + i * 4, true);
					if (fnRva > 0 && (fnRva < expStart || fnRva >= expEnd)) {
						seeds.push(fnRva);
					}
				}
			}
		}
	}

	const tlsDir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_TLS];
	if (tlsDir && tlsDir.virtualAddress > 0 && tlsDir.size >= 24) {
		const tlsOff = rvaToFileOffset(tlsDir.virtualAddress, info.sections);
		if (tlsOff !== null && tlsOff + 16 <= peBytes.byteLength) {
			const cbArrayVa = view.getUint32(tlsOff + 12, true);
			if (cbArrayVa > preferredImageBase) {
				const cbArrayOff = rvaToFileOffset((cbArrayVa - preferredImageBase) >>> 0, info.sections);
				if (cbArrayOff !== null) {
					for (let i = 0; i < 64 && cbArrayOff + (i + 1) * 4 <= peBytes.byteLength; i++) {
						const cbVa = view.getUint32(cbArrayOff + i * 4, true);
						if (cbVa === 0) break;
						if (cbVa > preferredImageBase) {
							seeds.push((cbVa - preferredImageBase) >>> 0);
						}
					}
				}
			}
		}
	}

	const img = new CodeImage(regions, preferredImageBase, relocRvas, hasRelocs);
	const candidates: number[] = [];
	if (options.relocSeeds) {
		for (const site of relocRvas) {
			const off = rvaToFileOffset(site, info.sections);
			if (off === null || off + 4 > peBytes.byteLength) continue;
			const va = view.getUint32(off, true);
			const rva = (va - preferredImageBase) >>> 0;
			if (va >= preferredImageBase && img.contains(rva, 1)) candidates.push(rva);
		}
		candidates.sort((a, b) => a - b);
	}
	return discoverAndCompileBlocks(img, seeds, options.maxBlocks ?? DEFAULT_MAX_BLOCKS, candidates, options.partBlocks ?? 0);
}
