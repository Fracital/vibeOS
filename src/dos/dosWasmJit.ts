// vibeDOS x86 16/32-bit Basic Block WebAssembly JIT Compiler.
// Compiles hot 32-bit flat Protected Mode (unpaged and 2-level paged) and 16-bit Real Mode
// basic blocks and tight self-loops directly to WebAssembly.Module binaries.

import {
	DosMemory,
	WASM_META_CPU_STATE_OFF,
	WASM_META_JIT_LINES_OFF,
	WASM_META_JIT_PAGES_OFF,
	WASM_META_TLB_FLAGS_OFF,
	WASM_META_TLB_PHYS_OFF,
	WASM_META_TLB_TAG_OFF,
} from './memory';
import {
	CR0_PE,
	PTE_A,
	PTE_P,
	PTE_PS,
	PTE_US,
	TLB_FLAG_DIRECT_RAM,
	TLB_FLAG_DIRTY,
	TLB_FLAG_USER,
	TLB_FLAG_WRITABLE,
	X86Mmu,
} from './mmu';
import { CpuException, isWritableSegment } from './pmode';
import type { Cpu16 } from './cpu16';
import { VMAOT_COUNTS_INSNS, VMAOT_IS32, VMAOT_PAGED, VMAOT_PM16, VMAOT_SELF_LOOP, VMAOT_USER, VMAOT_USES_ES, VMAOT_USES_FS, VMAOT_USES_XMM, type VmAotJitContext, type VmAotRecord, type VmAotStore } from './vmAot';

const FLAG_CF = 0x0001;
const FLAG_PF = 0x0004;
const FLAG_AF = 0x0010;
const FLAG_ZF = 0x0040;
const FLAG_SF = 0x0080;
const FLAG_TF = 0x0100;
const FLAG_IF = 0x0200;
const FLAG_DF = 0x0400;
const FLAG_OF = 0x0800;
const FLAG_VM = 0x00020000;

const SREG_ES = 0;
const SREG_CS = 1;
const SREG_SS = 2;
const SREG_DS = 3;
const SREG_FS = 4;

const WASM = {
	TYPE_I32: 0x7F,
	TYPE_I64: 0x7E,
	TYPE_F32: 0x7D,
	TYPE_F64: 0x7C,
	BLOCK_VOID: 0x40,
	BLOCK: 0x02,
	LOOP: 0x03,
	IF: 0x04,
	ELSE: 0x05,
	END: 0x0B,
	BR: 0x0C,
	BR_IF: 0x0D,
	RETURN: 0x0F,
	CALL: 0x10,
	RETURN_CALL_INDIRECT: 0x13,
	SELECT: 0x1B,
	LOCAL_GET: 0x20,
	LOCAL_SET: 0x21,
	LOCAL_TEE: 0x22,
	I32_LOAD: 0x28,
	I64_LOAD: 0x29,
	F32_LOAD: 0x2A,
	F64_LOAD: 0x2B,
	I32_LOAD8_U: 0x2D,
	I32_LOAD16_U: 0x2F,
	I32_STORE: 0x36,
	I64_STORE: 0x37,
	F32_STORE: 0x38,
	F64_STORE: 0x39,
	I32_STORE8: 0x3A,
	I32_STORE16: 0x3B,
	I32_CONST: 0x41,
	I64_CONST: 0x42,
	F32_CONST: 0x43,
	F64_CONST: 0x44,
	I32_EQZ: 0x45,
	I32_EQ: 0x46,
	I32_NE: 0x47,
	I32_LT_S: 0x48,
	I32_LT_U: 0x49,
	I32_GT_S: 0x4A,
	I32_GT_U: 0x4B,
	I32_LE_S: 0x4C,
	I32_LE_U: 0x4D,
	I32_GE_S: 0x4E,
	I32_GE_U: 0x4F,
	F32_EQ: 0x5B,
	F32_NE: 0x5C,
	F32_LT: 0x5D,
	F32_GT: 0x5E,
	F32_LE: 0x5F,
	F32_GE: 0x60,
	F64_EQ: 0x61,
	F64_NE: 0x62,
	F64_LT: 0x63,
	F64_GT: 0x64,
	F64_LE: 0x65,
	F64_GE: 0x66,
	I32_CLZ: 0x67,
	I32_CTZ: 0x68,
	I32_POPCNT: 0x69,
	I32_ADD: 0x6A,
	I32_SUB: 0x6B,
	I32_MUL: 0x6C,
	I32_DIV_S: 0x6D,
	I32_DIV_U: 0x6E,
	I32_REM_S: 0x6F,
	I32_REM_U: 0x70,
	I32_AND: 0x71,
	I32_OR: 0x72,
	I32_XOR: 0x73,
	I32_SHL: 0x74,
	I32_SHR_S: 0x75,
	I32_SHR_U: 0x76,
	I32_ROTL: 0x77,
	I32_ROTR: 0x78,
	I32_WRAP_I64: 0xA7,
	I64_ADD: 0x7C,
	I64_SUB: 0x7D,
	I64_MUL: 0x7E,
	I64_DIV_S: 0x7F,
	I64_DIV_U: 0x80,
	I64_REM_S: 0x81,
	I64_REM_U: 0x82,
	I64_AND: 0x83,
	I64_NE: 0x52,
	I64_LT_S: 0x53,
	I64_LT_U: 0x54,
	I64_GT_S: 0x55,
	I64_GT_U: 0x56,
	I64_OR: 0x84,
	I64_SHL: 0x86,
	I64_SHR_U: 0x88,
	I64_EXTEND_I32_S: 0xAC,
	I64_EXTEND_I32_U: 0xAD,
	F32_SQRT: 0x91,
	F32_ADD: 0x92,
	F32_SUB: 0x93,
	F32_MUL: 0x94,
	F32_DIV: 0x95,
	F64_TRUNC: 0x9D,
	F64_NEAREST: 0x9E,
	F64_SQRT: 0x9F,
	F64_ADD: 0xA0,
	F64_SUB: 0xA1,
	F64_MUL: 0xA2,
	F64_DIV: 0xA3,
	F32_CONVERT_I32_S: 0xB2,
	F32_DEMOTE_F64: 0xB6,
	F64_CONVERT_I32_S: 0xB7,
	F64_PROMOTE_F32: 0xBB,
	I32_REINTERPRET_F32: 0xBC,
	I64_REINTERPRET_F64: 0xBD,
	F32_REINTERPRET_I32: 0xBE,
	F64_REINTERPRET_I64: 0xBF,
	MISC_PREFIX: 0xFC,
	I32_TRUNC_SAT_F64_S: 0x02,
	TYPE_V128: 0x7B,
	SIMD_PREFIX: 0xFD,
} as const;

const SIMD = {
	V128_LOAD: 0x00,
	V128_STORE: 0x0B,
	I8X16_SHUFFLE: 0x0D,
	I8X16_SWIZZLE: 0x0E,
	I8X16_SPLAT: 0x0F,
	I32X4_SPLAT: 0x11,
	I64X2_SPLAT: 0x12,
	I16X8_EXTRACT_LANE_U: 0x19,
	I16X8_REPLACE_LANE: 0x1A,
	I32X4_EXTRACT_LANE: 0x1B,
	I32X4_REPLACE_LANE: 0x1C,
	I8X16_EQ: 0x23,
	I8X16_GT_S: 0x25,
	I16X8_EQ: 0x2D,
	I16X8_GT_S: 0x2F,
	I32X4_EQ: 0x37,
	I32X4_GT_S: 0x39,
	F32X4_EQ: 0x41,
	F32X4_NE: 0x42,
	F32X4_LT: 0x43,
	F32X4_GT: 0x44,
	F32X4_LE: 0x45,
	F64X2_EQ: 0x47,
	F64X2_NE: 0x48,
	F64X2_LT: 0x49,
	F64X2_GT: 0x4A,
	F64X2_LE: 0x4B,
	V128_NOT: 0x4D,
	V128_AND: 0x4E,
	V128_ANDNOT: 0x4F,
	V128_OR: 0x50,
	V128_XOR: 0x51,
	V128_BITSELECT: 0x52,
	V128_ANY_TRUE: 0x53,
	I8X16_BITMASK: 0x64,
	I8X16_NARROW_I16X8_S: 0x65,
	I8X16_NARROW_I16X8_U: 0x66,
	I8X16_ADD: 0x6E,
	I8X16_ADD_SAT_S: 0x6F,
	I8X16_ADD_SAT_U: 0x70,
	I8X16_SUB: 0x71,
	I8X16_SUB_SAT_S: 0x72,
	I8X16_SUB_SAT_U: 0x73,
	I8X16_MIN_U: 0x77,
	I8X16_MAX_U: 0x79,
	I8X16_AVGR_U: 0x7B,
	I16X8_NARROW_I32X4_S: 0x85,
	I16X8_NARROW_I32X4_U: 0x86,
	I16X8_EXTEND_LOW_I8X16_U: 0x89,
	I16X8_SHL: 0x8B,
	I16X8_SHR_S: 0x8C,
	I16X8_SHR_U: 0x8D,
	I16X8_ADD: 0x8E,
	I16X8_ADD_SAT_S: 0x8F,
	I16X8_ADD_SAT_U: 0x90,
	I16X8_SUB: 0x91,
	I16X8_SUB_SAT_S: 0x92,
	I16X8_SUB_SAT_U: 0x93,
	I16X8_MUL: 0x95,
	I16X8_MIN_S: 0x96,
	I16X8_MAX_S: 0x98,
	I16X8_AVGR_U: 0x9B,
	I32X4_BITMASK: 0xA4,
	I32X4_SHL: 0xAB,
	I32X4_SHR_S: 0xAC,
	I32X4_SHR_U: 0xAD,
	I32X4_ADD: 0xAE,
	I32X4_SUB: 0xB1,
	I32X4_MUL: 0xB5,
	I64X2_BITMASK: 0xC4,
	I64X2_SHL: 0xCB,
	I64X2_SHR_U: 0xCD,
	I64X2_ADD: 0xCE,
	I64X2_SUB: 0xD1,
	F32X4_SQRT: 0xE3,
	F32X4_ADD: 0xE4,
	F32X4_SUB: 0xE5,
	F32X4_MUL: 0xE6,
	F32X4_DIV: 0xE7,
	F64X2_SQRT: 0xEF,
	F64X2_ADD: 0xF0,
	F64X2_SUB: 0xF1,
	F64X2_MUL: 0xF2,
	F64X2_DIV: 0xF3,
} as const;

const HAS_WASM_SIMD = (() => {
	try {
		const probe = new Uint8Array([
			0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00,
			0x01, 0x07, 0x01, 0x60, 0x02, 0x7B, 0x7B, 0x01, 0x7B,
			0x03, 0x02, 0x01, 0x00,
			0x0A, 0x0D, 0x01, 0x0B, 0x00, 0x20, 0x00, 0x20, 0x01, 0xFD, 0x4E, 0xFD, 0x89, 0x01, 0x0B,
		]);
		return WebAssembly.validate(probe);
	} catch {
		return false;
	}
})();

const CB_GUEST_HLE = 0xC0;

// Imported function indices in every compiled module.
const IMP = {
	R8: 0,
	R16: 1,
	R32: 2,
	W8: 3,
	W16: 4,
	W32: 5,
	RAISE_EXC: 6,
	HLE_CALL: 7,
	IN8: 8,
	IN16: 9,
	IN32: 10,
	OUT8: 11,
	OUT16: 12,
	OUT32: 13,
	CPUID: 14,
} as const;

// Offsets in shared 1-page WebAssembly.Memory CPU state block (in bytes).
const STATE_OFF = {
	EAX: 0,
	ECX: 4,
	EDX: 8,
	EBX: 12,
	ESP: 16,
	EBP: 20,
	ESI: 24,
	EDI: 28,
	EFLAGS: 32,
	NEXT_EIP: 36,
	EXECUTED: 40,
	DS_BASE: 44,
	SS_BASE: 48,
	ES_BASE: 52,
	FS_BASE: 56,
	XMM: 64,
	MXCSR: 192,
	MXCSR_MASK: 196,
	SREGS_01: 200,
	SREGS_23: 204,
	SREGS_45: 208,
	CR2: 212,
	CYCLES_LO: 216,
	CYCLES_HI: 220,
	IDTR_BASE: 224,
	IDTR_LIMIT: 228,
} as const;

// Fixed local indices in compiled function `(param maxIters: i32) -> (result i32)`.
const LOC = {
	MAX_ITERS: 0,
	EAX: 1,
	ECX: 2,
	EDX: 3,
	EBX: 4,
	ESP: 5,
	EBP: 6,
	ESI: 7,
	EDI: 8,
	EFLAGS: 9,
	TMP_A: 10,
	TMP_B: 11,
	TMP_RES: 12,
	TMP_ADDR: 13,
	NEXT_EIP: 14,
	TMP_SCRATCH: 15,
	ITERS: 16,
	DS_BASE: 17,
	SS_BASE: 18,
	MEM_ADDR: 19,
	MEM_VAL: 20,
	MEM_PHYS: 21,
	MEM_VPN: 22,
	SAVED_EFLAGS: 23,
	CACHE_R_VPN: 24,
	CACHE_R_PHYS: 25,
	FS_BASE: 26,
	ES_BASE: 27,
	CACHE_W_VPN: 28,
	CACHE_W_PHYS: 29,
	TMP_C: 30,
	EXTRA_LOCALS: 30,
	TMP_I64_A: 31,
	TMP_I64_B: 32,
	EXTRA_I64_LOCALS: 2,
	TMP_F32_A: 33,
	TMP_F32_B: 34,
	EXTRA_F32_LOCALS: 2,
	TMP_F64_A: 35,
	TMP_F64_B: 36,
	EXTRA_F64_LOCALS: 2,
	TMP_V128_A: 37,
	TMP_V128_B: 38,
	EXTRA_V128_LOCALS: 2,
} as const;

const F64_CONST_BUF = new ArrayBuffer(8);
const F64_CONST_F64 = new Float64Array(F64_CONST_BUF);
const F64_CONST_U8 = new Uint8Array(F64_CONST_BUF);

const REG_BASE = LOC.EAX;

const FLAG_ARITH_MASK = FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_AF | FLAG_OF;
const FLAG_INC_MASK = FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_AF | FLAG_OF;
const FLAG_SZP_MASK = FLAG_SF | FLAG_ZF | FLAG_PF;

function pushU32Leb(out: number[], val: number): void {
	let v = val >>> 0;
	do {
		let b = v & 0x7F;
		v >>>= 7;
		if (v !== 0) b |= 0x80;
		out.push(b);
	} while (v !== 0);
}

function pushI32Leb(out: number[], val: number): void {
	let v = val | 0;
	while (true) {
		const b = v & 0x7F;
		v >>= 7;
		if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
			out.push(b);
			break;
		}
		out.push(b | 0x80);
	}
}

function pushSection(out: number[], sectionId: number, payload: number[]): void {
	out.push(sectionId);
	pushU32Leb(out, payload.length);
	for (let i = 0; i < payload.length; i++) out.push(payload[i]);
}

function pushAscii(out: number[], str: string): void {
	pushU32Leb(out, str.length);
	for (let i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0x7F);
}

interface DecodedModRm32 {
	mod: number;
	reg: number;
	rm: number;
	isMem: boolean;
	hasSib: boolean;
	sibScale: number;
	sibIndex: number;
	sibBase: number;
	disp: number;
	hasDisp: boolean;
	dispOnly: boolean;
}

interface DecodedModRm16 {
	mod: number;
	reg: number;
	rm: number;
	isMem: boolean;
	disp: number;
	useSs: boolean;
	dispOnly: boolean;
}

export interface BranchHint {
	offset: number;
	likely: 0 | 1;
}

class WasmEmitter {
	buf: Uint8Array;
	len = 0;
	readonly branchHints: BranchHint[] = [];
	readonly stateBase: number;
	readRegsMask = 0;
	dirtyRegsMask = 0;
	readEflags = false;
	dirtyEflags = false;
	spillCount = 0;
	firstSpillMask = 0;
	firstSpillEflags = false;
	curInstrCount = 0;

	constructor(stateBase = 0, scratchBuf?: Uint8Array) {
		this.stateBase = stateBase >>> 0;
		this.buf = scratchBuf ?? new Uint8Array(65536);
	}

	reset(seedDirtyMask = 0, seedDirtyEflags = false): void {
		this.len = 0;
		this.branchHints.length = 0;
		this.readRegsMask = 0;
		this.dirtyRegsMask = seedDirtyMask;
		this.readEflags = false;
		this.dirtyEflags = seedDirtyEflags;
		this.spillCount = 0;
		this.firstSpillMask = 0;
		this.firstSpillEflags = false;
		this.curInstrCount = 0;
	}

	private ensure(extra: number): void {
		const need = this.len + extra;
		if (need <= this.buf.length) return;
		let nextLen = this.buf.length * 2;
		while (nextLen < need) nextLen *= 2;
		const next = new Uint8Array(nextLen);
		next.set(this.buf.subarray(0, this.len), 0);
		this.buf = next;
	}

	u32Leb(val: number): void {
		let v = val >>> 0;
		if (v < 0x80) {
			if (this.len >= this.buf.length) this.ensure(1);
			this.buf[this.len++] = v;
			return;
		}
		this.ensure(5);
		do {
			let b = v & 0x7F;
			v >>>= 7;
			if (v !== 0) b |= 0x80;
			this.buf[this.len++] = b;
		} while (v !== 0);
	}

	i32Leb(val: number): void {
		let v = val | 0;
		if (v >= -64 && v < 64) {
			if (this.len >= this.buf.length) this.ensure(1);
			this.buf[this.len++] = v & 0x7F;
			return;
		}
		this.ensure(5);
		while (true) {
			const b = v & 0x7F;
			v >>= 7;
			if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
				this.buf[this.len++] = b;
				break;
			}
			this.buf[this.len++] = b | 0x80;
		}
	}

	ifHint(blockType: number, likely: 0 | 1): void {
		this.branchHints.push({ offset: this.len, likely });
		this.ensure(2);
		this.buf[this.len++] = WASM.IF;
		this.buf[this.len++] = blockType;
	}

	brIfHint(depth: number, likely: 0 | 1): void {
		this.branchHints.push({ offset: this.len, likely });
		this.op(WASM.BR_IF);
		this.u32Leb(depth);
	}

	truncate(codeLen: number): void {
		this.len = codeLen;
		while (this.branchHints.length > 0 && this.branchHints[this.branchHints.length - 1].offset >= codeLen) {
			this.branchHints.pop();
		}
	}

	appendEmitter(other: WasmEmitter): void {
		const baseOffset = this.len;
		this.ensure(other.len);
		this.buf.set(other.buf.subarray(0, other.len), this.len);
		this.len += other.len;
		const hints = other.branchHints;
		for (let i = 0; i < hints.length; i++) {
			this.branchHints.push({ offset: baseOffset + hints[i].offset, likely: hints[i].likely });
		}
	}

	localGet(idx: number): void {
		if (idx >= REG_BASE && idx < REG_BASE + 8) {
			this.readRegsMask |= 1 << (idx - REG_BASE);
		} else if (idx === LOC.EFLAGS) {
			this.readEflags = true;
		}
		this.ensure(6);
		this.buf[this.len++] = WASM.LOCAL_GET;
		this.u32Leb(idx);
	}

	localSet(idx: number): void {
		if (idx >= REG_BASE && idx < REG_BASE + 8) {
			this.dirtyRegsMask |= 1 << (idx - REG_BASE);
		} else if (idx === LOC.EFLAGS) {
			this.dirtyEflags = true;
		}
		this.ensure(6);
		this.buf[this.len++] = WASM.LOCAL_SET;
		this.u32Leb(idx);
	}

	localTee(idx: number): void {
		if (idx >= REG_BASE && idx < REG_BASE + 8) {
			this.dirtyRegsMask |= 1 << (idx - REG_BASE);
		} else if (idx === LOC.EFLAGS) {
			this.dirtyEflags = true;
		}
		this.ensure(6);
		this.buf[this.len++] = WASM.LOCAL_TEE;
		this.u32Leb(idx);
	}

	i32Const(val: number): void {
		this.ensure(6);
		this.buf[this.len++] = WASM.I32_CONST;
		this.i32Leb(val | 0);
	}

	i64Const(val: number): void {
		this.ensure(6);
		this.buf[this.len++] = WASM.I64_CONST;
		this.i32Leb(val | 0);
	}

	i64ConstBig(val: bigint): void {
		let v = BigInt.asIntN(64, val);
		this.ensure(11);
		this.buf[this.len++] = WASM.I64_CONST;
		while (true) {
			const b = Number(v & 0x7Fn);
			v >>= 7n;
			if ((v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0)) {
				this.buf[this.len++] = b;
				break;
			}
			this.buf[this.len++] = b | 0x80;
		}
	}

	f64Const(val: number): void {
		F64_CONST_F64[0] = val;
		this.ensure(9);
		this.buf[this.len++] = WASM.F64_CONST;
		for (let i = 0; i < 8; i++) this.buf[this.len++] = F64_CONST_U8[i];
	}

	i32LoadMem(opcode: number, align: number, offset: number): void {
		this.ensure(7);
		this.buf[this.len++] = opcode;
		this.buf[this.len++] = align;
		this.u32Leb(offset >>> 0);
	}

	i32StoreMem(opcode: number, align: number, offset: number): void {
		this.ensure(7);
		this.buf[this.len++] = opcode;
		this.buf[this.len++] = align;
		this.u32Leb(offset >>> 0);
	}

	i32LoadState(offset: number): void {
		this.i32Const(0);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, this.stateBase + offset);
	}

	i32StoreState(offset: number, valueLocal: number): void {
		this.i32Const(0);
		this.localGet(valueLocal);
		this.i32StoreMem(WASM.I32_STORE, 0x02, this.stateBase + offset);
	}

	i32StoreStateConst(offset: number, value: number): void {
		this.i32Const(0);
		this.i32Const(value | 0);
		this.i32StoreMem(WASM.I32_STORE, 0x02, this.stateBase + offset);
	}

	i64LoadState(offset: number): void {
		this.i32Const(0);
		this.i32LoadMem(WASM.I64_LOAD, 0x03, this.stateBase + offset);
	}

	i64StoreState(offset: number, valueLocal: number): void {
		this.i32Const(0);
		this.localGet(valueLocal);
		this.i32StoreMem(WASM.I64_STORE, 0x03, this.stateBase + offset);
	}

	f32LoadState(offset: number): void {
		this.i32Const(0);
		this.i32LoadMem(WASM.F32_LOAD, 0x02, this.stateBase + offset);
	}

	f32StoreState(offset: number, valueLocal: number): void {
		this.i32Const(0);
		this.localGet(valueLocal);
		this.i32StoreMem(WASM.F32_STORE, 0x02, this.stateBase + offset);
	}

	f64LoadState(offset: number): void {
		this.i32Const(0);
		this.i32LoadMem(WASM.F64_LOAD, 0x03, this.stateBase + offset);
	}

	f64StoreState(offset: number, valueLocal: number): void {
		this.i32Const(0);
		this.localGet(valueLocal);
		this.i32StoreMem(WASM.F64_STORE, 0x03, this.stateBase + offset);
	}

	simdOp(op: number): void {
		this.ensure(4);
		this.buf[this.len++] = WASM.SIMD_PREFIX;
		this.u32Leb(op);
	}

	simdMem(op: number, alignLog2: number, offset: number): void {
		this.simdOp(op);
		this.ensure(6);
		this.buf[this.len++] = alignLog2;
		this.u32Leb(offset >>> 0);
	}

	v128Load(offset = 0): void {
		this.ensure(8);
		this.buf[this.len++] = 0xFD;
		this.buf[this.len++] = 0x00;
		this.buf[this.len++] = 0x00;
		this.u32Leb(offset >>> 0);
	}

	v128Store(offset = 0): void {
		this.ensure(8);
		this.buf[this.len++] = 0xFD;
		this.buf[this.len++] = 0x0B;
		this.buf[this.len++] = 0x00;
		this.u32Leb(offset >>> 0);
	}

	i32x4Splat(): void {
		this.ensure(2);
		this.buf[this.len++] = 0xFD;
		this.buf[this.len++] = 0x11;
	}

	emitSpillState(eflagsLoc: number, instrEip: number): void {
		if (this.spillCount === 0) {
			this.firstSpillMask = this.dirtyRegsMask;
			this.firstSpillEflags = this.dirtyEflags;
		}
		this.spillCount++;
		const mask = this.dirtyRegsMask;
		if (mask !== 0) {
			for (let r = 0; r < 8; r++) {
				if ((mask & (1 << r)) !== 0) {
					this.i32StoreState(r * 4, REG_BASE + r);
				}
			}
		}
		if (this.dirtyEflags) {
			this.i32StoreState(STATE_OFF.EFLAGS, eflagsLoc);
		}
		this.i32StoreStateConst(STATE_OFF.NEXT_EIP, instrEip);
		this.i32Const(0);
		this.localGet(LOC.ITERS);
		if (this.curInstrCount > 0) {
			this.i32Const(this.curInstrCount);
			this.op(WASM.I32_ADD);
		}
		this.i32StoreMem(WASM.I32_STORE, 0x02, this.stateBase + STATE_OFF.EXECUTED);
	}

	emitBailAt(instrEip: number): void {
		this.emitSpillState(LOC.EFLAGS, instrEip);
		this.localGet(LOC.ITERS);
		if (this.curInstrCount > 0) {
			this.i32Const(this.curInstrCount);
			this.op(WASM.I32_ADD);
		}
		this.op(WASM.RETURN);
	}

	emitBailMisaligned16(instrEip: number): void {
		this.localGet(LOC.TMP_ADDR);
		this.i32Const(0xF);
		this.op(WASM.I32_AND);
		this.ifHint(WASM.BLOCK_VOID, 0);
		this.emitBailAt(instrEip);
		this.op(WASM.END);
	}

	emitBailIfMxcsrNonDefault(instrEip: number): void {
		this.i32LoadState(STATE_OFF.MXCSR);
		this.i32Const(0xFFC0);
		this.op(WASM.I32_AND);
		this.i32Const(0x1F80);
		this.op(WASM.I32_NE);
		this.ifHint(WASM.BLOCK_VOID, 0);
		this.emitBailAt(instrEip);
		this.op(WASM.END);
	}

	emitBailIfNaNF(loc: number, isF64: boolean, instrEip: number): void {
		this.localGet(loc);
		this.localGet(loc);
		this.op(isF64 ? WASM.F64_NE : WASM.F32_NE);
		this.ifHint(WASM.BLOCK_VOID, 0);
		this.emitBailAt(instrEip);
		this.op(WASM.END);
	}

	emitBailIfV128NaN(loc: number, isF64: boolean, instrEip: number): void {
		this.localGet(loc);
		this.localGet(loc);
		this.simdOp(isF64 ? SIMD.F64X2_EQ : SIMD.F32X4_EQ);
		this.simdOp(SIMD.V128_NOT);
		this.simdOp(SIMD.V128_ANY_TRUE);
		this.ifHint(WASM.BLOCK_VOID, 0);
		this.emitBailAt(instrEip);
		this.op(WASM.END);
	}

	// Pops nothing (uses LOC.TMP_ADDR if isMem); leaves one v128 on stack.
	emitLoadV128(
		isMem: boolean,
		mRm: number,
		inlineMem: boolean,
		isPaged: boolean,
		isUser: boolean,
		ramSize: number,
		metaBase: number,
		instrEip: number,
	): void {
		if (!isMem) {
			this.i32Const(0);
			this.v128Load(this.stateBase + 64 + mRm * 16);
			return;
		}
		const emitSlowLoads = (): void => {
			this.localGet(LOC.TMP_ADDR);
			this.call(IMP.R32);
			this.i32x4Splat();
			for (let lane = 1; lane < 4; lane++) {
				this.localGet(LOC.TMP_ADDR);
				this.i32Const(lane * 4);
				this.op(WASM.I32_ADD);
				this.call(IMP.R32);
				this.simdOp(SIMD.I32X4_REPLACE_LANE);
				this.op(lane);
			}
		};
		if (!inlineMem) {
			if (isPaged) this.emitSpillState(LOC.EFLAGS, instrEip);
			emitSlowLoads();
			return;
		}
		if (!isPaged) {
			this.localGet(LOC.TMP_ADDR);
			this.i32Const(0xA0000 - 15);
			this.op(WASM.I32_LT_U);
			this.localGet(LOC.TMP_ADDR);
			this.i32Const(0x100000);
			this.op(WASM.I32_SUB);
			this.i32Const(ramSize - 15 - 0x100000);
			this.op(WASM.I32_LT_U);
			this.op(WASM.I32_OR);
			this.ifHint(WASM.TYPE_V128, 1);
			this.localGet(LOC.TMP_ADDR);
			this.v128Load(0);
			this.op(WASM.ELSE);
			emitSlowLoads();
			this.op(WASM.END);
			return;
		}
		const reqMask = TLB_FLAG_DIRECT_RAM | (isUser ? TLB_FLAG_USER : 0);
		this.op(WASM.BLOCK);
		this.op(WASM.TYPE_V128); // $done (result v128)
		this.op(WASM.BLOCK);
		this.op(WASM.BLOCK_VOID); // $slow

		this.localGet(LOC.TMP_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.i32Const(0xFF0);
		this.op(WASM.I32_GT_U);
		this.brIfHint(0, 0);

		this.localGet(LOC.TMP_ADDR);
		this.i32Const(12);
		this.op(WASM.I32_SHR_U);
		this.localTee(LOC.MEM_VPN);
		this.localGet(LOC.CACHE_R_VPN);
		this.op(WASM.I32_EQ);
		this.ifHint(WASM.BLOCK_VOID, 1);
		this.localGet(LOC.CACHE_R_PHYS);
		this.localGet(LOC.TMP_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.v128Load(0);
		this.op(WASM.BR);
		this.u32Leb(2);
		this.op(WASM.END);

		this.localGet(LOC.MEM_VPN);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.MEM_PHYS);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, metaBase + WASM_META_TLB_TAG_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I32_NE);
		this.brIfHint(0, 0);

		this.localGet(LOC.MEM_PHYS);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_TLB_FLAGS_OFF);
		this.i32Const(reqMask);
		this.op(WASM.I32_AND);
		this.i32Const(reqMask);
		this.op(WASM.I32_NE);
		this.brIfHint(0, 0);

		this.localGet(LOC.MEM_VPN);
		this.localSet(LOC.CACHE_R_VPN);
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, metaBase + WASM_META_TLB_PHYS_OFF);
		this.localTee(LOC.CACHE_R_PHYS);
		this.localGet(LOC.TMP_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.v128Load(0);
		this.op(WASM.BR);
		this.u32Leb(1);

		this.op(WASM.END); // end $slow
		this.emitSpillState(LOC.EFLAGS, instrEip);
		emitSlowLoads();
		this.i32Const(-1);
		this.localSet(LOC.CACHE_R_VPN);
		this.i32Const(-1);
		this.localSet(LOC.CACHE_W_VPN);
		this.op(WASM.END); // end $done
	}

	// Stores v128 in `valLoc` to memory at `LOC.TMP_ADDR`.
	emitStoreV128MemFromLocal(
		valLoc: number,
		inlineMem: boolean,
		isPaged: boolean,
		isUser: boolean,
		ramSize: number,
		metaBase: number,
		instrEip: number,
	): void {
		const emitSlowStores = (): void => {
			for (let lane = 0; lane < 4; lane++) {
				this.localGet(LOC.TMP_ADDR);
				if (lane > 0) {
					this.i32Const(lane * 4);
					this.op(WASM.I32_ADD);
				}
				this.localGet(valLoc);
				this.simdOp(SIMD.I32X4_EXTRACT_LANE);
				this.op(lane);
				this.call(IMP.W32);
			}
		};
		if (!inlineMem) {
			if (isPaged) this.emitSpillState(LOC.EFLAGS, instrEip);
			emitSlowStores();
			return;
		}
		if (!isPaged) {
			this.op(WASM.BLOCK);
			this.op(WASM.BLOCK_VOID); // $done

			this.localGet(LOC.TMP_ADDR);
			this.i32Const(0xA0000 - 15);
			this.op(WASM.I32_LT_U);
			this.localGet(LOC.TMP_ADDR);
			this.i32Const(0x100000);
			this.op(WASM.I32_SUB);
			this.i32Const(ramSize - 15 - 0x100000);
			this.op(WASM.I32_LT_U);
			this.op(WASM.I32_OR);
			this.ifHint(WASM.BLOCK_VOID, 1);

			this.localGet(LOC.TMP_ADDR);
			this.i32Const(0xFFF);
			this.op(WASM.I32_AND);
			this.i32Const(0xFF0);
			this.op(WASM.I32_LE_U);
			this.ifHint(WASM.BLOCK_VOID, 1);

			this.localGet(LOC.TMP_ADDR);
			this.i32Const(12);
			this.op(WASM.I32_SHR_U);
			this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_PAGES_OFF);
			this.op(WASM.I32_EQZ);
			this.ifHint(WASM.BLOCK_VOID, 1);
			this.localGet(LOC.TMP_ADDR);
			this.localGet(valLoc);
			this.v128Store(0);
			this.op(WASM.BR);
			this.u32Leb(3);
			this.op(WASM.ELSE);
			this.localGet(LOC.TMP_ADDR);
			this.i32Const(6);
			this.op(WASM.I32_SHR_U);
			this.i32Const(0x1FFF);
			this.op(WASM.I32_AND);
			this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_LINES_OFF);
			this.localGet(LOC.TMP_ADDR);
			this.i32Const(15);
			this.op(WASM.I32_ADD);
			this.i32Const(6);
			this.op(WASM.I32_SHR_U);
			this.i32Const(0x1FFF);
			this.op(WASM.I32_AND);
			this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_LINES_OFF);
			this.op(WASM.I32_OR);
			this.op(WASM.I32_EQZ);
			this.ifHint(WASM.BLOCK_VOID, 1);
			this.localGet(LOC.TMP_ADDR);
			this.localGet(valLoc);
			this.v128Store(0);
			this.op(WASM.BR);
			this.u32Leb(4);
			this.op(WASM.END);
			this.op(WASM.END);
			this.op(WASM.END);
			this.op(WASM.END);

			emitSlowStores();
			this.op(WASM.END); // end $done
			return;
		}
		const reqMask =
			TLB_FLAG_DIRECT_RAM |
			TLB_FLAG_DIRTY |
			TLB_FLAG_WRITABLE |
			(isUser ? TLB_FLAG_USER : 0);
		this.op(WASM.BLOCK);
		this.op(WASM.BLOCK_VOID); // $done
		this.op(WASM.BLOCK);
		this.op(WASM.BLOCK_VOID); // $slow

		this.localGet(LOC.TMP_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.i32Const(0xFF0);
		this.op(WASM.I32_GT_U);
		this.brIfHint(0, 0);

		this.localGet(LOC.TMP_ADDR);
		this.i32Const(12);
		this.op(WASM.I32_SHR_U);
		this.localTee(LOC.MEM_VPN);
		this.localGet(LOC.CACHE_W_VPN);
		this.op(WASM.I32_EQ);
		this.ifHint(WASM.BLOCK_VOID, 1);
		this.localGet(LOC.CACHE_W_PHYS);
		this.localGet(LOC.TMP_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.localGet(valLoc);
		this.v128Store(0);
		this.op(WASM.BR);
		this.u32Leb(2);
		this.op(WASM.END);

		this.localGet(LOC.MEM_VPN);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.MEM_PHYS);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, metaBase + WASM_META_TLB_TAG_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I32_NE);
		this.brIfHint(0, 0);

		this.localGet(LOC.MEM_PHYS);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_TLB_FLAGS_OFF);
		this.i32Const(reqMask);
		this.op(WASM.I32_AND);
		this.i32Const(reqMask);
		this.op(WASM.I32_NE);
		this.brIfHint(0, 0);

		this.localGet(LOC.MEM_PHYS);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, metaBase + WASM_META_TLB_PHYS_OFF);
		this.localTee(LOC.MEM_PHYS);
		this.i32Const(12);
		this.op(WASM.I32_SHR_U);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_PAGES_OFF);
		this.ifHint(WASM.BLOCK_VOID, 0);
		this.localGet(LOC.MEM_PHYS);
		this.localGet(LOC.TMP_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.localTee(LOC.MEM_PHYS);
		this.i32Const(6);
		this.op(WASM.I32_SHR_U);
		this.i32Const(0x1FFF);
		this.op(WASM.I32_AND);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_LINES_OFF);
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(15);
		this.op(WASM.I32_ADD);
		this.i32Const(6);
		this.op(WASM.I32_SHR_U);
		this.i32Const(0x1FFF);
		this.op(WASM.I32_AND);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_LINES_OFF);
		this.op(WASM.I32_OR);
		this.brIfHint(1, 0);
		this.localGet(LOC.MEM_PHYS);
		this.localGet(valLoc);
		this.v128Store(0);
		this.op(WASM.BR);
		this.u32Leb(2);
		this.op(WASM.END);

		this.localGet(LOC.MEM_VPN);
		this.localSet(LOC.CACHE_W_VPN);
		this.localGet(LOC.MEM_PHYS);
		this.localTee(LOC.CACHE_W_PHYS);
		this.localGet(LOC.TMP_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.localGet(valLoc);
		this.v128Store(0);
		this.op(WASM.BR);
		this.u32Leb(1);

		this.op(WASM.END); // end $slow
		this.emitSpillState(LOC.EFLAGS, instrEip);
		emitSlowStores();
		this.i32Const(-1);
		this.localSet(LOC.CACHE_R_VPN);
		this.i32Const(-1);
		this.localSet(LOC.CACHE_W_VPN);
		this.op(WASM.END); // end $done
	}

	// Pops linear/physical address from stack, leaves loaded value (zero-extended) on stack.
	emitInlineLoad(
		width: 1 | 2 | 4,
		inlineMem: boolean,
		isPaged: boolean,
		isUser: boolean,
		ramSize: number,
		metaBase: number,
		instrEip: number,
	): void {
		const impFn = width === 1 ? IMP.R8 : width === 2 ? IMP.R16 : IMP.R32;
		const loadOp = width === 1 ? WASM.I32_LOAD8_U : width === 2 ? WASM.I32_LOAD16_U : WASM.I32_LOAD;
		this.localSet(LOC.MEM_ADDR);

		if (!inlineMem) {
			if (isPaged) this.emitSpillState(LOC.EFLAGS, instrEip);
			this.localGet(LOC.MEM_ADDR);
			this.call(impFn);
			return;
		}

		if (!isPaged) {
			// Unpaged fast path: (addr < 0xA0000 - width + 1) || ((addr - 0x100000) <u (ramSize - width + 1 - 0x100000))
			this.localGet(LOC.MEM_ADDR);
			this.i32Const(0xA0000 - width + 1);
			this.op(WASM.I32_LT_U);
			this.localGet(LOC.MEM_ADDR);
			this.i32Const(0x100000);
			this.op(WASM.I32_SUB);
			this.i32Const(ramSize - width + 1 - 0x100000);
			this.op(WASM.I32_LT_U);
			this.op(WASM.I32_OR);
			this.ifHint(WASM.TYPE_I32, 1);
			this.localGet(LOC.MEM_ADDR);
			this.i32LoadMem(loadOp, 0, 0);
			this.op(WASM.ELSE);
			this.localGet(LOC.MEM_ADDR);
			this.call(impFn);
			this.op(WASM.END);
			return;
		}

		// Paged inline TLB fast path with single-entry local data TLB cache.
		const reqMask = TLB_FLAG_DIRECT_RAM | (isUser ? TLB_FLAG_USER : 0);
		this.op(WASM.BLOCK);
		this.op(WASM.TYPE_I32); // $done (result i32)
		this.op(WASM.BLOCK);
		this.op(WASM.BLOCK_VOID); // $slow

		if (width > 1) {
			this.localGet(LOC.MEM_ADDR);
			this.i32Const(0xFFF);
			this.op(WASM.I32_AND);
			this.i32Const(0x1000 - width);
			this.op(WASM.I32_GT_U);
			this.brIfHint(0, 0); // br_if $slow (unlikely)
		}

		// vpn = lin >>> 12; check 1-entry local TLB cache first
		this.localGet(LOC.MEM_ADDR);
		this.i32Const(12);
		this.op(WASM.I32_SHR_U);
		this.localTee(LOC.MEM_VPN);
		this.localGet(LOC.CACHE_R_VPN);
		this.op(WASM.I32_EQ);
		this.ifHint(WASM.BLOCK_VOID, 1);
		this.localGet(LOC.CACHE_R_PHYS);
		this.localGet(LOC.MEM_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.i32LoadMem(loadOp, 0, 0);
		this.op(WASM.BR);
		this.u32Leb(2); // br $done with loaded i32
		this.op(WASM.END);

		// Local cache miss: slot = vpn & 0xFFF; check tlbTag[slot] === vpn
		this.localGet(LOC.MEM_VPN);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.MEM_PHYS); // MEM_PHYS = slot
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, metaBase + WASM_META_TLB_TAG_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I32_NE);
		this.brIfHint(0, 0);

		// check (tlbFlags[slot] & reqMask) === reqMask
		this.localGet(LOC.MEM_PHYS);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_TLB_FLAGS_OFF);
		this.i32Const(reqMask);
		this.op(WASM.I32_AND);
		this.i32Const(reqMask);
		this.op(WASM.I32_NE);
		this.brIfHint(0, 0);

		// HIT: update local TLB cache and direct WASM load
		this.localGet(LOC.MEM_VPN);
		this.localSet(LOC.CACHE_R_VPN);
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, metaBase + WASM_META_TLB_PHYS_OFF);
		this.localTee(LOC.CACHE_R_PHYS);
		this.localGet(LOC.MEM_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.i32LoadMem(loadOp, 0, 0);
		this.op(WASM.BR);
		this.u32Leb(1); // br $done with loaded i32

		this.op(WASM.END); // end $slow
		this.emitSpillState(LOC.EFLAGS, instrEip);
		this.localGet(LOC.MEM_ADDR);
		this.call(impFn);
		this.i32Const(-1);
		this.localSet(LOC.CACHE_R_VPN);
		this.i32Const(-1);
		this.localSet(LOC.CACHE_W_VPN);
		this.op(WASM.END); // end $done
	}

	// Pops value (top) and address (below) from stack, stores value.
	emitInlineStore(
		width: 1 | 2 | 4,
		inlineMem: boolean,
		isPaged: boolean,
		isUser: boolean,
		ramSize: number,
		metaBase: number,
		instrEip: number,
		eflagsLoc: number,
	): void {
		const impFn = width === 1 ? IMP.W8 : width === 2 ? IMP.W16 : IMP.W32;
		const storeOp = width === 1 ? WASM.I32_STORE8 : width === 2 ? WASM.I32_STORE16 : WASM.I32_STORE;
		this.localSet(LOC.MEM_VAL);
		this.localSet(LOC.MEM_ADDR);

		if (!inlineMem) {
			if (isPaged) this.emitSpillState(eflagsLoc, instrEip);
			this.localGet(LOC.MEM_ADDR);
			this.localGet(LOC.MEM_VAL);
			this.call(impFn);
			return;
		}

		if (!isPaged) {
			this.op(WASM.BLOCK);
			this.op(WASM.BLOCK_VOID); // $done

			this.localGet(LOC.MEM_ADDR);
			this.i32Const(0xA0000 - width + 1);
			this.op(WASM.I32_LT_U);
			this.localGet(LOC.MEM_ADDR);
			this.i32Const(0x100000);
			this.op(WASM.I32_SUB);
			this.i32Const(ramSize - width + 1 - 0x100000);
			this.op(WASM.I32_LT_U);
			this.op(WASM.I32_OR);
			this.ifHint(WASM.BLOCK_VOID, 1);

			if (width > 1) {
				this.localGet(LOC.MEM_ADDR);
				this.i32Const(0xFFF);
				this.op(WASM.I32_AND);
				this.i32Const(0x1000 - width);
				this.op(WASM.I32_LE_U);
				this.ifHint(WASM.BLOCK_VOID, 1);
			}

			// In direct RAM range: fast store if jitCodePages === 0 or jitCodeLines === 0
			this.localGet(LOC.MEM_ADDR);
			this.i32Const(12);
			this.op(WASM.I32_SHR_U);
			this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_PAGES_OFF);
			this.op(WASM.I32_EQZ);
			this.ifHint(WASM.BLOCK_VOID, 1);
			this.localGet(LOC.MEM_ADDR);
			this.localGet(LOC.MEM_VAL);
			this.i32StoreMem(storeOp, 0, 0);
			this.op(WASM.BR);
			this.u32Leb(width > 1 ? 3 : 2); // br $done
			this.op(WASM.ELSE);
			this.localGet(LOC.MEM_ADDR);
			this.i32Const(6);
			this.op(WASM.I32_SHR_U);
			this.i32Const(0x1FFF);
			this.op(WASM.I32_AND);
			this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_LINES_OFF);
			if (width > 1) {
				this.localGet(LOC.MEM_ADDR);
				this.i32Const(width - 1);
				this.op(WASM.I32_ADD);
				this.i32Const(6);
				this.op(WASM.I32_SHR_U);
				this.i32Const(0x1FFF);
				this.op(WASM.I32_AND);
				this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_LINES_OFF);
				this.op(WASM.I32_OR);
			}
			this.op(WASM.I32_EQZ);
			this.ifHint(WASM.BLOCK_VOID, 1);
			this.localGet(LOC.MEM_ADDR);
			this.localGet(LOC.MEM_VAL);
			this.i32StoreMem(storeOp, 0, 0);
			this.op(WASM.BR);
			this.u32Leb(width > 1 ? 4 : 3); // br $done
			this.op(WASM.END);
			this.op(WASM.END);

			if (width > 1) {
				this.op(WASM.END);
			}

			this.op(WASM.END);

			this.localGet(LOC.MEM_ADDR);
			this.localGet(LOC.MEM_VAL);
			this.call(impFn);
			this.op(WASM.END); // end $done
			return;
		}

		// Paged inline TLB + SMC check fast path.
		const reqMask =
			TLB_FLAG_DIRECT_RAM |
			TLB_FLAG_DIRTY |
			TLB_FLAG_WRITABLE |
			(isUser ? TLB_FLAG_USER : 0);
		this.op(WASM.BLOCK);
		this.op(WASM.BLOCK_VOID); // $done
		this.op(WASM.BLOCK);
		this.op(WASM.BLOCK_VOID); // $slow

		if (width > 1) {
			this.localGet(LOC.MEM_ADDR);
			this.i32Const(0xFFF);
			this.op(WASM.I32_AND);
			this.i32Const(0x1000 - width);
			this.op(WASM.I32_GT_U);
			this.brIfHint(0, 0);
		}

		// vpn = lin >>> 12; check 1-entry local write TLB cache first
		this.localGet(LOC.MEM_ADDR);
		this.i32Const(12);
		this.op(WASM.I32_SHR_U);
		this.localTee(LOC.MEM_VPN);
		this.localGet(LOC.CACHE_W_VPN);
		this.op(WASM.I32_EQ);
		this.ifHint(WASM.BLOCK_VOID, 1);
		this.localGet(LOC.CACHE_W_PHYS);
		this.localGet(LOC.MEM_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.localGet(LOC.MEM_VAL);
		this.i32StoreMem(storeOp, 0, 0);
		this.op(WASM.BR);
		this.u32Leb(2); // br $done
		this.op(WASM.END);

		// Local write cache miss: slot = vpn & 0xFFF; check tlbTag[slot] === vpn
		this.localGet(LOC.MEM_VPN);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.MEM_PHYS); // slot
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, metaBase + WASM_META_TLB_TAG_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I32_NE);
		this.brIfHint(0, 0);

		// check (tlbFlags[slot] & reqMask) === reqMask
		this.localGet(LOC.MEM_PHYS);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_TLB_FLAGS_OFF);
		this.i32Const(reqMask);
		this.op(WASM.I32_AND);
		this.i32Const(reqMask);
		this.op(WASM.I32_NE);
		this.brIfHint(0, 0);

		// physPage = tlbPhys[slot]; check jitCodePages[physPage >>> 12]
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, metaBase + WASM_META_TLB_PHYS_OFF);
		this.localTee(LOC.MEM_PHYS); // physPage
		this.i32Const(12);
		this.op(WASM.I32_SHR_U);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_PAGES_OFF);
		this.ifHint(WASM.BLOCK_VOID, 0);
		// Page contains JIT code: check 64-byte cache-line bitmap before falling back to $slow
		this.localGet(LOC.MEM_PHYS);
		this.localGet(LOC.MEM_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.localTee(LOC.MEM_PHYS); // physAddr
		this.i32Const(6);
		this.op(WASM.I32_SHR_U);
		this.i32Const(0x1FFF);
		this.op(WASM.I32_AND);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_LINES_OFF);
		if (width > 1) {
			this.localGet(LOC.MEM_PHYS);
			this.i32Const(width - 1);
			this.op(WASM.I32_ADD);
			this.i32Const(6);
			this.op(WASM.I32_SHR_U);
			this.i32Const(0x1FFF);
			this.op(WASM.I32_AND);
			this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_LINES_OFF);
			this.op(WASM.I32_OR);
		}
		this.brIfHint(1, 0); // br_if $slow (cache line holds JIT code)
		this.localGet(LOC.MEM_PHYS);
		this.localGet(LOC.MEM_VAL);
		this.i32StoreMem(storeOp, 0, 0);
		this.op(WASM.BR);
		this.u32Leb(2); // br $done (do not cache code page in CACHE_W_VPN)
		this.op(WASM.END);

		// HIT: update local write TLB cache and direct WASM store to physPage | (lin & 0xFFF)
		this.localGet(LOC.MEM_VPN);
		this.localSet(LOC.CACHE_W_VPN);
		this.localGet(LOC.MEM_PHYS);
		this.localTee(LOC.CACHE_W_PHYS);
		this.localGet(LOC.MEM_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.localGet(LOC.MEM_VAL);
		this.i32StoreMem(storeOp, 0, 0);
		this.op(WASM.BR);
		this.u32Leb(1); // br $done

		this.op(WASM.END); // end $slow
		this.emitSpillState(eflagsLoc, instrEip);
		this.localGet(LOC.MEM_ADDR);
		this.localGet(LOC.MEM_VAL);
		this.call(impFn);
		this.i32Const(-1);
		this.localSet(LOC.CACHE_R_VPN);
		this.i32Const(-1);
		this.localSet(LOC.CACHE_W_VPN);
		this.op(WASM.END); // end $done
	}

	call(fnIdx: number): void {
		this.ensure(6);
		this.buf[this.len++] = WASM.CALL;
		this.u32Leb(fnIdx);
	}

	op(opcode: number): void {
		if (this.len >= this.buf.length) this.ensure(1);
		this.buf[this.len++] = opcode;
	}

	regGet(r: number): void {
		this.readRegsMask |= 1 << r;
		this.localGet(REG_BASE + r);
	}

	regSet(r: number): void {
		this.dirtyRegsMask |= 1 << r;
		this.localSet(REG_BASE + r);
	}

	emitReadReg8(r: number): void {
		if (r < 4) {
			this.regGet(r);
			this.i32Const(0xFF);
			this.op(WASM.I32_AND);
		} else {
			this.regGet(r - 4);
			this.i32Const(8);
			this.op(WASM.I32_SHR_U);
			this.i32Const(0xFF);
			this.op(WASM.I32_AND);
		}
	}

	emitWriteReg8FromLocal(r: number, valLoc: number): void {
		if (r < 4) {
			this.regGet(r);
			this.i32Const(~0xFF);
			this.op(WASM.I32_AND);
			this.localGet(valLoc);
			this.i32Const(0xFF);
			this.op(WASM.I32_AND);
			this.op(WASM.I32_OR);
			this.regSet(r);
		} else {
			const base = r - 4;
			this.regGet(base);
			this.i32Const(~0xFF00);
			this.op(WASM.I32_AND);
			this.localGet(valLoc);
			this.i32Const(0xFF);
			this.op(WASM.I32_AND);
			this.i32Const(8);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.regSet(base);
		}
	}

	emitReadReg16(r: number): void {
		this.regGet(r);
		this.i32Const(0xFFFF);
		this.op(WASM.I32_AND);
	}

	emitWriteReg16FromLocal(r: number, valLoc: number): void {
		this.regGet(r);
		this.i32Const(0xFFFF0000 | 0);
		this.op(WASM.I32_AND);
		this.localGet(valLoc);
		this.i32Const(0xFFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.regSet(r);
	}

	// Emit 32-bit effective address into LOC.TMP_ADDR (adding FS_BASE when useFs is true).
	emitAddr32(m: DecodedModRm32, useFs = false): void {
		if (m.dispOnly) {
			this.i32Const(m.disp);
		} else if (m.hasSib) {
			if (m.sibBase === 5 && m.mod === 0) {
				this.i32Const(m.disp);
			} else {
				this.regGet(m.sibBase);
				if (m.hasDisp && m.disp !== 0) {
					this.i32Const(m.disp);
					this.op(WASM.I32_ADD);
				}
			}
			if (m.sibIndex !== 4) {
				this.regGet(m.sibIndex);
				if (m.sibScale !== 0) {
					this.i32Const(m.sibScale);
					this.op(WASM.I32_SHL);
				}
				this.op(WASM.I32_ADD);
			}
		} else {
			this.regGet(m.rm);
			if (m.hasDisp && m.disp !== 0) {
				this.i32Const(m.disp);
				this.op(WASM.I32_ADD);
			}
		}
		if (useFs) {
			this.localGet(LOC.FS_BASE);
			this.op(WASM.I32_ADD);
		}
		this.localSet(LOC.TMP_ADDR);
	}

	// Emit 16-bit linear address (segBase + (off & 0xFFFF)) into LOC.TMP_ADDR.
	// If forLea is true, stores only (off & 0xFFFF) without segBase.
	emitAddr16(m: DecodedModRm16, forLea = false, segOverride = 0, csBase = 0): void {
		if (m.dispOnly) {
			this.i32Const(m.disp & 0xFFFF);
		} else {
			switch (m.rm) {
				case 0: // BX + SI
					this.emitReadReg16(3);
					this.emitReadReg16(6);
					this.op(WASM.I32_ADD);
					break;
				case 1: // BX + DI
					this.emitReadReg16(3);
					this.emitReadReg16(7);
					this.op(WASM.I32_ADD);
					break;
				case 2: // BP + SI
					this.emitReadReg16(5);
					this.emitReadReg16(6);
					this.op(WASM.I32_ADD);
					break;
				case 3: // BP + DI
					this.emitReadReg16(5);
					this.emitReadReg16(7);
					this.op(WASM.I32_ADD);
					break;
				case 4: // SI
					this.emitReadReg16(6);
					break;
				case 5: // DI
					this.emitReadReg16(7);
					break;
				case 6: // BP
					this.emitReadReg16(5);
					break;
				case 7: // BX
					this.emitReadReg16(3);
					break;
			}
			if (m.disp !== 0) {
				this.i32Const(m.disp);
				this.op(WASM.I32_ADD);
			}
			this.i32Const(0xFFFF);
			this.op(WASM.I32_AND);
		}
		if (!forLea) {
			if (segOverride === 0x26) {
				this.localGet(LOC.ES_BASE);
			} else if (segOverride === 0x36) {
				this.localGet(LOC.SS_BASE);
			} else if (segOverride === 0x3E) {
				this.localGet(LOC.DS_BASE);
			} else if (segOverride === 0x2E) {
				this.i32Const(csBase | 0);
			} else {
				this.localGet(m.useSs ? LOC.SS_BASE : LOC.DS_BASE);
			}
			this.op(WASM.I32_ADD);
		}
		this.localSet(LOC.TMP_ADDR);
	}

	// Emit parity flag (FLAG_PF = 4 if even popcount of low byte, else 0) on stack.
	private emitParityFlag(resLoc: number): void {
		this.localGet(resLoc);
		this.i32Const(0xFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_POPCNT);
		this.i32Const(1);
		this.op(WASM.I32_XOR);
		this.i32Const(1);
		this.op(WASM.I32_AND);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
	}

	// Emit SZP flags (SF | ZF | PF) for width 8, 16, or 32 from resLoc onto stack.
	emitSzpBits(resLoc: number, width: 8 | 16 | 32): void {
		// ZF: (res == 0) ? 0x40 : 0
		this.localGet(resLoc);
		this.op(WASM.I32_EQZ);
		this.i32Const(6);
		this.op(WASM.I32_SHL);

		// SF: ((res >>> (width - 1)) & 1) << 7
		this.localGet(resLoc);
		this.i32Const(width - 1);
		this.op(WASM.I32_SHR_U);
		if (width < 32) {
			this.i32Const(1);
			this.op(WASM.I32_AND);
		}
		this.i32Const(7);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);

		// PF
		this.emitParityFlag(resLoc);
		this.op(WASM.I32_OR);
	}

	// Logic flags (AND, OR, XOR, TEST): update SF, ZF, PF; clear CF, OF, AF.
	emitLogicFlags(resLoc: number, width: 8 | 16 | 32): void {
		this.localGet(LOC.EFLAGS);
		this.i32Const(~FLAG_ARITH_MASK);
		this.op(WASM.I32_AND);
		this.emitSzpBits(resLoc, width);
		this.op(WASM.I32_OR);
		this.localSet(LOC.EFLAGS);
	}

	// ADD/ADC flags: inputs in TMP_A, TMP_B, result in TMP_RES (already masked to width).
	// For 32-bit, if withCarry is true, carry bit is in TMP_SCRATCH (0 or 1).
	emitAddFlags(width: 8 | 16 | 32, withCarry: boolean, preserveCf = false): void {
		const clearMask = preserveCf ? ~FLAG_INC_MASK : ~FLAG_ARITH_MASK;
		this.localGet(LOC.EFLAGS);
		this.i32Const(clearMask);
		this.op(WASM.I32_AND);

		this.emitSzpBits(LOC.TMP_RES, width);
		this.op(WASM.I32_OR);

		// AF = (a ^ b ^ res) & 0x10
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I32_XOR);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I32_XOR);
		this.i32Const(FLAG_AF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);

		// OF = (((a ^ res) & (b ^ res)) >>> (width - 1)) << 11
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I32_XOR);
		this.localGet(LOC.TMP_B);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I32_XOR);
		this.op(WASM.I32_AND);
		this.i32Const(width - 1);
		this.op(WASM.I32_SHR_U);
		if (width < 32) {
			this.i32Const(1);
			this.op(WASM.I32_AND);
		}
		this.i32Const(11);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);

		// CF
		if (!preserveCf) {
			if (width === 32) {
				if (!withCarry) {
					// CF = (res <u a)
					this.localGet(LOC.TMP_RES);
					this.localGet(LOC.TMP_A);
					this.op(WASM.I32_LT_U);
				} else {
					// 64-bit unsigned sum carry out
					this.localGet(LOC.TMP_A);
					this.op(WASM.I64_EXTEND_I32_U);
					this.localGet(LOC.TMP_B);
					this.op(WASM.I64_EXTEND_I32_U);
					this.op(WASM.I64_ADD);
					this.localGet(LOC.TMP_SCRATCH);
					this.op(WASM.I64_EXTEND_I32_U);
					this.op(WASM.I64_ADD);
					this.i64Const(32);
					this.op(WASM.I64_SHR_U);
					this.op(WASM.I32_WRAP_I64);
				}
			} else {
				// For 8/16-bit, unmasked sum is in TMP_SCRATCH: CF = (sum >>> width) & 1
				this.localGet(LOC.TMP_SCRATCH);
				this.i32Const(width);
				this.op(WASM.I32_SHR_U);
				this.i32Const(1);
				this.op(WASM.I32_AND);
			}
			this.op(WASM.I32_OR);
		}

		this.localSet(LOC.EFLAGS);
	}

	// SUB/SBB/CMP flags: inputs in TMP_A, TMP_B, result in TMP_RES (already masked to width).
	emitSubFlags(width: 8 | 16 | 32, withBorrow: boolean, preserveCf = false): void {
		const clearMask = preserveCf ? ~FLAG_INC_MASK : ~FLAG_ARITH_MASK;
		this.localGet(LOC.EFLAGS);
		this.i32Const(clearMask);
		this.op(WASM.I32_AND);

		this.emitSzpBits(LOC.TMP_RES, width);
		this.op(WASM.I32_OR);

		// AF = (a ^ b ^ res) & 0x10
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I32_XOR);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I32_XOR);
		this.i32Const(FLAG_AF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);

		// OF = (((a ^ b) & (a ^ res)) >>> (width - 1)) << 11
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I32_XOR);
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I32_XOR);
		this.op(WASM.I32_AND);
		this.i32Const(width - 1);
		this.op(WASM.I32_SHR_U);
		if (width < 32) {
			this.i32Const(1);
			this.op(WASM.I32_AND);
		}
		this.i32Const(11);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);

		// CF
		if (!preserveCf) {
			if (width === 32) {
				if (!withBorrow) {
					this.localGet(LOC.TMP_A);
					this.localGet(LOC.TMP_B);
					this.op(WASM.I32_LT_U);
				} else {
					this.localGet(LOC.TMP_A);
					this.op(WASM.I64_EXTEND_I32_U);
					this.localGet(LOC.TMP_B);
					this.op(WASM.I64_EXTEND_I32_U);
					this.op(WASM.I64_SUB);
					this.localGet(LOC.TMP_SCRATCH);
					this.op(WASM.I64_EXTEND_I32_U);
					this.op(WASM.I64_SUB);
					this.i64Const(63);
					this.op(WASM.I64_SHR_U);
					this.op(WASM.I32_WRAP_I64);
				}
			} else {
				// For 8/16-bit, unmasked diff is in TMP_SCRATCH: CF = (diff <s 0)
				this.localGet(LOC.TMP_SCRATCH);
				this.i32Const(0);
				this.op(WASM.I32_LT_S);
			}
			this.op(WASM.I32_OR);
		}

		this.localSet(LOC.EFLAGS);
	}

	// Perform ALU op (0=ADD, 1=OR, 2=ADC, 3=SBB, 4=AND, 5=SUB, 6=XOR, 7=CMP)
	// on TMP_A and TMP_B, leaving result in TMP_RES and updating EFLAGS.
	emitAlu(aluOp: number, width: 8 | 16 | 32): void {
		const mask = width === 8 ? 0xFF : width === 16 ? 0xFFFF : -1;
		switch (aluOp & 7) {
			case 0: // ADD
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I32_ADD);
				if (width < 32) {
					this.localTee(LOC.TMP_SCRATCH);
					this.i32Const(mask);
					this.op(WASM.I32_AND);
				}
				this.localSet(LOC.TMP_RES);
				this.emitAddFlags(width, false);
				break;
			case 1: // OR
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I32_OR);
				if (width < 32) {
					this.i32Const(mask);
					this.op(WASM.I32_AND);
				}
				this.localSet(LOC.TMP_RES);
				this.emitLogicFlags(LOC.TMP_RES, width);
				break;
			case 2: // ADC
				this.localGet(LOC.EFLAGS);
				this.i32Const(FLAG_CF);
				this.op(WASM.I32_AND);
				this.localTee(LOC.TMP_SCRATCH);
				this.localGet(LOC.TMP_A);
				this.op(WASM.I32_ADD);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I32_ADD);
				if (width < 32) {
					this.localTee(LOC.TMP_SCRATCH);
					this.i32Const(mask);
					this.op(WASM.I32_AND);
				}
				this.localSet(LOC.TMP_RES);
				this.emitAddFlags(width, true);
				break;
			case 3: // SBB
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I32_SUB);
				this.localGet(LOC.EFLAGS);
				this.i32Const(FLAG_CF);
				this.op(WASM.I32_AND);
				this.localTee(LOC.TMP_SCRATCH);
				this.op(WASM.I32_SUB);
				if (width < 32) {
					this.localTee(LOC.TMP_SCRATCH);
					this.i32Const(mask);
					this.op(WASM.I32_AND);
				}
				this.localSet(LOC.TMP_RES);
				this.emitSubFlags(width, true);
				break;
			case 4: // AND
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I32_AND);
				if (width < 32) {
					this.i32Const(mask);
					this.op(WASM.I32_AND);
				}
				this.localSet(LOC.TMP_RES);
				this.emitLogicFlags(LOC.TMP_RES, width);
				break;
			case 5: // SUB
			case 7: // CMP
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I32_SUB);
				if (width < 32) {
					this.localTee(LOC.TMP_SCRATCH);
					this.i32Const(mask);
					this.op(WASM.I32_AND);
				}
				this.localSet(LOC.TMP_RES);
				this.emitSubFlags(width, false);
				break;
			case 6: // XOR
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I32_XOR);
				if (width < 32) {
					this.i32Const(mask);
					this.op(WASM.I32_AND);
				}
				this.localSet(LOC.TMP_RES);
				this.emitLogicFlags(LOC.TMP_RES, width);
				break;
		}
	}

	// Emit 32-bit shift/rotate (0=ROL, 1=ROR, 2=RCL, 3=RCR, 4=SHL, 5=SHR, 6=SHL, 7=SAR).
	// Value in TMP_A, raw count in TMP_B. Result placed in TMP_RES, flags updated identically to Cpu16.shift32.
	emitShift32(shiftOp: number): void {
		// count = rawCount & 0x1F
		this.localGet(LOC.TMP_B);
		this.i32Const(0x1F);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TMP_B);
		this.ifHint(WASM.BLOCK_VOID, 1);

		if (shiftOp === 0) {
			// ROL: res = rotl(a, count), CF = res & 1, if (count === 1) OF = ((res >>> 31) ^ cf) & 1
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_ROTL);
			this.localTee(LOC.TMP_RES);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH); // new CF

			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_CF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_RES);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 1) {
			// ROR: res = rotr(a, count), CF = (res >>> 31) & 1, if (count === 1) OF = ((res >>> 31) ^ ((res >>> 30) & 1))
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_ROTR);
			this.localTee(LOC.TMP_RES);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.localSet(LOC.TMP_SCRATCH); // new CF

			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_CF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.localGet(LOC.TMP_RES);
			this.i32Const(30);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 2) {
			// RCL (33-bit rotate left through CF, count in 1..31):
			// res = i32.wrap_i64((u64(a) << count) | (u64(oldCf) << (count - 1)) | (u64(a) >> (33 - count)))
			// newCf = (a >>> (32 - count)) & 1
			this.localGet(LOC.TMP_A);
			this.op(WASM.I64_EXTEND_I32_U);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_SHL);

			this.localGet(LOC.EFLAGS);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.op(WASM.I64_EXTEND_I32_U);
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_SUB);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_SHL);
			this.op(WASM.I64_OR);

			this.localGet(LOC.TMP_A);
			this.op(WASM.I64_EXTEND_I32_U);
			this.i32Const(33);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_SHR_U);
			this.op(WASM.I64_OR);

			this.op(WASM.I32_WRAP_I64);
			this.localSet(LOC.TMP_RES);

			// newCf = (a >>> (32 - count)) & 1
			this.localGet(LOC.TMP_A);
			this.i32Const(32);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);

			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_CF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_RES);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 3) {
			// RCR (33-bit rotate right through CF, count in 1..31):
			// res = i32.wrap_i64((u64(a) >> count) | (u64(oldCf) << (32 - count)) | (u64(a) << (33 - count)))
			// newCf = (a >>> (count - 1)) & 1
			this.localGet(LOC.TMP_A);
			this.op(WASM.I64_EXTEND_I32_U);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_SHR_U);

			this.localGet(LOC.EFLAGS);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.op(WASM.I64_EXTEND_I32_U);
			this.i32Const(32);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_SHL);
			this.op(WASM.I64_OR);

			this.localGet(LOC.TMP_A);
			this.op(WASM.I64_EXTEND_I32_U);
			this.i32Const(33);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_SHL);
			this.op(WASM.I64_OR);

			this.op(WASM.I32_WRAP_I64);
			this.localSet(LOC.TMP_RES);

			// newCf = (a >>> (count - 1)) & 1
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);

			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_CF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_RES);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_RES);
			this.i32Const(30);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 4 || shiftOp === 6) {
			// SHL
			// cf = (a >>> (32 - count)) & 1
			this.localGet(LOC.TMP_A);
			this.i32Const(32);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);

			// res = a << count
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SHL);
			this.localSet(LOC.TMP_RES);

			// Update SZP + CF
			this.localGet(LOC.EFLAGS);
			this.i32Const(~(FLAG_SZP_MASK | FLAG_CF));
			this.op(WASM.I32_AND);
			this.emitSzpBits(LOC.TMP_RES, 32);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			// if (count === 1) OF = ((res >>> 31) ^ cf) & 1
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_RES);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 5) {
			// SHR
			// cf = (a >>> (count - 1)) & 1
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);

			// res = a >>> count
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SHR_U);
			this.localSet(LOC.TMP_RES);

			// Update SZP + CF
			this.localGet(LOC.EFLAGS);
			this.i32Const(~(FLAG_SZP_MASK | FLAG_CF));
			this.op(WASM.I32_AND);
			this.emitSzpBits(LOC.TMP_RES, 32);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			// if (count === 1) OF = origMsb
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_A);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else {
			// SAR (7)
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_S);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);

			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SHR_S);
			this.localSet(LOC.TMP_RES);

			this.localGet(LOC.EFLAGS);
			this.i32Const(~(FLAG_SZP_MASK | FLAG_CF));
			this.op(WASM.I32_AND);
			this.emitSzpBits(LOC.TMP_RES, 32);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			// if (count === 1) OF = 0
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		}

		this.op(WASM.ELSE);
		this.localGet(LOC.TMP_A);
		this.localSet(LOC.TMP_RES);
		this.op(WASM.END);
	}

	// 16-bit ROL (0), ROR (1), SHL (4/6), SHR (5), SAR (7). Value (0..0xFFFF) in TMP_A, raw count in TMP_B.
	// Result (0..0xFFFF) placed in TMP_RES, flags updated identically to Cpu16.shift16.
	emitShift16(shiftOp: number): void {
		this.localGet(LOC.TMP_B);
		this.i32Const(0x1F);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TMP_B);
		this.ifHint(WASM.BLOCK_VOID, 1);

		if (shiftOp === 0) {
			// ROL 16: c = count & 15; res = c ? (((a << c) | (a >>> (16 - c))) & 0xFFFF) : a
			this.localGet(LOC.TMP_B);
			this.i32Const(15);
			this.op(WASM.I32_AND);
			this.localTee(LOC.TMP_SCRATCH);
			this.op(WASM.IF);
			this.op(WASM.TYPE_I32);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_SHL);
			this.localGet(LOC.TMP_A);
			this.i32Const(16);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.op(WASM.I32_OR);
			this.i32Const(0xFFFF);
			this.op(WASM.I32_AND);
			this.op(WASM.ELSE);
			this.localGet(LOC.TMP_A);
			this.op(WASM.END);
			this.localTee(LOC.TMP_RES);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH); // new CF

			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_CF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_RES);
			this.i32Const(15);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 1) {
			// ROR 16: c = count & 15; res = c ? (((a >>> c) | (a << (16 - c))) & 0xFFFF) : a
			this.localGet(LOC.TMP_B);
			this.i32Const(15);
			this.op(WASM.I32_AND);
			this.localTee(LOC.TMP_SCRATCH);
			this.op(WASM.IF);
			this.op(WASM.TYPE_I32);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_A);
			this.i32Const(16);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.i32Const(0xFFFF);
			this.op(WASM.I32_AND);
			this.op(WASM.ELSE);
			this.localGet(LOC.TMP_A);
			this.op(WASM.END);
			this.localTee(LOC.TMP_RES);
			this.i32Const(15);
			this.op(WASM.I32_SHR_U);
			this.localSet(LOC.TMP_SCRATCH); // new CF

			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_CF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.localGet(LOC.TMP_RES);
			this.i32Const(14);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 4 || shiftOp === 6) {
			// SHL 16: cf = (count <= 16) ? ((a >>> (16 - count)) & 1) : 0
			this.localGet(LOC.TMP_B);
			this.i32Const(16);
			this.op(WASM.I32_LE_U);
			this.op(WASM.IF);
			this.op(WASM.TYPE_I32);
			this.localGet(LOC.TMP_A);
			this.i32Const(16);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.op(WASM.ELSE);
			this.i32Const(0);
			this.op(WASM.END);
			this.localSet(LOC.TMP_SCRATCH);

			// res = (a << count) & 0xFFFF
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SHL);
			this.i32Const(0xFFFF);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_RES);

			// Update SZP + CF
			this.localGet(LOC.EFLAGS);
			this.i32Const(~(FLAG_SZP_MASK | FLAG_CF));
			this.op(WASM.I32_AND);
			this.emitSzpBits(LOC.TMP_RES, 16);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			// if (count === 1) OF = ((res >>> 15) ^ cf) & 1
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_RES);
			this.i32Const(15);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 5) {
			// SHR 16: cf = (a >>> (count - 1)) & 1 (zero for count > 16 since a <= 0xFFFF)
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);

			// res = (a >>> count) & 0xFFFF
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SHR_U);
			this.localSet(LOC.TMP_RES);

			// Update SZP + CF
			this.localGet(LOC.EFLAGS);
			this.i32Const(~(FLAG_SZP_MASK | FLAG_CF));
			this.op(WASM.I32_AND);
			this.emitSzpBits(LOC.TMP_RES, 16);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			// if (count === 1) OF = (a >>> 15) & 1
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_A);
			this.i32Const(15);
			this.op(WASM.I32_SHR_U);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else {
			// SAR 16: sa = (a << 16) >> 16
			this.localGet(LOC.TMP_A);
			this.i32Const(16);
			this.op(WASM.I32_SHL);
			this.i32Const(16);
			this.op(WASM.I32_SHR_S);
			this.localTee(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_S);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);

			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SHR_S);
			this.i32Const(0xFFFF);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_RES);

			this.localGet(LOC.EFLAGS);
			this.i32Const(~(FLAG_SZP_MASK | FLAG_CF));
			this.op(WASM.I32_AND);
			this.emitSzpBits(LOC.TMP_RES, 16);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			// if (count === 1) OF = 0
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		}

		this.op(WASM.ELSE);
		this.localGet(LOC.TMP_A);
		this.localSet(LOC.TMP_RES);
		this.op(WASM.END);
	}

	// 8-bit ROL (0), ROR (1), SHL (4/6), SHR (5), SAR (7). Value (0..0xFF) in TMP_A, raw count in TMP_B.
	// Result (0..0xFF) placed in TMP_RES, flags updated identically to Cpu16.shift8.
	emitShift8(shiftOp: number): void {
		this.localGet(LOC.TMP_B);
		this.i32Const(0x1F);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TMP_B);
		this.ifHint(WASM.BLOCK_VOID, 1);

		if (shiftOp === 0) {
			// ROL 8
			this.localGet(LOC.TMP_B);
			this.i32Const(7);
			this.op(WASM.I32_AND);
			this.localTee(LOC.TMP_SCRATCH);
			this.op(WASM.IF);
			this.op(WASM.TYPE_I32);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_SHL);
			this.localGet(LOC.TMP_A);
			this.i32Const(8);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.op(WASM.I32_OR);
			this.i32Const(0xFF);
			this.op(WASM.I32_AND);
			this.op(WASM.ELSE);
			this.localGet(LOC.TMP_A);
			this.op(WASM.END);
			this.localTee(LOC.TMP_RES);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);

			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_CF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_RES);
			this.i32Const(7);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 1) {
			// ROR 8
			this.localGet(LOC.TMP_B);
			this.i32Const(7);
			this.op(WASM.I32_AND);
			this.localTee(LOC.TMP_SCRATCH);
			this.op(WASM.IF);
			this.op(WASM.TYPE_I32);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_A);
			this.i32Const(8);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.i32Const(0xFF);
			this.op(WASM.I32_AND);
			this.op(WASM.ELSE);
			this.localGet(LOC.TMP_A);
			this.op(WASM.END);
			this.localTee(LOC.TMP_RES);
			this.i32Const(7);
			this.op(WASM.I32_SHR_U);
			this.localSet(LOC.TMP_SCRATCH);

			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_CF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_RES);
			this.i32Const(7);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_RES);
			this.i32Const(6);
			this.op(WASM.I32_SHR_U);
			this.op(WASM.I32_XOR);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 4 || shiftOp === 6) {
			// SHL 8
			this.localGet(LOC.TMP_B);
			this.i32Const(8);
			this.op(WASM.I32_GT_U);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.i32Const(0);
			this.localSet(LOC.TMP_RES);
			this.i32Const(0);
			this.localSet(LOC.TMP_SCRATCH);
			this.op(WASM.ELSE);
			this.localGet(LOC.TMP_A);
			this.i32Const(8);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SHL);
			this.i32Const(0xFF);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_RES);
			this.op(WASM.END);

			this.localGet(LOC.EFLAGS);
			this.i32Const(~(FLAG_SZP_MASK | FLAG_CF));
			this.op(WASM.I32_AND);
			this.emitSzpBits(LOC.TMP_RES, 8);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_RES);
			this.i32Const(7);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else if (shiftOp === 5) {
			// SHR 8
			this.localGet(LOC.TMP_B);
			this.i32Const(8);
			this.op(WASM.I32_GT_U);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.i32Const(0);
			this.localSet(LOC.TMP_RES);
			this.i32Const(0);
			this.localSet(LOC.TMP_SCRATCH);
			this.op(WASM.ELSE);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SHR_U);
			this.i32Const(0xFF);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_RES);
			this.op(WASM.END);

			this.localGet(LOC.EFLAGS);
			this.i32Const(~(FLAG_SZP_MASK | FLAG_CF));
			this.op(WASM.I32_AND);
			this.emitSzpBits(LOC.TMP_RES, 8);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localGet(LOC.TMP_A);
			this.i32Const(7);
			this.op(WASM.I32_SHR_U);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		} else {
			// SAR 8
			this.localGet(LOC.TMP_A);
			this.i32Const(24);
			this.op(WASM.I32_SHL);
			this.i32Const(24);
			this.op(WASM.I32_SHR_S);
			this.localTee(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_S);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_SCRATCH);

			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SHR_S);
			this.i32Const(0xFF);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_RES);

			this.localGet(LOC.EFLAGS);
			this.i32Const(~(FLAG_SZP_MASK | FLAG_CF));
			this.op(WASM.I32_AND);
			this.emitSzpBits(LOC.TMP_RES, 8);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);

			this.localGet(LOC.TMP_B);
			this.i32Const(1);
			this.op(WASM.I32_EQ);
			this.op(WASM.IF);
			this.op(WASM.BLOCK_VOID);
			this.localGet(LOC.EFLAGS);
			this.i32Const(~FLAG_OF);
			this.op(WASM.I32_AND);
			this.localSet(LOC.EFLAGS);
			this.op(WASM.END);
		}

		this.op(WASM.ELSE);
		this.localGet(LOC.TMP_A);
		this.localSet(LOC.TMP_RES);
		this.op(WASM.END);
	}

	// Emit condition code test (0..15) leaving i32 (0 or 1) on WASM stack.
	emitCond(cc: number): void {
		const c = cc & 0x0F;
		const invert = (c & 1) !== 0;
		const base = c & 0x0E;
		switch (base) {
			case 0x0: // O / NO
				this.localGet(LOC.EFLAGS);
				this.i32Const(FLAG_OF);
				this.op(WASM.I32_AND);
				this.i32Const(0);
				this.op(WASM.I32_NE);
				break;
			case 0x2: // B / NB (CF)
				this.localGet(LOC.EFLAGS);
				this.i32Const(FLAG_CF);
				this.op(WASM.I32_AND);
				break;
			case 0x4: // Z / NZ (ZF)
				this.localGet(LOC.EFLAGS);
				this.i32Const(FLAG_ZF);
				this.op(WASM.I32_AND);
				this.i32Const(0);
				this.op(WASM.I32_NE);
				break;
			case 0x6: // BE / A (CF || ZF)
				this.localGet(LOC.EFLAGS);
				this.i32Const(FLAG_CF | FLAG_ZF);
				this.op(WASM.I32_AND);
				this.i32Const(0);
				this.op(WASM.I32_NE);
				break;
			case 0x8: // S / NS (SF)
				this.localGet(LOC.EFLAGS);
				this.i32Const(FLAG_SF);
				this.op(WASM.I32_AND);
				this.i32Const(0);
				this.op(WASM.I32_NE);
				break;
			case 0xA: // P / NP (PF)
				this.localGet(LOC.EFLAGS);
				this.i32Const(FLAG_PF);
				this.op(WASM.I32_AND);
				this.i32Const(0);
				this.op(WASM.I32_NE);
				break;
			case 0xC: // L / GE (SF != OF)
				this.localGet(LOC.EFLAGS);
				this.i32Const(7);
				this.op(WASM.I32_SHR_U);
				this.i32Const(1);
				this.op(WASM.I32_AND);
				this.localGet(LOC.EFLAGS);
				this.i32Const(11);
				this.op(WASM.I32_SHR_U);
				this.i32Const(1);
				this.op(WASM.I32_AND);
				this.op(WASM.I32_NE);
				break;
			case 0xE: // LE / G (ZF || (SF != OF))
				this.localGet(LOC.EFLAGS);
				this.i32Const(FLAG_ZF);
				this.op(WASM.I32_AND);
				this.i32Const(0);
				this.op(WASM.I32_NE);
				this.localGet(LOC.EFLAGS);
				this.i32Const(7);
				this.op(WASM.I32_SHR_U);
				this.i32Const(1);
				this.op(WASM.I32_AND);
				this.localGet(LOC.EFLAGS);
				this.i32Const(11);
				this.op(WASM.I32_SHR_U);
				this.i32Const(1);
				this.op(WASM.I32_AND);
				this.op(WASM.I32_NE);
				this.op(WASM.I32_OR);
				break;
		}
		if (invert) {
			this.op(WASM.I32_EQZ);
		}
	}
}

// Cached static locals headers: scalar-only (i32 + i64) and SIMD (+ 2x v128).
const WASM_LOCALS_HEADER_BASE: Uint8Array = (() => {
	const arr: number[] = [];
	pushU32Leb(arr, 2);
	pushU32Leb(arr, LOC.EXTRA_LOCALS);
	arr.push(WASM.TYPE_I32);
	pushU32Leb(arr, LOC.EXTRA_I64_LOCALS);
	arr.push(WASM.TYPE_I64);
	return new Uint8Array(arr);
})();

const WASM_LOCALS_HEADER_FP: Uint8Array = (() => {
	const arr: number[] = [];
	pushU32Leb(arr, 4);
	pushU32Leb(arr, LOC.EXTRA_LOCALS);
	arr.push(WASM.TYPE_I32);
	pushU32Leb(arr, LOC.EXTRA_I64_LOCALS);
	arr.push(WASM.TYPE_I64);
	pushU32Leb(arr, LOC.EXTRA_F32_LOCALS);
	arr.push(WASM.TYPE_F32);
	pushU32Leb(arr, LOC.EXTRA_F64_LOCALS);
	arr.push(WASM.TYPE_F64);
	return new Uint8Array(arr);
})();

const WASM_LOCALS_HEADER_SIMD: Uint8Array = (() => {
	const arr: number[] = [];
	pushU32Leb(arr, 5);
	pushU32Leb(arr, LOC.EXTRA_LOCALS);
	arr.push(WASM.TYPE_I32);
	pushU32Leb(arr, LOC.EXTRA_I64_LOCALS);
	arr.push(WASM.TYPE_I64);
	pushU32Leb(arr, LOC.EXTRA_F32_LOCALS);
	arr.push(WASM.TYPE_F32);
	pushU32Leb(arr, LOC.EXTRA_F64_LOCALS);
	arr.push(WASM.TYPE_F64);
	pushU32Leb(arr, LOC.EXTRA_V128_LOCALS);
	arr.push(WASM.TYPE_V128);
	return new Uint8Array(arr);
})();

// Cached module prefixes keyed by (memPages << 1) | (memShared ? 1 : 0):
// basePrefixCache holds magic + version + type + import sections.
// singlePrefixCache appends single-function + export("run") sections.
const wasmBasePrefixCache = new Map<number, Uint8Array>();
const wasmSinglePrefixCache = new Map<number, Uint8Array>();

function getWasmBasePrefix(memPages: number, memShared: boolean): Uint8Array {
	const cacheKey = (memPages << 1) | (memShared ? 1 : 0);
	const cached = wasmBasePrefixCache.get(cacheKey);
	if (cached !== undefined) return cached;

	const out: number[] = [
		0x00, 0x61, 0x73, 0x6D, // \0asm
		0x01, 0x00, 0x00, 0x00, // version 1
	];

	// Type section (id=1):
	// type 0: (i32) -> (i32)       [r8, r16, r32, hleCall]
	// type 1: (i32, i32) -> ()     [w8, w16, w32, raiseExc]
	// type 2: (i32) -> (i32)       [run, f0..]
	const typeSec: number[] = [
		3,
		0x60, 1, WASM.TYPE_I32, 1, WASM.TYPE_I32,
		0x60, 2, WASM.TYPE_I32, WASM.TYPE_I32, 0,
		0x60, 1, WASM.TYPE_I32, 1, WASM.TYPE_I32,
	];
	pushSection(out, 1, typeSec);

	// Import section (id=2): memory + r8..out32
	const impSec: number[] = [];
	pushU32Leb(impSec, 16);
	pushAscii(impSec, 'env');
	pushAscii(impSec, 'memory');
	impSec.push(0x02, memShared ? 0x03 : 0x01);
	pushU32Leb(impSec, memPages);
	pushU32Leb(impSec, memPages);
	const impFns: [string, number][] = [
		['r8', 0],
		['r16', 0],
		['r32', 0],
		['w8', 1],
		['w16', 1],
		['w32', 1],
		['raiseExc', 1],
		['hleCall', 0],
		['in8', 0],
		['in16', 0],
		['in32', 0],
		['out8', 1],
		['out16', 1],
		['out32', 1],
		['cpuid', 1],
	];
	for (const [name, typeIdx] of impFns) {
		pushAscii(impSec, 'env');
		pushAscii(impSec, name);
		impSec.push(0x00, typeIdx);
	}
	pushSection(out, 2, impSec);

	const bytes = new Uint8Array(out);
	wasmBasePrefixCache.set(cacheKey, bytes);
	return bytes;
}

function getWasmSinglePrefix(memPages: number, memShared: boolean): Uint8Array {
	const cacheKey = (memPages << 1) | (memShared ? 1 : 0);
	const cached = wasmSinglePrefixCache.get(cacheKey);
	if (cached !== undefined) return cached;

	const base = getWasmBasePrefix(memPages, memShared);
	const tail: number[] = [];
	// Function section (id=3): 1 function of type 2 (index 15)
	pushSection(tail, 3, [1, 2]);
	// Export section (id=7): export "run" -> func 15
	const expSec: number[] = [1];
	pushAscii(expSec, 'run');
	expSec.push(0x00, 15);
	pushSection(tail, 7, expSec);

	const bytes = new Uint8Array(base.byteLength + tail.length);
	bytes.set(base, 0);
	bytes.set(tail, base.byteLength);
	wasmSinglePrefixCache.set(cacheKey, bytes);
	return bytes;
}

function u32LebLength(v: number): number {
	let n = 1;
	let u = v >>> 0;
	while (u >= 0x80) {
		u >>>= 7;
		n++;
	}
	return n;
}

function writeU32Leb(dst: Uint8Array, pos: number, v: number): number {
	let u = v >>> 0;
	while (u >= 0x80) {
		dst[pos++] = (u & 0x7f) | 0x80;
		u >>>= 7;
	}
	dst[pos++] = u;
	return pos;
}

function buildWasmModuleBytes(
	bodyCode: Uint8Array | number[],
	memPages: number,
	memShared: boolean,
	branchHints?: readonly BranchHint[],
	useSimd = false,
): Uint8Array {
	const prefix = getWasmSinglePrefix(memPages, memShared);
	const localsHeader = useSimd ? (HAS_WASM_SIMD ? WASM_LOCALS_HEADER_SIMD : WASM_LOCALS_HEADER_FP) : WASM_LOCALS_HEADER_BASE;
	const localsLen = localsHeader.byteLength;
	const funcBodyLen = localsLen + bodyCode.length + 1; // + WASM.END
	const codePayloadLen = 1 + u32LebLength(funcBodyLen) + funcBodyLen; // count(1) + len + body
	const codeSecLen = 1 + u32LebLength(codePayloadLen) + codePayloadLen;

	// Optional Custom section (id=0): metadata.code.branch_hint (must precede Code section)
	let hintSecBytes: number[] | null = null;
	if (branchHints && branchHints.length > 0) {
		const hintPayload: number[] = [];
		pushAscii(hintPayload, 'metadata.code.branch_hint');
		pushU32Leb(hintPayload, 1); // 1 function
		pushU32Leb(hintPayload, 15); // func_idx = 15
		pushU32Leb(hintPayload, branchHints.length);
		for (let i = 0; i < branchHints.length; i++) {
			pushU32Leb(hintPayload, localsLen + branchHints[i].offset);
			hintPayload.push(1, branchHints[i].likely);
		}
		hintSecBytes = [];
		pushSection(hintSecBytes, 0, hintPayload);
	}

	const totalLen = prefix.byteLength + (hintSecBytes !== null ? hintSecBytes.length : 0) + codeSecLen;
	const out = new Uint8Array(totalLen);
	let pos = 0;
	out.set(prefix, pos);
	pos += prefix.byteLength;

	if (hintSecBytes !== null) {
		out.set(hintSecBytes, pos);
		pos += hintSecBytes.length;
	}

	// Code section (id=10) written directly into the exact-sized Uint8Array.
	out[pos++] = 10;
	pos = writeU32Leb(out, pos, codePayloadLen);
	out[pos++] = 1; // 1 function body
	pos = writeU32Leb(out, pos, funcBodyLen);
	out.set(localsHeader, pos);
	pos += localsLen;
	out.set(bodyCode, pos);
	pos += bodyCode.length;
	out[pos++] = WASM.END;

	return out;
}

export interface EmittedDosBlock {
	key: number;
	startEip: number;
	endEip: number;
	csBase: number;
	physPage: number;
	secondPhysPage: number;
	physStart: number;
	physEnd: number;
	fastSlot: number;
	instrCount: number;
	isSelfLoop: boolean;
	countsInstructions: boolean;
	is32: boolean;
	isPaged: boolean;
	isUser: boolean;
	usesFs: boolean;
	usesEs: boolean;
	writesDs: boolean;
	usesXmm: boolean;
	usesSregs: boolean;
	usesRdtsc: boolean;
	targetEip: number;
	fallthroughEip: number;
	code: Uint8Array;
	branchHints: BranchHint[];
}

// Compile N independent basic blocks into a single WebAssembly.Module exporting f0..f(N-1).
// Eliminates per-block WebAssembly.Module + WebAssembly.Instance overhead during AOT warmup.
export function buildBatchedWasmModuleBytes(
	blocks: readonly EmittedDosBlock[],
	memPages: number,
	memShared: boolean,
): Uint8Array {
	const count = blocks.length;
	const base = getWasmBasePrefix(memPages, memShared);
	let anyXmm = false;
	for (let i = 0; i < count; i++) {
		if (blocks[i].usesXmm) {
			anyXmm = true;
			break;
		}
	}
	const localsHeader = anyXmm ? (HAS_WASM_SIMD ? WASM_LOCALS_HEADER_SIMD : WASM_LOCALS_HEADER_FP) : WASM_LOCALS_HEADER_BASE;
	const localsLen = localsHeader.byteLength;

	// Function section (id=3): `count` functions, all of type 2.
	const funcSecPayload: number[] = [];
	pushU32Leb(funcSecPayload, count);
	for (let i = 0; i < count; i++) funcSecPayload.push(2);
	const funcSec: number[] = [];
	pushSection(funcSec, 3, funcSecPayload);

	// Export section (id=7): export "f0" -> 15, "f1" -> 16, ...
	const expSecPayload: number[] = [];
	pushU32Leb(expSecPayload, count);
	for (let i = 0; i < count; i++) {
		pushAscii(expSecPayload, `f${i}`);
		expSecPayload.push(0x00);
		pushU32Leb(expSecPayload, 15 + i);
	}
	const expSec: number[] = [];
	pushSection(expSec, 7, expSecPayload);

	// Optional branch_hint custom section across all blocks with hints.
	let hintedFuncs = 0;
	for (let i = 0; i < count; i++) {
		if (blocks[i].branchHints.length > 0) hintedFuncs++;
	}
	let hintSec: number[] | null = null;
	if (hintedFuncs > 0) {
		const hintPayload: number[] = [];
		pushAscii(hintPayload, 'metadata.code.branch_hint');
		pushU32Leb(hintPayload, hintedFuncs);
		for (let i = 0; i < count; i++) {
			const hints = blocks[i].branchHints;
			if (hints.length === 0) continue;
			pushU32Leb(hintPayload, 15 + i);
			pushU32Leb(hintPayload, hints.length);
			for (let j = 0; j < hints.length; j++) {
				pushU32Leb(hintPayload, localsLen + hints[j].offset);
				hintPayload.push(1, hints[j].likely);
			}
		}
		hintSec = [];
		pushSection(hintSec, 0, hintPayload);
	}

	// Compute exact Code section size.
	let codePayloadLen = u32LebLength(count);
	for (let i = 0; i < count; i++) {
		const bodyLen = localsLen + blocks[i].code.length + 1;
		codePayloadLen += u32LebLength(bodyLen) + bodyLen;
	}
	const codeSecLen = 1 + u32LebLength(codePayloadLen) + codePayloadLen;

	const totalLen =
		base.byteLength +
		funcSec.length +
		expSec.length +
		(hintSec !== null ? hintSec.length : 0) +
		codeSecLen;
	const out = new Uint8Array(totalLen);
	let pos = 0;
	out.set(base, pos);
	pos += base.byteLength;
	out.set(funcSec, pos);
	pos += funcSec.length;
	out.set(expSec, pos);
	pos += expSec.length;
	if (hintSec !== null) {
		out.set(hintSec, pos);
		pos += hintSec.length;
	}

	out[pos++] = 10;
	pos = writeU32Leb(out, pos, codePayloadLen);
	pos = writeU32Leb(out, pos, count);
	for (let i = 0; i < count; i++) {
		const code = blocks[i].code;
		const bodyLen = localsLen + code.length + 1;
		pos = writeU32Leb(out, pos, bodyLen);
		out.set(localsHeader, pos);
		pos += localsLen;
		out.set(code, pos);
		pos += code.length;
		out[pos++] = WASM.END;
	}

	return out;
}

export interface CompiledDosBlock {
	key: number;
	startEip: number;
	endEip: number;
	csBase: number;
	physPage: number;
	secondPhysPage: number;
	physStart: number;
	physEnd: number;
	fastSlot: number;
	instrCount: number;
	isSelfLoop: boolean;
	countsInstructions: boolean;
	is32: boolean;
	isPaged: boolean;
	isUser: boolean;
	usesFs: boolean;
	usesEs: boolean;
	writesDs: boolean;
	usesXmm: boolean;
	usesSregs: boolean;
	usesRdtsc: boolean;
	cacheGen: number;
	targetEip: number;
	fallthroughEip: number;
	nextTaken: CompiledDosBlock | null;
	nextFallthrough: CompiledDosBlock | null;
	fn: (maxIters: number) => number;
}

function computeUnpackLanes(elemBytes: 1 | 2 | 4 | 8, highHalf: boolean): number[] {
	const lanes: number[] = new Array(16);
	const halfBase = highHalf ? 8 : 0;
	const groups = 8 / elemBytes;
	let out = 0;
	for (let g = 0; g < groups; g++) {
		const bOff = halfBase + g * elemBytes;
		for (let k = 0; k < elemBytes; k++) lanes[out++] = bOff + k;
		for (let k = 0; k < elemBytes; k++) lanes[out++] = 16 + bOff + k;
	}
	return lanes;
}

function computeShuffle128Lanes(kind: 'd' | 'lw' | 'hw' | 'ps' | 'pd', imm: number): number[] {
	const lanes: number[] = new Array(16);
	if (kind === 'd') {
		for (let i = 0; i < 4; i++) {
			const s = ((imm >> (i * 2)) & 3) * 4;
			for (let k = 0; k < 4; k++) lanes[i * 4 + k] = s + k;
		}
	} else if (kind === 'lw') {
		for (let i = 0; i < 4; i++) {
			const s = ((imm >> (i * 2)) & 3) * 2;
			lanes[i * 2] = s;
			lanes[i * 2 + 1] = s + 1;
		}
		for (let i = 8; i < 16; i++) lanes[i] = i;
	} else if (kind === 'hw') {
		for (let i = 0; i < 8; i++) lanes[i] = i;
		for (let i = 0; i < 4; i++) {
			const s = 8 + ((imm >> (i * 2)) & 3) * 2;
			lanes[8 + i * 2] = s;
			lanes[8 + i * 2 + 1] = s + 1;
		}
	} else if (kind === 'ps') {
		for (let i = 0; i < 2; i++) {
			const s = ((imm >> (i * 2)) & 3) * 4;
			for (let k = 0; k < 4; k++) lanes[i * 4 + k] = s + k;
		}
		for (let i = 2; i < 4; i++) {
			const s = 16 + ((imm >> (i * 2)) & 3) * 4;
			for (let k = 0; k < 4; k++) lanes[i * 4 + k] = s + k;
		}
	} else {
		const s0 = (imm & 1) * 8;
		const s1 = 16 + ((imm >> 1) & 1) * 8;
		for (let k = 0; k < 8; k++) {
			lanes[k] = s0 + k;
			lanes[8 + k] = s1 + k;
		}
	}
	return lanes;
}

const UNPACK_LANES_BY_OP: Record<number, readonly number[]> = {
	0x60: computeUnpackLanes(1, false),
	0x61: computeUnpackLanes(2, false),
	0x62: computeUnpackLanes(4, false),
	0x6C: computeUnpackLanes(8, false),
	0x68: computeUnpackLanes(1, true),
	0x69: computeUnpackLanes(2, true),
	0x6A: computeUnpackLanes(4, true),
	0x6D: computeUnpackLanes(8, true),
};

const SSE_INT_BIN_OPS: Record<number, number> = {
	0x63: SIMD.I8X16_NARROW_I16X8_S,
	0x64: SIMD.I8X16_GT_S,
	0x65: SIMD.I16X8_GT_S,
	0x66: SIMD.I32X4_GT_S,
	0x67: SIMD.I8X16_NARROW_I16X8_U,
	0x6B: SIMD.I16X8_NARROW_I32X4_S,
	0x74: SIMD.I8X16_EQ,
	0x75: SIMD.I16X8_EQ,
	0x76: SIMD.I32X4_EQ,
	0xD4: SIMD.I64X2_ADD,
	0xD5: SIMD.I16X8_MUL,
	0xD8: SIMD.I8X16_SUB_SAT_U,
	0xD9: SIMD.I16X8_SUB_SAT_U,
	0xDA: SIMD.I8X16_MIN_U,
	0xDB: SIMD.V128_AND,
	0xDC: SIMD.I8X16_ADD_SAT_U,
	0xDD: SIMD.I16X8_ADD_SAT_U,
	0xDE: SIMD.I8X16_MAX_U,
	0xDF: SIMD.V128_ANDNOT,
	0xE0: SIMD.I8X16_AVGR_U,
	0xE3: SIMD.I16X8_AVGR_U,
	0xE8: SIMD.I8X16_SUB_SAT_S,
	0xE9: SIMD.I16X8_SUB_SAT_S,
	0xEA: SIMD.I16X8_MIN_S,
	0xEB: SIMD.V128_OR,
	0xEC: SIMD.I8X16_ADD_SAT_S,
	0xED: SIMD.I16X8_ADD_SAT_S,
	0xEE: SIMD.I16X8_MAX_S,
	0xEF: SIMD.V128_XOR,
	0xF8: SIMD.I8X16_SUB,
	0xF9: SIMD.I16X8_SUB,
	0xFA: SIMD.I32X4_SUB,
	0xFB: SIMD.I64X2_SUB,
	0xFC: SIMD.I8X16_ADD,
	0xFD: SIMD.I16X8_ADD,
	0xFE: SIMD.I32X4_ADD,
};

export interface DosWasmJitStats {
	compiledBlocks: number;
	jitExecutions: number;
	jitInstructions: number;
	cacheFlushes: number;
	aotBlocksCompiled: number;
	aotTimeMs: number;
}

export interface AotCompileOptions {
	maxBlocks?: number;
	maxTimeMs?: number;
	seeds?: number[];
}

export interface AotCompileResult {
	compiledBlocks: number;
	visitedAddresses: number;
	timeMs: number;
}

const HOT_THRESHOLD = 96;
const MAX_BLOCK_INSTRS = 96;
const MAX_CACHE_BLOCKS = 49152;
const EVICT_BATCH_BLOCKS = 64;
const MAX_LOOP_ITERS = 32768;
const FAST_TABLE_SIZE = 65536;
const FAST_TABLE_MASK = FAST_TABLE_SIZE - 1;
const DEFAULT_AOT_MAX_BLOCKS = 128;
const DEFAULT_AOT_MAX_TIME_MS = 50;
const AOT_IDT_VECTORS = [
	0x08, 0x09, 0x74,
	0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27,
	0x28, 0x29, 0x2A, 0x2B, 0x2C, 0x2D, 0x2E, 0x2F,
	0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37,
	0x38, 0x39, 0x3A, 0x3B, 0x3C, 0x3D, 0x3E, 0x3F,
];

function nowMs(): number {
	return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export class DosWasmJit {
	private readonly cpu: Cpu16;
	private readonly memory: DosMemory;
	private readonly mmu: X86Mmu;
	private readonly wasmMem: WebAssembly.Memory;
	private readonly metaBase: number;
	private readonly memPages: number;
	private readonly memShared: boolean;
	private readonly inlineMem: boolean;
	private readonly stateU32: Uint32Array;
	private readonly physImports: WebAssembly.Imports;
	private readonly pagedImports: WebAssembly.Imports;
	private readonly pagedUserImports: WebAssembly.Imports;

	private readonly blocks = new Map<number, CompiledDosBlock>();
	private readonly blocksByPage = new Map<number, Set<CompiledDosBlock>>();
	private readonly fastBlocks: (CompiledDosBlock | null)[] = new Array<CompiledDosBlock | null>(FAST_TABLE_SIZE).fill(null);
	private readonly hitCounts = new Uint16Array(FAST_TABLE_SIZE);
	private readonly hitTags = new Uint32Array(FAST_TABLE_SIZE);
	private readonly slotKnown = new Uint8Array(FAST_TABLE_SIZE);
	private readonly uncompilable = new Set<number>();
	private readonly uncompilableByPage = new Map<number, Set<number>>();
	private readonly pendingCompiles = new Set<number>();
	private readonly pendingCompilePromises = new Set<Promise<void>>();

	private readonly bodyScratch = new Uint8Array(65536);
	private readonly fullScratch = new Uint8Array(65536);
	private lastSmcVersion = 0;
	private smcInvalidatedInRun = false;
	private cacheGen = 1;
	private activeRunIs32 = true;
	private pendingHleException: CpuException | null = null;
	private hleCalledInRun = false;
	private irqUnmaskedInRun = false;
	private activeBurstXmmSynced = false;
	private activeBurstTotalExecuted = 0;
	private activeBurstCyclesSynced = 0;
	private lastLookupCold = false;
	private coldSkipRem = 0;
	private coldSkipLastEip = 0;
	private coldSkipCpl = -1;
	private coldSkipCr3 = 0;
	private coldSkipCsBase = 0;
	private coldSkipPe = 0;
	private coldSkipVm = 0;

	enabled = true;
	asyncCompile = false;
	hotThreshold = HOT_THRESHOLD;
	// server-side precompiled blocks for the restored state (vmAot.ts), consulted before a block
	// is interpreted until hot; and the recorder tooling/build-vm-aot.mjs sets to collect them
	vmAot: VmAotStore | null = null;
	aotRecorder: ((emitted: EmittedDosBlock, csLimit: number, isPm16: boolean) => void) | null = null;
	readonly stats: DosWasmJitStats = {
		compiledBlocks: 0,
		jitExecutions: 0,
		jitInstructions: 0,
		cacheFlushes: 0,
		aotBlocksCompiled: 0,
		aotTimeMs: 0,
	};

	getStats(): DosWasmJitStats {
		return { ...this.stats };
	}

	constructor(cpu: Cpu16) {
		this.cpu = cpu;
		this.memory = cpu.memory;
		this.mmu = cpu.mmu;

		if (this.memory.wasmMemory !== null) {
			this.wasmMem = this.memory.wasmMemory;
			this.metaBase = this.memory.metaBase;
			this.memPages = this.wasmMem.buffer.byteLength >>> 16;
			this.memShared = this.memory.isShared;
			this.inlineMem = true;
			this.stateU32 = new Uint32Array(
				this.wasmMem.buffer,
				this.metaBase + WASM_META_CPU_STATE_OFF,
				64,
			);
		} else {
			this.wasmMem = new WebAssembly.Memory({ initial: 1, maximum: 1 });
			this.metaBase = 0;
			this.memPages = 1;
			this.memShared = false;
			this.inlineMem = false;
			this.stateU32 = new Uint32Array(this.wasmMem.buffer, 0, 64);
		}

		const mem = this.memory;
		const mmu = this.mmu;
		const handlePhysSmc = (addr: number, width: number, prevVer: number): void => {
			if (mem.smcVersion === prevVer) return;
			const pa = mem.a20Enabled ? (addr >>> 0) : ((addr & 0xFFEFFFFF) >>> 0);
			const p0 = (pa & 0xFFFFF000) >>> 0;
			const p1 = ((pa + width - 1) & 0xFFFFF000) >>> 0;
			this.invalidatePage(p0);
			if (p1 !== p0) this.invalidatePage(p1);
			this.lastSmcVersion = mem.smcVersion;
			this.smcInvalidatedInRun = true;
		};
		const handlePagedSmc = (lin: number, width: number, prevVer: number): void => {
			if (mem.smcVersion === prevVer) return;
			const a0 = lin >>> 0;
			const a1 = (a0 + width - 1) >>> 0;
			const vpn0 = a0 >>> 12;
			const vpn1 = a1 >>> 12;
			const slot0 = vpn0 & 0xFFF;
			if (mmu.tlbTag[slot0] === vpn0) {
				const p0 = (mmu.tlbPhys[slot0] & 0xFFFFF000) >>> 0;
				this.invalidatePage(p0);
				if (vpn1 !== vpn0) {
					const slot1 = vpn1 & 0xFFF;
					if (mmu.tlbTag[slot1] === vpn1) {
						const p1 = (mmu.tlbPhys[slot1] & 0xFFFFF000) >>> 0;
						if (p1 !== p0) this.invalidatePage(p1);
					} else {
						return; // leave lastSmcVersion stale for full flush fallback
					}
				}
				this.lastSmcVersion = mem.smcVersion;
				this.smcInvalidatedInRun = true;
			}
		};
		const hleCall = (nextEip: number): number => {
			const s = this.stateU32;
			const regs = this.cpu.regs;
			const trapEip = this.activeRunIs32 ? (s[9] >>> 0) : (s[9] & 0xFFFF);
			if (this.activeBurstXmmSynced) {
				this.cpu.simd.xmmU32.set(s.subarray(16, 48), 0);
				this.cpu.simd.mxcsr = s[48] >>> 0;
				this.cpu.xsaveState.mxcsr = s[48] >>> 0;
			}
			const inCallExec = s[STATE_OFF.EXECUTED >>> 2] >>> 0;
			this.cpu.cycles += (this.activeBurstTotalExecuted + inCallExec) - this.activeBurstCyclesSynced;
			this.activeBurstCyclesSynced = this.activeBurstTotalExecuted + inCallExec;
			regs[0] = s[0];
			regs[1] = s[1];
			regs[2] = s[2];
			regs[3] = s[3];
			regs[4] = s[4];
			regs[5] = s[5];
			regs[6] = s[6];
			regs[7] = s[7];
			this.cpu.eflags = s[8] >>> 0;
			this.cpu.eip = this.activeRunIs32 ? (nextEip >>> 0) : (nextEip & 0xFFFF);
			this.hleCalledInRun = true;
			try {
				mem.invokeCallback(CB_GUEST_HLE, this.cpu);
			} catch (err) {
				if (err instanceof CpuException) {
					s[9] = trapEip >>> 0;
					this.pendingHleException = err;
					return 1;
				}
				throw err;
			}
			s[0] = regs[0];
			s[1] = regs[1];
			s[2] = regs[2];
			s[3] = regs[3];
			s[4] = regs[4];
			s[5] = regs[5];
			s[6] = regs[6];
			s[7] = regs[7];
			s[8] = this.cpu.eflags;
			s[9] = this.activeRunIs32 ? (this.cpu.eip >>> 0) : (this.cpu.eip & 0xFFFF);
			if (this.activeBurstXmmSynced) {
				s.set(this.cpu.simd.xmmU32.subarray(0, 32), 16);
				s[48] = this.cpu.simd.mxcsr >>> 0;
				s[49] = this.cpu.simd.mxcsrMask >>> 0;
			}
			return 0;
		};
		const syncPortSideEffects = (port: number, prevSmc: number): void => {
			if (mem.smcVersion !== prevSmc) this.smcInvalidatedInRun = true;
			if (this.cpu.halted || this.cpu.terminated) this.hleCalledInRun = true;
			// Standard VGA/EGA ports (0x3B0..0x3DF) never assert IRQs; skip APIC IRR/ISR scan on hot BOOTVID loops.
			if (port < 0x3B0 || port > 0x3DF) {
				if (mem.hasPendingIrq() || (this.cpu.localApic !== null && this.cpu.localApic.hasPendingInterrupt())) {
					this.irqUnmaskedInRun = true;
				}
			}
		};
		const portIoImports = {
			in8: (p: number) => mem.in8(p & 0xFFFF) & 0xFF,
			in16: (p: number) => mem.in16(p & 0xFFFF) & 0xFFFF,
			in32: (p: number) => mem.in32(p & 0xFFFF) | 0,
			out8: (p: number, v: number) => {
				const prev = mem.smcVersion;
				mem.out8(p & 0xFFFF, v & 0xFF);
				syncPortSideEffects(p & 0xFFFF, prev);
			},
			out16: (p: number, v: number) => {
				const prev = mem.smcVersion;
				mem.out16(p & 0xFFFF, v & 0xFFFF);
				syncPortSideEffects(p & 0xFFFF, prev);
			},
			out32: (p: number, v: number) => {
				const prev = mem.smcVersion;
				mem.out32(p & 0xFFFF, v >>> 0);
				syncPortSideEffects(p & 0xFFFF, prev);
			},
			cpuid: (leaf: number, subleaf: number) => {
				const res = this.cpu.queryCpuid(leaf >>> 0, subleaf >>> 0);
				const st = this.stateU32;
				// x86 register order in stateU32: EAX(0), ECX(1), EDX(2), EBX(3)
				st[0] = res.eax >>> 0;
				st[1] = res.ecx >>> 0;
				st[2] = res.edx >>> 0;
				st[3] = res.ebx >>> 0;
			},
		};
		this.physImports = {
			env: {
				memory: this.wasmMem,
				r8: (a: number) => mem.readPhysFast8(a >>> 0),
				r16: (a: number) => mem.readPhysFast16(a >>> 0),
				r32: (a: number) => mem.readPhysFast32(a >>> 0) | 0,
				w8: (a: number, v: number) => {
					const prev = mem.smcVersion;
					mem.writePhysFast8(a >>> 0, v);
					handlePhysSmc(a, 1, prev);
				},
				w16: (a: number, v: number) => {
					const prev = mem.smcVersion;
					mem.writePhysFast16(a >>> 0, v);
					handlePhysSmc(a, 2, prev);
				},
				w32: (a: number, v: number) => {
					const prev = mem.smcVersion;
					mem.writePhysFast32(a >>> 0, v >>> 0);
					handlePhysSmc(a, 4, prev);
				},
				raiseExc: (vec: number, errCode: number) => {
					throw new CpuException(vec | 0, errCode >>> 0);
				},
				hleCall,
				...portIoImports,
			},
		};
		this.pagedImports = {
			env: {
				memory: this.wasmMem,
				r8: (a: number) => mmu.readLinear8(a >>> 0, false),
				r16: (a: number) => mmu.readLinear16(a >>> 0, false),
				r32: (a: number) => mmu.readLinear32(a >>> 0, false) | 0,
				w8: (a: number, v: number) => {
					const prev = mem.smcVersion;
					mmu.writeLinear8(a >>> 0, v, false);
					handlePagedSmc(a, 1, prev);
				},
				w16: (a: number, v: number) => {
					const prev = mem.smcVersion;
					mmu.writeLinear16(a >>> 0, v, false);
					handlePagedSmc(a, 2, prev);
				},
				w32: (a: number, v: number) => {
					const prev = mem.smcVersion;
					mmu.writeLinear32(a >>> 0, v >>> 0, false);
					handlePagedSmc(a, 4, prev);
				},
				raiseExc: (vec: number, errCode: number) => {
					throw new CpuException(vec | 0, errCode >>> 0);
				},
				hleCall,
				...portIoImports,
			},
		};
		this.pagedUserImports = {
			env: {
				memory: this.wasmMem,
				r8: (a: number) => mmu.readLinear8(a >>> 0, true),
				r16: (a: number) => mmu.readLinear16(a >>> 0, true),
				r32: (a: number) => mmu.readLinear32(a >>> 0, true) | 0,
				w8: (a: number, v: number) => {
					const prev = mem.smcVersion;
					mmu.writeLinear8(a >>> 0, v, true);
					handlePagedSmc(a, 1, prev);
				},
				w16: (a: number, v: number) => {
					const prev = mem.smcVersion;
					mmu.writeLinear16(a >>> 0, v, true);
					handlePagedSmc(a, 2, prev);
				},
				w32: (a: number, v: number) => {
					const prev = mem.smcVersion;
					mmu.writeLinear32(a >>> 0, v >>> 0, true);
					handlePagedSmc(a, 4, prev);
				},
				raiseExc: (vec: number, errCode: number) => {
					throw new CpuException(vec | 0, errCode >>> 0);
				},
				hleCall,
				...portIoImports,
			},
		};
		this.memory.onSmcWrite = (physAddr, width) => this.handleSmcWrite(physAddr, width);
	}

	private handleSmcWrite(physAddr: number, width: number): void {
		const wStart = physAddr >>> 0;
		const wEnd = (wStart + width) >>> 0;
		const p0 = (wStart & 0xFFFFF000) >>> 0;
		const p1 = ((wEnd - 1) & 0xFFFFF000) >>> 0;
		this.invalidateSmcRangeOnPage(p0, wStart, wEnd);
		if (p1 !== p0) {
			this.invalidateSmcRangeOnPage(p1, wStart, wEnd);
		}
	}

	private invalidateSmcRangeOnPage(page: number, wStart: number, wEnd: number): void {
		const set = this.blocksByPage.get(page);
		if (!set) return;
		let invalidatedAny = false;
		for (const block of set) {
			const hitsPrimary = block.physPage === page && wStart < block.physEnd && wEnd > block.physStart;
			const hitsSecondary = block.secondPhysPage === page;
			if (hitsPrimary || hitsSecondary) {
				block.cacheGen = 0;
				this.blocks.delete(block.key);
				if (this.fastBlocks[block.fastSlot] === block) {
					this.fastBlocks[block.fastSlot] = null;
				}
				this.uncompilable.delete(block.key);
				const uncompSet = this.uncompilableByPage.get(page);
				if (uncompSet) {
					uncompSet.delete(block.key);
					if (uncompSet.size === 0) this.uncompilableByPage.delete(page);
				}
				set.delete(block);
				// Clean up the companion page set for cross-page bridge blocks.
				const otherPage = hitsPrimary ? block.secondPhysPage : block.physPage;
				if (otherPage >= 0 && otherPage !== page) {
					const otherSet = this.blocksByPage.get(otherPage);
					if (otherSet) {
						otherSet.delete(block);
						if (otherSet.size === 0) {
							this.blocksByPage.delete(otherPage);
							const otherIdx = otherPage >>> 12;
							if (otherIdx < this.memory.jitCodePages.length) {
								this.memory.jitCodePages[otherIdx] = 0;
							}
						}
					}
				}
				invalidatedAny = true;
			}
		}
		if (invalidatedAny) {
			this.coldSkipRem = 0;
			this.smcInvalidatedInRun = true;
			this.stats.cacheFlushes++;
			if (set.size === 0) {
				this.blocksByPage.delete(page);
				const pageIdx = page >>> 12;
				if (pageIdx < this.memory.jitCodePages.length) {
					this.memory.jitCodePages[pageIdx] = 0;
				}
			}
		}
	}

	private evictOldestBlocks(count = EVICT_BATCH_BLOCKS): void {
		let evicted = 0;
		for (const [k, b] of this.blocks) {
			b.cacheGen = 0;
			this.blocks.delete(k);
			const removeFromPage = (pg: number): void => {
				if (pg < 0) return;
				const set = this.blocksByPage.get(pg);
				if (set) {
					set.delete(b);
					if (set.size === 0) {
						this.blocksByPage.delete(pg);
						const pageIdx = pg >>> 12;
						if (pageIdx < this.memory.jitCodePages.length) {
							this.memory.jitCodePages[pageIdx] = 0;
						}
					}
				}
			};
			removeFromPage(b.physPage);
			if (b.secondPhysPage !== b.physPage) removeFromPage(b.secondPhysPage);
			if (this.fastBlocks[b.fastSlot] === b) {
				this.fastBlocks[b.fastSlot] = null;
			}
			if (++evicted >= count) break;
		}
	}

	private trackBlockPage(block: CompiledDosBlock): void {
		let set = this.blocksByPage.get(block.physPage);
		if (!set) {
			set = new Set<CompiledDosBlock>();
			this.blocksByPage.set(block.physPage, set);
		}
		set.add(block);
		if (block.secondPhysPage >= 0 && block.secondPhysPage !== block.physPage) {
			let set2 = this.blocksByPage.get(block.secondPhysPage);
			if (!set2) {
				set2 = new Set<CompiledDosBlock>();
				this.blocksByPage.set(block.secondPhysPage, set2);
			}
			set2.add(block);
			this.memory.markJitCodePage(block.secondPhysPage, 16);
		}
	}

	invalidatePage(physPage: number): void {
		const page = (physPage & 0xFFFFF000) >>> 0;
		const set = this.blocksByPage.get(page);
		if (set) {
			for (const block of set) {
				block.cacheGen = 0;
				this.blocks.delete(block.key);
				if (this.fastBlocks[block.fastSlot] === block) {
					this.fastBlocks[block.fastSlot] = null;
				}
				const otherPage = block.physPage === page ? block.secondPhysPage : block.physPage;
				if (otherPage >= 0 && otherPage !== page) {
					const otherSet = this.blocksByPage.get(otherPage);
					if (otherSet) {
						otherSet.delete(block);
						if (otherSet.size === 0) {
							this.blocksByPage.delete(otherPage);
							const otherIdx = otherPage >>> 12;
							if (otherIdx < this.memory.jitCodePages.length) {
								this.memory.jitCodePages[otherIdx] = 0;
							}
						}
					}
				}
			}
			this.blocksByPage.delete(page);
			this.stats.cacheFlushes++;
		}
		const uncompSet = this.uncompilableByPage.get(page);
		if (uncompSet) {
			for (const key of uncompSet) {
				this.uncompilable.delete(key);
			}
			this.uncompilableByPage.delete(page);
		}
		const pageIdx = page >>> 12;
		if (pageIdx < this.memory.jitCodePages.length) {
			this.memory.jitCodePages[pageIdx] = 0;
		}
		this.coldSkipRem = 0;
	}

	async waitForPendingCompiles(): Promise<void> {
		while (this.pendingCompilePromises.size > 0) {
			await Promise.allSettled([...this.pendingCompilePromises]);
		}
	}

	clearCache(): void {
		if (this.blocks.size > 0 || this.uncompilable.size > 0 || this.pendingCompiles.size > 0) {
			this.blocks.clear();
			this.blocksByPage.clear();
			this.fastBlocks.fill(null);
			this.hitCounts.fill(0);
			this.hitTags.fill(0);
			this.slotKnown.fill(0);
			this.uncompilable.clear();
			this.uncompilableByPage.clear();
			this.pendingCompiles.clear();
			this.memory.clearJitCodePages();
			this.cacheGen++;
			this.stats.cacheFlushes++;
		}
		this.coldSkipRem = 0;
		this.lastSmcVersion = this.memory.smcVersion;
	}

	lookupCold32(startEip: number, isPaged: boolean, isUser: boolean): CompiledDosBlock | null {
		if (!this.enabled) return null;
		if (this.memory.smcVersion !== this.lastSmcVersion) {
			this.clearCache();
		}
		return this.lookupOrCompile(startEip >>> 0, 0, 0, true, isPaged, isUser, false, 0xFFFF);
	}

	private isSecondPageValid(b: CompiledDosBlock, csBase: number, isPaged: boolean, isUser: boolean): boolean {
		if (!isPaged || b.secondPhysPage < 0) return true;
		const nextLin = (((csBase + b.startEip) & 0xFFFFF000) + 0x1000) >>> 0;
		const vpn2 = nextLin >>> 12;
		const slot2 = vpn2 & 0xFFF;
		return (
			this.mmu.tlbTag[slot2] === vpn2 &&
			this.mmu.tlbPhys[slot2] === b.secondPhysPage &&
			(this.mmu.tlbFlags[slot2] & TLB_FLAG_DIRECT_RAM) !== 0 &&
			(!isUser || (this.mmu.tlbFlags[slot2] & TLB_FLAG_USER) !== 0)
		);
	}

	private lookupOrCompile(
		startEip: number,
		csBase: number,
		csSel: number,
		is32: boolean,
		isPaged: boolean,
		isUser: boolean,
		isPm16 = false,
		csLimit = 0xFFFF,
	): CompiledDosBlock | null {
		const slot = ((startEip ^ (startEip >>> 12) ^ (csBase >>> 4)) & FAST_TABLE_MASK);
		let block = this.fastBlocks[slot];
		if (is32) {
			if (
				block !== null &&
				block.cacheGen !== 0 &&
				block.startEip === startEip &&
				block.is32 &&
				block.isPaged === isPaged &&
				block.isUser === isUser &&
				block.secondPhysPage < 0
			) {
				if (!isPaged) return block;
				const vpn = startEip >>> 12;
				const tlbSlot = vpn & 0xFFF;
				if (this.mmu.tlbTag[tlbSlot] === vpn && this.mmu.tlbPhys[tlbSlot] === block.physPage) {
					const flags = this.mmu.tlbFlags[tlbSlot];
					if ((flags & TLB_FLAG_DIRECT_RAM) !== 0 && (!isUser || (flags & TLB_FLAG_USER) !== 0)) {
						return block;
					}
				}
			}
			// Cold-miss fast path: when no block or uncompilable entry ever hashed to `slot`,
			// skip TLB page walk, float64 key construction, and Map.get() until hotThreshold.
			if (this.slotKnown[slot] === 0 && this.vmAot === null && this.hotThreshold > 1) {
				const tag = startEip >>> 0;
				if (this.hitTags[slot] !== tag) {
					this.hitTags[slot] = tag;
					this.hitCounts[slot] = 1;
					this.lastLookupCold = true;
					return null;
				}
				const h = this.hitCounts[slot] + 1;
				if (h < this.hotThreshold) {
					this.hitCounts[slot] = h;
					this.lastLookupCold = true;
					return null;
				}
			}
		}

		let key: number;
		let pretranslatedPhysPage = -1;
		if (is32) {
			if (isPaged) {
				const vpn = startEip >>> 12;
				const tlbSlot = vpn & 0xFFF;
				let physPage: number;
				if (this.mmu.tlbTag[tlbSlot] === vpn) {
					const flags = this.mmu.tlbFlags[tlbSlot];
					if ((flags & TLB_FLAG_DIRECT_RAM) === 0) return null;
					if (isUser && (flags & TLB_FLAG_USER) === 0) return null;
					physPage = this.mmu.tlbPhys[tlbSlot];
				} else {
					const linPage = (startEip & 0xFFFFF000) >>> 0;
					const peeked = this.peekCodePage(linPage, isUser);
					if (!peeked || !peeked.accessed) return null;
					physPage = this.mmu.translateCodePage(linPage, isUser);
					if (physPage < 0) return null;
				}
				pretranslatedPhysPage = physPage;
				const physAddr = (physPage | (startEip & 0xFFF)) >>> 0;
				key = (isUser ? 0x4_0000_0000 : 0x3_0000_0000) + physAddr;
			} else {
				key = (isUser ? 0x2_0000_0000 : 0x1_0000_0000) + startEip;
			}
		} else if (isPm16) {
			const startLin = (csBase + startEip) >>> 0;
			if (isPaged) {
				const vpn = startLin >>> 12;
				const tlbSlot = vpn & 0xFFF;
				let physPage: number;
				if (this.mmu.tlbTag[tlbSlot] === vpn) {
					const flags = this.mmu.tlbFlags[tlbSlot];
					if ((flags & TLB_FLAG_DIRECT_RAM) === 0) return null;
					if (isUser && (flags & TLB_FLAG_USER) === 0) return null;
					physPage = this.mmu.tlbPhys[tlbSlot];
				} else {
					const linPage = (startLin & 0xFFFFF000) >>> 0;
					const peeked = this.peekCodePage(linPage, isUser);
					if (!peeked || !peeked.accessed) return null;
					physPage = this.mmu.translateCodePage(linPage, isUser);
					if (physPage < 0) return null;
				}
				pretranslatedPhysPage = physPage;
				const physAddr = (physPage | (startLin & 0xFFF)) >>> 0;
				key = (isUser ? 0x6_0000_0000 : 0x5_0000_0000) + physAddr;
			} else {
				key = (isUser ? 0x8_0000_0000 : 0x7_0000_0000) + startLin;
			}
		} else {
			key = (csSel * 0x10000) + startEip;
		}

		if (block && block.key === key && block.startEip === startEip && (is32 || block.csBase === csBase)) {
			if (this.isSecondPageValid(block, csBase, isPaged, isUser)) return block;
			return null;
		}
		block = this.blocks.get(key) ?? null;
		if (block) {
			if (block.startEip === startEip && (is32 || block.csBase === csBase)) {
				if (!this.isSecondPageValid(block, csBase, isPaged, isUser)) return null;
				this.fastBlocks[slot] = block;
				return block;
			}
			// Same physical address aliased at a different virtual address: fall back safely.
			return null;
		}

		const aotBlock = this.vmAot !== null ? this.takeVmAot(key, startEip, csBase) : null;
		if (aotBlock !== null && !this.isSecondPageValid(aotBlock, csBase, isPaged, isUser)) return null;
		if (aotBlock === null) {
			const tag = (startEip ^ csBase) >>> 0;
			if (this.hitTags[slot] !== tag) {
				if (this.hotThreshold > 1) {
					this.hitTags[slot] = tag;
					this.hitCounts[slot] = 1;
					this.lastLookupCold = true;
					return null;
				}
			} else {
				const hits = this.hitCounts[slot] + 1;
				if (hits < this.hotThreshold) {
					this.hitCounts[slot] = hits;
					this.lastLookupCold = true;
					return null;
				}
			}
			this.hitCounts[slot] = 0;
			if (this.uncompilable.has(key)) return null;
			if (this.asyncCompile) {
				if (this.pendingCompiles.has(key) || this.pendingCompiles.size >= 256) return null;
				const emitted = this.emitBlockBody(
					key,
					startEip,
					csBase,
					is32,
					isPaged,
					isUser,
					undefined,
					pretranslatedPhysPage,
					isPm16,
					csLimit,
				);
				if (emitted === null) {
					const uncompPage =
						pretranslatedPhysPage >= 0
							? pretranslatedPhysPage
							: (((is32 ? startEip : (csBase + startEip)) & 0xFFFFF000) >>> 0);
					this.uncompilable.add(key);
					this.slotKnown[slot] = 1;
					let pageSet = this.uncompilableByPage.get(uncompPage);
					if (!pageSet) {
						pageSet = new Set<number>();
						this.uncompilableByPage.set(uncompPage, pageSet);
					}
					pageSet.add(key);
					return null;
				}
				this.scheduleAsyncInstantiate(emitted, slot);
				return null;
			}
		}

		block = aotBlock ?? this.compileBlock(key, startEip, csBase, is32, isPaged, isUser, undefined, pretranslatedPhysPage, isPm16, csLimit);
		if (!block) {
			const uncompPage =
				pretranslatedPhysPage >= 0
					? pretranslatedPhysPage
					: (((is32 ? startEip : (csBase + startEip)) & 0xFFFFF000) >>> 0);
			this.uncompilable.add(key);
			this.slotKnown[slot] = 1;
			let pageSet = this.uncompilableByPage.get(uncompPage);
			if (!pageSet) {
				pageSet = new Set<number>();
				this.uncompilableByPage.set(uncompPage, pageSet);
			}
			pageSet.add(key);
			return null;
		}
		if (this.blocks.size >= MAX_CACHE_BLOCKS) {
			this.evictOldestBlocks();
		}
		this.blocks.set(key, block);
		this.trackBlockPage(block);
		this.fastBlocks[slot] = block;
		this.slotKnown[slot] = 1;
		this.memory.markJitCodePage(
			block.physStart,
			Math.max(1, block.physEnd - block.physStart),
		);
		this.lastSmcVersion = this.memory.smcVersion;
		this.stats.compiledBlocks++;
		return block;
	}

	// Returns number of instructions executed by JIT (0 if interpreter should step).
	tryExecute(maxInstructions: number): number {
		return this.tryExecuteBurst(maxInstructions);
	}

	hasCompiled32(eip: number, isUser: boolean): boolean {
		if (!this.enabled) return false;
		const slot = (eip ^ (eip >>> 12)) & FAST_TABLE_MASK;
		const fb = this.fastBlocks[slot];
		return (
			fb !== null &&
			fb.cacheGen === this.cacheGen &&
			fb.startEip === (eip >>> 0) &&
			fb.csBase === 0 &&
			fb.isUser === isUser
		);
	}

	getColdBurstLimit(maxRem: number): number {
		if (!this.enabled || this.hotThreshold <= 1) return 1;
		return Math.min(maxRem, this.coldSkipRem > 0 ? this.coldSkipRem + 1 : 16);
	}

	// Executes consecutive compiled blocks in a tight burst without re-syncing registers between blocks.
	// Exits the active JIT burst after the current block so a newly unmasked APIC IRQ delivers promptly.
	notifyIrqUnmasked(): void {
		this.irqUnmaskedInRun = true;
	}

	tryExecuteBurst(maxInstructions: number): number {
		if (!this.enabled || maxInstructions <= 0) return 0;

		const cpu = this.cpu;
		if ((cpu.eflags & FLAG_TF) !== 0) return 0;
		if (this.inlineMem && (!this.memory.a20Enabled || this.memory.hasLowMmio)) return 0;

		// Flush cache if self-modifying code occurred on a JIT code page.
		if (this.memory.smcVersion !== this.lastSmcVersion) {
			this.clearCache();
		}

		if (this.coldSkipRem > 0 && this.hotThreshold > 1) {
			const pe = this.mmu.cr0 & CR0_PE;
			const vm = cpu.eflags & FLAG_VM;
			if (cpu.cpl === this.coldSkipCpl && this.mmu.cr3 === this.coldSkipCr3 && pe === this.coldSkipPe && vm === this.coldSkipVm) {
				const is32Mode = pe !== 0 && vm === 0 && cpu.segCache[SREG_CS].is32;
				const curCsBase = is32Mode ? 0 : ((pe === 0 || vm !== 0) ? ((cpu.sregs[SREG_CS] << 4) >>> 0) : (cpu.segCache[SREG_CS].base >>> 0));
				if (curCsBase === this.coldSkipCsBase) {
					const eip = is32Mode ? (cpu.eip >>> 0) : (cpu.eip & 0xFFFF);
					const d = (eip - this.coldSkipLastEip) | 0;
					if (d > 0 && d <= 15) {
						const fb = this.fastBlocks[(eip ^ (eip >>> 12) ^ (curCsBase >>> 4)) & FAST_TABLE_MASK];
						if (fb === null || fb.cacheGen === 0 || fb.startEip !== eip || fb.csBase !== curCsBase || fb.isUser !== (cpu.cpl === 3)) {
							this.coldSkipRem--;
							this.coldSkipLastEip = eip;
							return 0;
						}
					}
				}
			}
			this.coldSkipRem = 0;
		}

		const pm = (this.mmu.cr0 & CR0_PE) !== 0;
		const isPaged = this.mmu.pagingActive;

		let is32 = false;
		let isPm16 = false;
		let isV86 = false;
		let isUser = false;
		let startEip = cpu.eip;
		let csBase = 0;
		let csSel = 0;
		let csLimit = 0xFFFF;
		let ssLimit = 0xFFFF;

		if (pm) {
			if ((cpu.eflags & FLAG_VM) !== 0) {
				// Virtual 8086 mode (Win95/98/ME DOS/BIOS/VxD thunks, Ring 3, real-mode seg<<4 addressing)
				is32 = false;
				isPm16 = true;
				isV86 = true;
				isUser = true;
				csSel = cpu.sregs[SREG_CS];
				startEip = cpu.eip & 0xFFFF;
				csBase = (csSel << 4) >>> 0;
				csLimit = 0xFFFF;
			} else {
				if (cpu.cpl !== 0 && cpu.cpl !== 3) return 0;
				const cs = cpu.segCache[SREG_CS];
				const ds = cpu.segCache[SREG_DS];
				const ss = cpu.segCache[SREG_SS];
				if (cs.is32) {
					if (
						!cs.present || cs.base !== 0 ||
						!ds.present || ds.base !== 0 || (ds.access & 0x18) !== 0x10 || (ds.type & 0x02) === 0 ||
						!ss.is32 || !ss.present || ss.base !== 0 || (ss.access & 0x18) !== 0x10 || (ss.type & 0x02) === 0
					) {
						return 0;
					}
					is32 = true;
					isUser = cpu.cpl === 3;
					startEip = cpu.eip >>> 0;
				} else {
					// 16-bit Protected Mode (Win3.1/Win95/98/ME USER.EXE, GDI.EXE, KRNL386.EXE, VGA.DRV)
					if (
						!cs.present ||
						!ds.present ||
						!ss.present || ss.is32 || !isWritableSegment(ss) || (ss.type & 0x04) !== 0 || ss.limit < 0xFF
					) {
						return 0;
					}
					ssLimit = ss.limit >>> 0;
					if (ssLimit < 0xFFFF) {
						const sp = cpu.regs[4] & 0xFFFF;
						if (sp < 0x40 || sp > ssLimit) return 0;
					}
					is32 = false;
					isPm16 = true;
					isUser = cpu.cpl === 3;
					startEip = cpu.eip & 0xFFFF;
					if (startEip > cs.limit) return 0;
					csBase = cs.base >>> 0;
					csSel = cpu.sregs[SREG_CS];
					csLimit = cs.limit >>> 0;
				}
			}
		} else {
			// 16-bit Real Mode
			csSel = cpu.sregs[SREG_CS];
			const dsCache = cpu.segCache[SREG_DS];
			const ssCache = cpu.segCache[SREG_SS];
			if (dsCache.limit > 0xFFFF || ssCache.limit > 0xFFFF) return 0;
			is32 = false;
			isUser = false;
			startEip = cpu.eip & 0xFFFF;
			csBase = (csSel << 4) >>> 0;
		}

		// Lookup first block before copying registers to stateU32.
		this.lastLookupCold = false;
		let block = this.lookupOrCompile(startEip, csBase, csSel, is32, isPaged, isUser, isPm16, csLimit);
		if (!block || block.instrCount > maxInstructions) {
			if (!block && this.lastLookupCold && this.hotThreshold > 1) {
				this.coldSkipRem = 23;
				this.coldSkipLastEip = startEip;
				this.coldSkipCpl = cpu.cpl;
				this.coldSkipCr3 = this.mmu.cr3;
				this.coldSkipCsBase = csBase;
				this.coldSkipPe = this.mmu.cr0 & CR0_PE;
				this.coldSkipVm = cpu.eflags & FLAG_VM;
			}
			return 0;
		}

		const s = this.stateU32;
		let fsOk = false;
		let esOk = false;
		if (!is32) {
			if (isPm16 && !isV86) {
				const ds = cpu.segCache[SREG_DS];
				const es = cpu.segCache[SREG_ES];
				if (block.writesDs && !isWritableSegment(ds)) return 0;
				if (block.usesEs && (!es.present || !isWritableSegment(es))) return 0;
				s[11] = ds.base >>> 0;
				s[12] = cpu.segCache[SREG_SS].base >>> 0;
				s[13] = es.present ? (es.base >>> 0) : 0;
			} else {
				s[11] = (cpu.sregs[SREG_DS] << 4) >>> 0;
				s[12] = (cpu.sregs[SREG_SS] << 4) >>> 0;
				s[13] = (cpu.sregs[SREG_ES] << 4) >>> 0;
			}
		} else {
			const fs = cpu.segCache[SREG_FS];
			fsOk = fs.present;
			if (block.usesFs && !fsOk) return 0;
			const es = cpu.segCache[SREG_ES];
			esOk = es.present && es.base === 0 && isWritableSegment(es);
			if (block.usesEs && !esOk) return 0;
			s[14] = fsOk ? (fs.base >>> 0) : 0;
		}

		// CR0.EM=0, CR0.TS=0 and CR4.OSFXSR=1; otherwise blocks that touch XMM run in the
		// interpreter, which raises the #UD or #NM
		const sseAllowed = is32 && (cpu.cr0 & 0x0C) === 0 && (cpu.cr4 & 0x200) !== 0;
		this.activeBurstXmmSynced = false;
		let sregsSynced = false;

		if (is32 && block.usesXmm) {
			if (!sseAllowed) return 0;
			s.set(cpu.simd.xmmU32.subarray(0, 32), 16);
			s[48] = cpu.simd.mxcsr >>> 0;
			s[49] = cpu.simd.mxcsrMask >>> 0;
			this.activeBurstXmmSynced = true;
		}
		if (block.usesSregs) {
			const sr = cpu.sregs;
			s[50] = (sr[0] & 0xFFFF) | ((sr[1] & 0xFFFF) << 16);
			s[51] = (sr[2] & 0xFFFF) | ((sr[3] & 0xFFFF) << 16);
			s[52] = (sr[4] & 0xFFFF) | ((sr[5] & 0xFFFF) << 16);
			s[53] = this.mmu.cr2 >>> 0;
			s[56] = cpu.idtr.base >>> 0;
			s[57] = cpu.idtr.limit >>> 0;
			sregsSynced = true;
		}
		const regs = cpu.regs;
		s[0] = regs[0];
		s[1] = regs[1];
		s[2] = regs[2];
		s[3] = regs[3];
		s[4] = regs[4];
		s[5] = regs[5];
		s[6] = regs[6];
		s[7] = regs[7];
		s[8] = cpu.eflags;
		s[9] = startEip >>> 0;

		const mem = this.memory;
		const tlbTag = this.mmu.tlbTag;
		const tlbPhys = this.mmu.tlbPhys;
		const tlbFlags = this.mmu.tlbFlags;
		const apic = cpu.localApic;
		let totalExecuted = 0;
		let remaining = maxInstructions;
		let nextIrqCheck = 256;
		// instructions already folded into cpu.cycles by an inline callback
		let cyclesSynced = 0;
		this.activeRunIs32 = is32;
		this.pendingHleException = null;
		this.hleCalledInRun = false;
		this.irqUnmaskedInRun = false;
		this.activeBurstTotalExecuted = 0;
		this.activeBurstCyclesSynced = 0;

		try {
			while (block !== null && remaining > 0) {
				if (block.instrCount > remaining) break;
				const maxIters = block.countsInstructions
					? Math.min(remaining, MAX_LOOP_ITERS * block.instrCount)
					: (block.isSelfLoop
						? Math.min((remaining / block.instrCount) | 0, MAX_LOOP_ITERS)
						: 1);
				if (maxIters <= 0) break;
				if (block.usesRdtsc) {
					const c = cpu.cycles + totalExecuted - cyclesSynced;
					s[54] = c >>> 0;
					s[55] = Math.floor(c / 0x100000000) >>> 0;
				}
				this.activeBurstTotalExecuted = totalExecuted;
				this.activeBurstCyclesSynced = cyclesSynced;

				this.smcInvalidatedInRun = false;
				this.hleCalledInRun = false;
				this.irqUnmaskedInRun = false;
				const ifBefore = s[8] & FLAG_IF;
				const executed = block.fn(maxIters) >>> 0;

				cyclesSynced = this.activeBurstCyclesSynced;
				if (this.pendingHleException !== null) {
					const hleErr = this.pendingHleException;
					this.pendingHleException = null;
					regs[0] = s[0];
					regs[1] = s[1];
					regs[2] = s[2];
					regs[3] = s[3];
					regs[4] = s[4];
					regs[5] = s[5];
					regs[6] = s[6];
					regs[7] = s[7];
					if (this.activeBurstXmmSynced) {
						cpu.simd.xmmU32.set(s.subarray(16, 48), 0);
						cpu.simd.mxcsr = s[48] >>> 0;
						cpu.xsaveState.mxcsr = s[48] >>> 0;
					}
					cpu.eflags = s[8] >>> 0;
					const faultEip = is32 ? (s[9] >>> 0) : (s[9] & 0xFFFF);
					cpu.eip = faultEip;
					cpu.cycles += totalExecuted - cyclesSynced + executed;
					this.stats.jitInstructions += totalExecuted;
					cpu.raiseException(hleErr, faultEip);
					return totalExecuted + executed;
				}
				if (executed === 0) break;

				totalExecuted += executed;
				remaining -= executed;
				this.stats.jitExecutions++;

				if (mem.smcVersion !== this.lastSmcVersion) {
					this.clearCache();
					break;
				}
				if (this.hleCalledInRun || this.smcInvalidatedInRun || remaining <= 0 || (s[8] & FLAG_TF) !== 0) break;
				// a block that set IF (it ends one instruction after STI) gets the interrupt check now,
				// not up to 64 instructions later, when the guest may have cleared IF again
				if (totalExecuted >= nextIrqCheck || this.irqUnmaskedInRun || ((s[8] & FLAG_IF) !== 0 && ifBefore === 0)) {
					this.irqUnmaskedInRun = false;
					nextIrqCheck = totalExecuted + 256;
					if ((s[8] & FLAG_IF) !== 0 && (mem.hasPendingIrq() || (apic !== null && apic.hasPendingInterrupt()))) break;
				}

				const nextEip = is32 ? (s[9] >>> 0) : (s[9] & 0xFFFF);
				if (isPm16 && nextEip > csLimit) break;
				if (ssLimit < 0xFFFF) {
					const sp = s[4] & 0xFFFF;
					if (sp < 0x40 || sp > ssLimit) break;
				}

				// Fast direct block-to-block edge chaining (avoids hash/TLB lookup on taken/fallthrough edges).
				const prevBlock: CompiledDosBlock = block;
				let chained: CompiledDosBlock | null = null;
				const curGen = this.cacheGen;
				if (nextEip === prevBlock.targetEip && prevBlock.nextTaken !== null && prevBlock.nextTaken.cacheGen === curGen) {
					chained = prevBlock.nextTaken;
				} else if (nextEip === prevBlock.fallthroughEip && prevBlock.nextFallthrough !== null && prevBlock.nextFallthrough.cacheGen === curGen) {
					chained = prevBlock.nextFallthrough;
				} else if (
					prevBlock.targetEip === -1 &&
					prevBlock.nextTaken !== null &&
					prevBlock.nextTaken.cacheGen === curGen &&
					prevBlock.nextTaken.startEip === nextEip &&
					(is32 || prevBlock.nextTaken.csBase === csBase)
				) {
					chained = prevBlock.nextTaken;
				}
				if (chained !== null) {
					const nextLin = is32 ? nextEip : ((csBase + nextEip) >>> 0);
					const prevLin = is32 ? prevBlock.startEip : ((csBase + prevBlock.startEip) >>> 0);
					if (isPaged && ((nextLin ^ prevLin) >>> 12) !== 0) {
						const vpn = nextLin >>> 12;
						const tlbSlot = vpn & 0xFFF;
						if (
							tlbTag[tlbSlot] !== vpn ||
							tlbPhys[tlbSlot] !== chained.physPage ||
							(tlbFlags[tlbSlot] & TLB_FLAG_DIRECT_RAM) === 0 ||
							(isUser && (tlbFlags[tlbSlot] & TLB_FLAG_USER) === 0)
						) {
							chained = null;
						}
					}
					if (chained !== null && isPaged && chained.secondPhysPage >= 0) {
						const nextLin2 = ((nextLin & 0xFFFFF000) + 0x1000) >>> 0;
						const vpn2 = nextLin2 >>> 12;
						const slot2 = vpn2 & 0xFFF;
						if (
							tlbTag[slot2] !== vpn2 ||
							tlbPhys[slot2] !== chained.secondPhysPage ||
							(tlbFlags[slot2] & TLB_FLAG_DIRECT_RAM) === 0 ||
							(isUser && (tlbFlags[slot2] & TLB_FLAG_USER) === 0)
						) {
							chained = null;
						}
					}
				}

				if (chained !== null) {
					block = chained;
				} else {
					block = this.lookupOrCompile(nextEip, csBase, csSel, is32, isPaged, isUser, isPm16, csLimit);
					if (block !== null) {
						if (nextEip === prevBlock.targetEip || prevBlock.targetEip === -1) {
							prevBlock.nextTaken = block;
						} else if (nextEip === prevBlock.fallthroughEip) {
							prevBlock.nextFallthrough = block;
						}
					} else if (is32 && this.inlineCallbackAt(nextEip, isPaged, isUser)) {
						// same effect as Cpu16 executing the 0xFE 0x38 <id> trap, without leaving the burst
						regs[0] = s[0];
						regs[1] = s[1];
						regs[2] = s[2];
						regs[3] = s[3];
						regs[4] = s[4];
						regs[5] = s[5];
						regs[6] = s[6];
						regs[7] = s[7];
						if (this.activeBurstXmmSynced) {
							cpu.simd.xmmU32.set(s.subarray(16, 48), 0);
							cpu.simd.mxcsr = s[48] >>> 0;
							cpu.xsaveState.mxcsr = s[48] >>> 0;
						}
						cpu.eflags = s[8] >>> 0;
						cpu.eip = (nextEip + 3) >>> 0;
						totalExecuted++;
						remaining--;
						cpu.cycles += totalExecuted - cyclesSynced;
						cyclesSynced = totalExecuted;
						try {
							mem.invokeCallback(this.inlineCallbackId, cpu);
						} catch (err) {
							if (err instanceof CpuException) {
								// restartable: the handler changed no guest state before faulting
								this.stats.jitInstructions += totalExecuted;
								cpu.raiseException(err, nextEip);
								return totalExecuted;
							}
							throw err;
						}
						s[0] = regs[0];
						s[1] = regs[1];
						s[2] = regs[2];
						s[3] = regs[3];
						s[4] = regs[4];
						s[5] = regs[5];
						s[6] = regs[6];
						s[7] = regs[7];
						s[8] = cpu.eflags;
						s[9] = cpu.eip >>> 0;
						if (this.activeBurstXmmSynced) {
							s.set(cpu.simd.xmmU32.subarray(0, 32), 16);
							s[48] = cpu.simd.mxcsr >>> 0;
							s[49] = cpu.simd.mxcsrMask >>> 0;
						}
						if (mem.smcVersion !== this.lastSmcVersion || this.smcInvalidatedInRun || remaining <= 0) break;
						block = this.lookupOrCompile(cpu.eip >>> 0, csBase, csSel, is32, isPaged, isUser, isPm16, csLimit);
					}
				}

				if (block && is32) {
					if (block.usesFs && !cpu.segCache[SREG_FS].present) break;
					if (block.usesEs) {
						const es = cpu.segCache[SREG_ES];
						if (!es.present || es.base !== 0 || !isWritableSegment(es)) break;
					}
					if (block.usesXmm && !this.activeBurstXmmSynced) {
						if (!sseAllowed) break;
						s.set(cpu.simd.xmmU32.subarray(0, 32), 16);
						s[48] = cpu.simd.mxcsr >>> 0;
						s[49] = cpu.simd.mxcsrMask >>> 0;
						this.activeBurstXmmSynced = true;
					}
					if (block.usesSregs && !sregsSynced) {
						const sr = cpu.sregs;
						s[50] = (sr[0] & 0xFFFF) | ((sr[1] & 0xFFFF) << 16);
						s[51] = (sr[2] & 0xFFFF) | ((sr[3] & 0xFFFF) << 16);
						s[52] = (sr[4] & 0xFFFF) | ((sr[5] & 0xFFFF) << 16);
						s[53] = this.mmu.cr2 >>> 0;
						s[56] = cpu.idtr.base >>> 0;
						s[57] = cpu.idtr.limit >>> 0;
						sregsSynced = true;
					}
				}
				if (block && isPm16 && !isV86) {
					if (block.writesDs && !isWritableSegment(cpu.segCache[SREG_DS])) break;
					if (block.usesEs) {
						const es = cpu.segCache[SREG_ES];
						if (!es.present || !isWritableSegment(es)) break;
					}
				}
			}
		} catch (err) {
			if (err instanceof CpuException) {
				const faultDone = s[STATE_OFF.EXECUTED >>> 2] >>> 0;
				regs[0] = s[0];
				regs[1] = s[1];
				regs[2] = s[2];
				regs[3] = s[3];
				regs[4] = s[4];
				regs[5] = s[5];
				regs[6] = s[6];
				regs[7] = s[7];
				if (this.activeBurstXmmSynced) {
					cpu.simd.xmmU32.set(s.subarray(16, 48), 0);
					cpu.simd.mxcsr = s[48] >>> 0;
					cpu.xsaveState.mxcsr = s[48] >>> 0;
				}
				cpu.eflags = s[8] >>> 0;
				const faultEip = is32 ? (s[9] >>> 0) : (s[9] & 0xFFFF);
				cpu.eip = faultEip;
				cpu.cycles += totalExecuted - this.activeBurstCyclesSynced + faultDone + 1;
				this.stats.jitInstructions += totalExecuted + faultDone;
				cpu.raiseException(err, faultEip);
				return totalExecuted + faultDone + 1;
			}
			throw err;
		}

		regs[0] = s[0];
		regs[1] = s[1];
		regs[2] = s[2];
		regs[3] = s[3];
		regs[4] = s[4];
		regs[5] = s[5];
		regs[6] = s[6];
		regs[7] = s[7];
		if (this.activeBurstXmmSynced) {
			cpu.simd.xmmU32.set(s.subarray(16, 48), 0);
			cpu.simd.mxcsr = s[48] >>> 0;
			cpu.xsaveState.mxcsr = s[48] >>> 0;
		}
		cpu.eflags = s[8] >>> 0;
		cpu.eip = is32 ? (s[9] >>> 0) : (s[9] & 0xFFFF);
		cpu.cycles += totalExecuted - cyclesSynced;
		this.stats.jitInstructions += totalExecuted;
		return totalExecuted;
	}

	// Callback id of the trap inlineCallbackAt last matched.
	private inlineCallbackId = 0;

	// True when the 32-bit code at `eip` starts with an 0xFE 0x38 <id> callback trap whose id is
	// enabled in DosMemory.jitInlineCallbacks. Only TLB-resident direct RAM pages are checked, so a
	// miss leaves the decision to the interpreter as before.
	private inlineCallbackAt(eip: number, isPaged: boolean, isUser: boolean): boolean {
		if ((eip & 0xFFF) > 0xFFD) return false;
		let pa = eip >>> 0;
		if (isPaged) {
			const vpn = eip >>> 12;
			const slot = vpn & 0xFFF;
			if (this.mmu.tlbTag[slot] !== vpn) return false;
			const flags = this.mmu.tlbFlags[slot];
			if ((flags & TLB_FLAG_DIRECT_RAM) === 0 || (isUser && (flags & TLB_FLAG_USER) === 0)) return false;
			pa = (this.mmu.tlbPhys[slot] | (eip & 0xFFF)) >>> 0;
		}
		const ram = this.memory.ram;
		if (pa + 2 >= this.memory.ramSize || ram[pa] !== 0xFE || ram[pa + 1] !== 0x38) return false;
		const id = ram[pa + 2];
		if (this.memory.jitInlineCallbacks[id] === 0) return false;
		this.inlineCallbackId = id;
		return true;
	}

	// Ahead-of-Time (AOT) pre-compiler: performs a bounded BFS control-flow walk from
	// current EIP, stack return addresses, IDT/IVT interrupt handlers, and caller seeds,
	// pre-compiling reachable basic blocks into the JIT cache before instruction #1 executes.
	aotCompileReachable(cpu: Cpu16 = this.cpu, opts?: AotCompileOptions): AotCompileResult {
		const tStart = nowMs();
		if (!this.enabled) {
			return { compiledBlocks: 0, visitedAddresses: 0, timeMs: 0 };
		}
		if ((cpu.eflags & FLAG_TF) !== 0) {
			return { compiledBlocks: 0, visitedAddresses: 0, timeMs: 0 };
		}
		if (this.inlineMem && (!this.memory.a20Enabled || this.memory.hasLowMmio)) {
			return { compiledBlocks: 0, visitedAddresses: 0, timeMs: 0 };
		}
		if (this.memory.smcVersion !== this.lastSmcVersion) {
			this.clearCache();
		}

		const maxBlocks = Math.max(0, Math.min(MAX_CACHE_BLOCKS, opts?.maxBlocks ?? DEFAULT_AOT_MAX_BLOCKS));
		const maxTimeMs = Math.max(0, opts?.maxTimeMs ?? DEFAULT_AOT_MAX_TIME_MS);
		if (maxBlocks === 0 || maxTimeMs === 0) {
			return { compiledBlocks: 0, visitedAddresses: 0, timeMs: 0 };
		}

		const pm = (this.mmu.cr0 & CR0_PE) !== 0;
		const isPaged = this.mmu.pagingActive;
		let is32 = false;
		let isUser = false;
		let startEip = 0;
		let csBase = 0;
		let csSel = 0;

		if (pm) {
			if ((cpu.eflags & FLAG_VM) !== 0 || (cpu.cpl !== 0 && cpu.cpl !== 3)) {
				return { compiledBlocks: 0, visitedAddresses: 0, timeMs: 0 };
			}
			const cs = cpu.segCache[SREG_CS];
			const ds = cpu.segCache[SREG_DS];
			const ss = cpu.segCache[SREG_SS];
			if (
				!cs.is32 || !cs.present || cs.base !== 0 ||
				!ds.present || ds.base !== 0 || !isWritableSegment(ds) ||
				!ss.is32 || !ss.present || ss.base !== 0 || !isWritableSegment(ss)
			) {
				return { compiledBlocks: 0, visitedAddresses: 0, timeMs: 0 };
			}
			is32 = true;
			isUser = cpu.cpl === 3;
			startEip = cpu.eip >>> 0;
			csSel = cpu.sregs[SREG_CS];
		} else {
			csSel = cpu.sregs[SREG_CS];
			const dsCache = cpu.segCache[SREG_DS];
			const ssCache = cpu.segCache[SREG_SS];
			if (dsCache.limit > 0xFFFF || ssCache.limit > 0xFFFF) {
				return { compiledBlocks: 0, visitedAddresses: 0, timeMs: 0 };
			}
			is32 = false;
			isUser = false;
			startEip = cpu.eip & 0xFFFF;
			csBase = (csSel << 4) >>> 0;
		}

		interface AotWorkItem {
			eip: number;
			csBase: number;
			csSel: number;
			isUser: boolean;
		}

		const queue: AotWorkItem[] = [];
		const queuedKeys = new Set<number>();
		const visited = new Set<number>();
		const maxVisited = Math.max(maxBlocks * 8, 512);

		const enqueue = (eip: number, itemCsBase: number, itemCsSel: number, itemIsUser: boolean): void => {
			if (queue.length >= maxVisited) return;
			const normEip = is32 ? (eip >>> 0) : (eip & 0xFFFF);
			const qKey = is32
				? ((itemIsUser ? 0x2_0000_0000 : 0x1_0000_0000) + normEip)
				: ((itemCsSel * 0x10000) + normEip);
			if (queuedKeys.has(qKey)) return;
			queuedKeys.add(qKey);
			queue.push({ eip: normEip, csBase: itemCsBase, csSel: itemCsSel, isUser: itemIsUser });
		};

		// 1. Highest priority: current EIP so instruction #1 hits the JIT cache immediately.
		enqueue(startEip, csBase, csSel, isUser);

		// 2. Caller-provided seed addresses.
		if (opts?.seeds) {
			for (let i = 0; i < opts.seeds.length; i++) {
				enqueue(opts.seeds[i], csBase, csSel, isUser);
			}
		}

		// 3. Return addresses on the current stack (filtered by preceding CALL opcode).
		if (is32) {
			const esp = cpu.regs[4] >>> 0;
			for (let i = 0; i < 16; i++) {
				const cand = this.peekLinearU32((esp + i * 4) >>> 0, isUser);
				if (cand === -1 || cand < 0x1000) continue;
				if (this.looksLikeCallReturn32(cand >>> 0, isUser)) {
					enqueue(cand >>> 0, 0, csSel, isUser);
				}
			}
		} else {
			const sp = cpu.regs[4] & 0xFFFF;
			const ssBase = (cpu.sregs[SREG_SS] << 4) >>> 0;
			for (let i = 0; i < 16; i++) {
				const cand = this.peekLinearU16((ssBase + ((sp + i * 2) & 0xFFFF)) >>> 0, false);
				if (cand === -1 || cand < 3) continue;
				if (this.looksLikeCallReturn16(cand, csBase)) {
					enqueue(cand, csBase, csSel, false);
				}
			}
		}

		// 4. IDT / IVT interrupt handler entry points (timer/keyboard/mouse and PIC IRQs).
		if (is32) {
			const idtBase = cpu.idtr.base >>> 0;
			const idtLimit = cpu.idtr.limit & 0xFFFF;
			for (let i = 0; i < AOT_IDT_VECTORS.length; i++) {
				const vec = AOT_IDT_VECTORS[i];
				const off = vec * 8;
				if (off + 7 > idtLimit) continue;
				const lo = this.peekLinearU32((idtBase + off) >>> 0, false);
				const hi = this.peekLinearU32((idtBase + off + 4) >>> 0, false);
				if (lo === -1 || hi === -1) continue;
				const typeAttr = (hi >>> 8) & 0xFF;
				if ((typeAttr & 0x80) === 0) continue; // not present
				const gateType = typeAttr & 0x0F;
				if (gateType !== 0x0E && gateType !== 0x0F) continue; // 32-bit interrupt/trap gate
				const sel = (lo >>> 16) & 0xFFFF;
				if (!this.isFlatCodeSelector(cpu, sel, csSel, isUser)) continue;
				const handlerEip = ((lo & 0xFFFF) | (hi & 0xFFFF0000)) >>> 0;
				if (handlerEip < 0x1000) continue;
				enqueue(handlerEip, 0, sel, false);
			}
		} else {
			const ivtBase = cpu.idtr.base >>> 0;
			const ivtLimit = cpu.idtr.limit & 0xFFFF;
			for (let i = 0; i < AOT_IDT_VECTORS.length; i++) {
				const vec = AOT_IDT_VECTORS[i];
				const off = vec * 4;
				if (off + 3 > ivtLimit) continue;
				const ip = this.peekLinearU16((ivtBase + off) >>> 0, false);
				const seg = this.peekLinearU16((ivtBase + off + 2) >>> 0, false);
				if (ip === -1 || seg === -1) continue;
				if ((seg === 0 && ip === 0) || seg >= 0xF000) continue;
				enqueue(ip, (seg << 4) >>> 0, seg, false);
			}
		}

		const ram = this.memory.ram;
		const outTargets: number[] = [];
		let compiledCount = 0;
		let qHead = 0;
		let initialPageValid = false;

		// Batch emitted AOT blocks into multi-function WebAssembly modules (up to 64 per module)
		// sharing the same (isPaged, isUser) imports to slash cold WebAssembly.Module overhead.
		const AOT_BATCH_SIZE = 64;
		const pendingBatch: EmittedDosBlock[] = [];
		let batchIsPaged = false;
		let batchIsUser = false;

		const registerCompiledBlock = (block: CompiledDosBlock): void => {
			const slot = block.fastSlot;
			this.blocks.set(block.key, block);
			this.trackBlockPage(block);
			this.fastBlocks[slot] = block;
			this.slotKnown[slot] = 1;
			this.memory.markJitCodePage(
				block.physStart,
				Math.max(1, block.physEnd - block.physStart),
			);
			this.lastSmcVersion = this.memory.smcVersion;
			this.stats.compiledBlocks++;
			this.stats.aotBlocksCompiled++;
			compiledCount++;
		};

		const flushAotBatch = (): void => {
			if (pendingBatch.length === 0) return;
			const batch = pendingBatch.splice(0, pendingBatch.length);
			if (batch.length === 1) {
				const single = this.instantiateEmittedBlock(batch[0]);
				if (single) registerCompiledBlock(single);
				return;
			}
			const compiled = this.instantiateEmittedBatch(batch, batchIsPaged, batchIsUser);
			for (let i = 0; i < compiled.length; i++) {
				registerCompiledBlock(compiled[i]);
			}
		};

		while (qHead < queue.length && (compiledCount + pendingBatch.length) < maxBlocks && visited.size < maxVisited) {
			if ((this.blocks.size + pendingBatch.length) >= MAX_CACHE_BLOCKS) break;
			if (nowMs() - tStart >= maxTimeMs) break;

			const item = queue[qHead++];
			const lin = (item.csBase + item.eip) >>> 0;
			const linPage = (lin & 0xFFFFF000) >>> 0;
			const pageInfo = this.peekCodePage(linPage, item.isUser);
			if (!pageInfo) continue;

			if (qHead === 1) {
				initialPageValid = true;
			}

			const physAddr = (pageInfo.physPage | (lin & 0xFFF)) >>> 0;
			let key: number;
			if (is32) {
				if (isPaged) {
					key = (item.isUser ? 0x4_0000_0000 : 0x3_0000_0000) + physAddr;
				} else {
					key = (item.isUser ? 0x2_0000_0000 : 0x1_0000_0000) + item.eip;
				}
			} else {
				key = (item.csSel * 0x10000) + item.eip;
			}

			if (visited.has(key)) continue;
			visited.add(key);

			// Skip obvious zero-filled uninitialized RAM so we never compile bogus ADD [EAX], AL blocks.
			if (
				physAddr + 4 <= this.memory.ramSize &&
				ram[physAddr] === 0 &&
				ram[physAddr + 1] === 0 &&
				ram[physAddr + 2] === 0 &&
				ram[physAddr + 3] === 0
			) {
				continue;
			}

			if (this.blocks.has(key) || this.uncompilable.has(key)) continue;

			outTargets.length = 0;
			const emitted = this.emitBlockBody(
				key,
				item.eip,
				item.csBase,
				is32,
				isPaged,
				item.isUser,
				outTargets,
				pageInfo.physPage,
			);

			if (emitted) {
				if (
					pendingBatch.length > 0 &&
					(batchIsPaged !== emitted.isPaged || batchIsUser !== emitted.isUser)
				) {
					flushAotBatch();
				}
				if (pendingBatch.length === 0) {
					batchIsPaged = emitted.isPaged;
					batchIsUser = emitted.isUser;
				}
				pendingBatch.push(emitted);
				if (pendingBatch.length >= AOT_BATCH_SIZE) {
					flushAotBatch();
				}

				// Warm the TLB for already-accessed pages so cross-page jumps hit immediately.
				if (isPaged && pageInfo.accessed) {
					const savedCr2 = this.mmu.cr2;
					try {
						this.mmu.translateCodePage(linPage, item.isUser);
					} catch {
						this.mmu.cr2 = savedCr2;
					}
				}
			}

			for (let i = 0; i < outTargets.length; i++) {
				enqueue(outTargets[i], item.csBase, item.csSel, item.isUser);
			}
		}

		flushAotBatch();

		// Ensure current EIP's page is resident in the TLB so instruction #1 hits immediately.
		if (isPaged && initialPageValid) {
			const initLinPage = ((csBase + startEip) & 0xFFFFF000) >>> 0;
			const savedCr2 = this.mmu.cr2;
			try {
				this.mmu.translateCodePage(initLinPage, isUser);
			} catch {
				this.mmu.cr2 = savedCr2;
			}
		}

		const elapsed = nowMs() - tStart;
		this.stats.aotTimeMs += elapsed;
		return {
			compiledBlocks: compiledCount,
			visitedAddresses: visited.size,
			timeMs: elapsed,
		};
	}

	private peekLinearToPhys(lin: number, isUser: boolean): { phys: number; accessed: boolean } | null {
		const addr = lin >>> 0;
		const ramSize = this.memory.ramSize;
		if (!this.mmu.pagingActive) {
			const p = this.memory.a20Enabled ? addr : ((addr & 0xFFEFFFFF) >>> 0);
			if (!this.memory.hasLowMmio && (p < 0xA0000 || (p >= 0x100000 && p < ramSize))) {
				return { phys: p, accessed: true };
			}
			return null;
		}

		// 3-level PAE page table walk when CR4.PAE = 1
		if (this.mmu.paeEnabled) {
			const pdptBase = (this.mmu.cr3 & 0xFFFFFFE0) >>> 0;
			const pdptIdx = (addr >>> 30) & 3;
			const pdptAddr = (pdptBase + (pdptIdx << 3)) >>> 0;
			if (pdptAddr + 8 > ramSize) return null;
			const pdpteLo = this.memory.readPhysFast32(pdptAddr);
			const pdpteHi = this.memory.readPhysFast32(pdptAddr + 4);
			if ((pdpteLo & PTE_P) === 0 || (pdpteHi & 0x0000000F) !== 0) return null;

			const pdBase = (pdpteLo & 0xFFFFF000) >>> 0;
			const pdeIdx = (addr >>> 21) & 0x1FF;
			const pdeAddr = (pdBase + (pdeIdx << 3)) >>> 0;
			if (pdeAddr + 8 > ramSize) return null;
			const pdeLo = this.memory.readPhysFast32(pdeAddr);
			const pdeHi = this.memory.readPhysFast32(pdeAddr + 4);
			if ((pdeLo & PTE_P) === 0 || (pdeHi & 0x0000000F) !== 0) return null;

			if ((pdeLo & PTE_PS) !== 0) {
				if (isUser && (pdeLo & PTE_US) === 0) return null;
				const phys = ((pdeLo & 0xFFE00000) | (addr & 0x001FFFFF)) >>> 0;
				const p = this.memory.a20Enabled ? phys : ((phys & 0xFFEFFFFF) >>> 0);
				if (!this.memory.hasLowMmio && (p < 0xA0000 || (p >= 0x100000 && p < ramSize))) {
					return { phys: p, accessed: (pdeLo & PTE_A) !== 0 };
				}
				return null;
			}

			const ptBase = (pdeLo & 0xFFFFF000) >>> 0;
			const pteIdx = (addr >>> 12) & 0x1FF;
			const pteAddr = (ptBase + (pteIdx << 3)) >>> 0;
			if (pteAddr + 8 > ramSize) return null;
			const pteLo = this.memory.readPhysFast32(pteAddr);
			const pteHi = this.memory.readPhysFast32(pteAddr + 4);
			if ((pteLo & PTE_P) === 0 || (pteHi & 0x0000000F) !== 0) return null;
			if (isUser && ((pdeLo & pteLo) & PTE_US) === 0) return null;

			const phys = ((pteLo & 0xFFFFF000) | (addr & 0xFFF)) >>> 0;
			const p = this.memory.a20Enabled ? phys : ((phys & 0xFFEFFFFF) >>> 0);
			if (!this.memory.hasLowMmio && (p < 0xA0000 || (p >= 0x100000 && p < ramSize))) {
				return { phys: p, accessed: ((pdeLo & pteLo) & PTE_A) !== 0 };
			}
			return null;
		}

		const pdBase = (this.mmu.cr3 & 0xFFFFF000) >>> 0;
		const pdeIdx = (addr >>> 22) & 0x3FF;
		const pdeAddr = (pdBase + (pdeIdx << 2)) >>> 0;
		if (pdeAddr + 4 > ramSize) return null;
		const pde = this.memory.readPhysFast32(pdeAddr);
		if ((pde & PTE_P) === 0) return null;

		if (this.mmu.pseEnabled && (pde & PTE_PS) !== 0) {
			if (isUser && (pde & PTE_US) === 0) return null;
			const phys = ((pde & 0xFFC00000) | (addr & 0x003FFFFF)) >>> 0;
			const p = this.memory.a20Enabled ? phys : ((phys & 0xFFEFFFFF) >>> 0);
			if (!this.memory.hasLowMmio && (p < 0xA0000 || (p >= 0x100000 && p < ramSize))) {
				return { phys: p, accessed: (pde & PTE_A) !== 0 };
			}
			return null;
		}

		const ptBase = (pde & 0xFFFFF000) >>> 0;
		const pteIdx = (addr >>> 12) & 0x3FF;
		const pteAddr = (ptBase + (pteIdx << 2)) >>> 0;
		if (pteAddr + 4 > ramSize) return null;
		const pte = this.memory.readPhysFast32(pteAddr);
		if ((pte & PTE_P) === 0) return null;
		if (isUser && ((pde & pte) & PTE_US) === 0) return null;

		const phys = ((pte & 0xFFFFF000) | (addr & 0xFFF)) >>> 0;
		const p = this.memory.a20Enabled ? phys : ((phys & 0xFFEFFFFF) >>> 0);
		if (!this.memory.hasLowMmio && (p < 0xA0000 || (p >= 0x100000 && p < ramSize))) {
			return { phys: p, accessed: ((pde & pte) & PTE_A) !== 0 };
		}
		return null;
	}

	private peekCodePage(linPage: number, isUser: boolean): { physPage: number; accessed: boolean } | null {
		const res = this.peekLinearToPhys((linPage & 0xFFFFF000) >>> 0, isUser);
		if (!res) return null;
		const p = res.phys;
		if (p < 0xA0000 || (p >= 0x100000 && p + 0x1000 <= this.memory.ramSize)) {
			return { physPage: p, accessed: res.accessed };
		}
		return null;
	}

	private peekLinearU16(lin: number, isUser: boolean): number {
		const addr = lin >>> 0;
		if ((addr & 0xFFF) <= 0xFFE) {
			const res = this.peekLinearToPhys(addr, isUser);
			if (!res || res.phys + 2 > this.memory.ramSize) return -1;
			const ram = this.memory.ram;
			return ram[res.phys] | (ram[res.phys + 1] << 8);
		}
		const r0 = this.peekLinearToPhys(addr, isUser);
		const r1 = this.peekLinearToPhys((addr + 1) >>> 0, isUser);
		if (!r0 || !r1) return -1;
		return this.memory.ram[r0.phys] | (this.memory.ram[r1.phys] << 8);
	}

	private peekLinearU32(lin: number, isUser: boolean): number {
		const addr = lin >>> 0;
		if ((addr & 0xFFF) <= 0xFFC) {
			const res = this.peekLinearToPhys(addr, isUser);
			if (!res || res.phys + 4 > this.memory.ramSize) return -1;
			const ram = this.memory.ram;
			return (
				ram[res.phys] |
				(ram[res.phys + 1] << 8) |
				(ram[res.phys + 2] << 16) |
				(ram[res.phys + 3] << 24)
			) >>> 0;
		}
		const lo = this.peekLinearU16(addr, isUser);
		const hi = this.peekLinearU16((addr + 2) >>> 0, isUser);
		if (lo === -1 || hi === -1) return -1;
		return (lo | (hi << 16)) >>> 0;
	}

	private looksLikeCallReturn32(retEip: number, isUser: boolean): boolean {
		const pageInfo = this.peekCodePage((retEip & 0xFFFFF000) >>> 0, isUser);
		if (!pageInfo) return false;
		const off = retEip & 0xFFF;
		const ram = this.memory.ram;
		const phys = pageInfo.physPage + off;
		if (off >= 5 && ram[phys - 5] === 0xE8) return true;
		if (off >= 2 && ram[phys - 2] === 0xFF && ((ram[phys - 1] >> 3) & 7) === 2) return true;
		if (off >= 3 && ram[phys - 3] === 0xFF && ((ram[phys - 2] >> 3) & 7) === 2) return true;
		if (off >= 6 && ram[phys - 6] === 0xFF && ((ram[phys - 5] >> 3) & 7) === 2) return true;
		return false;
	}

	private looksLikeCallReturn16(retIp: number, csBase: number): boolean {
		const lin = (csBase + (retIp & 0xFFFF)) >>> 0;
		const pageInfo = this.peekCodePage((lin & 0xFFFFF000) >>> 0, false);
		if (!pageInfo) return false;
		const off = lin & 0xFFF;
		const ram = this.memory.ram;
		const phys = pageInfo.physPage + off;
		if (off >= 3 && ram[phys - 3] === 0xE8) return true;
		if (off >= 2 && ram[phys - 2] === 0xFF && ((ram[phys - 1] >> 3) & 7) === 2) return true;
		return false;
	}

	private isFlatCodeSelector(cpu: Cpu16, sel: number, activeCsSel: number, activeIsUser: boolean): boolean {
		if (!activeIsUser && sel === activeCsSel) return true;
		if ((sel & 4) !== 0) return false; // LDT selector
		const idxOff = sel & 0xFFF8;
		if (idxOff === 0 || idxOff + 7 > (cpu.gdtr.limit & 0xFFFF)) return false;
		const gdtAddr = ((cpu.gdtr.base >>> 0) + idxOff) >>> 0;
		const lo = this.peekLinearU32(gdtAddr, false);
		const hi = this.peekLinearU32((gdtAddr + 4) >>> 0, false);
		if (lo === -1 || hi === -1) return false;
		const base = ((lo >>> 16) & 0xFFFF) | ((hi & 0xFF) << 16) | (hi & 0xFF000000);
		if (base !== 0) return false;
		if ((hi & 0x00008000) === 0) return false; // not present
		if ((hi & 0x00001800) !== 0x00001800) return false; // not code segment
		if ((hi & 0x00400000) === 0) return false; // not 32-bit
		return true;
	}

	// Scan past a small sequence of common unsupported prolog/flag/HLT opcodes when AOT stops
	// early, so direct JMP/CALL/Jcc stubs and idle loops still expose their branch targets.
	private scanExtraBranches(
		ram: Uint8Array,
		codeBase: number,
		startCursor: number,
		maxBytes: number,
		startEip: number,
		is32: boolean,
		outTargets: number[],
	): void {
		let cur = startCursor;
		let steps = 0;
		let skippedAny = false;
		while (cur < maxBytes && steps < 12) {
			steps++;
			const op = ram[codeBase + cur++];
			// 1-byte safe control/prolog/flag opcodes
			if (
				op === 0x90 || op === 0xFA || op === 0xFB || op === 0xFC || op === 0xFD ||
				op === 0xF4 || op === 0x60 || op === 0x61 || op === 0x9C || op === 0x9D ||
				op === 0x06 || op === 0x0E || op === 0x16 || op === 0x1E ||
				op === 0x07 || op === 0x17 || op === 0x1F || op === 0x98 || op === 0x99 ||
				op === 0x9E || op === 0x9F
			) {
				skippedAny = true;
				continue;
			}
			// MOV sreg, r16 (8E /r with mod=3) or 66 8E /r with mod=3
			if (op === 0x8E && cur < maxBytes && (ram[codeBase + cur] & 0xC0) === 0xC0) {
				cur++;
				skippedAny = true;
				continue;
			}
			if (op === 0x66 && cur + 1 < maxBytes && ram[codeBase + cur] === 0x8E && (ram[codeBase + cur + 1] & 0xC0) === 0xC0) {
				cur += 2;
				skippedAny = true;
				continue;
			}
			// PUSH/POP FS/GS (0F A0/A1/A8/A9) and Jcc rel32 (0F 80..8F)
			if (op === 0x0F && cur < maxBytes) {
				const op2 = ram[codeBase + cur++];
				if (op2 === 0xA0 || op2 === 0xA1 || op2 === 0xA8 || op2 === 0xA9) {
					skippedAny = true;
					continue;
				}
				if (is32 && op2 >= 0x80 && op2 <= 0x8F && cur + 4 <= maxBytes) {
					const rel = (
						ram[codeBase + cur] |
						(ram[codeBase + cur + 1] << 8) |
						(ram[codeBase + cur + 2] << 16) |
						(ram[codeBase + cur + 3] << 24)
					) | 0;
					cur += 4;
					const fallthrough = (startEip + cur) >>> 0;
					outTargets.push((fallthrough + rel) >>> 0, fallthrough);
					return;
				}
				break;
			}
			// Jcc rel8 (70..7F) / LOOP rel8 (E2) / JECXZ rel8 (E3)
			if ((op >= 0x70 && op <= 0x7F) || op === 0xE2 || op === 0xE3) {
				if (cur + 1 > maxBytes) break;
				const rel = (ram[codeBase + cur++] << 24) >> 24;
				const fallthrough = is32 ? ((startEip + cur) >>> 0) : ((startEip + cur) & 0xFFFF);
				const target = is32 ? ((fallthrough + rel) >>> 0) : ((fallthrough + rel) & 0xFFFF);
				outTargets.push(target, fallthrough);
				return;
			}
			// JMP rel8 (EB)
			if (op === 0xEB) {
				if (cur + 1 > maxBytes) break;
				const rel = (ram[codeBase + cur++] << 24) >> 24;
				const fallthrough = is32 ? ((startEip + cur) >>> 0) : ((startEip + cur) & 0xFFFF);
				outTargets.push(is32 ? ((fallthrough + rel) >>> 0) : ((fallthrough + rel) & 0xFFFF));
				return;
			}
			// JMP rel32/rel16 (E9) or CALL rel32/rel16 (E8)
			if (op === 0xE9 || op === 0xE8) {
				const immBytes = is32 ? 4 : 2;
				if (cur + immBytes > maxBytes) break;
				let rel: number;
				if (is32) {
					rel = (
						ram[codeBase + cur] |
						(ram[codeBase + cur + 1] << 8) |
						(ram[codeBase + cur + 2] << 16) |
						(ram[codeBase + cur + 3] << 24)
					) | 0;
				} else {
					const u16 = ram[codeBase + cur] | (ram[codeBase + cur + 1] << 8);
					rel = (u16 << 16) >> 16;
				}
				cur += immBytes;
				const fallthrough = is32 ? ((startEip + cur) >>> 0) : ((startEip + cur) & 0xFFFF);
				const target = is32 ? ((fallthrough + rel) >>> 0) : ((fallthrough + rel) & 0xFFFF);
				outTargets.push(target);
				if (op === 0xE8) outTargets.push(fallthrough);
				return;
			}
			// If we skipped a prolog/HLT opcode and reached a regular instruction, enqueue it.
			if (skippedAny) {
				const resumeEip = is32 ? ((startEip + cur - 1) >>> 0) : ((startEip + cur - 1) & 0xFFFF);
				outTargets.push(resumeEip);
			}
			break;
		}
	}

	compileBlock(
		key: number,
		startEip: number,
		csBase: number,
		is32: boolean,
		isPaged: boolean,
		isUser: boolean,
		outTargets?: number[],
		pretranslatedPhysPage = -1,
		isPm16 = false,
		csLimit = 0xFFFF,
	): CompiledDosBlock | null {
		const emitted = this.emitBlockBody(
			key,
			startEip,
			csBase,
			is32,
			isPaged,
			isUser,
			outTargets,
			pretranslatedPhysPage,
			isPm16,
			csLimit,
		);
		if (emitted === null) return null;
		return this.instantiateEmittedBlock(emitted);
	}

	private instantiateEmittedBlock(emitted: EmittedDosBlock): CompiledDosBlock | null {
		try {
			const bytes = buildWasmModuleBytes(emitted.code, this.memPages, this.memShared, emitted.branchHints, emitted.usesXmm);
			const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
			const imports = emitted.isPaged
				? (emitted.isUser ? this.pagedUserImports : this.pagedImports)
				: this.physImports;
			const inst = new WebAssembly.Instance(mod, imports);
			const fn = inst.exports.run as (maxIters: number) => number;
			return {
				key: emitted.key,
				startEip: emitted.startEip,
				endEip: emitted.endEip,
				csBase: emitted.csBase,
				physPage: emitted.physPage,
				secondPhysPage: emitted.secondPhysPage,
				physStart: emitted.physStart,
				physEnd: emitted.physEnd,
				fastSlot: emitted.fastSlot,
				instrCount: emitted.instrCount,
				isSelfLoop: emitted.isSelfLoop,
				countsInstructions: emitted.countsInstructions,
				is32: emitted.is32,
				isPaged: emitted.isPaged,
				isUser: emitted.isUser,
				usesFs: emitted.usesFs,
				usesEs: emitted.usesEs,
				writesDs: emitted.writesDs,
				usesXmm: emitted.usesXmm,
				usesSregs: emitted.usesSregs,
				usesRdtsc: emitted.usesRdtsc,
				cacheGen: this.cacheGen,
				targetEip: emitted.targetEip,
				fallthroughEip: emitted.fallthroughEip,
				nextTaken: null,
				nextFallthrough: null,
				fn,
			};
		} catch {
			return null;
		}
	}

	private scheduleAsyncInstantiate(emitted: EmittedDosBlock, slot: number): void {
		const key = emitted.key;
		const gen = this.cacheGen;
		// Mark code pages before async WebAssembly.instantiate so guest writes during
		// compilation bump smcVersion and prevent installing stale pre-write blocks.
		this.memory.markJitCodePage(emitted.physStart, Math.max(1, emitted.physEnd - emitted.physStart));
		if (emitted.secondPhysPage >= 0) {
			this.memory.markJitCodePage(emitted.secondPhysPage, 1);
		}
		const smcVer = this.memory.smcVersion;
		let bytes: Uint8Array;
		try {
			bytes = buildWasmModuleBytes(emitted.code, this.memPages, this.memShared, emitted.branchHints, emitted.usesXmm);
		} catch {
			return;
		}
		const imports = emitted.isPaged
			? (emitted.isUser ? this.pagedUserImports : this.pagedImports)
			: this.physImports;
		this.pendingCompiles.add(key);
		const promise = WebAssembly.instantiate(bytes as unknown as BufferSource, imports)
			.then((result) => {
				if (this.cacheGen === gen) {
					this.pendingCompiles.delete(key);
				}
				if (!this.enabled || this.cacheGen !== gen || this.memory.smcVersion !== smcVer || this.blocks.has(key)) {
					return;
				}
				const fn = result.instance.exports.run as (maxIters: number) => number;
				const block: CompiledDosBlock = {
					key: emitted.key,
					startEip: emitted.startEip,
					endEip: emitted.endEip,
					csBase: emitted.csBase,
					physPage: emitted.physPage,
					secondPhysPage: emitted.secondPhysPage,
					physStart: emitted.physStart,
					physEnd: emitted.physEnd,
					fastSlot: emitted.fastSlot,
					instrCount: emitted.instrCount,
					isSelfLoop: emitted.isSelfLoop,
					countsInstructions: emitted.countsInstructions,
					is32: emitted.is32,
					isPaged: emitted.isPaged,
					isUser: emitted.isUser,
					usesFs: emitted.usesFs,
					usesEs: emitted.usesEs,
					writesDs: emitted.writesDs,
					usesXmm: emitted.usesXmm,
					usesSregs: emitted.usesSregs,
					usesRdtsc: emitted.usesRdtsc,
					cacheGen: this.cacheGen,
					targetEip: emitted.targetEip,
					fallthroughEip: emitted.fallthroughEip,
					nextTaken: null,
					nextFallthrough: null,
					fn,
				};
				if (this.blocks.size >= MAX_CACHE_BLOCKS) {
					this.evictOldestBlocks();
				}
				this.blocks.set(key, block);
				this.trackBlockPage(block);
				this.fastBlocks[slot] = block;
				this.slotKnown[slot] = 1;
				this.memory.markJitCodePage(
					block.physStart,
					Math.max(1, block.physEnd - block.physStart),
				);
				this.lastSmcVersion = this.memory.smcVersion;
				this.stats.compiledBlocks++;
			})
			.catch(() => {
				if (this.cacheGen === gen) {
					this.pendingCompiles.delete(key);
				}
			})
			.finally(() => {
				this.pendingCompilePromises.delete(promise);
			});
		this.pendingCompilePromises.add(promise);
	}

	private instantiateEmittedBatch(
		batch: readonly EmittedDosBlock[],
		isPaged: boolean,
		isUser: boolean,
	): CompiledDosBlock[] {
		try {
			const bytes = buildBatchedWasmModuleBytes(batch, this.memPages, this.memShared);
			const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
			const imports = isPaged
				? (isUser ? this.pagedUserImports : this.pagedImports)
				: this.physImports;
			const inst = new WebAssembly.Instance(mod, imports);
			const exportsObj = inst.exports as Record<string, (maxIters: number) => number>;
			const out: CompiledDosBlock[] = new Array(batch.length);
			for (let i = 0; i < batch.length; i++) {
				const emitted = batch[i];
				const fn = exportsObj[`f${i}`];
				out[i] = {
					key: emitted.key,
					startEip: emitted.startEip,
					endEip: emitted.endEip,
					csBase: emitted.csBase,
					physPage: emitted.physPage,
					secondPhysPage: emitted.secondPhysPage,
					physStart: emitted.physStart,
					physEnd: emitted.physEnd,
					fastSlot: emitted.fastSlot,
					instrCount: emitted.instrCount,
					isSelfLoop: emitted.isSelfLoop,
					countsInstructions: emitted.countsInstructions,
					is32: emitted.is32,
					isPaged: emitted.isPaged,
					isUser: emitted.isUser,
					usesFs: emitted.usesFs,
					usesEs: emitted.usesEs,
					writesDs: emitted.writesDs,
					usesXmm: emitted.usesXmm,
					usesSregs: emitted.usesSregs,
					usesRdtsc: emitted.usesRdtsc,
					cacheGen: this.cacheGen,
					targetEip: emitted.targetEip,
					fallthroughEip: emitted.fallthroughEip,
					nextTaken: null,
					nextFallthrough: null,
					fn,
				};
			}
			return out;
		} catch {
			// Fallback to per-block compilation if any single block in the batch fails validation.
			const out: CompiledDosBlock[] = [];
			for (let i = 0; i < batch.length; i++) {
				const single = this.instantiateEmittedBlock(batch[i]);
				if (single !== null) out.push(single);
			}
			return out;
		}
	}

	private takeVmAot(key: number, startEip: number, csBase: number): CompiledDosBlock | null {
		const hit = this.vmAot!.take(key, startEip, csBase);
		if (hit === null) return null;
		const r = hit.rec;
		const f = r.flags;
		const fn = hit.fn as unknown as (maxIters: number) => number;
		const is32 = (f & VMAOT_IS32) !== 0;
		return {
			key: r.key,
			startEip: r.startEip,
			endEip: r.endEip,
			csBase: r.csBase,
			physPage: r.physPage,
			secondPhysPage: r.secondPhysPage,
			physStart: r.physStart,
			physEnd: r.physEnd,
			fastSlot: ((r.startEip ^ (r.startEip >>> 12) ^ (r.csBase >>> 4)) & FAST_TABLE_MASK),
			instrCount: r.instrCount,
			isSelfLoop: (f & VMAOT_SELF_LOOP) !== 0,
			countsInstructions: (f & VMAOT_COUNTS_INSNS) !== 0,
			is32,
			isPaged: (f & VMAOT_PAGED) !== 0,
			isUser: (f & VMAOT_USER) !== 0,
			usesFs: (f & VMAOT_USES_FS) !== 0,
			usesEs: (f & VMAOT_USES_ES) !== 0,
			writesDs: (f & VMAOT_PM16) !== 0,
			usesXmm: (f & VMAOT_USES_XMM) !== 0,
			usesSregs: false,
			usesRdtsc: false,
			cacheGen: this.cacheGen,
			targetEip: r.targetEip,
			fallthroughEip: r.fallthroughEip,
			nextTaken: null,
			nextFallthrough: null,
			fn,
		};
	}

	/** What a VmAotStore needs to assemble, bind and check precompiled blocks for this JIT. */
	vmAotContext(): VmAotJitContext {
		return {
			ram: this.memory.ram,
			buildModuleBytes: (blocks) => buildBatchedWasmModuleBytes(blocks as unknown as EmittedDosBlock[], this.memPages, this.memShared),
			imports: (isPaged, isUser) => (isPaged ? (isUser ? this.pagedUserImports : this.pagedImports) : this.physImports),
			reemit: (r: VmAotRecord) => {
				const f = r.flags;
				const e = this.emitBlockBodyInner(
					r.key, r.startEip, r.csBase, (f & VMAOT_IS32) !== 0, (f & VMAOT_PAGED) !== 0, (f & VMAOT_USER) !== 0,
					undefined, r.physPage, (f & VMAOT_PM16) !== 0, r.csLimit,
				);
				return e === null ? null : e.code.slice();
			},
		};
	}

	private emitBlockBody(
		key: number,
		startEip: number,
		csBase: number,
		is32: boolean,
		isPaged: boolean,
		isUser: boolean,
		outTargets?: number[],
		pretranslatedPhysPage = -1,
		isPm16 = false,
		csLimit = 0xFFFF,
	): EmittedDosBlock | null {
		const e = this.emitBlockBodyInner(key, startEip, csBase, is32, isPaged, isUser, outTargets, pretranslatedPhysPage, isPm16, csLimit);
		if (e !== null && this.aotRecorder !== null) this.aotRecorder(e, csLimit, isPm16);
		return e;
	}

	private emitBlockBodyInner(
		key: number,
		startEip: number,
		csBase: number,
		is32: boolean,
		isPaged: boolean,
		isUser: boolean,
		outTargets?: number[],
		pretranslatedPhysPage = -1,
		isPm16 = false,
		csLimit = 0xFFFF,
	): EmittedDosBlock | null {
		const startLin = (csBase + startEip) >>> 0;
		const linPage = (startLin & 0xFFFFF000) >>> 0;
		const physPage = pretranslatedPhysPage >= 0
			? pretranslatedPhysPage
			: this.mmu.translateCodePage(linPage, isUser);
		if (physPage < 0) return null;

		const pageStartOff = startLin & 0xFFF;
		const pageTail = 0x1000 - pageStartOff;
		let maxBytes = Math.min(pageTail, 256);
		if (isPm16) {
			if (startEip > csLimit) return null;
			maxBytes = Math.min(maxBytes, csLimit - startEip + 1);
		}
		if (maxBytes <= 0) return null;

		const ram = this.memory.ram;
		const ramSize = this.memory.ramSize;
		const metaBase = this.metaBase;
		const inlineMem = this.inlineMem;
		const stateBase = metaBase + WASM_META_CPU_STATE_OFF;
		let codeBuf = ram;
		let codeBase = physPage + pageStartOff;
		let secondPhysPage = -1;
		let crossPageStop = pageTail;

		// Allow compiling a single PM32 instruction that crosses a 4 KiB page boundary
		// (e.g. hot kernel instructions at 0x...FFF).
		if (is32 && pageTail < 16) {
			const nextLinPage = (linPage + 0x1000) >>> 0;
			const nextInfo = this.peekCodePage(nextLinPage, isUser);
			if (nextInfo !== null && nextInfo.accessed) {
				secondPhysPage = nextInfo.physPage;
				const scratch = new Uint8Array(pageTail + 16);
				scratch.set(ram.subarray(physPage + pageStartOff, physPage + 0x1000), 0);
				scratch.set(ram.subarray(secondPhysPage, secondPhysPage + 16), pageTail);
				codeBuf = scratch;
				codeBase = 0;
				maxBytes = pageTail + 16;
			}
		}

		const body = new WasmEmitter(stateBase, this.bodyScratch);
		let cursor = 0;
		let instrCount = 0;
		let isSelfLoop = false;
		let sideExits = 0;
		let hadFlagInterruptOp = false;
		let stiWindowAt = -1;
		let terminated = false;
		let usesFs = false;
		let usesEs = false;
		let writesDs = false;
		let segOverride16 = 0;
		let usesXmm = false;
		let usesSregs = false;
		let hadRdtsc = false;
		let hadMemWrite = false;
		let hadHleCall = false;
		let blockTargetEip = -1;
		let blockFallthroughEip = -1;
		let currentInstrEip = startEip >>> 0;
		const outTargetsBaseLen = outTargets ? outTargets.length : 0;

		const readU8 = (): number => codeBuf[codeBase + cursor++];
		const readS8 = (): number => ((codeBuf[codeBase + cursor++] << 24) >> 24);
		const readU16 = (): number => {
			const v = codeBuf[codeBase + cursor] | (codeBuf[codeBase + cursor + 1] << 8);
			cursor += 2;
			return v;
		};
		const readS16 = (): number => ((readU16() << 16) >> 16);
		const readU32 = (): number => {
			const v = (
				codeBuf[codeBase + cursor] |
				(codeBuf[codeBase + cursor + 1] << 8) |
				(codeBuf[codeBase + cursor + 2] << 16) |
				(codeBuf[codeBase + cursor + 3] << 24)
			) >>> 0;
			cursor += 4;
			return v;
		};
		const readS32 = (): number => readU32() | 0;

		const scratchModRm32: DecodedModRm32 = {
			mod: 0,
			reg: 0,
			rm: 0,
			isMem: false,
			hasSib: false,
			sibScale: 0,
			sibIndex: 4,
			sibBase: 0,
			disp: 0,
			hasDisp: false,
			dispOnly: false,
		};
		const decodeModRm32 = (): DecodedModRm32 | null => {
			if (cursor >= maxBytes) return null;
			const b = readU8();
			const mod = (b >> 6) & 3;
			const reg = (b >> 3) & 7;
			const rm = b & 7;
			scratchModRm32.mod = mod;
			scratchModRm32.reg = reg;
			scratchModRm32.rm = rm;
			if (mod === 3) {
				scratchModRm32.isMem = false;
				scratchModRm32.hasSib = false;
				scratchModRm32.sibScale = 0;
				scratchModRm32.sibIndex = 4;
				scratchModRm32.sibBase = 0;
				scratchModRm32.disp = 0;
				scratchModRm32.hasDisp = false;
				scratchModRm32.dispOnly = false;
				return scratchModRm32;
			}
			let hasSib = false;
			let sibScale = 0;
			let sibIndex = 4;
			let sibBase = 0;
			let disp = 0;
			let hasDisp = false;
			let dispOnly = false;
			if (mod === 0 && rm === 5) {
				if (cursor + 4 > maxBytes) return null;
				disp = readS32();
				hasDisp = true;
				dispOnly = true;
			} else if (rm === 4) {
				if (cursor >= maxBytes) return null;
				hasSib = true;
				const sib = readU8();
				sibScale = (sib >> 6) & 3;
				sibIndex = (sib >> 3) & 7;
				sibBase = sib & 7;
				if (sibBase === 5 && mod === 0) {
					if (cursor + 4 > maxBytes) return null;
					disp = readS32();
					hasDisp = true;
				} else if (mod === 1) {
					if (cursor >= maxBytes) return null;
					disp = readS8();
					hasDisp = true;
				} else if (mod === 2) {
					if (cursor + 4 > maxBytes) return null;
					disp = readS32();
					hasDisp = true;
				}
			} else {
				if (mod === 1) {
					if (cursor >= maxBytes) return null;
					disp = readS8();
					hasDisp = true;
				} else if (mod === 2) {
					if (cursor + 4 > maxBytes) return null;
					disp = readS32();
					hasDisp = true;
				}
			}
			scratchModRm32.isMem = true;
			scratchModRm32.hasSib = hasSib;
			scratchModRm32.sibScale = sibScale;
			scratchModRm32.sibIndex = sibIndex;
			scratchModRm32.sibBase = sibBase;
			scratchModRm32.disp = disp;
			scratchModRm32.hasDisp = hasDisp;
			scratchModRm32.dispOnly = dispOnly;
			return scratchModRm32;
		};

		const scratchModRm16: DecodedModRm16 = {
			mod: 0,
			reg: 0,
			rm: 0,
			isMem: false,
			disp: 0,
			useSs: false,
			dispOnly: false,
		};
		const decodeModRm16 = (): DecodedModRm16 | null => {
			if (cursor >= maxBytes) return null;
			const b = readU8();
			const mod = (b >> 6) & 3;
			const reg = (b >> 3) & 7;
			const rm = b & 7;
			scratchModRm16.mod = mod;
			scratchModRm16.reg = reg;
			scratchModRm16.rm = rm;
			if (mod === 3) {
				scratchModRm16.isMem = false;
				scratchModRm16.disp = 0;
				scratchModRm16.useSs = false;
				scratchModRm16.dispOnly = false;
				return scratchModRm16;
			}
			if (mod === 0 && rm === 6) {
				if (cursor + 2 > maxBytes) return null;
				scratchModRm16.isMem = true;
				scratchModRm16.disp = readU16();
				scratchModRm16.useSs = false;
				scratchModRm16.dispOnly = true;
				return scratchModRm16;
			}
			let disp = 0;
			if (mod === 1) {
				if (cursor >= maxBytes) return null;
				disp = readS8();
			} else if (mod === 2) {
				if (cursor + 2 > maxBytes) return null;
				disp = readU16();
			}
			scratchModRm16.isMem = true;
			scratchModRm16.disp = disp;
			scratchModRm16.useSs = rm === 2 || rm === 3 || rm === 6;
			scratchModRm16.dispOnly = false;
			return scratchModRm16;
		};

		const emitMemLoad = (width: 1 | 2 | 4): void => {
			body.emitInlineLoad(width, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
		};

		const emitMemStore = (width: 1 | 2 | 4, eflagsLoc: number = LOC.EFLAGS): void => {
			hadMemWrite = true;
			body.emitInlineStore(width, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip, eflagsLoc);
		};

		const emitLoadRm32 = (m: DecodedModRm32, useFs = false): void => {
			if (!m.isMem) {
				body.regGet(m.rm);
			} else {
				body.emitAddr32(m, useFs);
				body.localGet(LOC.TMP_ADDR);
				emitMemLoad(4);
			}
		};

		const emitStoreRm32FromLocal = (m: DecodedModRm32, valLoc: number, eflagsLoc: number = LOC.EFLAGS): void => {
			if (!m.isMem) {
				body.localGet(valLoc);
				body.regSet(m.rm);
			} else {
				body.localGet(LOC.TMP_ADDR);
				body.localGet(valLoc);
				emitMemStore(4, eflagsLoc);
			}
		};

		const emitLoadRm16_32 = (m: DecodedModRm32, useFs = false): void => {
			if (!m.isMem) {
				body.emitReadReg16(m.rm);
			} else {
				body.emitAddr32(m, useFs);
				body.localGet(LOC.TMP_ADDR);
				emitMemLoad(2);
			}
		};

		const emitStoreRm16_32 = (m: DecodedModRm32, valLoc: number, eflagsLoc: number = LOC.EFLAGS): void => {
			if (!m.isMem) {
				body.emitWriteReg16FromLocal(m.rm, valLoc);
			} else {
				body.localGet(LOC.TMP_ADDR);
				body.localGet(valLoc);
				emitMemStore(2, eflagsLoc);
			}
		};

		const emitLoadRm8_32 = (m: DecodedModRm32, useFs = false): void => {
			if (!m.isMem) {
				body.emitReadReg8(m.rm);
			} else {
				body.emitAddr32(m, useFs);
				body.localGet(LOC.TMP_ADDR);
				emitMemLoad(1);
			}
		};

		const emitStoreRm8_32 = (m: DecodedModRm32, valLoc: number, eflagsLoc: number = LOC.EFLAGS): void => {
			if (!m.isMem) {
				body.emitWriteReg8FromLocal(m.rm, valLoc);
			} else {
				body.localGet(LOC.TMP_ADDR);
				body.localGet(valLoc);
				emitMemStore(1, eflagsLoc);
			}
		};

		const emitLoadRm16 = (m: DecodedModRm16, segOverride = 0): void => {
			if (!m.isMem) {
				body.emitReadReg16(m.rm);
			} else {
				body.emitAddr16(m, false, segOverride, csBase);
				body.localGet(LOC.TMP_ADDR);
				emitMemLoad(2);
			}
		};

		const emitStoreRm16FromLocal = (m: DecodedModRm16, valLoc: number, eflagsLoc: number = LOC.EFLAGS): void => {
			if (!m.isMem) {
				body.emitWriteReg16FromLocal(m.rm, valLoc);
			} else {
				if (segOverride16 === 0x3E || (segOverride16 === 0 && !m.useSs)) {
					writesDs = true;
				}
				body.localGet(LOC.TMP_ADDR);
				body.localGet(valLoc);
				emitMemStore(2, eflagsLoc);
			}
		};

		const emitLoadRm8_16 = (m: DecodedModRm16, segOverride = 0): void => {
			if (!m.isMem) {
				body.emitReadReg8(m.rm);
			} else {
				body.emitAddr16(m, false, segOverride, csBase);
				body.localGet(LOC.TMP_ADDR);
				emitMemLoad(1);
			}
		};

		const emitStoreRm8_16 = (m: DecodedModRm16, valLoc: number, eflagsLoc: number = LOC.EFLAGS): void => {
			if (!m.isMem) {
				body.emitWriteReg8FromLocal(m.rm, valLoc);
			} else {
				if (segOverride16 === 0x3E || (segOverride16 === 0 && !m.useSs)) {
					writesDs = true;
				}
				body.localGet(LOC.TMP_ADDR);
				body.localGet(valLoc);
				emitMemStore(1, eflagsLoc);
			}
		};

		let seedDirtyMask = 0;
		let seedDirtyEflags = false;
		for (let pass = 0; pass < 2; pass++) {
			body.reset(seedDirtyMask, seedDirtyEflags);
			cursor = 0;
			instrCount = 0;
			isSelfLoop = false;
			sideExits = 0;
			hadFlagInterruptOp = false;
			stiWindowAt = -1;
			terminated = false;
			usesFs = false;
			usesEs = false;
			writesDs = false;
			segOverride16 = 0;
			usesXmm = false;
			usesSregs = false;
			hadRdtsc = false;
			hadMemWrite = false;
			hadHleCall = false;
			blockTargetEip = -1;
			blockFallthroughEip = -1;
			currentInstrEip = startEip >>> 0;
			if (outTargets) outTargets.length = outTargetsBaseLen;

		while (instrCount < MAX_BLOCK_INSTRS && cursor < maxBytes && cursor < crossPageStop) {
			if (stiWindowAt >= 0 && instrCount >= stiWindowAt) break;
			body.curInstrCount = instrCount;
			const instrStartCursor = cursor;
			const codeMark = body.len;
			currentInstrEip = (startEip + instrStartCursor) >>> 0;
			let op = readU8();

			if (is32) {
				let segOverride32 = 0;
				let op16 = false;
				let hasLock = false;
				let repPrefix = 0;
				let prefixCount = 0;
				while (
					(op === 0x26 || op === 0x2E || op === 0x36 || op === 0x3E || op === 0x64 || op === 0x66 || op === 0xF0 || op === 0xF2 || op === 0xF3) &&
					prefixCount < 4
				) {
					if (op === 0x26 || op === 0x2E || op === 0x36 || op === 0x3E || op === 0x64) segOverride32 = op;
					else if (op === 0x66) op16 = true;
					else if (op === 0xF0) hasLock = true;
					else repPrefix = op;
					prefixCount++;
					if (cursor >= maxBytes) {
						op = -1;
						break;
					}
					op = readU8();
				}
				if (op < 0) {
					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}
				const useFs = segOverride32 === 0x64;
				if (useFs) usesFs = true;
				if (segOverride32 === 0x26) usesEs = true;
				const bailCsWrite = (isMem: boolean): boolean => {
					if (segOverride32 !== 0x2E || !isMem) return false;
					cursor = instrStartCursor;
					body.truncate(codeMark);
					return true;
				};
				const emitReadSreg = (sIdx: number): void => {
					usesSregs = true;
					const off = STATE_OFF.SREGS_01 + (sIdx >> 1) * 4;
					body.i32LoadState(off);
					if ((sIdx & 1) !== 0) {
						body.i32Const(16);
						body.op(WASM.I32_SHR_U);
					} else {
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
					}
					body.localSet(LOC.TMP_RES);
				};

				if (op === 0x90) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					// NOP (including 66 90 and F3 90 PAUSE)
					instrCount++;
					continue;
				}

				// String ops (A4/A5 MOVS, A6/A7 CMPS, AA/AB STOS, AC/AD LODS, AE/AF SCAS) with optional REP/REPE/REPNE
				if (
					op === 0xA4 || op === 0xA5 || op === 0xA6 || op === 0xA7 ||
					op === 0xAA || op === 0xAB || op === 0xAC || op === 0xAD ||
					op === 0xAE || op === 0xAF
				) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const isByte = op === 0xA4 || op === 0xA6 || op === 0xAA || op === 0xAC || op === 0xAE;
					const width: 1 | 2 | 4 = isByte ? 1 : (op16 ? 2 : 4);
					const bits: 8 | 16 | 32 = isByte ? 8 : (op16 ? 16 : 32);
					const isCompare = op === 0xA6 || op === 0xA7 || op === 0xAE || op === 0xAF;
					const needsEs = op !== 0xAC && op !== 0xAD;
					if (needsEs) usesEs = true;

					// delta = (EFLAGS & FLAG_DF) ? -width : width -> TMP_C
					body.i32Const(-width);
					body.i32Const(width);
					body.localGet(LOC.EFLAGS);
					body.i32Const(FLAG_DF);
					body.op(WASM.I32_AND);
					body.op(WASM.SELECT);
					body.localSet(LOC.TMP_C);

					const emitStrStep = (): void => {
						if (op === 0xA4 || op === 0xA5) {
							// MOVS: [EDI] = [ESI]
							body.regGet(6);
							if (useFs) {
								body.localGet(LOC.FS_BASE);
								body.op(WASM.I32_ADD);
							}
							emitMemLoad(width);
							body.localSet(LOC.TMP_RES);
							body.regGet(7);
							body.localGet(LOC.TMP_RES);
							emitMemStore(width, LOC.EFLAGS);
							body.regGet(6);
							body.localGet(LOC.TMP_C);
							body.op(WASM.I32_ADD);
							body.regSet(6);
							body.regGet(7);
							body.localGet(LOC.TMP_C);
							body.op(WASM.I32_ADD);
							body.regSet(7);
						} else if (op === 0xAA || op === 0xAB) {
							// STOS: [EDI] = AL/AX/EAX
							body.regGet(7);
							if (width === 1) body.emitReadReg8(0);
							else if (width === 2) body.emitReadReg16(0);
							else body.regGet(0);
							emitMemStore(width, LOC.EFLAGS);
							body.regGet(7);
							body.localGet(LOC.TMP_C);
							body.op(WASM.I32_ADD);
							body.regSet(7);
						} else if (op === 0xAC || op === 0xAD) {
							// LODS: AL/AX/EAX = [ESI]
							body.regGet(6);
							if (useFs) {
								body.localGet(LOC.FS_BASE);
								body.op(WASM.I32_ADD);
							}
							emitMemLoad(width);
							if (width === 1) {
								body.localSet(LOC.TMP_RES);
								body.emitWriteReg8FromLocal(0, LOC.TMP_RES);
							} else if (width === 2) {
								body.localSet(LOC.TMP_RES);
								body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
							} else {
								body.regSet(0);
							}
							body.regGet(6);
							body.localGet(LOC.TMP_C);
							body.op(WASM.I32_ADD);
							body.regSet(6);
						} else if (op === 0xA6 || op === 0xA7) {
							// CMPS: CMP [ESI], [EDI]
							body.regGet(6);
							if (useFs) {
								body.localGet(LOC.FS_BASE);
								body.op(WASM.I32_ADD);
							}
							emitMemLoad(width);
							body.localSet(LOC.TMP_A);
							body.regGet(7);
							emitMemLoad(width);
							body.localSet(LOC.TMP_B);
							body.emitAlu(7, bits);
							body.regGet(6);
							body.localGet(LOC.TMP_C);
							body.op(WASM.I32_ADD);
							body.regSet(6);
							body.regGet(7);
							body.localGet(LOC.TMP_C);
							body.op(WASM.I32_ADD);
							body.regSet(7);
						} else {
							// SCAS: CMP AL/AX/EAX, [EDI]
							body.regGet(7);
							emitMemLoad(width);
							body.localSet(LOC.TMP_B);
							if (width === 1) body.emitReadReg8(0);
							else if (width === 2) body.emitReadReg16(0);
							else body.regGet(0);
							body.localSet(LOC.TMP_A);
							body.emitAlu(7, bits);
							body.regGet(7);
							body.localGet(LOC.TMP_C);
							body.op(WASM.I32_ADD);
							body.regSet(7);
						}
					};

					if (repPrefix !== 0) {
						// WASM SIMD v128 bulk fast path for forward REP MOVSD (F3 A5) and REP STOSD (F3 AB)
						if (inlineMem && !op16 && !useFs && repPrefix === 0xF3 && (op === 0xA5 || op === 0xAB)) {
							const jitPagesBase = metaBase + WASM_META_JIT_PAGES_OFF;
							// if ((EFLAGS & FLAG_DF) === 0 && ECX >= 4)
							body.localGet(LOC.EFLAGS);
							body.i32Const(FLAG_DF);
							body.op(WASM.I32_AND);
							body.op(WASM.I32_EQZ);
							body.regGet(1);
							body.i32Const(4);
							body.op(WASM.I32_GE_U);
							body.op(WASM.I32_AND);
							body.ifHint(WASM.BLOCK_VOID, 1);
							body.op(WASM.BLOCK);
							body.op(WASM.BLOCK_VOID); // $simd_exit (depth 1 from inside loop)
							body.op(WASM.LOOP);
							body.op(WASM.BLOCK_VOID); // $simd_loop (depth 0)

							if (!isPaged) {
								// Check ECX >= 4 && EDI in direct RAM (below 0xA0000 or in [0x100000, ramSize - 16])
								body.regGet(1);
								body.i32Const(4);
								body.op(WASM.I32_LT_U);
								body.brIfHint(1, 0);
								body.regGet(7);
								body.i32Const(0xA0000 - 15);
								body.op(WASM.I32_LT_U);
								body.regGet(7);
								body.i32Const(0x100000);
								body.op(WASM.I32_SUB);
								body.i32Const((ramSize - 15 - 0x100000) | 0);
								body.op(WASM.I32_LT_U);
								body.op(WASM.I32_OR);
								body.op(WASM.I32_EQZ);
								body.brIfHint(1, 0);
								if (op === 0xA5) {
									// Check ESI in direct RAM && (EDI - ESI) >= 16 (no forward overlap)
									body.regGet(6);
									body.i32Const(0xA0000 - 15);
									body.op(WASM.I32_LT_U);
									body.regGet(6);
									body.i32Const(0x100000);
									body.op(WASM.I32_SUB);
									body.i32Const((ramSize - 15 - 0x100000) | 0);
									body.op(WASM.I32_LT_U);
									body.op(WASM.I32_OR);
									body.op(WASM.I32_EQZ);
									body.brIfHint(1, 0);
									body.regGet(7);
									body.regGet(6);
									body.op(WASM.I32_SUB);
									body.i32Const(16);
									body.op(WASM.I32_LT_U);
									body.brIfHint(1, 0);
								}
								// Bail to scalar if destination hits a JIT code page (SMC)
								body.regGet(7);
								body.i32Const(12);
								body.op(WASM.I32_SHR_U);
								body.i32LoadMem(WASM.I32_LOAD8_U, 0x00, jitPagesBase);
								body.regGet(7);
								body.i32Const(15);
								body.op(WASM.I32_ADD);
								body.i32Const(12);
								body.op(WASM.I32_SHR_U);
								body.i32LoadMem(WASM.I32_LOAD8_U, 0x00, jitPagesBase);
								body.op(WASM.I32_OR);
								body.brIfHint(1, 0);

								// Perform 16-byte SIMD store/copy
								body.regGet(7);
								if (op === 0xA5) {
									body.regGet(6);
									body.v128Load(0);
								} else {
									body.regGet(0);
									body.i32x4Splat();
								}
								body.v128Store(0);
								if (op === 0xA5) {
									body.regGet(6);
									body.i32Const(16);
									body.op(WASM.I32_ADD);
									body.regSet(6);
								}
								body.regGet(7);
								body.i32Const(16);
								body.op(WASM.I32_ADD);
								body.regSet(7);
								body.regGet(1);
								body.i32Const(4);
								body.op(WASM.I32_SUB);
								body.regSet(1);
								body.op(WASM.BR);
								body.u32Leb(0);
							} else {
								const tlbTagBase = metaBase + WASM_META_TLB_TAG_OFF;
								const tlbPhysBase = metaBase + WASM_META_TLB_PHYS_OFF;
								const tlbFlagsBase = metaBase + WASM_META_TLB_FLAGS_OFF;
								const reqR = TLB_FLAG_DIRECT_RAM | (isUser ? TLB_FLAG_USER : 0);
								const reqW = TLB_FLAG_DIRECT_RAM | TLB_FLAG_WRITABLE | TLB_FLAG_DIRTY | (isUser ? TLB_FLAG_USER : 0);

								// Check ECX >= 4 and EDI stays inside current 4 KiB page
								body.regGet(1);
								body.i32Const(4);
								body.op(WASM.I32_LT_U);
								body.brIfHint(1, 0);
								body.regGet(7);
								body.i32Const(0xFFF);
								body.op(WASM.I32_AND);
								body.i32Const(0xFF0);
								body.op(WASM.I32_GT_U);
								body.brIfHint(1, 0);

								// Translate EDI via inline TLB -> MEM_PHYS (tlbFlags is 1 byte per slot)
								body.regGet(7);
								body.i32Const(12);
								body.op(WASM.I32_SHR_U);
								body.localTee(LOC.MEM_VPN);
								body.i32Const(0xFFF);
								body.op(WASM.I32_AND);
								body.localTee(LOC.TMP_SCRATCH);
								body.i32Const(2);
								body.op(WASM.I32_SHL);
								body.i32LoadMem(WASM.I32_LOAD, 0x02, tlbTagBase);
								body.localGet(LOC.MEM_VPN);
								body.op(WASM.I32_NE);
								body.brIfHint(1, 0);
								body.localGet(LOC.TMP_SCRATCH);
								body.i32LoadMem(WASM.I32_LOAD8_U, 0x00, tlbFlagsBase);
								body.i32Const(reqW);
								body.op(WASM.I32_AND);
								body.i32Const(reqW);
								body.op(WASM.I32_NE);
								body.brIfHint(1, 0);
								const hiDirectPageLimit = Math.max(0, (ramSize & ~0xFFF) - 0x100000) | 0;
								body.localGet(LOC.TMP_SCRATCH);
								body.i32Const(2);
								body.op(WASM.I32_SHL);
								body.i32LoadMem(WASM.I32_LOAD, 0x02, tlbPhysBase);
								body.localTee(LOC.MEM_PHYS);
								// Verify dstPhys page is in direct RAM (< 0xA0000 or in [0x100000, ramSize)) before touching jitPages/v128
								body.i32Const(0xA0000);
								body.op(WASM.I32_LT_U);
								body.localGet(LOC.MEM_PHYS);
								body.i32Const(0x100000);
								body.op(WASM.I32_SUB);
								body.i32Const(hiDirectPageLimit);
								body.op(WASM.I32_LT_U);
								body.op(WASM.I32_OR);
								body.op(WASM.I32_EQZ);
								body.brIfHint(1, 0);
								body.localGet(LOC.MEM_PHYS);
								body.i32Const(12);
								body.op(WASM.I32_SHR_U);
								body.i32LoadMem(WASM.I32_LOAD8_U, 0x00, jitPagesBase);
								body.brIfHint(1, 0);
								body.localGet(LOC.MEM_PHYS);
								body.regGet(7);
								body.i32Const(0xFFF);
								body.op(WASM.I32_AND);
								body.op(WASM.I32_OR);
								body.localSet(LOC.MEM_PHYS); // dstPhys

								if (op === 0xA5) {
									// Check ESI fits in current 4 KiB page and translate ESI -> TMP_ADDR
									body.regGet(6);
									body.i32Const(0xFFF);
									body.op(WASM.I32_AND);
									body.i32Const(0xFF0);
									body.op(WASM.I32_GT_U);
									body.brIfHint(1, 0);
									body.regGet(6);
									body.i32Const(12);
									body.op(WASM.I32_SHR_U);
									body.localTee(LOC.MEM_VPN);
									body.i32Const(0xFFF);
									body.op(WASM.I32_AND);
									body.localTee(LOC.TMP_SCRATCH);
									body.i32Const(2);
									body.op(WASM.I32_SHL);
									body.i32LoadMem(WASM.I32_LOAD, 0x02, tlbTagBase);
									body.localGet(LOC.MEM_VPN);
									body.op(WASM.I32_NE);
									body.brIfHint(1, 0);
									body.localGet(LOC.TMP_SCRATCH);
									body.i32LoadMem(WASM.I32_LOAD8_U, 0x00, tlbFlagsBase);
									body.i32Const(reqR);
									body.op(WASM.I32_AND);
									body.i32Const(reqR);
									body.op(WASM.I32_NE);
									body.brIfHint(1, 0);
									body.localGet(LOC.TMP_SCRATCH);
									body.i32Const(2);
									body.op(WASM.I32_SHL);
									body.i32LoadMem(WASM.I32_LOAD, 0x02, tlbPhysBase);
									body.localTee(LOC.TMP_ADDR);
									// Verify srcPhys page is in direct RAM (< 0xA0000 or in [0x100000, ramSize))
									body.i32Const(0xA0000);
									body.op(WASM.I32_LT_U);
									body.localGet(LOC.TMP_ADDR);
									body.i32Const(0x100000);
									body.op(WASM.I32_SUB);
									body.i32Const(hiDirectPageLimit);
									body.op(WASM.I32_LT_U);
									body.op(WASM.I32_OR);
									body.op(WASM.I32_EQZ);
									body.brIfHint(1, 0);
									body.localGet(LOC.TMP_ADDR);
									body.regGet(6);
									body.i32Const(0xFFF);
									body.op(WASM.I32_AND);
									body.op(WASM.I32_OR);
									body.localSet(LOC.TMP_ADDR); // srcPhys
									// Check physical non-overlap: (dstPhys - srcPhys) >= 16
									body.localGet(LOC.MEM_PHYS);
									body.localGet(LOC.TMP_ADDR);
									body.op(WASM.I32_SUB);
									body.i32Const(16);
									body.op(WASM.I32_LT_U);
									body.brIfHint(1, 0);
								}

								// Perform 16-byte paged SIMD store/copy (fast inner loop stays on current 4 KiB page)
								body.localGet(LOC.MEM_PHYS);
								if (op === 0xA5) {
									body.localGet(LOC.TMP_ADDR);
									body.v128Load(0);
								} else {
									body.regGet(0);
									body.i32x4Splat();
								}
								body.v128Store(0);
								if (op === 0xA5) {
									body.regGet(6);
									body.i32Const(16);
									body.op(WASM.I32_ADD);
									body.regSet(6);
								}
								body.regGet(7);
								body.i32Const(16);
								body.op(WASM.I32_ADD);
								body.regSet(7);
								body.regGet(1);
								body.i32Const(4);
								body.op(WASM.I32_SUB);
								body.regSet(1);
								body.op(WASM.BR);
								body.u32Leb(0);
							}
							body.op(WASM.END); // end loop
							body.op(WASM.END); // end block
							body.op(WASM.END); // end if
						}

						// if (ECX !== 0) { loop { step; ECX--; if (ECX !== 0 && cond) br 0 } }
						body.regGet(1);
						body.ifHint(WASM.BLOCK_VOID, 1);
						body.op(WASM.LOOP);
						body.op(WASM.BLOCK_VOID);
						emitStrStep();
						body.regGet(1);
						body.i32Const(1);
						body.op(WASM.I32_SUB);
						body.localTee(LOC.TMP_SCRATCH);
						body.regSet(1);
						body.localGet(LOC.TMP_SCRATCH);
						if (isCompare) {
							body.i32Const(0);
							body.op(WASM.I32_NE);
							body.localGet(LOC.EFLAGS);
							body.i32Const(FLAG_ZF);
							body.op(WASM.I32_AND);
							if (repPrefix === 0xF3) {
								// REPE: continue while ZF != 0
								body.i32Const(0);
								body.op(WASM.I32_NE);
							} else {
								// REPNE: continue while ZF == 0
								body.op(WASM.I32_EQZ);
							}
							body.op(WASM.I32_AND);
						}
						body.brIfHint(0, 1);
						body.op(WASM.END); // end loop
						body.op(WASM.END); // end if
					} else {
						emitStrStep();
					}
					instrCount++;
					continue;
				}

				if (repPrefix !== 0 && op !== 0x0F) {
					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}

				// Flag instructions: CLD (FC), STD (FD), CLC (F8), STC (F9), CMC (F5)
				if (op === 0xFC || op === 0xFD || op === 0xF8 || op === 0xF9 || op === 0xF5) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					body.localGet(LOC.EFLAGS);
					if (op === 0xFC) {
						body.i32Const(~FLAG_DF);
						body.op(WASM.I32_AND);
					} else if (op === 0xFD) {
						body.i32Const(FLAG_DF);
						body.op(WASM.I32_OR);
					} else if (op === 0xF8) {
						body.i32Const(~FLAG_CF);
						body.op(WASM.I32_AND);
					} else if (op === 0xF9) {
						body.i32Const(FLAG_CF);
						body.op(WASM.I32_OR);
					} else {
						body.i32Const(FLAG_CF);
						body.op(WASM.I32_XOR);
					}
					body.localSet(LOC.EFLAGS);
					instrCount++;
					continue;
				}

				// PUSHFD (0x9C) / PUSHF (66 9C)
				if (op === 0x9C) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const step: 2 | 4 = op16 ? 2 : 4;
					body.regGet(4);
					body.i32Const(step);
					body.op(WASM.I32_SUB);
					body.localTee(LOC.TMP_ADDR);
					body.localGet(LOC.EFLAGS);
					if (op16) {
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
					}
					emitMemStore(step, LOC.EFLAGS);
					body.localGet(LOC.TMP_ADDR);
					body.regSet(4);
					instrCount++;
					continue;
				}

				// POPFD (0x9D) / POPF (66 9D) in CPL=0 (KfLowerIrql / spinlock restore)
				if (op === 0x9D && !isUser) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const step: 2 | 4 = op16 ? 2 : 4;
					const mask = op16 ? 0x7FD5 : 0x00247FD5;
					body.regGet(4);
					emitMemLoad(step);
					body.localSet(LOC.TMP_A);
					body.regGet(4);
					body.i32Const(step);
					body.op(WASM.I32_ADD);
					body.regSet(4);
					body.localGet(LOC.EFLAGS);
					body.i32Const(~mask);
					body.op(WASM.I32_AND);
					body.localGet(LOC.TMP_A);
					body.i32Const(mask);
					body.op(WASM.I32_AND);
					body.op(WASM.I32_OR);
					body.i32Const(0x0002);
					body.op(WASM.I32_OR);
					body.localSet(LOC.EFLAGS);
					hadFlagInterruptOp = true;
					instrCount++;
					continue;
				}

				// CLI (0xFA) in CPL=0 (KfRaiseIrql / KeAcquireSpinLock)
				if (op === 0xFA && !isUser) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					body.localGet(LOC.EFLAGS);
					body.i32Const(~FLAG_IF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.EFLAGS);
					hadFlagInterruptOp = true;
					instrCount++;
					continue;
				}

				// STI (0xFB) in CPL=0: bail out before HLT, SYSEXIT/SYSRET, IRET, RETF, JMP FAR, or page edge
				// so Cpu16 sets interruptShadow=true and never delivers an IRQ before the next instruction completes.
				if (op === 0xFB && !isUser) {
					const nextOp = cursor < maxBytes && cursor < crossPageStop ? codeBuf[codeBase + cursor] : -1;
					if (
						hasLock ||
						nextOp < 0 ||
						nextOp === 0xF4 ||
						nextOp === 0x0F ||
						nextOp === 0xCF ||
						nextOp === 0xCB ||
						nextOp === 0xCA ||
						nextOp === 0xEA ||
						// a branch right after STI could close a loop inside this block
						(nextOp >= 0x70 && nextOp <= 0x7F) ||
						(nextOp >= 0xE0 && nextOp <= 0xE3)
					) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					body.localGet(LOC.EFLAGS);
					body.i32Const(FLAG_IF);
					body.op(WASM.I32_OR);
					body.localSet(LOC.EFLAGS);
					hadFlagInterruptOp = true;
					instrCount++;
					// the instruction after STI still runs in its interrupt shadow; the block ends
					// behind it so the run loop can deliver a pending interrupt. The MP idle loop
					// (pause; sti; nop; nop; cli) otherwise never takes the clock interrupt.
					stiWindowAt = instrCount + 1;
					continue;
				}

				// CPL=0 IN/OUT (0xE4..0xE7 imm8, 0xEC..0xEF DX): avoids exiting WASM for BOOTVID/HAL port helpers.
				if (
					!isUser &&
					!hasLock &&
					((op >= 0xE4 && op <= 0xE7) || (op >= 0xEC && op <= 0xEF))
				) {
					const isImm = op <= 0xE7;
					const isOut = (op & 2) !== 0;
					const isByte = (op & 1) === 0;
					let immPort = 0;
					if (isImm) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						immPort = readU8();
					}
					// Guard VMware VMPort backdoor (0x5658, 32-bit IN/OUT via DX).
					if (!isImm && !isByte && !op16 && this.memory.vmportHandler !== null) {
						body.regGet(2);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.i32Const(0x5658);
						body.op(WASM.I32_EQ);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.emitBailAt(currentInstrEip);
						sideExits++;
						body.op(WASM.END);
					}
					const emitPort = (): void => {
						if (isImm) {
							body.i32Const(immPort);
						} else {
							body.regGet(2);
							body.i32Const(0xFFFF);
							body.op(WASM.I32_AND);
						}
					};
					if (isOut) {
						emitPort();
						body.regGet(0);
						if (isByte) {
							body.i32Const(0xFF);
							body.op(WASM.I32_AND);
							body.call(IMP.OUT8);
						} else if (op16) {
							body.i32Const(0xFFFF);
							body.op(WASM.I32_AND);
							body.call(IMP.OUT16);
						} else {
							body.call(IMP.OUT32);
						}
						hadMemWrite = true;
					} else if (isByte) {
						body.regGet(0);
						body.i32Const(~0xFF);
						body.op(WASM.I32_AND);
						emitPort();
						body.call(IMP.IN8);
						body.i32Const(0xFF);
						body.op(WASM.I32_AND);
						body.op(WASM.I32_OR);
						body.regSet(0);
					} else if (op16) {
						body.regGet(0);
						body.i32Const(~0xFFFF);
						body.op(WASM.I32_AND);
						emitPort();
						body.call(IMP.IN16);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.op(WASM.I32_OR);
						body.regSet(0);
					} else {
						emitPort();
						body.call(IMP.IN32);
						body.regSet(0);
					}
					instrCount++;
					continue;
				}

				// PUSHAD (0x60) / POPAD (0x61) (and 66 PUSHA / POPA)
				if (op === 0x60) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const step: 2 | 4 = op16 ? 2 : 4;
					body.regGet(4); // original ESP
					body.localSet(LOC.TMP_C);
					// Store all 8 regs at [ESP - step*(i+1)] before committing ESP so page faults are atomic!
					for (let r = 0; r < 8; r++) {
						body.localGet(LOC.TMP_C);
						body.i32Const((r + 1) * step);
						body.op(WASM.I32_SUB);
						if (r === 4) {
							body.localGet(LOC.TMP_C);
							if (op16) {
								body.i32Const(0xFFFF);
								body.op(WASM.I32_AND);
							}
						} else if (op16) {
							body.emitReadReg16(r);
						} else {
							body.regGet(r);
						}
						emitMemStore(step, LOC.EFLAGS);
					}
					body.localGet(LOC.TMP_C);
					body.i32Const(8 * step);
					body.op(WASM.I32_SUB);
					body.regSet(4);
					instrCount++;
					continue;
				}
				if (op === 0x61) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const step: 2 | 4 = op16 ? 2 : 4;
					// Pre-probe highest stack address so page fault happens before mutating registers.
					if (isPaged) {
						body.regGet(4);
						body.i32Const(7 * step);
						body.op(WASM.I32_ADD);
						emitMemLoad(step);
						body.localSet(LOC.TMP_SCRATCH);
					}
					body.regGet(4);
					body.localSet(LOC.TMP_C);
					const popOrder = [7, 6, 5, 4, 3, 2, 1, 0];
					for (let i = 0; i < 8; i++) {
						const r = popOrder[i];
						if (r === 4) continue; // skip ESP
						body.localGet(LOC.TMP_C);
						if (i > 0) {
							body.i32Const(i * step);
							body.op(WASM.I32_ADD);
						}
						emitMemLoad(step);
						if (op16) {
							body.localSet(LOC.TMP_RES);
							body.emitWriteReg16FromLocal(r, LOC.TMP_RES);
						} else {
							body.regSet(r);
						}
					}
					body.localGet(LOC.TMP_C);
					body.i32Const(8 * step);
					body.op(WASM.I32_ADD);
					body.regSet(4);
					instrCount++;
					continue;
				}

				// PUSH ES (0x06), PUSH CS (0x0E), PUSH SS (0x16), PUSH DS (0x1E)
				if (op === 0x06 || op === 0x0E || op === 0x16 || op === 0x1E) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const sIdx = op === 0x06 ? 0 : op === 0x0E ? 1 : op === 0x16 ? 2 : 3;
					emitReadSreg(sIdx);
					const step: 2 | 4 = op16 ? 2 : 4;
					body.regGet(4);
					body.i32Const(step);
					body.op(WASM.I32_SUB);
					body.localTee(LOC.TMP_ADDR);
					body.localGet(LOC.TMP_RES);
					emitMemStore(step, LOC.EFLAGS);
					body.localGet(LOC.TMP_ADDR);
					body.regSet(4);
					instrCount++;
					continue;
				}

				// MOV r/m16/32, Sreg (0x8C)
				if (op === 0x8C) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m || m.reg >= 6 || bailCsWrite(m.isMem)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					emitReadSreg(m.reg);
					if (!m.isMem && !op16) {
						body.localGet(LOC.TMP_RES);
						body.regSet(m.rm);
					} else {
						if (m.isMem) body.emitAddr32(m, useFs);
						emitStoreRm16_32(m, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// MOV ES/DS/FS, r16 (0x8E, mod=3) same-selector fast path in CPL=0 (handles 66 8E D8/C0/E3).
				if (op === 0x8E && !isUser && !hasLock && cursor < maxBytes) {
					const modrmByte = codeBuf[codeBase + cursor];
					const sIdx = (modrmByte >> 3) & 7;
					if ((modrmByte & 0xC0) === 0xC0 && (sIdx === SREG_ES || sIdx === SREG_DS || sIdx === SREG_FS)) {
						const rm = modrmByte & 7;
						cursor++;
						emitReadSreg(sIdx);
						body.regGet(rm);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localGet(LOC.TMP_RES);
						body.op(WASM.I32_NE);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.emitBailAt(currentInstrEip);
						sideExits++;
						body.op(WASM.END);
						instrCount++;
						continue;
					}
				}

				// POP r/m32/16 (0x8F /0) - common for Win32 SEH `POP dword ptr FS:[0]` (64 8F 05 00 00 00 00)
				if (op === 0x8F) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m || m.reg !== 0 || bailCsWrite(m.isMem)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const step: 2 | 4 = op16 ? 2 : 4;
					body.regGet(4);
					emitMemLoad(step);
					body.localSet(LOC.TMP_RES);
					body.regGet(4);
					body.i32Const(step);
					body.op(WASM.I32_ADD);
					body.regSet(4);
					if (m.isMem) body.emitAddr32(m, useFs);
					if (op16) emitStoreRm16_32(m, LOC.TMP_RES);
					else emitStoreRm32FromLocal(m, LOC.TMP_RES);
					instrCount++;
					continue;
				}

				// XCHG r/m8, r8 (0x86) / XCHG r/m32/16, r32/16 (0x87)
				if (op === 0x86 || op === 0x87) {
					const m = decodeModRm32();
					if (!m || (hasLock && !m.isMem) || bailCsWrite(m.isMem)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0x86) {
						emitLoadRm8_32(m, useFs);
						body.localSet(LOC.TMP_A);
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_B);
						emitStoreRm8_32(m, LOC.TMP_B);
						body.emitWriteReg8FromLocal(m.reg, LOC.TMP_A);
					} else if (op16) {
						emitLoadRm16_32(m, useFs);
						body.localSet(LOC.TMP_A);
						body.emitReadReg16(m.reg);
						body.localSet(LOC.TMP_B);
						emitStoreRm16_32(m, LOC.TMP_B);
						body.emitWriteReg16FromLocal(m.reg, LOC.TMP_A);
					} else {
						emitLoadRm32(m, useFs);
						body.localSet(LOC.TMP_A);
						body.regGet(m.reg);
						body.localSet(LOC.TMP_B);
						emitStoreRm32FromLocal(m, LOC.TMP_B);
						body.localGet(LOC.TMP_A);
						body.regSet(m.reg);
					}
					instrCount++;
					continue;
				}

				// MOV r32/r16, imm32/imm16 (B8..BF)
				if (op >= 0xB8 && op <= 0xBF) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op16) {
						if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						body.i32Const(readU16());
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg16FromLocal(op & 7, LOC.TMP_RES);
					} else {
						if (cursor + 4 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						body.i32Const(readS32());
						body.regSet(op & 7);
					}
					instrCount++;
					continue;
				}

				// MOV r8, imm8 (B0..B7)
				if (op >= 0xB0 && op <= 0xB7) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					body.i32Const(readU8());
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg8FromLocal(op & 7, LOC.TMP_RES);
					instrCount++;
					continue;
				}

				// MOV AL/AX/EAX, moffs (0xA0/0xA1) / MOV moffs, AL/AX/EAX (0xA2/0xA3)
				if (op >= 0xA0 && op <= 0xA3) {
					if (hasLock || cursor + 4 > maxBytes || ((op === 0xA2 || op === 0xA3) && bailCsWrite(true))) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const moffs = readS32();
					body.i32Const(moffs);
					if (useFs) {
						body.localGet(LOC.FS_BASE);
						body.op(WASM.I32_ADD);
					}
					body.localSet(LOC.TMP_ADDR);
					if (op === 0xA0) {
						body.localGet(LOC.TMP_ADDR);
						emitMemLoad(1);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg8FromLocal(0, LOC.TMP_RES);
					} else if (op === 0xA1) {
						body.localGet(LOC.TMP_ADDR);
						if (op16) {
							emitMemLoad(2);
							body.localSet(LOC.TMP_RES);
							body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
						} else {
							emitMemLoad(4);
							body.regSet(0);
						}
					} else if (op === 0xA2) {
						body.localGet(LOC.TMP_ADDR);
						body.emitReadReg8(0);
						emitMemStore(1, LOC.EFLAGS);
					} else {
						body.localGet(LOC.TMP_ADDR);
						if (op16) {
							body.emitReadReg16(0);
							emitMemStore(2, LOC.EFLAGS);
						} else {
							body.regGet(0);
							emitMemStore(4, LOC.EFLAGS);
						}
					}
					instrCount++;
					continue;
				}

				// MOV r/m32, r32 (0x89) / MOV r32, r/m32 (0x8B) (+ 0x66 16-bit variant)
				if (op === 0x89 || op === 0x8B) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m || (op === 0x89 && bailCsWrite(m.isMem))) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op16) {
						if (op === 0x89) {
							body.emitReadReg16(m.reg);
							body.localSet(LOC.TMP_RES);
							if (m.isMem) body.emitAddr32(m, useFs);
							emitStoreRm16_32(m, LOC.TMP_RES);
						} else {
							emitLoadRm16_32(m, useFs);
							body.localSet(LOC.TMP_RES);
							body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
						}
					} else if (op === 0x89) {
						if (!m.isMem) {
							body.regGet(m.reg);
							body.regSet(m.rm);
						} else {
							body.emitAddr32(m, useFs);
							body.localGet(LOC.TMP_ADDR);
							body.regGet(m.reg);
							emitMemStore(4, LOC.EFLAGS);
						}
					} else {
						emitLoadRm32(m, useFs);
						body.regSet(m.reg);
					}
					instrCount++;
					continue;
				}

				// MOV r/m8, r8 (0x88) / MOV r8, r/m8 (0x8A)
				if (op === 0x88 || op === 0x8A) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m || (op === 0x88 && bailCsWrite(m.isMem))) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0x88) {
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_RES);
						if (m.isMem) body.emitAddr32(m, useFs);
						emitStoreRm8_32(m, LOC.TMP_RES);
					} else {
						emitLoadRm8_32(m, useFs);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg8FromLocal(m.reg, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// MOV r/m32/16, imm32/16 (0xC7 /0) / MOV r/m8, imm8 (0xC6 /0)
				if (op === 0xC7 || op === 0xC6) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m || m.reg !== 0 || bailCsWrite(m.isMem)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0xC7) {
						if (op16) {
							if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							body.i32Const(readU16());
							body.localSet(LOC.TMP_RES);
							if (m.isMem) body.emitAddr32(m, useFs);
							emitStoreRm16_32(m, LOC.TMP_RES);
						} else {
							if (cursor + 4 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							body.i32Const(readS32());
							body.localSet(LOC.TMP_RES);
							if (m.isMem) body.emitAddr32(m, useFs);
							emitStoreRm32FromLocal(m, LOC.TMP_RES);
						}
					} else {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						body.i32Const(readU8());
						body.localSet(LOC.TMP_RES);
						if (m.isMem) body.emitAddr32(m, useFs);
						emitStoreRm8_32(m, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// LEA r32/r16, m (0x8D)
				if (op === 0x8D) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m || !m.isMem) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					body.emitAddr32(m, false);
					if (op16) {
						body.emitWriteReg16FromLocal(m.reg, LOC.TMP_ADDR);
					} else {
						body.localGet(LOC.TMP_ADDR);
						body.regSet(m.reg);
					}
					instrCount++;
					continue;
				}

				// ALU r/m32, r32 (01,09,11,19,21,29,31,39) and r32, r/m32 (03,0B,13,1B,23,2B,33,3B) (+ 0x66 16-bit)
				if (op <= 0x3B && ((op & 7) === 1 || (op & 7) === 3)) {
					const m = decodeModRm32();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const aluOp = (op >> 3) & 7;
					const isMemDst = (op & 7) === 1;
					if ((hasLock && (!isMemDst || !m.isMem || aluOp === 7)) || (isMemDst && aluOp !== 7 && bailCsWrite(m.isMem))) {
						cursor = instrStartCursor; body.truncate(codeMark); break;
					}
					const width: 16 | 32 = op16 ? 16 : 32;
					if (isMemDst) {
						if (op16) {
							emitLoadRm16_32(m, useFs);
							body.localSet(LOC.TMP_A);
							body.emitReadReg16(m.reg);
						} else {
							emitLoadRm32(m, useFs);
							body.localSet(LOC.TMP_A);
							body.regGet(m.reg);
						}
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem && aluOp !== 7) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(aluOp, width);
						if (aluOp !== 7) {
							if (op16) emitStoreRm16_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
							else emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						}
					} else {
						if (op16) {
							body.emitReadReg16(m.reg);
							body.localSet(LOC.TMP_A);
							emitLoadRm16_32(m, useFs);
						} else {
							body.regGet(m.reg);
							body.localSet(LOC.TMP_A);
							emitLoadRm32(m, useFs);
						}
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, width);
						if (aluOp !== 7) {
							if (op16) {
								body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
							} else {
								body.localGet(LOC.TMP_RES);
								body.regSet(m.reg);
							}
						}
					}
					instrCount++;
					continue;
				}

				// ALU r/m8, r8 (00,08,10,18,20,28,30,38) and r8, r/m8 (02,0A,12,1A,22,2A,32,3A)
				if (op <= 0x3A && ((op & 7) === 0 || (op & 7) === 2)) {
					const m = decodeModRm32();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const aluOp = (op >> 3) & 7;
					const isMemDst = (op & 7) === 0;
					if ((hasLock && (!isMemDst || !m.isMem || aluOp === 7)) || (isMemDst && aluOp !== 7 && bailCsWrite(m.isMem))) {
						cursor = instrStartCursor; body.truncate(codeMark); break;
					}
					if (isMemDst) {
						emitLoadRm8_32(m, useFs);
						body.localSet(LOC.TMP_A);
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem && aluOp !== 7) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(aluOp, 8);
						if (aluOp !== 7) emitStoreRm8_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					} else {
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_A);
						emitLoadRm8_32(m, useFs);
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, 8);
						if (aluOp !== 7) body.emitWriteReg8FromLocal(m.reg, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// ALU EAX/AX, imm32/imm16 (05,0D,15,1D,25,2D,35,3D)
				if (op <= 0x3D && (op & 7) === 5) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const aluOp = (op >> 3) & 7;
					if (op16) {
						if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						body.emitReadReg16(0);
						body.localSet(LOC.TMP_A);
						body.i32Const(readU16());
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, 16);
						if (aluOp !== 7) body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
					} else {
						if (cursor + 4 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						body.regGet(0);
						body.localSet(LOC.TMP_A);
						body.i32Const(readS32());
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, 32);
						if (aluOp !== 7) {
							body.localGet(LOC.TMP_RES);
							body.regSet(0);
						}
					}
					instrCount++;
					continue;
				}

				// ALU AL, imm8 (04,0C,14,1C,24,2C,34,3C)
				if (op <= 0x3C && (op & 7) === 4) {
					if (hasLock || cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const aluOp = (op >> 3) & 7;
					body.emitReadReg8(0);
					body.localSet(LOC.TMP_A);
					body.i32Const(readU8());
					body.localSet(LOC.TMP_B);
					body.emitAlu(aluOp, 8);
					if (aluOp !== 7) body.emitWriteReg8FromLocal(0, LOC.TMP_RES);
					instrCount++;
					continue;
				}

				// ALU r/m32/16, imm32/16 (0x81) / ALU r/m32/16, imm8 sign-ext (0x83) / ALU r/m8, imm8 (0x80)
				if (op === 0x81 || op === 0x83 || op === 0x80) {
					const m = decodeModRm32();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if ((hasLock && (!m.isMem || m.reg === 7)) || (m.reg !== 7 && bailCsWrite(m.isMem))) {
						cursor = instrStartCursor; body.truncate(codeMark); break;
					}
					if (op === 0x80) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const imm = readU8();
						emitLoadRm8_32(m, useFs);
						body.localSet(LOC.TMP_A);
						body.i32Const(imm);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem && m.reg !== 7) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(m.reg, 8);
						if (m.reg !== 7) emitStoreRm8_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					} else if (op16) {
						const immBytes = op === 0x81 ? 2 : 1;
						if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const imm = op === 0x81 ? readU16() : (readS8() & 0xFFFF);
						emitLoadRm16_32(m, useFs);
						body.localSet(LOC.TMP_A);
						body.i32Const(imm);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem && m.reg !== 7) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(m.reg, 16);
						if (m.reg !== 7) emitStoreRm16_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					} else {
						const immBytes = op === 0x81 ? 4 : 1;
						if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const imm = op === 0x81 ? readS32() : readS8();
						emitLoadRm32(m, useFs);
						body.localSet(LOC.TMP_A);
						body.i32Const(imm);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem && m.reg !== 7) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(m.reg, 32);
						if (m.reg !== 7) emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					}
					instrCount++;
					continue;
				}

				// TEST r/m8, r8 (0x84) / TEST r/m32/16, r32/16 (0x85)
				if (op === 0x84 || op === 0x85) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0x84) {
						emitLoadRm8_32(m, useFs);
						body.emitReadReg8(m.reg);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 8);
					} else if (op16) {
						emitLoadRm16_32(m, useFs);
						body.emitReadReg16(m.reg);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 16);
					} else {
						emitLoadRm32(m, useFs);
						body.regGet(m.reg);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 32);
					}
					instrCount++;
					continue;
				}

				// TEST AL, imm8 (0xA8) / TEST EAX/AX, imm32/imm16 (0xA9)
				if (op === 0xA8 || op === 0xA9) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0xA8) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						body.emitReadReg8(0);
						body.i32Const(readU8());
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 8);
					} else if (op16) {
						if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						body.emitReadReg16(0);
						body.i32Const(readU16());
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 16);
					} else {
						if (cursor + 4 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						body.regGet(0);
						body.i32Const(readS32());
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 32);
					}
					instrCount++;
					continue;
				}

				// INC r32/r16 (40..47) / DEC r32/r16 (48..4F)
				if (op >= 0x40 && op <= 0x4F) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const r = op & 7;
					const isDec = op >= 0x48;
					if (op16) {
						body.emitReadReg16(r);
						body.localSet(LOC.TMP_A);
						body.i32Const(1);
						body.localSet(LOC.TMP_B);
						body.localGet(LOC.TMP_A);
						body.i32Const(1);
						body.op(isDec ? WASM.I32_SUB : WASM.I32_ADD);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg16FromLocal(r, LOC.TMP_RES);
						if (isDec) body.emitSubFlags(16, false, true);
						else body.emitAddFlags(16, false, true);
					} else {
						body.regGet(r);
						body.localSet(LOC.TMP_A);
						body.i32Const(1);
						body.localSet(LOC.TMP_B);
						body.localGet(LOC.TMP_A);
						body.i32Const(1);
						body.op(isDec ? WASM.I32_SUB : WASM.I32_ADD);
						body.localTee(LOC.TMP_RES);
						body.regSet(r);
						if (isDec) body.emitSubFlags(32, false, true);
						else body.emitAddFlags(32, false, true);
					}
					instrCount++;
					continue;
				}

				// PUSH r32/r16 (50..57) / POP r32/r16 (58..5F)
				if (op >= 0x50 && op <= 0x57) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const r = op & 7;
					const sz = op16 ? 2 : 4;
					body.regGet(4); // ESP
					body.i32Const(sz);
					body.op(WASM.I32_SUB);
					body.localTee(LOC.TMP_ADDR);
					if (op16) {
						body.emitReadReg16(r);
						emitMemStore(2, LOC.EFLAGS);
					} else {
						body.regGet(r);
						emitMemStore(4, LOC.EFLAGS);
					}
					body.localGet(LOC.TMP_ADDR);
					body.regSet(4);
					instrCount++;
					continue;
				}
				if (op >= 0x58 && op <= 0x5F) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const r = op & 7;
					const sz = op16 ? 2 : 4;
					body.regGet(4);
					emitMemLoad(op16 ? 2 : 4);
					body.localSet(LOC.TMP_RES);
					body.regGet(4);
					body.i32Const(sz);
					body.op(WASM.I32_ADD);
					body.regSet(4);
					if (op16) {
						body.emitWriteReg16FromLocal(r, LOC.TMP_RES);
					} else {
						body.localGet(LOC.TMP_RES);
						body.regSet(r);
					}
					instrCount++;
					continue;
				}

				// PUSH imm32/imm16 (0x68) / PUSH imm8 (0x6A)
				if (op === 0x68 || op === 0x6A) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const immBytes = op === 0x68 ? (op16 ? 2 : 4) : 1;
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const imm = op === 0x68 ? (op16 ? readU16() : readS32()) : (op16 ? (readS8() & 0xFFFF) : readS8());
					const sz = op16 ? 2 : 4;
					body.regGet(4);
					body.i32Const(sz);
					body.op(WASM.I32_SUB);
					body.localTee(LOC.TMP_ADDR);
					body.i32Const(imm);
					emitMemStore(op16 ? 2 : 4, LOC.EFLAGS);
					body.localGet(LOC.TMP_ADDR);
					body.regSet(4);
					instrCount++;
					continue;
				}

				// XCHG EAX/AX, r32/r16 (91..97)
				if (op >= 0x91 && op <= 0x97) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const r = op & 7;
					if (op16) {
						body.emitReadReg16(0);
						body.localSet(LOC.TMP_A);
						body.emitReadReg16(r);
						body.localSet(LOC.TMP_B);
						body.emitWriteReg16FromLocal(0, LOC.TMP_B);
						body.emitWriteReg16FromLocal(r, LOC.TMP_A);
					} else {
						body.regGet(0);
						body.localSet(LOC.TMP_A);
						body.regGet(r);
						body.regSet(0);
						body.localGet(LOC.TMP_A);
						body.regSet(r);
					}
					instrCount++;
					continue;
				}

				// ROL/ROR/SHL/SHR/SAR r/m8 by imm8 (0xC0), 1 (0xD0), CL (0xD2)
				if (op === 0xC0 || op === 0xD0 || op === 0xD2) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m || m.reg === 2 || m.reg === 3 || bailCsWrite(m.isMem)) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					let imm = 1;
					if (op === 0xC0) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						imm = readU8();
					}
					emitLoadRm8_32(m, useFs);
					body.localSet(LOC.TMP_A);
					if (op === 0xD2) body.emitReadReg8(1); // CL
					else body.i32Const(imm);
					body.localSet(LOC.TMP_B);
					if (isPaged && m.isMem) {
						body.localGet(LOC.EFLAGS);
						body.localSet(LOC.SAVED_EFLAGS);
					}
					body.emitShift8(m.reg);
					emitStoreRm8_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					instrCount++;
					continue;
				}

				// ROL/ROR/RCL/RCR/SHL/SHR/SAR r/m32 (or 66 r/m16) by imm8 (0xC1), 1 (0xD1), CL (0xD3)
				if (op === 0xC1 || op === 0xD1 || op === 0xD3) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m || (op16 && (m.reg === 2 || m.reg === 3)) || bailCsWrite(m.isMem)) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					let imm = 1;
					if (op === 0xC1) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						imm = readU8();
					}
					if (op16) emitLoadRm16_32(m, useFs);
					else emitLoadRm32(m, useFs);
					body.localSet(LOC.TMP_A);
					if (op === 0xD3) {
						body.emitReadReg8(1); // CL
					} else {
						body.i32Const(imm);
					}
					body.localSet(LOC.TMP_B);
					if (isPaged && m.isMem) {
						body.localGet(LOC.EFLAGS);
						body.localSet(LOC.SAVED_EFLAGS);
					}
					if (op16) {
						body.emitShift16(m.reg);
						emitStoreRm16_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					} else {
						body.emitShift32(m.reg);
						emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					}
					instrCount++;
					continue;
				}

				// CWDE / CBW (0x98) and CDQ / CWD (0x99)
				if (op === 0x98) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op16) {
						body.emitReadReg8(0); // AL
						body.i32Const(24);
						body.op(WASM.I32_SHL);
						body.i32Const(24);
						body.op(WASM.I32_SHR_S);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
					} else {
						body.emitReadReg16(0); // AX
						body.i32Const(16);
						body.op(WASM.I32_SHL);
						body.i32Const(16);
						body.op(WASM.I32_SHR_S);
						body.regSet(0);
					}
					instrCount++;
					continue;
				}
				if (op === 0x99) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op16) {
						body.emitReadReg16(0);
						body.i32Const(16);
						body.op(WASM.I32_SHL);
						body.i32Const(31);
						body.op(WASM.I32_SHR_S);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg16FromLocal(2, LOC.TMP_RES);
					} else {
						body.regGet(0);
						body.i32Const(31);
						body.op(WASM.I32_SHR_S);
						body.regSet(2);
					}
					instrCount++;
					continue;
				}

				// LEAVE (0xC9)
				if (op === 0xC9) {
					if (hasLock || op16) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					body.regGet(5); // EBP
					emitMemLoad(4);
					body.localSet(LOC.TMP_RES);
					body.regGet(5);
					body.i32Const(4);
					body.op(WASM.I32_ADD);
					body.regSet(4); // ESP = EBP + 4
					body.localGet(LOC.TMP_RES);
					body.regSet(5); // EBP = popped
					instrCount++;
					continue;
				}

				// IMUL r32, r/m32, imm8 (0x6B) / imm32 (0x69)
				if (op === 0x6B || op === 0x69) {
					if (hasLock || op16) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const immBytes = op === 0x6B ? 1 : 4;
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const imm = op === 0x6B ? readS8() : readS32();
					emitLoadRm32(m, useFs);
					body.localTee(LOC.TMP_A);
					body.i32Const(imm);
					body.op(WASM.I32_MUL);
					body.localTee(LOC.TMP_RES);
					body.regSet(m.reg);
					// CF = OF = (i64(a) * i64(imm) !== i64(res))
					body.localGet(LOC.TMP_A);
					body.op(WASM.I64_EXTEND_I32_S);
					body.i32Const(imm);
					body.op(WASM.I64_EXTEND_I32_S);
					body.op(WASM.I64_MUL);
					body.localGet(LOC.TMP_RES);
					body.op(WASM.I64_EXTEND_I32_S);
					body.op(WASM.I64_NE);
					body.localSet(LOC.TMP_SCRATCH);
					body.localGet(LOC.EFLAGS);
					body.i32Const(~(FLAG_CF | FLAG_OF));
					body.op(WASM.I32_AND);
					body.localGet(LOC.TMP_SCRATCH);
					body.op(WASM.I32_OR);
					body.localGet(LOC.TMP_SCRATCH);
					body.i32Const(11);
					body.op(WASM.I32_SHL);
					body.op(WASM.I32_OR);
					body.localSet(LOC.EFLAGS);
					instrCount++;
					continue;
				}

				// Group 3 byte (0xF6): /0,/1 TEST, /2 NOT, /3 NEG, /4 MUL, /5 IMUL, /6 DIV, /7 IDIV
				if (op === 0xF6) {
					const m = decodeModRm32();
					if (!m || (hasLock && (!m.isMem || (m.reg !== 2 && m.reg !== 3))) || ((m.reg === 2 || m.reg === 3) && bailCsWrite(m.isMem))) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					if (m.reg === 0 || m.reg === 1) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const imm = readU8();
						emitLoadRm8_32(m, useFs);
						body.i32Const(imm);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 8);
					} else if (m.reg === 2) {
						emitLoadRm8_32(m, useFs);
						body.i32Const(0xFF);
						body.op(WASM.I32_XOR);
						body.localSet(LOC.TMP_RES);
						emitStoreRm8_32(m, LOC.TMP_RES);
					} else if (m.reg === 3) {
						body.i32Const(0);
						body.localSet(LOC.TMP_A);
						emitLoadRm8_32(m, useFs);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(5, 8); // 0 - val
						emitStoreRm8_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					} else if (m.reg === 4 || m.reg === 5) {
						// MUL (/4) / IMUL (/5) 8-bit: AX = AL * r/m8
						const isSigned = m.reg === 5;
						emitLoadRm8_32(m, useFs);
						if (isSigned) {
							body.i32Const(24);
							body.op(WASM.I32_SHL);
							body.i32Const(24);
							body.op(WASM.I32_SHR_S);
						}
						body.localSet(LOC.TMP_B);
						body.emitReadReg8(0);
						if (isSigned) {
							body.i32Const(24);
							body.op(WASM.I32_SHL);
							body.i32Const(24);
							body.op(WASM.I32_SHR_S);
						}
						body.localGet(LOC.TMP_B);
						body.op(WASM.I32_MUL);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
						if (isSigned) {
							body.localGet(LOC.TMP_RES);
							body.i32Const(24);
							body.op(WASM.I32_SHL);
							body.i32Const(24);
							body.op(WASM.I32_SHR_S);
							body.localGet(LOC.TMP_RES);
							body.op(WASM.I32_NE);
						} else {
							body.localGet(LOC.TMP_RES);
							body.i32Const(8);
							body.op(WASM.I32_SHR_U);
							body.i32Const(0);
							body.op(WASM.I32_NE);
						}
						body.localSet(LOC.TMP_SCRATCH);
						body.localGet(LOC.EFLAGS);
						body.i32Const(~(FLAG_CF | FLAG_OF));
						body.op(WASM.I32_AND);
						body.localGet(LOC.TMP_SCRATCH);
						body.op(WASM.I32_OR);
						body.localGet(LOC.TMP_SCRATCH);
						body.i32Const(11);
						body.op(WASM.I32_SHL);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);
					} else {
						// DIV (/6) / IDIV (/7) 8-bit: AL = AX / r/m8, AH = AX % r/m8
						const isSigned = m.reg === 7;
						emitLoadRm8_32(m, useFs);
						if (isSigned) {
							body.i32Const(24);
							body.op(WASM.I32_SHL);
							body.i32Const(24);
							body.op(WASM.I32_SHR_S);
						}
						body.localTee(LOC.TMP_B);
						body.op(WASM.I32_EQZ);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.emitSpillState(LOC.EFLAGS, currentInstrEip);
						body.i32Const(0);
						body.i32Const(0);
						body.call(IMP.RAISE_EXC);
						body.op(WASM.END);

						body.emitReadReg16(0); // AX
						if (isSigned) {
							body.i32Const(16);
							body.op(WASM.I32_SHL);
							body.i32Const(16);
							body.op(WASM.I32_SHR_S);
						}
						body.localSet(LOC.TMP_A);

						if (isSigned) {
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_DIV_S);
							body.localTee(LOC.TMP_RES);
							body.i32Const(-128);
							body.op(WASM.I32_LT_S);
							body.localGet(LOC.TMP_RES);
							body.i32Const(127);
							body.op(WASM.I32_GT_S);
							body.op(WASM.I32_OR);
						} else {
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_DIV_U);
							body.localTee(LOC.TMP_RES);
							body.i32Const(0xFF);
							body.op(WASM.I32_GT_U);
						}
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.emitSpillState(LOC.EFLAGS, currentInstrEip);
						body.i32Const(0);
						body.i32Const(0);
						body.call(IMP.RAISE_EXC);
						body.op(WASM.END);

						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(isSigned ? WASM.I32_REM_S : WASM.I32_REM_U);
						body.i32Const(0xFF);
						body.op(WASM.I32_AND);
						body.i32Const(8);
						body.op(WASM.I32_SHL);
						body.localGet(LOC.TMP_RES);
						body.i32Const(0xFF);
						body.op(WASM.I32_AND);
						body.op(WASM.I32_OR);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// Group 4 byte (0xFE): /0 INC r/m8; /1 DEC r/m8; or direct WASM HRT trap 0xFE 0x38 0xC0 (CB_GUEST_HLE)
				if (op === 0xFE) {
					if (
						!hasLock &&
						!op16 &&
						!useFs &&
						cursor + 2 <= maxBytes &&
						codeBuf[codeBase + cursor] === 0x38 &&
						codeBuf[codeBase + cursor + 1] === CB_GUEST_HLE
					) {
						if (usesXmm) {
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						cursor += 2;
						hadHleCall = true;
						body.readRegsMask = 0xFF;
						body.dirtyRegsMask = 0xFF;
						body.readEflags = true;
						body.dirtyEflags = true;
						const trapEip = (startEip + instrStartCursor) >>> 0;
						const nextEip = (startEip + cursor) >>> 0;
						body.emitSpillState(LOC.EFLAGS, trapEip);
						body.i32Const(nextEip | 0);
						body.call(IMP.HLE_CALL);
						body.op(WASM.I32_EQZ);
						body.op(WASM.IF);
						body.op(WASM.BLOCK_VOID);
						for (let r = 0; r < 8; r++) {
							body.i32LoadState(r * 4);
							body.localSet(REG_BASE + r);
						}
						body.i32LoadState(STATE_OFF.EFLAGS);
						body.localSet(LOC.EFLAGS);
						body.i32LoadState(STATE_OFF.NEXT_EIP);
						body.localSet(LOC.NEXT_EIP);
						body.op(WASM.ELSE);
						body.i32Const(trapEip | 0);
						body.localSet(LOC.NEXT_EIP);
						body.op(WASM.END);
						instrCount++;
						terminated = true;
						break;
					}
					const m = decodeModRm32();
					if (!m || (m.reg !== 0 && m.reg !== 1) || (hasLock && !m.isMem) || bailCsWrite(m.isMem)) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					const isDec = m.reg === 1;
					emitLoadRm8_32(m, useFs);
					body.localSet(LOC.TMP_A);
					body.i32Const(1);
					body.localSet(LOC.TMP_B);
					if (isPaged && m.isMem) {
						body.localGet(LOC.EFLAGS);
						body.localSet(LOC.SAVED_EFLAGS);
					}
					body.localGet(LOC.TMP_A);
					body.i32Const(1);
					body.op(isDec ? WASM.I32_SUB : WASM.I32_ADD);
					body.localTee(LOC.TMP_SCRATCH);
					body.i32Const(0xFF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.TMP_RES);
					if (isDec) body.emitSubFlags(8, false, true);
					else body.emitAddFlags(8, false, true);
					emitStoreRm8_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					instrCount++;
					continue;
				}

				// Group 3 (0xF7): /0,/1 TEST, /2 NOT, /3 NEG, /4 MUL, /5 IMUL, /6 DIV, /7 IDIV (32-bit and 66 16-bit)
				if (op === 0xF7) {
					const m = decodeModRm32();
					if (!m || (hasLock && (!m.isMem || (m.reg !== 2 && m.reg !== 3))) || ((m.reg === 2 || m.reg === 3) && bailCsWrite(m.isMem))) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					if (m.reg === 0 || m.reg === 1) {
						const immBytes = op16 ? 2 : 4;
						if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const imm = op16 ? readU16() : readS32();
						if (op16) emitLoadRm16_32(m, useFs);
						else emitLoadRm32(m, useFs);
						body.i32Const(imm);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, op16 ? 16 : 32);
					} else if (m.reg === 2) {
						if (op16) {
							emitLoadRm16_32(m, useFs);
							body.i32Const(0xFFFF);
							body.op(WASM.I32_XOR);
							body.localSet(LOC.TMP_RES);
							emitStoreRm16_32(m, LOC.TMP_RES);
						} else {
							emitLoadRm32(m, useFs);
							body.i32Const(-1);
							body.op(WASM.I32_XOR);
							body.localSet(LOC.TMP_RES);
							emitStoreRm32FromLocal(m, LOC.TMP_RES);
						}
					} else if (m.reg === 3) {
						body.i32Const(0);
						body.localSet(LOC.TMP_A);
						if (op16) emitLoadRm16_32(m, useFs);
						else emitLoadRm32(m, useFs);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(5, op16 ? 16 : 32); // 0 - val
						if (op16) emitStoreRm16_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						else emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					} else if (m.reg === 4 || m.reg === 5) {
						// MUL (/4) / IMUL (/5)
						const isSigned = m.reg === 5;
						if (op16) {
							emitLoadRm16_32(m, useFs);
							if (isSigned) {
								body.i32Const(16);
								body.op(WASM.I32_SHL);
								body.i32Const(16);
								body.op(WASM.I32_SHR_S);
							}
							body.localSet(LOC.TMP_B);
							body.emitReadReg16(0);
							if (isSigned) {
								body.i32Const(16);
								body.op(WASM.I32_SHL);
								body.i32Const(16);
								body.op(WASM.I32_SHR_S);
							}
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_MUL);
							body.localTee(LOC.TMP_A);
							body.i32Const(0xFFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_RES);
							body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
							body.localGet(LOC.TMP_A);
							body.i32Const(16);
							body.op(WASM.I32_SHR_U);
							body.i32Const(0xFFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_C);
							body.emitWriteReg16FromLocal(2, LOC.TMP_C);
							if (isSigned) {
								body.localGet(LOC.TMP_RES);
								body.i32Const(16);
								body.op(WASM.I32_SHL);
								body.i32Const(16);
								body.op(WASM.I32_SHR_S);
								body.localGet(LOC.TMP_A);
								body.op(WASM.I32_NE);
							} else {
								body.localGet(LOC.TMP_C);
								body.i32Const(0);
								body.op(WASM.I32_NE);
							}
							body.localSet(LOC.TMP_SCRATCH);
						} else {
							emitLoadRm32(m, useFs);
							body.op(isSigned ? WASM.I64_EXTEND_I32_S : WASM.I64_EXTEND_I32_U);
							body.regGet(0);
							body.op(isSigned ? WASM.I64_EXTEND_I32_S : WASM.I64_EXTEND_I32_U);
							body.op(WASM.I64_MUL);
							body.localTee(LOC.TMP_I64_A);
							body.op(WASM.I32_WRAP_I64);
							body.localTee(LOC.TMP_RES);
							body.regSet(0); // EAX
							body.localGet(LOC.TMP_I64_A);
							body.i64Const(32);
							body.op(WASM.I64_SHR_U);
							body.op(WASM.I32_WRAP_I64);
							body.localTee(LOC.TMP_C);
							body.regSet(2); // EDX
							if (isSigned) {
								body.localGet(LOC.TMP_RES);
								body.op(WASM.I64_EXTEND_I32_S);
								body.localGet(LOC.TMP_I64_A);
								body.op(WASM.I64_NE);
							} else {
								body.localGet(LOC.TMP_C);
								body.i32Const(0);
								body.op(WASM.I32_NE);
							}
							body.localSet(LOC.TMP_SCRATCH);
						}
						body.localGet(LOC.EFLAGS);
						body.i32Const(~(FLAG_CF | FLAG_OF));
						body.op(WASM.I32_AND);
						body.localGet(LOC.TMP_SCRATCH);
						body.op(WASM.I32_OR);
						body.localGet(LOC.TMP_SCRATCH);
						body.i32Const(11);
						body.op(WASM.I32_SHL);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);
					} else {
						// DIV (/6) / IDIV (/7)
						const isSigned = m.reg === 7;
						if (op16) {
							emitLoadRm16_32(m, useFs);
							if (isSigned) {
								body.i32Const(16);
								body.op(WASM.I32_SHL);
								body.i32Const(16);
								body.op(WASM.I32_SHR_S);
							}
							body.localTee(LOC.TMP_B);
							body.op(WASM.I32_EQZ);
							body.ifHint(WASM.BLOCK_VOID, 0);
							body.emitSpillState(LOC.EFLAGS, currentInstrEip);
							body.i32Const(0);
							body.i32Const(0);
							body.call(IMP.RAISE_EXC);
							body.op(WASM.END);

							// num = (DX << 16) | AX
							body.emitReadReg16(2);
							body.i32Const(16);
							body.op(WASM.I32_SHL);
							body.emitReadReg16(0);
							body.op(WASM.I32_OR);
							body.localSet(LOC.TMP_A);

							if (isSigned) {
								// Guard INT32_MIN / -1
								body.localGet(LOC.TMP_A);
								body.i32Const(-2147483648);
								body.op(WASM.I32_EQ);
								body.localGet(LOC.TMP_B);
								body.i32Const(-1);
								body.op(WASM.I32_EQ);
								body.op(WASM.I32_AND);
								body.ifHint(WASM.BLOCK_VOID, 0);
								body.emitSpillState(LOC.EFLAGS, currentInstrEip);
								body.i32Const(0);
								body.i32Const(0);
								body.call(IMP.RAISE_EXC);
								body.op(WASM.END);

								body.localGet(LOC.TMP_A);
								body.localGet(LOC.TMP_B);
								body.op(WASM.I32_DIV_S);
								body.localTee(LOC.TMP_RES);
								body.i32Const(-32768);
								body.op(WASM.I32_LT_S);
								body.localGet(LOC.TMP_RES);
								body.i32Const(32767);
								body.op(WASM.I32_GT_S);
								body.op(WASM.I32_OR);
							} else {
								body.localGet(LOC.TMP_A);
								body.localGet(LOC.TMP_B);
								body.op(WASM.I32_DIV_U);
								body.localTee(LOC.TMP_RES);
								body.i32Const(0xFFFF);
								body.op(WASM.I32_GT_U);
							}
							body.ifHint(WASM.BLOCK_VOID, 0);
							body.emitSpillState(LOC.EFLAGS, currentInstrEip);
							body.i32Const(0);
							body.i32Const(0);
							body.call(IMP.RAISE_EXC);
							body.op(WASM.END);

							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.op(isSigned ? WASM.I32_REM_S : WASM.I32_REM_U);
							body.i32Const(0xFFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_C);
							body.localGet(LOC.TMP_RES);
							body.i32Const(0xFFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_RES);
							body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
							body.emitWriteReg16FromLocal(2, LOC.TMP_C);
						} else {
							emitLoadRm32(m, useFs);
							body.localTee(LOC.TMP_B);
							body.op(WASM.I32_EQZ);
							body.ifHint(WASM.BLOCK_VOID, 0);
							body.emitSpillState(LOC.EFLAGS, currentInstrEip);
							body.i32Const(0);
							body.i32Const(0);
							body.call(IMP.RAISE_EXC);
							body.op(WASM.END);

							// TMP_I64_A = (i64(EDX) << 32) | i64_u(EAX)
							body.regGet(2);
							body.op(isSigned ? WASM.I64_EXTEND_I32_S : WASM.I64_EXTEND_I32_U);
							body.i64Const(32);
							body.op(WASM.I64_SHL);
							body.regGet(0);
							body.op(WASM.I64_EXTEND_I32_U);
							body.op(WASM.I64_OR);
							body.localSet(LOC.TMP_I64_A);

							body.localGet(LOC.TMP_B);
							body.op(isSigned ? WASM.I64_EXTEND_I32_S : WASM.I64_EXTEND_I32_U);
							body.localSet(LOC.TMP_I64_B);

							if (isSigned) {
								// Guard INT64_MIN / -1
								body.localGet(LOC.TMP_B);
								body.i32Const(-1);
								body.op(WASM.I32_EQ);
								body.regGet(2);
								body.i32Const(-2147483648);
								body.op(WASM.I32_EQ);
								body.op(WASM.I32_AND);
								body.regGet(0);
								body.op(WASM.I32_EQZ);
								body.op(WASM.I32_AND);
								body.ifHint(WASM.BLOCK_VOID, 0);
								body.emitSpillState(LOC.EFLAGS, currentInstrEip);
								body.i32Const(0);
								body.i32Const(0);
								body.call(IMP.RAISE_EXC);
								body.op(WASM.END);
							}

							// Compute remainder first while TMP_I64_A still holds dividend.
							body.localGet(LOC.TMP_I64_A);
							body.localGet(LOC.TMP_I64_B);
							body.op(isSigned ? WASM.I64_REM_S : WASM.I64_REM_U);
							body.op(WASM.I32_WRAP_I64);
							body.localSet(LOC.TMP_C);

							// Compute 64-bit quotient and verify it fits in 32-bit signed/unsigned range.
							body.localGet(LOC.TMP_I64_A);
							body.localGet(LOC.TMP_I64_B);
							body.op(isSigned ? WASM.I64_DIV_S : WASM.I64_DIV_U);
							body.localTee(LOC.TMP_I64_A);
							body.op(WASM.I32_WRAP_I64);
							body.localTee(LOC.TMP_RES);
							body.op(isSigned ? WASM.I64_EXTEND_I32_S : WASM.I64_EXTEND_I32_U);
							body.localGet(LOC.TMP_I64_A);
							body.op(WASM.I64_NE);
							body.ifHint(WASM.BLOCK_VOID, 0);
							body.emitSpillState(LOC.EFLAGS, currentInstrEip);
							body.i32Const(0);
							body.i32Const(0);
							body.call(IMP.RAISE_EXC);
							body.op(WASM.END);

							body.localGet(LOC.TMP_RES);
							body.regSet(0); // EAX = quotient
							body.localGet(LOC.TMP_C);
							body.regSet(2); // EDX = remainder
						}
					}
					instrCount++;
					continue;
				}

				// Group 5 (0xFF): /0 INC r/m32/16, /1 DEC r/m32/16, /2 CALL r/m32, /4 JMP r/m32, /6 PUSH r/m32/16
				if (op === 0xFF) {
					const m = decodeModRm32();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (m.reg === 0 || m.reg === 1) {
						if ((hasLock && !m.isMem) || bailCsWrite(m.isMem)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const isDec = m.reg === 1;
						if (op16) emitLoadRm16_32(m, useFs);
						else emitLoadRm32(m, useFs);
						body.localSet(LOC.TMP_A);
						body.i32Const(1);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.localGet(LOC.TMP_A);
						body.i32Const(1);
						body.op(isDec ? WASM.I32_SUB : WASM.I32_ADD);
						if (op16) {
							body.localTee(LOC.TMP_SCRATCH);
							body.i32Const(0xFFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_RES);
							if (isDec) body.emitSubFlags(16, false, true);
							else body.emitAddFlags(16, false, true);
							emitStoreRm16_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						} else {
							body.localSet(LOC.TMP_RES);
							if (isDec) body.emitSubFlags(32, false, true);
							else body.emitAddFlags(32, false, true);
							emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						}
						instrCount++;
						continue;
					}
					if (m.reg === 2 && !op16) {
						// Indirect CALL r/m32 (terminator) - common for Win32 IAT thunks (FF 15 ...)
						if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const retEip = (startEip + cursor) >>> 0;
						if (outTargets) outTargets.push(retEip);
						emitLoadRm32(m, useFs);
						body.localSet(LOC.NEXT_EIP);
						body.regGet(4);
						body.i32Const(4);
						body.op(WASM.I32_SUB);
						body.localTee(LOC.TMP_ADDR);
						body.i32Const(retEip | 0);
						emitMemStore(4, LOC.EFLAGS);
						body.localGet(LOC.TMP_ADDR);
						body.regSet(4);
						instrCount++;
						terminated = true;
						break;
					}
					if (m.reg === 4 && !op16) {
						// Indirect JMP r/m32 (terminator) - common for Win32 IAT thunks (FF 25 ...)
						if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						emitLoadRm32(m, useFs);
						body.localSet(LOC.NEXT_EIP);
						instrCount++;
						terminated = true;
						break;
					}
					if (m.reg === 6) {
						// PUSH r/m32/16
						if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						if (op16) emitLoadRm16_32(m, useFs);
						else emitLoadRm32(m, useFs);
						body.localSet(LOC.TMP_RES);
						const step: 2 | 4 = op16 ? 2 : 4;
						body.regGet(4);
						body.i32Const(step);
						body.op(WASM.I32_SUB);
						body.localTee(LOC.TMP_ADDR);
						body.localGet(LOC.TMP_RES);
						emitMemStore(step, LOC.EFLAGS);
						body.localGet(LOC.TMP_ADDR);
						body.regSet(4);
						instrCount++;
						continue;
					}
					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}

				// 2-byte opcodes (0x0F ...)
				if (op === 0x0F) {
					if (cursor >= maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const op2 = readU8();
					if (
						repPrefix !== 0 &&
						!(
							!op16 &&
							(
								(repPrefix === 0xF3 && (
									op2 === 0x10 || op2 === 0x11 || op2 === 0x12 || op2 === 0x16 ||
									op2 === 0x2A || op2 === 0x2C || op2 === 0x2D ||
									op2 === 0x51 || op2 === 0x58 || op2 === 0x59 || op2 === 0x5A ||
									op2 === 0x5C || op2 === 0x5D || op2 === 0x5E || op2 === 0x5F ||
									op2 === 0x6F || op2 === 0x70 || op2 === 0x7E || op2 === 0x7F ||
									op2 === 0xC2
								)) ||
								(repPrefix === 0xF2 && (
									op2 === 0x10 || op2 === 0x11 || op2 === 0x12 ||
									op2 === 0x2A || op2 === 0x2C || op2 === 0x2D ||
									op2 === 0x51 || op2 === 0x58 || op2 === 0x59 || op2 === 0x5A ||
									op2 === 0x5C || op2 === 0x5D || op2 === 0x5E || op2 === 0x5F ||
									op2 === 0x70 || op2 === 0xC2 || op2 === 0xF0
								))
							)
						)
					) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}

					// Multi-byte NOP / PREFETCH (0F 18 .. 0F 1F)
					if (op2 >= 0x18 && op2 <= 0x1F && !hasLock && repPrefix === 0) {
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						instrCount++;
						continue;
					}

					// RDTSC (0F 31)
					if (op2 === 0x31 && !hasLock && !op16 && repPrefix === 0) {
						hadRdtsc = true;
						body.i32Const(0);
						body.i32LoadMem(WASM.I64_LOAD, 0x03, stateBase + STATE_OFF.CYCLES_LO);
						body.localGet(LOC.ITERS);
						body.i32Const(instrCount + 1);
						body.op(WASM.I32_ADD);
						body.op(WASM.I64_EXTEND_I32_U);
						body.op(WASM.I64_ADD);
						body.localTee(LOC.TMP_I64_A);
						body.op(WASM.I32_WRAP_I64);
						body.regSet(0); // EAX
						body.localGet(LOC.TMP_I64_A);
						body.i64Const(32);
						body.op(WASM.I64_SHR_U);
						body.op(WASM.I32_WRAP_I64);
						body.regSet(2); // EDX
						instrCount++;
						continue;
					}

					// POP FS (0F A1, CPL=0, 32-bit) same-selector fast path.
					if (op2 === 0xA1 && !isUser && !op16 && !hasLock) {
						emitReadSreg(SREG_FS);
						body.regGet(4);
						emitMemLoad(4);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localGet(LOC.TMP_RES);
						body.op(WASM.I32_NE);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.emitBailAt(currentInstrEip);
						sideExits++;
						body.op(WASM.END);
						body.regGet(4);
						body.i32Const(4);
						body.op(WASM.I32_ADD);
						body.regSet(4);
						instrCount++;
						continue;
					}

					// PUSH FS (0F A0) / PUSH GS (0F A8)
					if (op2 === 0xA0 || op2 === 0xA8) {
						if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						emitReadSreg(op2 === 0xA0 ? 4 : 5);
						const step: 2 | 4 = op16 ? 2 : 4;
						body.regGet(4);
						body.i32Const(step);
						body.op(WASM.I32_SUB);
						body.localTee(LOC.TMP_ADDR);
						body.localGet(LOC.TMP_RES);
						emitMemStore(step, LOC.EFLAGS);
						body.localGet(LOC.TMP_ADDR);
						body.regSet(4);
						instrCount++;
						continue;
					}

					// CMOVcc r32/r16, r/m32/16 (0F 40..4F)
					if (op2 >= 0x40 && op2 <= 0x4F) {
						if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						if (op16) {
							emitLoadRm16_32(m, useFs);
							body.emitReadReg16(m.reg);
							body.emitCond(op2 & 0x0F);
							body.op(WASM.SELECT);
							body.localSet(LOC.TMP_RES);
							body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
						} else {
							emitLoadRm32(m, useFs);
							body.regGet(m.reg);
							body.emitCond(op2 & 0x0F);
							body.op(WASM.SELECT);
							body.regSet(m.reg);
						}
						instrCount++;
						continue;
					}

					// BSF r32/r16, r/m32/16 (0F BC) / BSR r32/r16, r/m32/16 (0F BD)
					if (op2 === 0xBC || op2 === 0xBD) {
						if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						if (op16) emitLoadRm16_32(m, useFs);
						else emitLoadRm32(m, useFs);
						body.localTee(LOC.TMP_A);
						body.op(WASM.I32_EQZ);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.localGet(LOC.EFLAGS);
						body.i32Const(FLAG_ZF);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);
						body.op(WASM.ELSE);
						body.localGet(LOC.EFLAGS);
						body.i32Const(~FLAG_ZF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.EFLAGS);
						if (op2 === 0xBC) {
							body.localGet(LOC.TMP_A);
							body.op(WASM.I32_CTZ);
						} else {
							body.i32Const(31);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I32_CLZ);
							body.op(WASM.I32_SUB);
						}
						if (op16) {
							body.localSet(LOC.TMP_RES);
							body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
						} else {
							body.regSet(m.reg);
						}
						body.op(WASM.END);
						instrCount++;
						continue;
					}

					// BT (0F A3), BTS (0F AB), BTR (0F B3), BTC (0F BB), and Group 8 (0F BA /4../7)
					if (op2 === 0xA3 || op2 === 0xAB || op2 === 0xB3 || op2 === 0xBB || op2 === 0xBA) {
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const isImm = op2 === 0xBA;
						const btMode = isImm ? (m.reg - 4) : (op2 === 0xA3 ? 0 : op2 === 0xAB ? 1 : op2 === 0xB3 ? 2 : 3);
						if (btMode < 0 || btMode > 3 || (hasLock && (!m.isMem || btMode === 0)) || (btMode !== 0 && bailCsWrite(m.isMem))) {
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						let immBit = 0;
						if (isImm) {
							if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							immBit = readU8() & (op16 ? 15 : 31);
						}
						// Compute target address (for mem) and bit mask (1 << bitIdx) in LOC.TMP_B
						if (!m.isMem) {
							if (isImm) {
								body.i32Const((1 << immBit) | 0);
								body.localSet(LOC.TMP_B);
							} else {
								body.i32Const(1);
								if (op16) {
									body.emitReadReg16(m.reg);
									body.i32Const(15);
									body.op(WASM.I32_AND);
								} else {
									body.regGet(m.reg);
									body.i32Const(31);
									body.op(WASM.I32_AND);
								}
								body.op(WASM.I32_SHL);
								body.localSet(LOC.TMP_B);
							}
							if (op16) body.emitReadReg16(m.rm);
							else body.regGet(m.rm);
							body.localSet(LOC.TMP_A);
						} else {
							body.emitAddr32(m, useFs);
							if (isImm) {
								body.i32Const((1 << immBit) | 0);
								body.localSet(LOC.TMP_B);
							} else {
								if (op16) {
									body.emitReadReg16(m.reg);
									body.i32Const(16);
									body.op(WASM.I32_SHL);
									body.i32Const(16);
									body.op(WASM.I32_SHR_S);
									body.localTee(LOC.TMP_C);
									body.i32Const(4);
									body.op(WASM.I32_SHR_S);
									body.i32Const(1);
									body.op(WASM.I32_SHL);
									body.localGet(LOC.TMP_ADDR);
									body.op(WASM.I32_ADD);
									body.localSet(LOC.TMP_ADDR);
									body.i32Const(1);
									body.localGet(LOC.TMP_C);
									body.i32Const(15);
									body.op(WASM.I32_AND);
									body.op(WASM.I32_SHL);
									body.localSet(LOC.TMP_B);
								} else {
									body.regGet(m.reg);
									body.localTee(LOC.TMP_C);
									body.i32Const(5);
									body.op(WASM.I32_SHR_S);
									body.i32Const(2);
									body.op(WASM.I32_SHL);
									body.localGet(LOC.TMP_ADDR);
									body.op(WASM.I32_ADD);
									body.localSet(LOC.TMP_ADDR);
									body.i32Const(1);
									body.localGet(LOC.TMP_C);
									body.i32Const(31);
									body.op(WASM.I32_AND);
									body.op(WASM.I32_SHL);
									body.localSet(LOC.TMP_B);
								}
							}
							body.localGet(LOC.TMP_ADDR);
							emitMemLoad(op16 ? 2 : 4);
							body.localSet(LOC.TMP_A);
						}

						if (isPaged && m.isMem && btMode !== 0) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						// CF = (TMP_A & TMP_B) !== 0
						body.localGet(LOC.EFLAGS);
						body.i32Const(~FLAG_CF);
						body.op(WASM.I32_AND);
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(WASM.I32_AND);
						body.i32Const(0);
						body.op(WASM.I32_NE);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);

						if (btMode !== 0) {
							body.localGet(LOC.TMP_A);
							if (btMode === 1) {
								body.localGet(LOC.TMP_B);
								body.op(WASM.I32_OR);
							} else if (btMode === 2) {
								body.localGet(LOC.TMP_B);
								body.i32Const(-1);
								body.op(WASM.I32_XOR);
								body.op(WASM.I32_AND);
							} else {
								body.localGet(LOC.TMP_B);
								body.op(WASM.I32_XOR);
							}
							body.localSet(LOC.TMP_RES);
							if (op16) emitStoreRm16_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
							else emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						}
						instrCount++;
						continue;
					}

					// SHLD (0F A4 imm8, 0F A5 CL) / SHRD (0F AC imm8, 0F AD CL) (32-bit)
					if ((op2 === 0xA4 || op2 === 0xA5 || op2 === 0xAC || op2 === 0xAD) && !op16) {
						if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const m = decodeModRm32();
						if (!m || bailCsWrite(m.isMem)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const isRight = op2 === 0xAC || op2 === 0xAD;
						const isImm = op2 === 0xA4 || op2 === 0xAC;
						let immCnt = 0;
						if (isImm) {
							if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							immCnt = readU8() & 0x1F;
						}
						emitLoadRm32(m, useFs);
						body.localSet(LOC.TMP_A); // dst
						if (isImm) {
							body.i32Const(immCnt);
						} else {
							body.emitReadReg8(1); // CL
							body.i32Const(0x1F);
							body.op(WASM.I32_AND);
						}
						body.localTee(LOC.TMP_B); // count (0..31)
						body.ifHint(WASM.BLOCK_VOID, 1);
						if (isPaged && m.isMem) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						if (!isRight) {
							// SHLD: cf = (dst >>> (32 - count)) & 1; res = (dst << count) | (src >>> (32 - count))
							body.localGet(LOC.TMP_A);
							body.i32Const(32);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_SUB);
							body.localTee(LOC.TMP_C); // 32 - count
							body.op(WASM.I32_SHR_U);
							body.i32Const(1);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_SCRATCH); // CF
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_SHL);
							body.regGet(m.reg);
							body.localGet(LOC.TMP_C);
							body.op(WASM.I32_SHR_U);
							body.op(WASM.I32_OR);
							body.localSet(LOC.TMP_RES);
						} else {
							// SHRD: cf = (dst >>> (count - 1)) & 1; res = (dst >>> count) | (src << (32 - count))
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.i32Const(1);
							body.op(WASM.I32_SUB);
							body.op(WASM.I32_SHR_U);
							body.i32Const(1);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_SCRATCH); // CF
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_SHR_U);
							body.regGet(m.reg);
							body.i32Const(32);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_SUB);
							body.op(WASM.I32_SHL);
							body.op(WASM.I32_OR);
							body.localSet(LOC.TMP_RES);
						}
						// Update SZP, CF, OF (OF = (count === 1) && ((res ^ dst) >>> 31))
						body.localGet(LOC.EFLAGS);
						body.i32Const(~(FLAG_SZP_MASK | FLAG_CF | FLAG_OF));
						body.op(WASM.I32_AND);
						body.emitSzpBits(LOC.TMP_RES, 32);
						body.op(WASM.I32_OR);
						body.localGet(LOC.TMP_SCRATCH);
						body.op(WASM.I32_OR);
						body.localGet(LOC.TMP_B);
						body.i32Const(1);
						body.op(WASM.I32_EQ);
						body.localGet(LOC.TMP_RES);
						body.localGet(LOC.TMP_A);
						body.op(WASM.I32_XOR);
						body.i32Const(31);
						body.op(WASM.I32_SHR_U);
						body.op(WASM.I32_AND);
						body.i32Const(11);
						body.op(WASM.I32_SHL);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);
						emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						body.op(WASM.END);
						instrCount++;
						continue;
					}

					// SFENCE / LFENCE / MFENCE (0F AE E8..FF), LDMXCSR m32 (0F AE /2), STMXCSR m32 (0F AE /3)
					if (op2 === 0xAE && !hasLock && repPrefix === 0 && !op16) {
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						if (!m.isMem) {
							if (m.reg === 5 || m.reg === 6 || m.reg === 7) {
								instrCount++;
								continue;
							}
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						if (m.reg === 2) {
							usesXmm = true;
							body.emitAddr32(m, useFs);
							body.localGet(LOC.TMP_ADDR);
							emitMemLoad(4);
							body.localTee(LOC.TMP_A);
							body.i32LoadState(STATE_OFF.MXCSR_MASK);
							body.i32Const(-1);
							body.op(WASM.I32_XOR);
							body.op(WASM.I32_AND);
							body.ifHint(WASM.BLOCK_VOID, 0);
							body.emitSpillState(LOC.EFLAGS, currentInstrEip);
							body.i32Const(13);
							body.i32Const(0);
							body.call(IMP.RAISE_EXC);
							body.op(WASM.END);
							body.i32StoreState(STATE_OFF.MXCSR, LOC.TMP_A);
							instrCount++;
							continue;
						}
						if (m.reg === 3) {
							if (bailCsWrite(true)) break;
							usesXmm = true;
							body.emitAddr32(m, useFs);
							body.localGet(LOC.TMP_ADDR);
							body.i32LoadState(STATE_OFF.MXCSR);
							emitMemStore(4, LOC.EFLAGS);
							instrCount++;
							continue;
						}
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}

					// SSE/SSE2 bitwise packed ops:
					// ANDPS/PD (0F 54 / 66 0F 54), ANDNPS/PD (0F 55 / 66 0F 55),
					// ORPS/PD (0F 56 / 66 0F 56), XORPS/PD (0F 57 / 66 0F 57)
					if (op2 >= 0x54 && op2 <= 0x57 && !hasLock && repPrefix === 0) {
						const m = decodeModRm32();
						if (!m || (!HAS_WASM_SIMD && (m.isMem || op2 !== 0x57))) {
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						usesXmm = true;
						const dstOff = 64 + m.reg * 16;
						if (HAS_WASM_SIMD) {
							if (op2 === 0x57 && !m.isMem && m.reg === m.rm) {
								body.i32Const(0);
								body.i32Const(0);
								body.i32x4Splat();
								body.v128Store(stateBase + dstOff);
							} else {
								if (m.isMem) body.emitAddr32(m, useFs);
								body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
								body.localSet(LOC.TMP_V128_A);
								body.i32Const(0);
								if (op2 === 0x55) {
									body.localGet(LOC.TMP_V128_A);
									body.i32Const(0);
									body.v128Load(stateBase + dstOff);
									body.simdOp(SIMD.V128_ANDNOT);
								} else {
									body.i32Const(0);
									body.v128Load(stateBase + dstOff);
									body.localGet(LOC.TMP_V128_A);
									body.simdOp(op2 === 0x54 ? SIMD.V128_AND : op2 === 0x56 ? SIMD.V128_OR : SIMD.V128_XOR);
								}
								body.v128Store(stateBase + dstOff);
							}
						} else if (m.reg === m.rm) {
							for (let lane = 0; lane < 16; lane += 4) {
								body.i32StoreStateConst(dstOff + lane, 0);
							}
						} else {
							const srcOff = 64 + m.rm * 16;
							for (let lane = 0; lane < 16; lane += 4) {
								body.i32LoadState(dstOff + lane);
								body.i32LoadState(srcOff + lane);
								body.op(WASM.I32_XOR);
								body.localSet(LOC.TMP_A);
								body.i32StoreState(dstOff + lane, LOC.TMP_A);
							}
						}
						instrCount++;
						continue;
					}

					// MOVNTPS (0F 2B), MOVNTPD (66 0F 2B), MOVNTDQ (66 0F E7),
					// MOVAPS (0F 29), MOVAPD (66 0F 29), MOVUPS (0F 11), MOVUPD (66 0F 11),
					// MOVDQA store (66 0F 7F), MOVDQU store (F3 0F 7F). Must reject F2/F3 on 0F 11
					// so MOVSS/MOVSD (F3/F2 0F 11) are not miscompiled as 16-byte stores.
					if (
						!hasLock &&
						(
							(repPrefix === 0 && ((op2 === 0x2B || op2 === 0x29 || op2 === 0x11) || ((op2 === 0xE7 || op2 === 0x7F) && op16))) ||
							(repPrefix === 0xF3 && !op16 && op2 === 0x7F)
						)
					) {
						const m = decodeModRm32();
						const nonTemporal = op2 === 0x2B || op2 === 0xE7;
						if (!m || (nonTemporal && !m.isMem) || bailCsWrite(m.isMem)) {
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						usesXmm = true;
						const srcOff = 64 + m.reg * 16;
						if (!m.isMem) {
							const dstOff = 64 + m.rm * 16;
							if (HAS_WASM_SIMD) {
								body.i32Const(0);
								body.i32Const(0);
								body.v128Load(stateBase + srcOff);
								body.v128Store(stateBase + dstOff);
							} else {
								for (let lane = 0; lane < 16; lane += 4) {
									body.i32LoadState(srcOff + lane);
									body.localSet(LOC.TMP_A);
									body.i32StoreState(dstOff + lane, LOC.TMP_A);
								}
							}
						} else if (HAS_WASM_SIMD) {
							body.i32Const(0);
							body.v128Load(stateBase + srcOff);
							body.localSet(LOC.TMP_V128_A);
							body.emitAddr32(m, useFs);
							hadMemWrite = true;
							body.emitStoreV128MemFromLocal(LOC.TMP_V128_A, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
						} else {
							body.emitAddr32(m, useFs);
							for (let lane = 0; lane < 16; lane += 4) {
								body.localGet(LOC.TMP_ADDR);
								if (lane > 0) {
									body.i32Const(lane);
									body.op(WASM.I32_ADD);
								}
								body.i32LoadState(srcOff + lane);
								emitMemStore(4, LOC.EFLAGS);
							}
						}
						instrCount++;
						continue;
					}

					// MOVAPS load (0F 28), MOVAPD load (66 0F 28), MOVUPS load (0F 10), MOVUPD load (66 0F 10),
					// MOVDQA load (66 0F 6F), MOVDQU load (F3 0F 6F). Must reject F2/F3 on 0F 10
					// so MOVSS/MOVSD (F3/F2 0F 10) are not miscompiled as 16-byte loads.
					if (
						!hasLock &&
						(
							(repPrefix === 0 && ((op2 === 0x28 || op2 === 0x10) || (op2 === 0x6F && op16))) ||
							(repPrefix === 0xF3 && !op16 && op2 === 0x6F)
						)
					) {
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						usesXmm = true;
						const dstOff = 64 + m.reg * 16;
						if (HAS_WASM_SIMD) {
							if (m.isMem) body.emitAddr32(m, useFs);
							body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
							body.localSet(LOC.TMP_V128_A);
							body.i32Const(0);
							body.localGet(LOC.TMP_V128_A);
							body.v128Store(stateBase + dstOff);
						} else if (m.isMem) {
							// Load all 4 lanes into locals before committing to XMM state so page faults stay atomic.
							body.emitAddr32(m, useFs);
							const laneLocs = [LOC.TMP_A, LOC.TMP_B, LOC.TMP_C, LOC.TMP_RES];
							for (let i = 0; i < 4; i++) {
								body.localGet(LOC.TMP_ADDR);
								if (i > 0) {
									body.i32Const(i * 4);
									body.op(WASM.I32_ADD);
								}
								emitMemLoad(4);
								body.localSet(laneLocs[i]);
							}
							for (let i = 0; i < 4; i++) {
								body.i32StoreState(dstOff + i * 4, laneLocs[i]);
							}
						} else {
							const srcOff = 64 + m.rm * 16;
							for (let lane = 0; lane < 16; lane += 4) {
								body.i32LoadState(srcOff + lane);
								body.localSet(LOC.TMP_A);
								body.i32StoreState(dstOff + lane, LOC.TMP_A);
							}
						}
						instrCount++;
						continue;
					}

					// MOVD xmm, r/m32 (66 0F 6E) & MOVD r/m32, xmm (66 0F 7E)
					if ((op2 === 0x6E || op2 === 0x7E) && op16 && !hasLock && repPrefix === 0) {
						const m = decodeModRm32();
						if (!m || (op2 === 0x7E && bailCsWrite(m.isMem))) {
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						usesXmm = true;
						if (op2 === 0x6E) {
							emitLoadRm32(m, useFs);
							body.localSet(LOC.TMP_A);
							const dstOff = 64 + m.reg * 16;
							if (HAS_WASM_SIMD) {
								body.i32Const(0);
								body.i32Const(0);
								body.i32x4Splat();
								body.localGet(LOC.TMP_A);
								body.simdOp(SIMD.I32X4_REPLACE_LANE);
								body.op(0);
								body.v128Store(stateBase + dstOff);
							} else {
								body.i32StoreState(dstOff, LOC.TMP_A);
								body.i32StoreStateConst(dstOff + 4, 0);
								body.i32StoreStateConst(dstOff + 8, 0);
								body.i32StoreStateConst(dstOff + 12, 0);
							}
						} else {
							body.i32LoadState(64 + m.reg * 16);
							body.localSet(LOC.TMP_A);
							if (m.isMem) body.emitAddr32(m, useFs);
							emitStoreRm32FromLocal(m, LOC.TMP_A, LOC.EFLAGS);
						}
						instrCount++;
						continue;
					}

					// MOVQ xmm, xmm/m64 (F3 0F 7E) & MOVQ xmm/m64, xmm (66 0F D6)
					if (
						!hasLock &&
						((op2 === 0x7E && !op16 && repPrefix === 0xF3) || (op2 === 0xD6 && op16 && repPrefix === 0))
					) {
						const m = decodeModRm32();
						if (!m || (op2 === 0xD6 && bailCsWrite(m.isMem))) {
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						usesXmm = true;
						if (op2 === 0x7E) {
							const dstOff = 64 + m.reg * 16;
							if (m.isMem) {
								body.emitAddr32(m, useFs);
								body.localGet(LOC.TMP_ADDR);
								emitMemLoad(4);
								body.localSet(LOC.TMP_A);
								body.localGet(LOC.TMP_ADDR);
								body.i32Const(4);
								body.op(WASM.I32_ADD);
								emitMemLoad(4);
								body.localSet(LOC.TMP_B);
								body.i32StoreState(dstOff, LOC.TMP_A);
								body.i32StoreState(dstOff + 4, LOC.TMP_B);
							} else {
								const srcOff = 64 + m.rm * 16;
								body.i32LoadState(srcOff);
								body.localSet(LOC.TMP_A);
								body.i32LoadState(srcOff + 4);
								body.localSet(LOC.TMP_B);
								body.i32StoreState(dstOff, LOC.TMP_A);
								body.i32StoreState(dstOff + 4, LOC.TMP_B);
							}
							body.i32StoreStateConst(dstOff + 8, 0);
							body.i32StoreStateConst(dstOff + 12, 0);
						} else {
							const srcOff = 64 + m.reg * 16;
							if (m.isMem) {
								body.emitAddr32(m, useFs);
								body.localGet(LOC.TMP_ADDR);
								body.i32LoadState(srcOff);
								emitMemStore(4, LOC.EFLAGS);
								body.localGet(LOC.TMP_ADDR);
								body.i32Const(4);
								body.op(WASM.I32_ADD);
								body.i32LoadState(srcOff + 4);
								emitMemStore(4, LOC.EFLAGS);
							} else {
								const dstOff = 64 + m.rm * 16;
								body.i32LoadState(srcOff);
								body.localSet(LOC.TMP_A);
								body.i32LoadState(srcOff + 4);
								body.localSet(LOC.TMP_B);
								body.i32StoreState(dstOff, LOC.TMP_A);
								body.i32StoreState(dstOff + 4, LOC.TMP_B);
								body.i32StoreStateConst(dstOff + 8, 0);
								body.i32StoreStateConst(dstOff + 12, 0);
							}
						}
						instrCount++;
						continue;
					}

					const emitLoadMem64I64 = (m: DecodedModRm32): void => {
						body.emitAddr32(m, useFs);
						body.localGet(LOC.TMP_ADDR);
						emitMemLoad(4);
						body.localSet(LOC.TMP_A);
						body.localGet(LOC.TMP_ADDR);
						body.i32Const(4);
						body.op(WASM.I32_ADD);
						emitMemLoad(4);
						body.op(WASM.I64_EXTEND_I32_U);
						body.i64Const(32);
						body.op(WASM.I64_SHL);
						body.localGet(LOC.TMP_A);
						body.op(WASM.I64_EXTEND_I32_U);
						body.op(WASM.I64_OR);
					};

					const emitLoadXmmOrMemF32 = (m: DecodedModRm32): void => {
						if (!m.isMem) {
							body.f32LoadState(STATE_OFF.XMM + m.rm * 16);
						} else {
							body.emitAddr32(m, useFs);
							body.localGet(LOC.TMP_ADDR);
							emitMemLoad(4);
							body.op(WASM.F32_REINTERPRET_I32);
						}
					};

					const emitLoadXmmOrMemF64 = (m: DecodedModRm32): void => {
						if (!m.isMem) {
							body.f64LoadState(STATE_OFF.XMM + m.rm * 16);
						} else {
							emitLoadMem64I64(m);
							body.op(WASM.F64_REINTERPRET_I64);
						}
					};

					// MOVSD xmm, xmm/m64 (F2 0F 10 /r) & MOVSD xmm/m64, xmm (F2 0F 11 /r)
					if ((op2 === 0x10 || op2 === 0x11) && repPrefix === 0xF2 && !op16 && !hasLock) {
						const m = decodeModRm32();
						if (!m || (op2 === 0x11 && bailCsWrite(m.isMem))) {
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						usesXmm = true;
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						if (op2 === 0x10) {
							if (!m.isMem) {
								body.i64LoadState(STATE_OFF.XMM + m.rm * 16);
								body.localSet(LOC.TMP_I64_A);
								body.i64StoreState(dstOff, LOC.TMP_I64_A);
							} else {
								body.emitAddr32(m, useFs);
								body.localGet(LOC.TMP_ADDR);
								emitMemLoad(4);
								body.localSet(LOC.TMP_A);
								body.localGet(LOC.TMP_ADDR);
								body.i32Const(4);
								body.op(WASM.I32_ADD);
								emitMemLoad(4);
								body.localSet(LOC.TMP_B);
								body.i32StoreState(dstOff, LOC.TMP_A);
								body.i32StoreState(dstOff + 4, LOC.TMP_B);
								body.i32StoreStateConst(dstOff + 8, 0);
								body.i32StoreStateConst(dstOff + 12, 0);
							}
						} else if (!m.isMem) {
							body.i64LoadState(dstOff);
							body.localSet(LOC.TMP_I64_A);
							body.i64StoreState(STATE_OFF.XMM + m.rm * 16, LOC.TMP_I64_A);
						} else {
							body.emitAddr32(m, useFs);
							body.localGet(LOC.TMP_ADDR);
							body.i32LoadState(dstOff);
							emitMemStore(4, LOC.EFLAGS);
							body.localGet(LOC.TMP_ADDR);
							body.i32Const(4);
							body.op(WASM.I32_ADD);
							body.i32LoadState(dstOff + 4);
							emitMemStore(4, LOC.EFLAGS);
						}
						instrCount++;
						continue;
					}

					// MOVSS xmm, xmm/m32 (F3 0F 10 /r) & MOVSS xmm/m32, xmm (F3 0F 11 /r)
					if ((op2 === 0x10 || op2 === 0x11) && repPrefix === 0xF3 && !op16 && !hasLock) {
						const m = decodeModRm32();
						if (!m || (op2 === 0x11 && bailCsWrite(m.isMem))) {
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						usesXmm = true;
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						if (op2 === 0x10) {
							if (!m.isMem) {
								body.i32LoadState(STATE_OFF.XMM + m.rm * 16);
								body.localSet(LOC.TMP_A);
								body.i32StoreState(dstOff, LOC.TMP_A);
							} else {
								body.emitAddr32(m, useFs);
								body.localGet(LOC.TMP_ADDR);
								emitMemLoad(4);
								body.localSet(LOC.TMP_A);
								body.i32StoreState(dstOff, LOC.TMP_A);
								body.i32StoreStateConst(dstOff + 4, 0);
								body.i32StoreStateConst(dstOff + 8, 0);
								body.i32StoreStateConst(dstOff + 12, 0);
							}
						} else if (!m.isMem) {
							body.i32LoadState(dstOff);
							body.localSet(LOC.TMP_A);
							body.i32StoreState(STATE_OFF.XMM + m.rm * 16, LOC.TMP_A);
						} else {
							body.emitAddr32(m, useFs);
							body.localGet(LOC.TMP_ADDR);
							body.i32LoadState(dstOff);
							emitMemStore(4, LOC.EFLAGS);
						}
						instrCount++;
						continue;
					}

					// LDDQU xmm, m128 (F2 0F F0 /r, !op16)
					if (op2 === 0xF0 && repPrefix === 0xF2 && !op16 && !hasLock) {
						const m = decodeModRm32();
						if (!m || !m.isMem) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						usesXmm = true;
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						body.emitAddr32(m, useFs);
						if (HAS_WASM_SIMD) {
							body.emitLoadV128(true, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
							body.localSet(LOC.TMP_V128_A);
							body.i32Const(0);
							body.localGet(LOC.TMP_V128_A);
							body.v128Store(stateBase + dstOff);
						} else {
							const laneLocs = [LOC.TMP_A, LOC.TMP_B, LOC.TMP_C, LOC.TMP_RES];
							for (let i = 0; i < 4; i++) {
								body.localGet(LOC.TMP_ADDR);
								if (i > 0) {
									body.i32Const(i * 4);
									body.op(WASM.I32_ADD);
								}
								emitMemLoad(4);
								body.localSet(laneLocs[i]);
							}
							for (let i = 0; i < 4; i++) {
								body.i32StoreState(dstOff + i * 4, laneLocs[i]);
							}
						}
						instrCount++;
						continue;
					}

					// Scalar FP arithmetic: ADDSS/SD (58), SUBSS/SD (5C), MULSS/SD (59), DIVSS/SD (5E),
					// SQRTSS/SD (51), MINSS/SD (5D), MAXSS/SD (5F)
					if (
						!hasLock &&
						(repPrefix === 0xF3 || repPrefix === 0xF2) &&
						!op16 &&
						(op2 === 0x51 || op2 === 0x58 || op2 === 0x59 || op2 === 0x5C || op2 === 0x5D || op2 === 0x5E || op2 === 0x5F)
					) {
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						usesXmm = true;
						const isF64 = repPrefix === 0xF2;
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						body.emitBailIfMxcsrNonDefault(currentInstrEip);
						sideExits++;
						if (isF64) {
							emitLoadXmmOrMemF64(m);
							body.localSet(LOC.TMP_F64_B);
							body.emitBailIfNaNF(LOC.TMP_F64_B, true, currentInstrEip);
							sideExits++;
							if (op2 !== 0x51) {
								body.f64LoadState(dstOff);
								body.localSet(LOC.TMP_F64_A);
								body.emitBailIfNaNF(LOC.TMP_F64_A, true, currentInstrEip);
								sideExits++;
							}
							if (op2 === 0x51) {
								body.localGet(LOC.TMP_F64_B);
								body.op(WASM.F64_SQRT);
							} else if (op2 === 0x5D || op2 === 0x5F) {
								body.localGet(LOC.TMP_F64_A);
								body.localGet(LOC.TMP_F64_B);
								body.localGet(LOC.TMP_F64_A);
								body.localGet(LOC.TMP_F64_B);
								body.op(op2 === 0x5D ? WASM.F64_LT : WASM.F64_GT);
								body.op(WASM.SELECT);
							} else {
								body.localGet(LOC.TMP_F64_A);
								body.localGet(LOC.TMP_F64_B);
								body.op(op2 === 0x58 ? WASM.F64_ADD : op2 === 0x5C ? WASM.F64_SUB : op2 === 0x59 ? WASM.F64_MUL : WASM.F64_DIV);
							}
							body.localSet(LOC.TMP_F64_A);
							body.emitBailIfNaNF(LOC.TMP_F64_A, true, currentInstrEip);
							sideExits++;
							body.f64StoreState(dstOff, LOC.TMP_F64_A);
						} else {
							emitLoadXmmOrMemF32(m);
							body.localSet(LOC.TMP_F32_B);
							body.emitBailIfNaNF(LOC.TMP_F32_B, false, currentInstrEip);
							sideExits++;
							if (op2 !== 0x51) {
								body.f32LoadState(dstOff);
								body.localSet(LOC.TMP_F32_A);
								body.emitBailIfNaNF(LOC.TMP_F32_A, false, currentInstrEip);
								sideExits++;
							}
							if (op2 === 0x51) {
								body.localGet(LOC.TMP_F32_B);
								body.op(WASM.F32_SQRT);
							} else if (op2 === 0x5D || op2 === 0x5F) {
								body.localGet(LOC.TMP_F32_A);
								body.localGet(LOC.TMP_F32_B);
								body.localGet(LOC.TMP_F32_A);
								body.localGet(LOC.TMP_F32_B);
								body.op(op2 === 0x5D ? WASM.F32_LT : WASM.F32_GT);
								body.op(WASM.SELECT);
							} else {
								body.localGet(LOC.TMP_F32_A);
								body.localGet(LOC.TMP_F32_B);
								body.op(op2 === 0x58 ? WASM.F32_ADD : op2 === 0x5C ? WASM.F32_SUB : op2 === 0x59 ? WASM.F32_MUL : WASM.F32_DIV);
							}
							body.localSet(LOC.TMP_F32_A);
							body.emitBailIfNaNF(LOC.TMP_F32_A, false, currentInstrEip);
							sideExits++;
							body.f32StoreState(dstOff, LOC.TMP_F32_A);
						}
						instrCount++;
						continue;
					}

					// Scalar FP <-> Integer / Float conversions:
					// CVTSI2SS (F3 0F 2A), CVTSI2SD (F2 0F 2A),
					// CVTTSS2SI (F3 0F 2C), CVTTSD2SI (F2 0F 2C), CVTSS2SI (F3 0F 2D), CVTSD2SI (F2 0F 2D),
					// CVTSS2SD (F3 0F 5A), CVTSD2SS (F2 0F 5A)
					if (!hasLock && (repPrefix === 0xF3 || repPrefix === 0xF2) && !op16 && (op2 === 0x2A || op2 === 0x2C || op2 === 0x2D || op2 === 0x5A)) {
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						usesXmm = true;
						const isF64 = repPrefix === 0xF2;
						body.emitBailIfMxcsrNonDefault(currentInstrEip);
						sideExits++;
						if (op2 === 0x2A) {
							emitLoadRm32(m, useFs);
							const dstOff = STATE_OFF.XMM + m.reg * 16;
							if (isF64) {
								body.op(WASM.F64_CONVERT_I32_S);
								body.localSet(LOC.TMP_F64_A);
								body.f64StoreState(dstOff, LOC.TMP_F64_A);
							} else {
								body.op(WASM.F32_CONVERT_I32_S);
								body.localSet(LOC.TMP_F32_A);
								body.f32StoreState(dstOff, LOC.TMP_F32_A);
							}
						} else if (op2 === 0x2C || op2 === 0x2D) {
							if (isF64) {
								emitLoadXmmOrMemF64(m);
							} else {
								emitLoadXmmOrMemF32(m);
								body.op(WASM.F64_PROMOTE_F32);
							}
							body.op(op2 === 0x2C ? WASM.F64_TRUNC : WASM.F64_NEAREST);
							body.localTee(LOC.TMP_F64_A);
							body.f64Const(-2147483648.0);
							body.op(WASM.F64_GE);
							body.localGet(LOC.TMP_F64_A);
							body.f64Const(2147483647.0);
							body.op(WASM.F64_LE);
							body.op(WASM.I32_AND);
							body.ifHint(WASM.TYPE_I32, 1);
							body.localGet(LOC.TMP_F64_A);
							body.op(WASM.MISC_PREFIX);
							body.op(WASM.I32_TRUNC_SAT_F64_S);
							body.op(WASM.ELSE);
							body.i32Const(0x80000000 | 0);
							body.op(WASM.END);
							body.regSet(m.reg);
						} else {
							const dstOff = STATE_OFF.XMM + m.reg * 16;
							if (!isF64) {
								emitLoadXmmOrMemF32(m);
								body.localSet(LOC.TMP_F32_A);
								body.emitBailIfNaNF(LOC.TMP_F32_A, false, currentInstrEip);
								sideExits++;
								body.localGet(LOC.TMP_F32_A);
								body.op(WASM.F64_PROMOTE_F32);
								body.localSet(LOC.TMP_F64_A);
								body.f64StoreState(dstOff, LOC.TMP_F64_A);
							} else {
								emitLoadXmmOrMemF64(m);
								body.localSet(LOC.TMP_F64_A);
								body.emitBailIfNaNF(LOC.TMP_F64_A, true, currentInstrEip);
								sideExits++;
								body.localGet(LOC.TMP_F64_A);
								body.op(WASM.F32_DEMOTE_F64);
								body.localSet(LOC.TMP_F32_A);
								body.f32StoreState(dstOff, LOC.TMP_F32_A);
							}
						}
						instrCount++;
						continue;
					}

					// UCOMISS/COMISS (0F 2E/2F) & UCOMISD/COMISD (66 0F 2E/2F)
					if ((op2 === 0x2E || op2 === 0x2F) && !hasLock && repPrefix === 0) {
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						usesXmm = true;
						const isF64 = op16;
						if (isF64) {
							body.i64LoadState(STATE_OFF.XMM + m.reg * 16);
							body.localTee(LOC.TMP_I64_A);
							body.op(WASM.F64_REINTERPRET_I64);
							body.localSet(LOC.TMP_F64_A);
							if (!m.isMem) {
								body.i64LoadState(STATE_OFF.XMM + m.rm * 16);
							} else {
								emitLoadMem64I64(m);
							}
							body.localTee(LOC.TMP_I64_B);
							body.op(WASM.F64_REINTERPRET_I64);
							body.localSet(LOC.TMP_F64_B);
							for (const loc of [LOC.TMP_I64_A, LOC.TMP_I64_B]) {
								body.localGet(loc);
								body.i64ConstBig(0x7FFFFFFFFFFFFFFFn);
								body.op(WASM.I64_AND);
								body.localTee(loc);
								body.i64Const(1);
								body.op(WASM.I64_SUB);
								body.i64ConstBig(0x0010000000000000n - 1n);
								body.op(WASM.I64_LT_U);
								body.localGet(loc);
								body.i64ConstBig(0x7FF0000000000000n);
								body.op(WASM.I64_GT_U);
								body.op(WASM.I32_OR);
							}
						} else {
							body.i32LoadState(STATE_OFF.XMM + m.reg * 16);
							body.localTee(LOC.TMP_A);
							body.op(WASM.F32_REINTERPRET_I32);
							body.localSet(LOC.TMP_F32_A);
							if (!m.isMem) {
								body.i32LoadState(STATE_OFF.XMM + m.rm * 16);
							} else {
								body.emitAddr32(m, useFs);
								body.localGet(LOC.TMP_ADDR);
								emitMemLoad(4);
							}
							body.localTee(LOC.TMP_B);
							body.op(WASM.F32_REINTERPRET_I32);
							body.localSet(LOC.TMP_F32_B);
							for (const loc of [LOC.TMP_A, LOC.TMP_B]) {
								body.localGet(loc);
								body.i32Const(0x7FFFFFFF);
								body.op(WASM.I32_AND);
								body.localTee(loc);
								body.i32Const(1);
								body.op(WASM.I32_SUB);
								body.i32Const(0x00800000 - 1);
								body.op(WASM.I32_LT_U);
								body.localGet(loc);
								body.i32Const(0x7F800000);
								body.op(WASM.I32_GT_U);
								body.op(WASM.I32_OR);
							}
						}
						body.op(WASM.I32_OR);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.emitBailAt(currentInstrEip);
						sideExits++;
						body.op(WASM.END);

						body.localGet(LOC.EFLAGS);
						body.i32Const(~FLAG_ARITH_MASK);
						body.op(WASM.I32_AND);
						body.localSet(LOC.EFLAGS);

						const fLocA = isF64 ? LOC.TMP_F64_A : LOC.TMP_F32_A;
						const fLocB = isF64 ? LOC.TMP_F64_B : LOC.TMP_F32_B;
						body.localGet(fLocA);
						body.localGet(fLocB);
						body.op(isF64 ? WASM.F64_EQ : WASM.F32_EQ);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.localGet(LOC.EFLAGS);
						body.i32Const(FLAG_ZF);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);
						body.op(WASM.ELSE);
						body.localGet(fLocA);
						body.localGet(fLocB);
						body.op(isF64 ? WASM.F64_LT : WASM.F32_LT);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.localGet(LOC.EFLAGS);
						body.i32Const(FLAG_CF);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);
						body.op(WASM.ELSE);
						body.localGet(fLocA);
						body.localGet(fLocB);
						body.op(isF64 ? WASM.F64_GT : WASM.F32_GT);
						body.op(WASM.I32_EQZ);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.localGet(LOC.EFLAGS);
						body.i32Const(FLAG_ZF | FLAG_PF | FLAG_CF);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);
						body.op(WASM.END);
						body.op(WASM.END);
						body.op(WASM.END);
						instrCount++;
						continue;
					}

					// CMPSS / CMPSD / CMPPS / CMPPD (0F C2 imm8)
					if (op2 === 0xC2 && !hasLock && (repPrefix === 0xF3 || repPrefix === 0xF2 || (repPrefix === 0 && HAS_WASM_SIMD))) {
						const m = decodeModRm32();
						if (!m || cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const pred = readU8() & 7;
						usesXmm = true;
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						body.emitBailIfMxcsrNonDefault(currentInstrEip);
						sideExits++;
						if (repPrefix === 0xF3 || repPrefix === 0xF2) {
							const isF64 = repPrefix === 0xF2;
							if (isF64) {
								emitLoadXmmOrMemF64(m);
								body.localSet(LOC.TMP_F64_B);
								body.f64LoadState(dstOff);
								body.localSet(LOC.TMP_F64_A);
								if (pred === 3 || pred === 7) {
									body.localGet(LOC.TMP_F64_A);
									body.localGet(LOC.TMP_F64_A);
									body.op(WASM.F64_EQ);
									body.localGet(LOC.TMP_F64_B);
									body.localGet(LOC.TMP_F64_B);
									body.op(WASM.F64_EQ);
									body.op(WASM.I32_AND);
									if (pred === 3) body.op(WASM.I32_EQZ);
								} else {
									const basePred = pred >= 4 ? pred - 4 : pred;
									body.localGet(LOC.TMP_F64_A);
									body.localGet(LOC.TMP_F64_B);
									body.op(basePred === 0 ? WASM.F64_EQ : basePred === 1 ? WASM.F64_LT : WASM.F64_LE);
									if (pred >= 4) body.op(WASM.I32_EQZ);
								}
								body.localSet(LOC.TMP_A);
								body.i64Const(-1);
								body.i64Const(0);
								body.localGet(LOC.TMP_A);
								body.op(WASM.SELECT);
								body.localSet(LOC.TMP_I64_A);
								body.i64StoreState(dstOff, LOC.TMP_I64_A);
							} else {
								emitLoadXmmOrMemF32(m);
								body.localSet(LOC.TMP_F32_B);
								body.f32LoadState(dstOff);
								body.localSet(LOC.TMP_F32_A);
								if (pred === 3 || pred === 7) {
									body.localGet(LOC.TMP_F32_A);
									body.localGet(LOC.TMP_F32_A);
									body.op(WASM.F32_EQ);
									body.localGet(LOC.TMP_F32_B);
									body.localGet(LOC.TMP_F32_B);
									body.op(WASM.F32_EQ);
									body.op(WASM.I32_AND);
									if (pred === 3) body.op(WASM.I32_EQZ);
								} else {
									const basePred = pred >= 4 ? pred - 4 : pred;
									body.localGet(LOC.TMP_F32_A);
									body.localGet(LOC.TMP_F32_B);
									body.op(basePred === 0 ? WASM.F32_EQ : basePred === 1 ? WASM.F32_LT : WASM.F32_LE);
									if (pred >= 4) body.op(WASM.I32_EQZ);
								}
								body.localSet(LOC.TMP_A);
								body.i32Const(-1);
								body.i32Const(0);
								body.localGet(LOC.TMP_A);
								body.op(WASM.SELECT);
								body.localSet(LOC.TMP_A);
								body.i32StoreState(dstOff, LOC.TMP_A);
							}
						} else {
							const isF64 = op16;
							if (m.isMem) {
								body.emitAddr32(m, useFs);
								body.emitBailMisaligned16(currentInstrEip);
								sideExits++;
							}
							body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
							body.localSet(LOC.TMP_V128_B);
							body.i32Const(0);
							body.v128Load(stateBase + dstOff);
							body.localSet(LOC.TMP_V128_A);
							if (pred === 3 || pred === 7) {
								body.localGet(LOC.TMP_V128_A);
								body.localGet(LOC.TMP_V128_A);
								body.simdOp(isF64 ? SIMD.F64X2_EQ : SIMD.F32X4_EQ);
								body.localGet(LOC.TMP_V128_B);
								body.localGet(LOC.TMP_V128_B);
								body.simdOp(isF64 ? SIMD.F64X2_EQ : SIMD.F32X4_EQ);
								body.simdOp(SIMD.V128_AND);
								if (pred === 3) body.simdOp(SIMD.V128_NOT);
							} else {
								const basePred = pred >= 4 ? pred - 4 : pred;
								body.localGet(LOC.TMP_V128_A);
								body.localGet(LOC.TMP_V128_B);
								body.simdOp(
									isF64
										? (basePred === 0 ? SIMD.F64X2_EQ : basePred === 1 ? SIMD.F64X2_LT : SIMD.F64X2_LE)
										: (basePred === 0 ? SIMD.F32X4_EQ : basePred === 1 ? SIMD.F32X4_LT : SIMD.F32X4_LE),
								);
								if (pred >= 4) body.simdOp(SIMD.V128_NOT);
							}
							body.localSet(LOC.TMP_V128_A);
							body.i32Const(0);
							body.localGet(LOC.TMP_V128_A);
							body.v128Store(stateBase + dstOff);
						}
						instrCount++;
						continue;
					}

					if (HAS_WASM_SIMD && !hasLock) {
						// Packed FP arithmetic: ADDPS/PD (58), MULPS/PD (59), SUBPS/PD (5C), DIVPS/PD (5E),
						// SQRTPS/PD (51), MINPS/PD (5D), MAXPS/PD (5F)
						if (repPrefix === 0 && (op2 === 0x51 || op2 === 0x58 || op2 === 0x59 || op2 === 0x5C || op2 === 0x5D || op2 === 0x5E || op2 === 0x5F)) {
							const m = decodeModRm32();
							if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							usesXmm = true;
							const isF64 = op16;
							const dstOff = STATE_OFF.XMM + m.reg * 16;
							body.emitBailIfMxcsrNonDefault(currentInstrEip);
							sideExits++;
							if (m.isMem) {
								body.emitAddr32(m, useFs);
								body.emitBailMisaligned16(currentInstrEip);
								sideExits++;
							}
							body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
							body.localSet(LOC.TMP_V128_B);
							body.emitBailIfV128NaN(LOC.TMP_V128_B, isF64, currentInstrEip);
							sideExits++;
							if (op2 !== 0x51) {
								body.i32Const(0);
								body.v128Load(stateBase + dstOff);
								body.localSet(LOC.TMP_V128_A);
								body.emitBailIfV128NaN(LOC.TMP_V128_A, isF64, currentInstrEip);
								sideExits++;
							}
							if (op2 === 0x51) {
								body.localGet(LOC.TMP_V128_B);
								body.simdOp(isF64 ? SIMD.F64X2_SQRT : SIMD.F32X4_SQRT);
							} else if (op2 === 0x5D || op2 === 0x5F) {
								body.localGet(LOC.TMP_V128_A);
								body.localGet(LOC.TMP_V128_B);
								body.localGet(LOC.TMP_V128_A);
								body.localGet(LOC.TMP_V128_B);
								body.simdOp(isF64 ? (op2 === 0x5D ? SIMD.F64X2_LT : SIMD.F64X2_GT) : (op2 === 0x5D ? SIMD.F32X4_LT : SIMD.F32X4_GT));
								body.simdOp(SIMD.V128_BITSELECT);
							} else {
								body.localGet(LOC.TMP_V128_A);
								body.localGet(LOC.TMP_V128_B);
								body.simdOp(
									isF64
										? (op2 === 0x58 ? SIMD.F64X2_ADD : op2 === 0x59 ? SIMD.F64X2_MUL : op2 === 0x5C ? SIMD.F64X2_SUB : SIMD.F64X2_DIV)
										: (op2 === 0x58 ? SIMD.F32X4_ADD : op2 === 0x59 ? SIMD.F32X4_MUL : op2 === 0x5C ? SIMD.F32X4_SUB : SIMD.F32X4_DIV),
								);
							}
							body.localSet(LOC.TMP_V128_A);
							body.emitBailIfV128NaN(LOC.TMP_V128_A, isF64, currentInstrEip);
							sideExits++;
							body.i32Const(0);
							body.localGet(LOC.TMP_V128_A);
							body.v128Store(stateBase + dstOff);
							instrCount++;
							continue;
						}

						// SSE3 MOVDDUP (F2 0F 12), MOVSLDUP (F3 0F 12), MOVSHDUP (F3 0F 16)
						if ((op2 === 0x12 && (repPrefix === 0xF2 || repPrefix === 0xF3)) || (op2 === 0x16 && repPrefix === 0xF3)) {
							const m = decodeModRm32();
							if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							usesXmm = true;
							const dstOff = STATE_OFF.XMM + m.reg * 16;
							if (op2 === 0x12 && repPrefix === 0xF2) {
								if (!m.isMem) {
									body.i64LoadState(STATE_OFF.XMM + m.rm * 16);
								} else {
									emitLoadMem64I64(m);
								}
								body.simdOp(SIMD.I64X2_SPLAT);
								body.localSet(LOC.TMP_V128_A);
								body.i32Const(0);
								body.localGet(LOC.TMP_V128_A);
								body.v128Store(stateBase + dstOff);
							} else {
								if (m.isMem) {
									body.emitAddr32(m, useFs);
									if (op2 === 0x16) {
										body.emitBailMisaligned16(currentInstrEip);
										sideExits++;
									}
								}
								body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
								body.localTee(LOC.TMP_V128_A);
								body.localGet(LOC.TMP_V128_A);
								body.simdOp(SIMD.I8X16_SHUFFLE);
								const lanes = op2 === 0x12
									? [0, 1, 2, 3, 0, 1, 2, 3, 8, 9, 10, 11, 8, 9, 10, 11]
									: [4, 5, 6, 7, 4, 5, 6, 7, 12, 13, 14, 15, 12, 13, 14, 15];
								for (let i = 0; i < 16; i++) body.op(lanes[i]);
								body.localSet(LOC.TMP_V128_A);
								body.i32Const(0);
								body.localGet(LOC.TMP_V128_A);
								body.v128Store(stateBase + dstOff);
							}
							instrCount++;
							continue;
						}

						// MOVMSKPS (0F 50) / MOVMSKPD (66 0F 50) / PMOVMSKB (66 0F D7)
						if (repPrefix === 0 && (op2 === 0x50 || (op2 === 0xD7 && op16))) {
							const m = decodeModRm32();
							if (!m || m.isMem) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							usesXmm = true;
							body.i32Const(0);
							body.v128Load(stateBase + 64 + m.rm * 16);
							body.simdOp(op2 === 0xD7 ? SIMD.I8X16_BITMASK : op16 ? SIMD.I64X2_BITMASK : SIMD.I32X4_BITMASK);
							body.regSet(m.reg);
							instrCount++;
							continue;
						}

						// Packed shuffles with imm8: PSHUFD (66 0F 70), PSHUFLW (F2 0F 70), PSHUFHW (F3 0F 70)
						if (op2 === 0x70 && (op16 || repPrefix === 0xF2 || repPrefix === 0xF3)) {
							const m = decodeModRm32();
							if (!m || cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							const imm = readU8();
							const lanes = computeShuffle128Lanes(op16 ? 'd' : repPrefix === 0xF2 ? 'lw' : 'hw', imm);
							usesXmm = true;
							if (m.isMem) body.emitAddr32(m, useFs);
							body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
							body.localSet(LOC.TMP_V128_A);
							body.i32Const(0);
							body.localGet(LOC.TMP_V128_A);
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.I8X16_SHUFFLE);
							for (let i = 0; i < 16; i++) body.op(lanes[i]);
							body.v128Store(stateBase + 64 + m.reg * 16);
							instrCount++;
							continue;
						}

						// SHUFPS (0F C6 ib) / SHUFPD (66 0F C6 ib)
						if (op2 === 0xC6 && repPrefix === 0) {
							const m = decodeModRm32();
							if (!m || cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							const imm = readU8();
							const lanes = computeShuffle128Lanes(op16 ? 'pd' : 'ps', imm);
							usesXmm = true;
							const dstOff = 64 + m.reg * 16;
							if (m.isMem) body.emitAddr32(m, useFs);
							body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
							body.localSet(LOC.TMP_V128_A);
							body.i32Const(0);
							body.i32Const(0);
							body.v128Load(stateBase + dstOff);
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.I8X16_SHUFFLE);
							for (let i = 0; i < 16; i++) body.op(lanes[i]);
							body.v128Store(stateBase + dstOff);
							instrCount++;
							continue;
						}

						// UNPCKLPS/PD (0F 14 / 66 0F 14), UNPCKHPS/PD (0F 15 / 66 0F 15), PUNPCKL*/PUNPCKH* (66 0F 60..62/68..6A/6C..6D)
						const unpackLanes =
							repPrefix === 0 && (op2 === 0x14 || op2 === 0x15)
								? UNPACK_LANES_BY_OP[op2 === 0x14 ? (op16 ? 0x6C : 0x62) : (op16 ? 0x6D : 0x6A)]
								: (op16 && repPrefix === 0 ? UNPACK_LANES_BY_OP[op2] : undefined);
						if (unpackLanes !== undefined) {
							const m = decodeModRm32();
							if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							usesXmm = true;
							const dstOff = 64 + m.reg * 16;
							if (m.isMem) body.emitAddr32(m, useFs);
							body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
							body.localSet(LOC.TMP_V128_A);
							body.i32Const(0);
							body.i32Const(0);
							body.v128Load(stateBase + dstOff);
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.I8X16_SHUFFLE);
							for (let i = 0; i < 16; i++) body.op(unpackLanes[i]);
							body.v128Store(stateBase + dstOff);
							instrCount++;
							continue;
						}

						// Packed integer shifts by imm8:
						// PSRLW/PSRAW/PSLLW (66 0F 71), PSRLD/PSRAD/PSLLD (66 0F 72), PSRLQ/PSLLQ/PSRLDQ/PSLLDQ (66 0F 73)
						if ((op2 === 0x71 || op2 === 0x72 || op2 === 0x73) && op16 && repPrefix === 0) {
							const m = decodeModRm32();
							const sub = m ? (m.reg & 7) : -1;
							const validSub = op2 === 0x73
								? (sub === 2 || sub === 3 || sub === 6 || sub === 7)
								: (sub === 2 || sub === 4 || sub === 6);
							if (!m || m.isMem || !validSub || cursor + 1 > maxBytes) {
								cursor = instrStartCursor;
								body.truncate(codeMark);
								break;
							}
							const imm = readU8();
							usesXmm = true;
							const xmmOff = 64 + m.rm * 16;
							if (op2 === 0x73 && (sub === 3 || sub === 7)) {
								const bytes = Math.min(imm, 16);
								if (bytes === 16) {
									body.i32Const(0);
									body.i32Const(0);
									body.i32x4Splat();
									body.v128Store(stateBase + xmmOff);
								} else if (bytes > 0) {
									body.i32Const(0);
									body.i32Const(0);
									body.v128Load(stateBase + xmmOff);
									body.i32Const(0);
									body.i32x4Splat();
									body.simdOp(SIMD.I8X16_SHUFFLE);
									if (sub === 3) {
										for (let i = 0; i < 16; i++) body.op(i + bytes < 16 ? i + bytes : 16);
									} else {
										for (let i = 0; i < 16; i++) body.op(i >= bytes ? i - bytes : 16);
									}
									body.v128Store(stateBase + xmmOff);
								}
							} else if (imm > 0) {
								const bits = op2 === 0x71 ? 16 : op2 === 0x72 ? 32 : 64;
								if ((sub === 2 || sub === 6) && imm >= bits) {
									body.i32Const(0);
									body.i32Const(0);
									body.i32x4Splat();
									body.v128Store(stateBase + xmmOff);
								} else {
									const shiftAmt = sub === 4 ? Math.min(imm, bits - 1) : imm;
									const shiftOp = op2 === 0x71
										? (sub === 2 ? SIMD.I16X8_SHR_U : sub === 4 ? SIMD.I16X8_SHR_S : SIMD.I16X8_SHL)
										: op2 === 0x72
											? (sub === 2 ? SIMD.I32X4_SHR_U : sub === 4 ? SIMD.I32X4_SHR_S : SIMD.I32X4_SHL)
											: (sub === 2 ? SIMD.I64X2_SHR_U : SIMD.I64X2_SHL);
									body.i32Const(0);
									body.i32Const(0);
									body.v128Load(stateBase + xmmOff);
									body.i32Const(shiftAmt);
									body.simdOp(shiftOp);
									body.v128Store(stateBase + xmmOff);
								}
							}
							instrCount++;
							continue;
						}

						// SSE2 packed integer 2-operand table (66 0F <op2>)
						const sseIntOp = op16 && repPrefix === 0 ? SSE_INT_BIN_OPS[op2] : undefined;
						if (sseIntOp !== undefined) {
							const m = decodeModRm32();
							if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							usesXmm = true;
							const dstOff = 64 + m.reg * 16;
							if (op2 === 0xEF && !m.isMem && m.reg === m.rm) {
								body.i32Const(0);
								body.i32Const(0);
								body.i32x4Splat();
								body.v128Store(stateBase + dstOff);
							} else {
								if (m.isMem) body.emitAddr32(m, useFs);
								body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
								body.localSet(LOC.TMP_V128_A);
								body.i32Const(0);
								if (sseIntOp === SIMD.V128_ANDNOT) {
									body.localGet(LOC.TMP_V128_A);
									body.i32Const(0);
									body.v128Load(stateBase + dstOff);
								} else {
									body.i32Const(0);
									body.v128Load(stateBase + dstOff);
									body.localGet(LOC.TMP_V128_A);
								}
								body.simdOp(sseIntOp);
								body.v128Store(stateBase + dstOff);
							}
							instrCount++;
							continue;
						}

						// SSSE3 PSHUFB (66 0F 38 00)
						if (op2 === 0x38 && op16 && repPrefix === 0) {
							if (cursor >= maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
							const op3 = readU8();
							if (op3 === 0x00) {
								const m = decodeModRm32();
								if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
								usesXmm = true;
								const dstOff = 64 + m.reg * 16;
								if (m.isMem) body.emitAddr32(m, useFs);
								body.emitLoadV128(m.isMem, m.rm, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
								body.i32Const(0x8F);
								body.simdOp(SIMD.I8X16_SPLAT);
								body.simdOp(SIMD.V128_AND);
								body.localSet(LOC.TMP_V128_A);
								body.i32Const(0);
								body.i32Const(0);
								body.v128Load(stateBase + dstOff);
								body.localGet(LOC.TMP_V128_A);
								body.simdOp(SIMD.I8X16_SWIZZLE);
								body.v128Store(stateBase + dstOff);
								instrCount++;
								continue;
							}
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
					} else if (op2 === 0xEF && op16 && !hasLock && repPrefix === 0) {
						// Scalar fallback for PXOR xmm, xmm
						const m = decodeModRm32();
						if (!m || m.isMem) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						usesXmm = true;
						const dstOff = 64 + m.reg * 16;
						if (m.reg === m.rm) {
							for (let lane = 0; lane < 16; lane += 4) {
								body.i32StoreStateConst(dstOff + lane, 0);
							}
						} else {
							const srcOff = 64 + m.rm * 16;
							for (let lane = 0; lane < 16; lane += 4) {
								body.i32LoadState(dstOff + lane);
								body.i32LoadState(srcOff + lane);
								body.op(WASM.I32_XOR);
								body.localSet(LOC.TMP_A);
								body.i32StoreState(dstOff + lane, LOC.TMP_A);
							}
						}
						instrCount++;
						continue;
					}

					// CMPXCHG8B m64 (0F C7 /1): used heavily by NT ExInterlockedPopEntrySList/PushEntrySList
					if (op2 === 0xC7) {
						const m = decodeModRm32();
						if (!m || !m.isMem || m.reg !== 1 || bailCsWrite(true)) {
							cursor = instrStartCursor;
							body.truncate(codeMark);
							break;
						}
						body.emitAddr32(m, useFs);
						body.localGet(LOC.TMP_ADDR);
						emitMemLoad(4);
						body.localSet(LOC.TMP_A); // lo
						body.localGet(LOC.TMP_ADDR);
						body.i32Const(4);
						body.op(WASM.I32_ADD);
						emitMemLoad(4);
						body.localSet(LOC.TMP_B); // hi
						// Compare (lo == EAX) && (hi == EDX)
						body.localGet(LOC.TMP_A);
						body.regGet(0);
						body.op(WASM.I32_EQ);
						body.localGet(LOC.TMP_B);
						body.regGet(2);
						body.op(WASM.I32_EQ);
						body.op(WASM.I32_AND);
						body.ifHint(WASM.BLOCK_VOID, 1);
						// Equal: write EBX to [addr], ECX to [addr+4], set ZF=1
						body.localGet(LOC.TMP_ADDR);
						body.regGet(3);
						emitMemStore(4, LOC.EFLAGS);
						body.localGet(LOC.TMP_ADDR);
						body.i32Const(4);
						body.op(WASM.I32_ADD);
						body.regGet(1);
						emitMemStore(4, LOC.EFLAGS);
						body.localGet(LOC.EFLAGS);
						body.i32Const(FLAG_ZF);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);
						body.op(WASM.ELSE);
						// Not equal: EAX = lo, EDX = hi, ZF = 0
						body.localGet(LOC.TMP_A);
						body.regSet(0);
						body.localGet(LOC.TMP_B);
						body.regSet(2);
						body.localGet(LOC.EFLAGS);
						body.i32Const(~FLAG_ZF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.EFLAGS);
						body.op(WASM.END);
						instrCount++;
						continue;
					}

					// CMPXCHG r/m8, r8 (0F B0) / CMPXCHG r/m32/16, r32/16 (0F B1)
					if (op2 === 0xB0 || op2 === 0xB1) {
						const m = decodeModRm32();
						if (!m || (hasLock && !m.isMem) || bailCsWrite(m.isMem)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const isByte = op2 === 0xB0;
						if (isByte) emitLoadRm8_32(m, useFs);
						else if (op16) emitLoadRm16_32(m, useFs);
						else emitLoadRm32(m, useFs);
						body.localSet(LOC.TMP_B); // dst
						if (isByte) body.emitReadReg8(0);
						else if (op16) body.emitReadReg16(0);
						else body.regGet(0);
						body.localSet(LOC.TMP_A); // acc (AL/AX/EAX)
						if (isPaged && m.isMem) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(7, isByte ? 8 : (op16 ? 16 : 32)); // CMP acc, dst (sets flags)
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(WASM.I32_EQ);
						body.ifHint(WASM.BLOCK_VOID, 1);
						if (isByte) {
							body.emitReadReg8(m.reg);
							body.localSet(LOC.TMP_RES);
							emitStoreRm8_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						} else if (op16) {
							body.emitReadReg16(m.reg);
							body.localSet(LOC.TMP_RES);
							emitStoreRm16_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						} else {
							body.regGet(m.reg);
							body.localSet(LOC.TMP_RES);
							emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						}
						body.op(WASM.ELSE);
						if (isByte) body.emitWriteReg8FromLocal(0, LOC.TMP_B);
						else if (op16) body.emitWriteReg16FromLocal(0, LOC.TMP_B);
						else {
							body.localGet(LOC.TMP_B);
							body.regSet(0);
						}
						body.op(WASM.END);
						instrCount++;
						continue;
					}

					// XADD r/m8, r8 (0F C0) / XADD r/m32/16, r32/16 (0F C1)
					if (op2 === 0xC0 || op2 === 0xC1) {
						const m = decodeModRm32();
						if (!m || (hasLock && !m.isMem) || bailCsWrite(m.isMem)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const isByte = op2 === 0xC0;
						if (isByte) emitLoadRm8_32(m, useFs);
						else if (op16) emitLoadRm16_32(m, useFs);
						else emitLoadRm32(m, useFs);
						body.localSet(LOC.TMP_A); // dst
						if (isByte) body.emitReadReg8(m.reg);
						else if (op16) body.emitReadReg16(m.reg);
						else body.regGet(m.reg);
						body.localSet(LOC.TMP_B); // src
						if (isPaged && m.isMem) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(0, isByte ? 8 : (op16 ? 16 : 32)); // TMP_RES = dst + src
						if (isByte) {
							emitStoreRm8_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
							body.emitWriteReg8FromLocal(m.reg, LOC.TMP_A);
						} else if (op16) {
							emitStoreRm16_32(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
							body.emitWriteReg16FromLocal(m.reg, LOC.TMP_A);
						} else {
							emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
							body.localGet(LOC.TMP_A);
							body.regSet(m.reg);
						}
						instrCount++;
						continue;
					}

					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }

					// MOV r32, CR2 (0F 20 /2, CPL=0): avoids exit at KiTrap0E entry (win2k 6,199 / winxp 6,146).
					if (op2 === 0x20 && !isUser && !op16 && cursor < maxBytes) {
						const modrmByte = codeBuf[codeBase + cursor];
						if ((modrmByte & 0xC0) === 0xC0 && ((modrmByte >> 3) & 7) === 2) {
							cursor++;
							usesSregs = true;
							body.i32LoadState(STATE_OFF.CR2);
							body.regSet(modrmByte & 7);
							instrCount++;
							continue;
						}
					}

					// CPUID (0F A2): #1 exit on winxp (13,058). Delegates to Cpu16.queryCpuid via import.
					if (op2 === 0xA2) {
						body.regGet(0);
						body.regGet(1);
						body.call(IMP.CPUID);
						for (let r = 0; r < 4; r++) {
							body.i32LoadState(r * 4);
							body.regSet(r);
						}
						instrCount++;
						continue;
					}

					// BSWAP r32 (0F C8..CF)
					if (op2 >= 0xC8 && op2 <= 0xCF && !op16) {
						const r = op2 & 7;
						body.regGet(r);
						body.localTee(LOC.TMP_A);
						body.i32Const(24);
						body.op(WASM.I32_SHL);

						body.localGet(LOC.TMP_A);
						body.i32Const(0xFF00);
						body.op(WASM.I32_AND);
						body.i32Const(8);
						body.op(WASM.I32_SHL);
						body.op(WASM.I32_OR);

						body.localGet(LOC.TMP_A);
						body.i32Const(8);
						body.op(WASM.I32_SHR_U);
						body.i32Const(0xFF00);
						body.op(WASM.I32_AND);
						body.op(WASM.I32_OR);

						body.localGet(LOC.TMP_A);
						body.i32Const(24);
						body.op(WASM.I32_SHR_U);
						body.op(WASM.I32_OR);

						body.regSet(r);
						instrCount++;
						continue;
					}

					// IMUL r32/r16, r/m32/16 (0F AF)
					if (op2 === 0xAF) {
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						if (op16) {
							body.emitReadReg16(m.reg);
							body.i32Const(16);
							body.op(WASM.I32_SHL);
							body.i32Const(16);
							body.op(WASM.I32_SHR_S);
							body.localSet(LOC.TMP_A);
							emitLoadRm16_32(m, useFs);
							body.i32Const(16);
							body.op(WASM.I32_SHL);
							body.i32Const(16);
							body.op(WASM.I32_SHR_S);
							body.localSet(LOC.TMP_B);
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_MUL);
							body.localTee(LOC.TMP_C);
							body.i32Const(0xFFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_RES);
							body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
							body.localGet(LOC.TMP_RES);
							body.i32Const(16);
							body.op(WASM.I32_SHL);
							body.i32Const(16);
							body.op(WASM.I32_SHR_S);
							body.localGet(LOC.TMP_C);
							body.op(WASM.I32_NE);
							body.localSet(LOC.TMP_SCRATCH);
						} else {
							body.regGet(m.reg);
							body.localSet(LOC.TMP_A);
							emitLoadRm32(m, useFs);
							body.localSet(LOC.TMP_B);
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_MUL);
							body.localTee(LOC.TMP_RES);
							body.regSet(m.reg);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_EXTEND_I32_S);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I64_EXTEND_I32_S);
							body.op(WASM.I64_MUL);
							body.localGet(LOC.TMP_RES);
							body.op(WASM.I64_EXTEND_I32_S);
							body.op(WASM.I64_NE);
							body.localSet(LOC.TMP_SCRATCH);
						}
						body.localGet(LOC.EFLAGS);
						body.i32Const(~(FLAG_CF | FLAG_OF));
						body.op(WASM.I32_AND);
						body.localGet(LOC.TMP_SCRATCH);
						body.op(WASM.I32_OR);
						body.localGet(LOC.TMP_SCRATCH);
						body.i32Const(11);
						body.op(WASM.I32_SHL);
						body.op(WASM.I32_OR);
						body.localSet(LOC.EFLAGS);
						instrCount++;
						continue;
					}

					// SETcc r/m8 (0F 90..9F)
					if (op2 >= 0x90 && op2 <= 0x9F) {
						const m = decodeModRm32();
						if (!m || bailCsWrite(m.isMem)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						body.emitCond(op2 & 0x0F);
						body.localSet(LOC.TMP_RES);
						if (m.isMem) body.emitAddr32(m, useFs);
						emitStoreRm8_32(m, LOC.TMP_RES);
						instrCount++;
						continue;
					}

					// MOVZX r32/r16, r/m8 (0F B6) / MOVZX r32, r/m16 (0F B7)
					// MOVSX r32/r16, r/m8 (0F BE) / MOVSX r32, r/m16 (0F BF)
					if (op2 === 0xB6 || op2 === 0xB7 || op2 === 0xBE || op2 === 0xBF) {
						const m = decodeModRm32();
						if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						if (op2 === 0xB6 || op2 === 0xBE) {
							emitLoadRm8_32(m, useFs);
							if (op2 === 0xBE) {
								body.i32Const(24);
								body.op(WASM.I32_SHL);
								body.i32Const(24);
								body.op(WASM.I32_SHR_S);
							}
						} else {
							emitLoadRm16_32(m, useFs);
							if (op2 === 0xBF) {
								body.i32Const(16);
								body.op(WASM.I32_SHL);
								body.i32Const(16);
								body.op(WASM.I32_SHR_S);
							}
						}
						if (op16) {
							body.i32Const(0xFFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_RES);
							body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
						} else {
							body.regSet(m.reg);
						}
						instrCount++;
						continue;
					}

					// Jcc rel32 (0F 80..8F) - terminator or superblock side-exit
					if (op2 >= 0x80 && op2 <= 0x8F && !op16) {
						if (cursor + 4 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const rel = readS32();
						const fallthrough = (startEip + cursor) >>> 0;
						const target = (fallthrough + rel) >>> 0;
						if (outTargets) outTargets.push(target, fallthrough);
						blockTargetEip = target;
						blockFallthroughEip = fallthrough;
						instrCount++;
						if (target === startEip) {
							isSelfLoop = true;
							body.emitCond(op2 & 0x0F);
							// Leave condition on stack; wrapper handles loop back-edge!
							terminated = true;
							break;
						}
						// Superblock trace: emit side-exit and continue compiling the fallthrough path
						// so multi-branch loops stay inside WASM without bouncing to JS on every Jcc.
						if (
							sideExits < 6 &&
							!hadFlagInterruptOp &&
							cursor < crossPageStop &&
							instrCount < MAX_BLOCK_INSTRS - 4
						) {
							sideExits++;
							body.emitCond(op2 & 0x0F);
							body.ifHint(WASM.BLOCK_VOID, 0);
							body.i32Const(target | 0);
							body.localSet(LOC.NEXT_EIP);
							body.localGet(LOC.ITERS);
							body.i32Const(instrCount);
							body.op(WASM.I32_ADD);
							body.localSet(LOC.ITERS);
							body.op(WASM.BR);
							body.u32Leb(2); // break out of if -> loop -> block $super_exit
							body.op(WASM.END);
							continue;
						}
						body.i32Const(target | 0);
						body.i32Const(fallthrough | 0);
						body.emitCond(op2 & 0x0F);
						body.op(WASM.SELECT);
						body.localSet(LOC.NEXT_EIP);
						terminated = true;
						break;
					}

					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}

				if (hasLock || op16) {
					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}

				// Jcc rel8 (70..7F) - terminator or superblock side-exit
				if (op >= 0x70 && op <= 0x7F) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; break; }
					const rel = readS8();
					const fallthrough = (startEip + cursor) >>> 0;
					const target = (fallthrough + rel) >>> 0;
					if (outTargets) outTargets.push(target, fallthrough);
					blockTargetEip = target;
					blockFallthroughEip = fallthrough;
					instrCount++;
					if (target === startEip) {
						isSelfLoop = true;
						body.emitCond(op & 0x0F);
						terminated = true;
						break;
					}
					if (
						sideExits < 6 &&
						!hadFlagInterruptOp &&
						cursor < crossPageStop &&
						instrCount < MAX_BLOCK_INSTRS - 4
					) {
						sideExits++;
						body.emitCond(op & 0x0F);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.i32Const(target | 0);
						body.localSet(LOC.NEXT_EIP);
						body.localGet(LOC.ITERS);
						body.i32Const(instrCount);
						body.op(WASM.I32_ADD);
						body.localSet(LOC.ITERS);
						body.op(WASM.BR);
						body.u32Leb(2); // break out of if -> loop -> block $super_exit
						body.op(WASM.END);
						continue;
					}
					body.i32Const(target | 0);
					body.i32Const(fallthrough | 0);
					body.emitCond(op & 0x0F);
					body.op(WASM.SELECT);
					body.localSet(LOC.NEXT_EIP);
					terminated = true;
					break;
				}

				// LOOP rel8 (0xE2) - terminator (32-bit ECX)
				if (op === 0xE2) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; break; }
					const rel = readS8();
					const fallthrough = (startEip + cursor) >>> 0;
					const target = (fallthrough + rel) >>> 0;
					if (outTargets) outTargets.push(target, fallthrough);
					body.regGet(1);
					body.i32Const(1);
					body.op(WASM.I32_SUB);
					body.localTee(LOC.TMP_RES);
					body.regSet(1);
					instrCount++;
					if (target === startEip) {
						isSelfLoop = true;
						body.localGet(LOC.TMP_RES);
						body.i32Const(0);
						body.op(WASM.I32_NE);
					} else {
						body.i32Const(target | 0);
						body.i32Const(fallthrough | 0);
						body.localGet(LOC.TMP_RES);
						body.i32Const(0);
						body.op(WASM.I32_NE);
						body.op(WASM.SELECT);
						body.localSet(LOC.NEXT_EIP);
					}
					terminated = true;
					break;
				}

				// JECXZ rel8 (0xE3) - terminator or superblock side-exit (32-bit ECX)
				if (op === 0xE3) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; break; }
					const rel = readS8();
					const fallthrough = (startEip + cursor) >>> 0;
					const target = (fallthrough + rel) >>> 0;
					if (outTargets) outTargets.push(target, fallthrough);
					blockTargetEip = target;
					blockFallthroughEip = fallthrough;
					instrCount++;
					if (target === startEip) {
						isSelfLoop = true;
						body.regGet(1);
						body.op(WASM.I32_EQZ);
						terminated = true;
						break;
					}
					if (
						sideExits < 6 &&
						!hadFlagInterruptOp &&
						cursor < crossPageStop &&
						instrCount < MAX_BLOCK_INSTRS - 4
					) {
						sideExits++;
						body.regGet(1);
						body.op(WASM.I32_EQZ);
						body.ifHint(WASM.BLOCK_VOID, 0);
						body.i32Const(target | 0);
						body.localSet(LOC.NEXT_EIP);
						body.localGet(LOC.ITERS);
						body.i32Const(instrCount);
						body.op(WASM.I32_ADD);
						body.localSet(LOC.ITERS);
						body.op(WASM.BR);
						body.u32Leb(2);
						body.op(WASM.END);
						continue;
					}
					body.i32Const(target | 0);
					body.i32Const(fallthrough | 0);
					body.regGet(1);
					body.op(WASM.I32_EQZ);
					body.op(WASM.SELECT);
					body.localSet(LOC.NEXT_EIP);
					terminated = true;
					break;
				}

				// JMP rel8 (0xEB) / JMP rel32 (0xE9) - terminator (or forward same-page superblock inline)
				if (op === 0xEB || op === 0xE9) {
					const immBytes = op === 0xEB ? 1 : 4;
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; break; }
					const rel = op === 0xEB ? readS8() : readS32();
					const target = ((startEip + cursor) + rel) >>> 0;
					if (outTargets) outTargets.push(target);
					instrCount++;
					if (target === startEip && !hadFlagInterruptOp) {
						blockTargetEip = target;
						isSelfLoop = true;
						body.i32Const(1);
						terminated = true;
						break;
					}
					const nextOff = (target - startEip) | 0;
					if (
						!hadMemWrite &&
						!hadFlagInterruptOp &&
						nextOff > cursor &&
						nextOff < maxBytes &&
						nextOff < crossPageStop &&
						((target ^ startEip) >>> 12) === 0 &&
						instrCount < MAX_BLOCK_INSTRS - 2
					) {
						cursor = nextOff;
						continue;
					}
					blockTargetEip = target;
					body.i32Const(target | 0);
					body.localSet(LOC.NEXT_EIP);
					terminated = true;
					break;
				}

				// CALL rel32 (0xE8) - terminator
				if (op === 0xE8) {
					if (cursor + 4 > maxBytes) { cursor = instrStartCursor; break; }
					const rel = readS32();
					const retEip = (startEip + cursor) >>> 0;
					const target = (retEip + rel) >>> 0;
					if (outTargets) outTargets.push(target, retEip);
					blockTargetEip = target;
					body.regGet(4);
					body.i32Const(4);
					body.op(WASM.I32_SUB);
					body.localTee(LOC.TMP_ADDR);
					body.i32Const(retEip | 0);
					emitMemStore(4, LOC.EFLAGS);
					body.localGet(LOC.TMP_ADDR);
					body.regSet(4);
					body.i32Const(target | 0);
					body.localSet(LOC.NEXT_EIP);
					instrCount++;
					terminated = true;
					break;
				}

				// Same-CPL Ring 0 IRETD (0xCF) - terminator.
				// Uses EFLAGS_MASK & ~FLAG_VM (0x00257FD5) and FLAGS_FIXED_ON (0x0002), matching performProtectedIret.
				if (op === 0xCF && !isUser && !op16 && !hasLock) {
					emitReadSreg(SREG_CS);
					body.regGet(4);
					body.i32Const(4);
					body.op(WASM.I32_ADD);
					emitMemLoad(4);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.localGet(LOC.TMP_RES);
					body.op(WASM.I32_NE);
					body.ifHint(WASM.BLOCK_VOID, 0);
					body.emitBailAt(currentInstrEip);
					sideExits++;
					body.op(WASM.END);
					body.regGet(4);
					body.i32Const(8);
					body.op(WASM.I32_ADD);
					emitMemLoad(4);
					body.localTee(LOC.TMP_B);
					body.i32Const(FLAG_VM | FLAG_TF | 0x4000);
					body.op(WASM.I32_AND);
					body.localGet(LOC.EFLAGS);
					body.i32Const(0x4000);
					body.op(WASM.I32_AND);
					body.op(WASM.I32_OR);
					body.ifHint(WASM.BLOCK_VOID, 0);
					body.emitBailAt(currentInstrEip);
					sideExits++;
					body.op(WASM.END);
					body.regGet(4);
					emitMemLoad(4);
					body.localSet(LOC.NEXT_EIP);
					body.regGet(4);
					body.i32Const(12);
					body.op(WASM.I32_ADD);
					body.regSet(4);
					body.localGet(LOC.EFLAGS);
					body.i32Const(~0x00257FD5);
					body.op(WASM.I32_AND);
					body.localGet(LOC.TMP_B);
					body.i32Const(0x00257FD5);
					body.op(WASM.I32_AND);
					body.op(WASM.I32_OR);
					body.i32Const(0x0002);
					body.op(WASM.I32_OR);
					body.localSet(LOC.EFLAGS);
					hadFlagInterruptOp = true;
					instrCount++;
					terminated = true;
					break;
				}

				// CPL=0 -> CPL=0 INT 2Eh (0xCD 0x2E) - terminator.
				// Windows 2000 ntoskrnl Zw* stubs execute INT 2E in Ring 0 (29,438 hits).
				if (op === 0xCD && !isUser && !op16 && !hasLock && cursor < maxBytes && codeBuf[codeBase + cursor] === 0x2E) {
					cursor++;
					const retEip = (startEip + cursor) >>> 0;
					usesSregs = true;
					body.i32LoadState(STATE_OFF.IDTR_LIMIT);
					body.i32Const(0x2E * 8 + 7);
					body.op(WASM.I32_LT_U);
					body.ifHint(WASM.BLOCK_VOID, 0);
					body.emitBailAt(currentInstrEip);
					sideExits++;
					body.op(WASM.END);
					body.i32LoadState(STATE_OFF.IDTR_BASE);
					body.i32Const(0x2E * 8);
					body.op(WASM.I32_ADD);
					body.localTee(LOC.TMP_ADDR);
					emitMemLoad(4);
					body.localSet(LOC.TMP_A); // gate lo
					body.localGet(LOC.TMP_ADDR);
					body.i32Const(4);
					body.op(WASM.I32_ADD);
					emitMemLoad(4);
					body.localSet(LOC.TMP_B); // gate hi
					emitReadSreg(SREG_CS); // TMP_RES = curCs
					// Bail if selector !== curCs or gate is not present 32-bit int/trap gate (P=1, S=0, type 0xE/0xF).
					body.localGet(LOC.TMP_A);
					body.i32Const(16);
					body.op(WASM.I32_SHR_U);
					body.localGet(LOC.TMP_RES);
					body.op(WASM.I32_NE);
					body.localGet(LOC.TMP_B);
					body.i32Const(8);
					body.op(WASM.I32_SHR_U);
					body.i32Const(0x9E);
					body.op(WASM.I32_AND);
					body.i32Const(0x8E);
					body.op(WASM.I32_NE);
					body.op(WASM.I32_OR);
					body.ifHint(WASM.BLOCK_VOID, 0);
					body.emitBailAt(currentInstrEip);
					sideExits++;
					body.op(WASM.END);
					// Push EFLAGS, CS, retEip atomically (ESP updated only after all 3 stores succeed).
					body.regGet(4);
					body.i32Const(4);
					body.op(WASM.I32_SUB);
					body.localGet(LOC.EFLAGS);
					emitMemStore(4, LOC.EFLAGS);
					body.regGet(4);
					body.i32Const(8);
					body.op(WASM.I32_SUB);
					body.localGet(LOC.TMP_RES);
					emitMemStore(4, LOC.EFLAGS);
					body.regGet(4);
					body.i32Const(12);
					body.op(WASM.I32_SUB);
					body.localTee(LOC.TMP_ADDR);
					body.i32Const(retEip | 0);
					emitMemStore(4, LOC.EFLAGS);
					body.localGet(LOC.TMP_ADDR);
					body.regSet(4);
					// target = (hi & 0xFFFF0000) | (lo & 0xFFFF)
					body.localGet(LOC.TMP_B);
					body.i32Const(0xFFFF0000 | 0);
					body.op(WASM.I32_AND);
					body.localGet(LOC.TMP_A);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.op(WASM.I32_OR);
					body.localSet(LOC.NEXT_EIP);
					// Clear TF/NT/RF/VM; clear IF for interrupt gate (type 0xE, bit 8 == 0), keep IF for trap gate (0xF, bit 8 == 1).
					// WASM select pops (cond, val2, val1) and returns val1 if cond != 0, else val2.
					body.localGet(LOC.EFLAGS);
					body.i32Const(~(FLAG_TF | 0x4000 | 0x10000 | FLAG_VM));
					body.op(WASM.I32_AND);
					body.localTee(LOC.TMP_C); // val1: keep IF (trap gate 0xF)
					body.localGet(LOC.TMP_C);
					body.i32Const(~FLAG_IF);
					body.op(WASM.I32_AND); // val2: clear IF (interrupt gate 0xE)
					body.localGet(LOC.TMP_B);
					body.i32Const(0x100);
					body.op(WASM.I32_AND); // cond: nonzero for trap gate 0xF
					body.op(WASM.SELECT);
					body.localSet(LOC.EFLAGS);
					hadFlagInterruptOp = true;
					instrCount++;
					terminated = true;
					break;
				}

				// RET (0xC3) / RET imm16 (0xC2) - terminator
				if (op === 0xC3 || op === 0xC2) {
					let popBytes = 0;
					if (op === 0xC2) {
						if (cursor + 2 > maxBytes) { cursor = instrStartCursor; break; }
						popBytes = readU16();
					}
					body.regGet(4);
					emitMemLoad(4);
					body.localSet(LOC.NEXT_EIP);
					body.regGet(4);
					body.i32Const(4 + popBytes);
					body.op(WASM.I32_ADD);
					body.regSet(4);
					instrCount++;
					terminated = true;
					break;
				}

				// Unsupported 32-bit opcode: end block before this instruction.
				cursor = instrStartCursor;
				body.truncate(codeMark);
				break;
			} else {
				// ---- 16-bit Real Mode, V86 Mode & 16-bit Protected Mode ----
				let segOverride = 0;
				let repPrefix16 = 0;
				let prefixCount = 0;
				while (
					(op === 0x26 || op === 0x2E || op === 0x36 || op === 0x3E || op === 0xF2 || op === 0xF3) &&
					prefixCount < 4
				) {
					if (op === 0xF2 || op === 0xF3) repPrefix16 = op;
					else segOverride = op;
					prefixCount++;
					if (cursor >= maxBytes) {
						op = -1;
						break;
					}
					op = readU8();
				}
				if (op < 0) {
					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}
				segOverride16 = segOverride;
				const commit16 = (): void => {
					if (segOverride === 0x26) usesEs = true;
					instrCount++;
				};

				// 16-bit String ops (A4/A5 MOVS, A6/A7 CMPS, AA/AB STOS, AC/AD LODS, AE/AF SCAS) with optional REP/REPE/REPNE
				if (
					op === 0xA4 || op === 0xA5 || op === 0xA6 || op === 0xA7 ||
					op === 0xAA || op === 0xAB || op === 0xAC || op === 0xAD ||
					op === 0xAE || op === 0xAF
				) {
					const isWord = (op & 1) !== 0;
					const sz: 1 | 2 = isWord ? 2 : 1;
					const bits: 8 | 16 = isWord ? 16 : 8;
					const isCompare = op === 0xA6 || op === 0xA7 || op === 0xAE || op === 0xAF;
					if (op !== 0xAC && op !== 0xAD) usesEs = true;

					// delta = (EFLAGS & FLAG_DF) ? -sz : sz -> TMP_C
					body.i32Const(-sz);
					body.i32Const(sz);
					body.localGet(LOC.EFLAGS);
					body.i32Const(FLAG_DF);
					body.op(WASM.I32_AND);
					body.op(WASM.SELECT);
					body.localSet(LOC.TMP_C);

					const emitSrcBase16 = (): void => {
						if (segOverride === 0x26) body.localGet(LOC.ES_BASE);
						else if (segOverride === 0x36) body.localGet(LOC.SS_BASE);
						else if (segOverride === 0x2E) body.i32Const(csBase | 0);
						else body.localGet(LOC.DS_BASE);
					};
					const emitStepReg16 = (regIdx: number): void => {
						body.emitReadReg16(regIdx);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I32_ADD);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_SCRATCH);
						body.emitWriteReg16FromLocal(regIdx, LOC.TMP_SCRATCH);
					};
					const emitStrStep16 = (): void => {
						if (op === 0xAC || op === 0xAD) {
							body.emitReadReg16(6);
							emitSrcBase16();
							body.op(WASM.I32_ADD);
							emitMemLoad(sz);
							body.localSet(LOC.TMP_RES);
							if (isWord) body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
							else body.emitWriteReg8FromLocal(0, LOC.TMP_RES);
							emitStepReg16(6);
						} else if (op === 0xAA || op === 0xAB) {
							body.emitReadReg16(7);
							body.localGet(LOC.ES_BASE);
							body.op(WASM.I32_ADD);
							if (isWord) body.emitReadReg16(0);
							else body.emitReadReg8(0);
							emitMemStore(sz, LOC.EFLAGS);
							emitStepReg16(7);
						} else if (op === 0xA4 || op === 0xA5) {
							body.emitReadReg16(6);
							emitSrcBase16();
							body.op(WASM.I32_ADD);
							emitMemLoad(sz);
							body.localSet(LOC.TMP_RES);
							body.emitReadReg16(7);
							body.localGet(LOC.ES_BASE);
							body.op(WASM.I32_ADD);
							body.localGet(LOC.TMP_RES);
							emitMemStore(sz, LOC.EFLAGS);
							emitStepReg16(6);
							emitStepReg16(7);
						} else if (op === 0xA6 || op === 0xA7) {
							body.emitReadReg16(6);
							emitSrcBase16();
							body.op(WASM.I32_ADD);
							emitMemLoad(sz);
							body.localSet(LOC.TMP_A);
							body.emitReadReg16(7);
							body.localGet(LOC.ES_BASE);
							body.op(WASM.I32_ADD);
							emitMemLoad(sz);
							body.localSet(LOC.TMP_B);
							body.emitAlu(7, bits);
							emitStepReg16(6);
							emitStepReg16(7);
						} else {
							body.emitReadReg16(7);
							body.localGet(LOC.ES_BASE);
							body.op(WASM.I32_ADD);
							emitMemLoad(sz);
							body.localSet(LOC.TMP_B);
							if (isWord) body.emitReadReg16(0);
							else body.emitReadReg8(0);
							body.localSet(LOC.TMP_A);
							body.emitAlu(7, bits);
							emitStepReg16(7);
						}
					};

					if (repPrefix16 !== 0) {
						body.emitReadReg16(1); // CX
						body.ifHint(WASM.BLOCK_VOID, 1);
						body.op(WASM.LOOP);
						body.op(WASM.BLOCK_VOID);
						emitStrStep16();
						body.emitReadReg16(1);
						body.i32Const(1);
						body.op(WASM.I32_SUB);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_SCRATCH);
						body.emitWriteReg16FromLocal(1, LOC.TMP_SCRATCH);
						body.localGet(LOC.TMP_SCRATCH);
						if (isCompare) {
							body.i32Const(0);
							body.op(WASM.I32_NE);
							body.localGet(LOC.EFLAGS);
							body.i32Const(FLAG_ZF);
							body.op(WASM.I32_AND);
							if (repPrefix16 === 0xF3) {
								body.i32Const(0);
								body.op(WASM.I32_NE);
							} else {
								body.op(WASM.I32_EQZ);
							}
							body.op(WASM.I32_AND);
						}
						body.brIfHint(0, 1);
						body.op(WASM.END); // end loop
						body.op(WASM.END); // end if
					} else {
						emitStrStep16();
					}
					commit16();
					continue;
				}

				if (repPrefix16 !== 0) {
					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}

				// 16-bit Flag ops: CLD (FC), STD (FD), CLC (F8), STC (F9), CMC (F5)
				if (op === 0xFC || op === 0xFD || op === 0xF8 || op === 0xF9 || op === 0xF5) {
					body.localGet(LOC.EFLAGS);
					if (op === 0xFC) {
						body.i32Const(~FLAG_DF);
						body.op(WASM.I32_AND);
					} else if (op === 0xFD) {
						body.i32Const(FLAG_DF);
						body.op(WASM.I32_OR);
					} else if (op === 0xF8) {
						body.i32Const(~FLAG_CF);
						body.op(WASM.I32_AND);
					} else if (op === 0xF9) {
						body.i32Const(FLAG_CF);
						body.op(WASM.I32_OR);
					} else {
						body.i32Const(FLAG_CF);
						body.op(WASM.I32_XOR);
					}
					body.localSet(LOC.EFLAGS);
					commit16();
					continue;
				}

				// 16-bit XCHG r/m8, r8 (0x86) / XCHG r/m16, r16 (0x87)
				if (op === 0x86 || op === 0x87) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0x86) {
						emitLoadRm8_16(m, segOverride);
						body.localSet(LOC.TMP_A);
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_B);
						emitStoreRm8_16(m, LOC.TMP_B);
						body.emitWriteReg8FromLocal(m.reg, LOC.TMP_A);
					} else {
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.TMP_A);
						body.emitReadReg16(m.reg);
						body.localSet(LOC.TMP_B);
						emitStoreRm16FromLocal(m, LOC.TMP_B);
						body.emitWriteReg16FromLocal(m.reg, LOC.TMP_A);
					}
					commit16();
					continue;
				}

				// 16-bit Group 4 byte (0xFE): /0 INC r/m8, /1 DEC r/m8
				if (op === 0xFE) {
					const m = decodeModRm16();
					if (!m || (m.reg !== 0 && m.reg !== 1)) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const isDec = m.reg === 1;
					emitLoadRm8_16(m, segOverride);
					body.localSet(LOC.TMP_A);
					body.i32Const(1);
					body.localSet(LOC.TMP_B);
					if (isPaged && m.isMem) {
						body.localGet(LOC.EFLAGS);
						body.localSet(LOC.SAVED_EFLAGS);
					}
					body.localGet(LOC.TMP_A);
					body.i32Const(1);
					body.op(isDec ? WASM.I32_SUB : WASM.I32_ADD);
					body.localTee(LOC.TMP_SCRATCH);
					body.i32Const(0xFF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.TMP_RES);
					if (isDec) body.emitSubFlags(8, false, true);
					else body.emitAddFlags(8, false, true);
					emitStoreRm8_16(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					commit16();
					continue;
				}

				// 16-bit 8-bit shifts: ROL/ROR/SHL/SHR/SAR r/m8 by imm8 (0xC0), 1 (0xD0), CL (0xD2)
				if (op === 0xC0 || op === 0xD0 || op === 0xD2) {
					const m = decodeModRm16();
					if (!m || m.reg === 2 || m.reg === 3) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					let imm = 1;
					if (op === 0xC0) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						imm = readU8();
					}
					emitLoadRm8_16(m, segOverride);
					body.localSet(LOC.TMP_A);
					if (op === 0xD2) body.emitReadReg8(1); // CL
					else body.i32Const(imm);
					body.localSet(LOC.TMP_B);
					if (isPaged && m.isMem) {
						body.localGet(LOC.EFLAGS);
						body.localSet(LOC.SAVED_EFLAGS);
					}
					body.emitShift8(m.reg);
					emitStoreRm8_16(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					commit16();
					continue;
				}
				const emitPush16FromLocal = (valLoc: number): void => {
					body.emitReadReg16(4);
					body.i32Const(2);
					body.op(WASM.I32_SUB);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.localTee(LOC.TMP_SCRATCH);
					body.localGet(LOC.SS_BASE);
					body.op(WASM.I32_ADD);
					body.localGet(valLoc);
					emitMemStore(2, LOC.EFLAGS);
					body.emitWriteReg16FromLocal(4, LOC.TMP_SCRATCH);
				};
				const emitPop16ToLocal = (valLoc: number): void => {
					body.emitReadReg16(4);
					body.localGet(LOC.SS_BASE);
					body.op(WASM.I32_ADD);
					emitMemLoad(2);
					body.localSet(valLoc);
					body.emitReadReg16(4);
					body.i32Const(2);
					body.op(WASM.I32_ADD);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.TMP_SCRATCH);
					body.emitWriteReg16FromLocal(4, LOC.TMP_SCRATCH);
				};
				const emitMoffsAddr16 = (off16: number): void => {
					body.i32Const(off16 & 0xFFFF);
					if (segOverride === 0x26) body.localGet(LOC.ES_BASE);
					else if (segOverride === 0x36) body.localGet(LOC.SS_BASE);
					else if (segOverride === 0x2E) body.i32Const(csBase | 0);
					else body.localGet(LOC.DS_BASE);
					body.op(WASM.I32_ADD);
				};

				if (op === 0x90) {
					commit16();
					continue;
				}

				// MOV r16, imm16 (B8..BF)
				if (op >= 0xB8 && op <= 0xBF) {
					if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					body.i32Const(readU16());
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg16FromLocal(op & 7, LOC.TMP_RES);
					commit16();
					continue;
				}

				// MOV r8, imm8 (B0..B7)
				if (op >= 0xB0 && op <= 0xB7) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					body.i32Const(readU8());
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg8FromLocal(op & 7, LOC.TMP_RES);
					commit16();
					continue;
				}

				// MOV AL/AX, moffs16 (A0/A1) / MOV moffs16, AL/AX (A2/A3)
				if (op >= 0xA0 && op <= 0xA3) {
					if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const off16 = readU16();
					if (op === 0xA0) {
						emitMoffsAddr16(off16);
						emitMemLoad(1);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg8FromLocal(0, LOC.TMP_RES);
					} else if (op === 0xA1) {
						emitMoffsAddr16(off16);
						emitMemLoad(2);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
					} else if (op === 0xA2) {
						if (segOverride === 0 || segOverride === 0x3E) writesDs = true;
						emitMoffsAddr16(off16);
						body.emitReadReg8(0);
						emitMemStore(1, LOC.EFLAGS);
					} else {
						if (segOverride === 0 || segOverride === 0x3E) writesDs = true;
						emitMoffsAddr16(off16);
						body.emitReadReg16(0);
						emitMemStore(2, LOC.EFLAGS);
					}
					commit16();
					continue;
				}

				// MOV r/m16, r16 (0x89) / MOV r16, r/m16 (0x8B)
				if (op === 0x89 || op === 0x8B) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0x89) {
						body.emitReadReg16(m.reg);
						body.localSet(LOC.TMP_RES);
						if (m.isMem) body.emitAddr16(m, false, segOverride, csBase);
						emitStoreRm16FromLocal(m, LOC.TMP_RES);
					} else {
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
					}
					commit16();
					continue;
				}

				// MOV r/m8, r8 (0x88) / MOV r8, r/m8 (0x8A)
				if (op === 0x88 || op === 0x8A) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0x88) {
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_RES);
						if (m.isMem) body.emitAddr16(m, false, segOverride, csBase);
						emitStoreRm8_16(m, LOC.TMP_RES);
					} else {
						emitLoadRm8_16(m, segOverride);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg8FromLocal(m.reg, LOC.TMP_RES);
					}
					commit16();
					continue;
				}

				// MOV r/m16, imm16 (0xC7 /0) / MOV r/m8, imm8 (0xC6 /0)
				if (op === 0xC7 || op === 0xC6) {
					const m = decodeModRm16();
					const immBytes = op === 0xC7 ? 2 : 1;
					if (!m || m.reg !== 0 || cursor + immBytes > maxBytes) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					const imm = op === 0xC7 ? readU16() : readU8();
					body.i32Const(imm);
					body.localSet(LOC.TMP_RES);
					if (m.isMem) body.emitAddr16(m, false, segOverride, csBase);
					if (op === 0xC7) emitStoreRm16FromLocal(m, LOC.TMP_RES);
					else emitStoreRm8_16(m, LOC.TMP_RES);
					commit16();
					continue;
				}

				// LEA r16, m (0x8D)
				if (op === 0x8D) {
					const m = decodeModRm16();
					if (!m || !m.isMem) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					body.emitAddr16(m, true);
					body.emitWriteReg16FromLocal(m.reg, LOC.TMP_ADDR);
					commit16();
					continue;
				}

				// ALU r/m16, r16 (01,09,11,19,21,29,31,39) and r16, r/m16 (03,0B,13,1B,23,2B,33,3B)
				if (op <= 0x3B && ((op & 7) === 1 || (op & 7) === 3)) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const aluOp = (op >> 3) & 7;
					if ((op & 7) === 1) {
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.TMP_A);
						body.emitReadReg16(m.reg);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem && aluOp !== 7) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(aluOp, 16);
						if (aluOp !== 7) emitStoreRm16FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					} else {
						body.emitReadReg16(m.reg);
						body.localSet(LOC.TMP_A);
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, 16);
						if (aluOp !== 7) body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
					}
					commit16();
					continue;
				}

				// ALU r/m8, r8 and r8, r/m8
				if (op <= 0x3A && ((op & 7) === 0 || (op & 7) === 2)) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const aluOp = (op >> 3) & 7;
					if ((op & 7) === 0) {
						emitLoadRm8_16(m, segOverride);
						body.localSet(LOC.TMP_A);
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem && aluOp !== 7) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(aluOp, 8);
						if (aluOp !== 7) emitStoreRm8_16(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					} else {
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_A);
						emitLoadRm8_16(m, segOverride);
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, 8);
						if (aluOp !== 7) body.emitWriteReg8FromLocal(m.reg, LOC.TMP_RES);
					}
					commit16();
					continue;
				}

				// ALU AX, imm16 (05..3D)
				if (op <= 0x3D && (op & 7) === 5) {
					if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const aluOp = (op >> 3) & 7;
					body.emitReadReg16(0);
					body.localSet(LOC.TMP_A);
					body.i32Const(readU16());
					body.localSet(LOC.TMP_B);
					body.emitAlu(aluOp, 16);
					if (aluOp !== 7) body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
					commit16();
					continue;
				}

				// ALU AL, imm8 (04..3C)
				if (op <= 0x3C && (op & 7) === 4) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const aluOp = (op >> 3) & 7;
					body.emitReadReg8(0);
					body.localSet(LOC.TMP_A);
					body.i32Const(readU8());
					body.localSet(LOC.TMP_B);
					body.emitAlu(aluOp, 8);
					if (aluOp !== 7) body.emitWriteReg8FromLocal(0, LOC.TMP_RES);
					commit16();
					continue;
				}

				// ALU r/m16, imm16 (0x81) / r/m16, imm8 (0x83) / r/m8, imm8 (0x80)
				if (op === 0x81 || op === 0x83 || op === 0x80) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const immBytes = op === 0x81 ? 2 : 1;
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const imm = op === 0x81 ? readU16() : op === 0x83 ? (readS8() & 0xFFFF) : readU8();
					if (op === 0x80) {
						emitLoadRm8_16(m, segOverride);
						body.localSet(LOC.TMP_A);
						body.i32Const(imm);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem && m.reg !== 7) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(m.reg, 8);
						if (m.reg !== 7) emitStoreRm8_16(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					} else {
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.TMP_A);
						body.i32Const(imm);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem && m.reg !== 7) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(m.reg, 16);
						if (m.reg !== 7) emitStoreRm16FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					}
					commit16();
					continue;
				}

				// TEST r/m8, r8 (0x84) / TEST r/m16, r16 (0x85)
				if (op === 0x84 || op === 0x85) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0x84) {
						emitLoadRm8_16(m, segOverride);
						body.emitReadReg8(m.reg);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 8);
					} else {
						emitLoadRm16(m, segOverride);
						body.emitReadReg16(m.reg);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 16);
					}
					commit16();
					continue;
				}

				// TEST AL, imm8 (0xA8) / TEST AX, imm16 (0xA9)
				if (op === 0xA8 || op === 0xA9) {
					const immBytes = op === 0xA8 ? 1 : 2;
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (op === 0xA8) {
						body.emitReadReg8(0);
						body.i32Const(readU8());
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 8);
					} else {
						body.emitReadReg16(0);
						body.i32Const(readU16());
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 16);
					}
					commit16();
					continue;
				}

				// INC r16 (40..47) / DEC r16 (48..4F)
				if (op >= 0x40 && op <= 0x4F) {
					const r = op & 7;
					const isDec = op >= 0x48;
					body.emitReadReg16(r);
					body.localSet(LOC.TMP_A);
					body.i32Const(1);
					body.localSet(LOC.TMP_B);
					body.localGet(LOC.TMP_A);
					body.i32Const(1);
					body.op(isDec ? WASM.I32_SUB : WASM.I32_ADD);
					body.localTee(LOC.TMP_SCRATCH);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg16FromLocal(r, LOC.TMP_RES);
					if (isDec) body.emitSubFlags(16, false, true);
					else body.emitAddFlags(16, false, true);
					commit16();
					continue;
				}

				// PUSH r16 (50..57) / POP r16 (58..5F)
				if (op >= 0x50 && op <= 0x57) {
					body.emitReadReg16(op & 7);
					body.localSet(LOC.TMP_RES);
					emitPush16FromLocal(LOC.TMP_RES);
					commit16();
					continue;
				}
				if (op >= 0x58 && op <= 0x5F) {
					const r = op & 7;
					emitPop16ToLocal(LOC.TMP_RES);
					body.emitWriteReg16FromLocal(r, LOC.TMP_RES);
					commit16();
					continue;
				}

				// PUSH imm16 (0x68) / PUSH imm8 (0x6A)
				if (op === 0x68 || op === 0x6A) {
					const immBytes = op === 0x68 ? 2 : 1;
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const imm = op === 0x68 ? readU16() : (readS8() & 0xFFFF);
					body.i32Const(imm);
					body.localSet(LOC.TMP_RES);
					emitPush16FromLocal(LOC.TMP_RES);
					commit16();
					continue;
				}

				// XCHG AX, r16 (91..97)
				if (op >= 0x91 && op <= 0x97) {
					const r = op & 7;
					body.emitReadReg16(0);
					body.localSet(LOC.TMP_A);
					body.emitReadReg16(r);
					body.localSet(LOC.TMP_B);
					body.emitWriteReg16FromLocal(0, LOC.TMP_B);
					body.emitWriteReg16FromLocal(r, LOC.TMP_A);
					commit16();
					continue;
				}

				// CBW (0x98) / CWD (0x99)
				if (op === 0x98) {
					body.emitReadReg8(0);
					body.i32Const(24);
					body.op(WASM.I32_SHL);
					body.i32Const(24);
					body.op(WASM.I32_SHR_S);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
					commit16();
					continue;
				}
				if (op === 0x99) {
					body.emitReadReg16(0);
					body.i32Const(16);
					body.op(WASM.I32_SHL);
					body.i32Const(31);
					body.op(WASM.I32_SHR_S);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg16FromLocal(2, LOC.TMP_RES);
					commit16();
					continue;
				}

				// LEAVE (0xC9)
				if (op === 0xC9) {
					body.emitReadReg16(5); // BP
					body.localGet(LOC.SS_BASE);
					body.op(WASM.I32_ADD);
					emitMemLoad(2);
					body.localSet(LOC.TMP_RES);
					body.emitReadReg16(5);
					body.i32Const(2);
					body.op(WASM.I32_ADD);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.TMP_SCRATCH);
					body.emitWriteReg16FromLocal(4, LOC.TMP_SCRATCH); // SP = BP + 2
					body.emitWriteReg16FromLocal(5, LOC.TMP_RES); // BP = popped
					commit16();
					continue;
				}

				// 16-bit ROL/ROR/SHL/SHR/SAR by imm8 (0xC1), 1 (0xD1), CL (0xD3)
				if (op === 0xC1 || op === 0xD1 || op === 0xD3) {
					const m = decodeModRm16();
					if (!m || m.reg === 2 || m.reg === 3) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					let imm = 1;
					if (op === 0xC1) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						imm = readU8();
					}
					emitLoadRm16(m, segOverride);
					body.localSet(LOC.TMP_A);
					if (op === 0xD3) body.emitReadReg8(1);
					else body.i32Const(imm);
					body.localSet(LOC.TMP_B);
					if (isPaged && m.isMem) {
						body.localGet(LOC.EFLAGS);
						body.localSet(LOC.SAVED_EFLAGS);
					}
					body.emitShift16(m.reg);
					emitStoreRm16FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					commit16();
					continue;
				}

				// Group 3 byte (0xF6): /0,/1 TEST, /2 NOT, /3 NEG
				if (op === 0xF6) {
					const m = decodeModRm16();
					if (!m || (m.reg !== 0 && m.reg !== 1 && m.reg !== 2 && m.reg !== 3)) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					if (m.reg === 0 || m.reg === 1) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const imm = readU8();
						emitLoadRm8_16(m, segOverride);
						body.i32Const(imm);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 8);
					} else if (m.reg === 2) {
						emitLoadRm8_16(m, segOverride);
						body.i32Const(0xFF);
						body.op(WASM.I32_XOR);
						body.localSet(LOC.TMP_RES);
						emitStoreRm8_16(m, LOC.TMP_RES);
					} else {
						body.i32Const(0);
						body.localSet(LOC.TMP_A);
						emitLoadRm8_16(m, segOverride);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(5, 8);
						emitStoreRm8_16(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					}
					commit16();
					continue;
				}

				// Group 3 word (0xF7): /0,/1 TEST, /2 NOT, /3 NEG
				if (op === 0xF7) {
					const m = decodeModRm16();
					if (!m || (m.reg !== 0 && m.reg !== 1 && m.reg !== 2 && m.reg !== 3)) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					if (m.reg === 0 || m.reg === 1) {
						if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const imm = readU16();
						emitLoadRm16(m, segOverride);
						body.i32Const(imm);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 16);
					} else if (m.reg === 2) {
						emitLoadRm16(m, segOverride);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_XOR);
						body.localSet(LOC.TMP_RES);
						emitStoreRm16FromLocal(m, LOC.TMP_RES);
					} else {
						body.i32Const(0);
						body.localSet(LOC.TMP_A);
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.emitAlu(5, 16);
						emitStoreRm16FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					}
					commit16();
					continue;
				}

				// Group 5 (0xFF): /0 INC, /1 DEC, /2 CALL r/m16, /4 JMP r/m16, /6 PUSH r/m16
				if (op === 0xFF) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (m.reg === 0 || m.reg === 1) {
						const isDec = m.reg === 1;
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.TMP_A);
						body.i32Const(1);
						body.localSet(LOC.TMP_B);
						if (isPaged && m.isMem) {
							body.localGet(LOC.EFLAGS);
							body.localSet(LOC.SAVED_EFLAGS);
						}
						body.localGet(LOC.TMP_A);
						body.i32Const(1);
						body.op(isDec ? WASM.I32_SUB : WASM.I32_ADD);
						body.localTee(LOC.TMP_SCRATCH);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						if (isDec) body.emitSubFlags(16, false, true);
						else body.emitAddFlags(16, false, true);
						emitStoreRm16FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						commit16();
						continue;
					}
					if (m.reg === 2) {
						const retIp = (startEip + cursor) & 0xFFFF;
						if (outTargets) outTargets.push(retIp);
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.NEXT_EIP);
						body.i32Const(retIp);
						body.localSet(LOC.TMP_RES);
						emitPush16FromLocal(LOC.TMP_RES);
						commit16();
						terminated = true;
						break;
					}
					if (m.reg === 4) {
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.NEXT_EIP);
						commit16();
						terminated = true;
						break;
					}
					if (m.reg === 6) {
						emitLoadRm16(m, segOverride);
						body.localSet(LOC.TMP_RES);
						emitPush16FromLocal(LOC.TMP_RES);
						commit16();
						continue;
					}
					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}

				// 2-byte 16-bit opcodes (0x0F 80..8F Jcc rel16)
				if (op === 0x0F) {
					if (cursor + 3 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const op2 = readU8();
					if (op2 >= 0x80 && op2 <= 0x8F) {
						const rel = readS16();
						const fallthrough = (startEip + cursor) & 0xFFFF;
						const target = (fallthrough + rel) & 0xFFFF;
						if (outTargets) outTargets.push(target, fallthrough);
						blockTargetEip = target;
						blockFallthroughEip = fallthrough;
						commit16();
						if (target === startEip) {
							isSelfLoop = true;
							body.emitCond(op2 & 0x0F);
						} else {
							body.i32Const(target);
							body.i32Const(fallthrough);
							body.emitCond(op2 & 0x0F);
							body.op(WASM.SELECT);
							body.localSet(LOC.NEXT_EIP);
						}
						terminated = true;
						break;
					}
					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}

				// Jcc rel8 (70..7F) - terminator
				if (op >= 0x70 && op <= 0x7F) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const rel = readS8();
					const fallthrough = (startEip + cursor) & 0xFFFF;
					const target = (fallthrough + rel) & 0xFFFF;
					if (outTargets) outTargets.push(target, fallthrough);
					blockTargetEip = target;
					blockFallthroughEip = fallthrough;
					commit16();
					if (target === startEip) {
						isSelfLoop = true;
						body.emitCond(op & 0x0F);
					} else {
						body.i32Const(target);
						body.i32Const(fallthrough);
						body.emitCond(op & 0x0F);
						body.op(WASM.SELECT);
						body.localSet(LOC.NEXT_EIP);
					}
					terminated = true;
					break;
				}

				// String ops: LODSB (0xAC), LODSW (0xAD), STOSB (0xAA), STOSW (0xAB), MOVSB (0xA4), MOVSW (0xA5)
				if (op === 0xAC || op === 0xAD || op === 0xAA || op === 0xAB || op === 0xA4 || op === 0xA5) {
					const isWord = (op & 1) !== 0;
					const sz = isWord ? 2 : 1;
					const emitStepDelta = (): void => {
						body.i32Const(-sz);
						body.i32Const(sz);
						body.localGet(LOC.EFLAGS);
						body.i32Const(FLAG_DF);
						body.op(WASM.I32_AND);
						body.op(WASM.SELECT);
					};
					if (op === 0xAC || op === 0xAD) {
						// LODSB/LODSW: load [seg:SI] into AL/AX, SI += delta
						body.emitReadReg16(6);
						if (segOverride === 0x26) body.localGet(LOC.ES_BASE);
						else if (segOverride === 0x36) body.localGet(LOC.SS_BASE);
						else if (segOverride === 0x2E) body.i32Const(csBase | 0);
						else body.localGet(LOC.DS_BASE);
						body.op(WASM.I32_ADD);
						emitMemLoad(sz);
						body.localSet(LOC.TMP_RES);
						if (isWord) body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
						else body.emitWriteReg8FromLocal(0, LOC.TMP_RES);
						body.emitReadReg16(6);
						emitStepDelta();
						body.op(WASM.I32_ADD);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_SCRATCH);
						body.emitWriteReg16FromLocal(6, LOC.TMP_SCRATCH);
					} else if (op === 0xAA || op === 0xAB) {
						// STOSB/STOSW: store AL/AX to [ES:DI], DI += delta
						usesEs = true;
						body.emitReadReg16(7);
						body.localGet(LOC.ES_BASE);
						body.op(WASM.I32_ADD);
						if (isWord) body.emitReadReg16(0);
						else body.emitReadReg8(0);
						emitMemStore(sz, LOC.EFLAGS);
						body.emitReadReg16(7);
						emitStepDelta();
						body.op(WASM.I32_ADD);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_SCRATCH);
						body.emitWriteReg16FromLocal(7, LOC.TMP_SCRATCH);
					} else {
						// MOVSB/MOVSW: [ES:DI] = [seg:SI], SI += delta, DI += delta
						usesEs = true;
						body.emitReadReg16(6);
						if (segOverride === 0x26) body.localGet(LOC.ES_BASE);
						else if (segOverride === 0x36) body.localGet(LOC.SS_BASE);
						else if (segOverride === 0x2E) body.i32Const(csBase | 0);
						else body.localGet(LOC.DS_BASE);
						body.op(WASM.I32_ADD);
						emitMemLoad(sz);
						body.localSet(LOC.TMP_RES);
						body.emitReadReg16(7);
						body.localGet(LOC.ES_BASE);
						body.op(WASM.I32_ADD);
						body.localGet(LOC.TMP_RES);
						emitMemStore(sz, LOC.EFLAGS);
						body.emitReadReg16(6);
						emitStepDelta();
						body.op(WASM.I32_ADD);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_SCRATCH);
						body.emitWriteReg16FromLocal(6, LOC.TMP_SCRATCH);
						body.emitReadReg16(7);
						emitStepDelta();
						body.op(WASM.I32_ADD);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_SCRATCH);
						body.emitWriteReg16FromLocal(7, LOC.TMP_SCRATCH);
					}
					commit16();
					continue;
				}

				// JCXZ rel8 (0xE3) - terminator
				if (op === 0xE3) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const rel = readS8();
					const fallthrough = (startEip + cursor) & 0xFFFF;
					const target = (fallthrough + rel) & 0xFFFF;
					if (outTargets) outTargets.push(target, fallthrough);
					blockTargetEip = target;
					blockFallthroughEip = fallthrough;
					commit16();
					if (target === startEip) {
						isSelfLoop = true;
						body.emitReadReg16(1);
						body.op(WASM.I32_EQZ);
					} else {
						body.i32Const(target);
						body.i32Const(fallthrough);
						body.emitReadReg16(1);
						body.op(WASM.I32_EQZ);
						body.op(WASM.SELECT);
						body.localSet(LOC.NEXT_EIP);
					}
					terminated = true;
					break;
				}

				// LOOP rel8 (0xE2) - terminator
				if (op === 0xE2) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const rel = readS8();
					const fallthrough = (startEip + cursor) & 0xFFFF;
					const target = (fallthrough + rel) & 0xFFFF;
					if (outTargets) outTargets.push(target, fallthrough);
					blockTargetEip = target;
					blockFallthroughEip = fallthrough;
					// CX = (CX - 1) & 0xFFFF
					body.emitReadReg16(1);
					body.i32Const(1);
					body.op(WASM.I32_SUB);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg16FromLocal(1, LOC.TMP_RES);
					commit16();
					if (target === startEip) {
						isSelfLoop = true;
						body.localGet(LOC.TMP_RES);
						body.i32Const(0);
						body.op(WASM.I32_NE);
					} else {
						body.i32Const(target);
						body.i32Const(fallthrough);
						body.localGet(LOC.TMP_RES);
						body.i32Const(0);
						body.op(WASM.I32_NE);
						body.op(WASM.SELECT);
						body.localSet(LOC.NEXT_EIP);
					}
					terminated = true;
					break;
				}

				// JMP rel8 (0xEB) / JMP rel16 (0xE9) - terminator
				if (op === 0xEB || op === 0xE9) {
					const immBytes = op === 0xEB ? 1 : 2;
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const rel = op === 0xEB ? readS8() : readS16();
					const target = ((startEip + cursor) + rel) & 0xFFFF;
					if (outTargets) outTargets.push(target);
					blockTargetEip = target;
					commit16();
					if (target === startEip) {
						isSelfLoop = true;
						body.i32Const(1);
					} else {
						body.i32Const(target);
						body.localSet(LOC.NEXT_EIP);
					}
					terminated = true;
					break;
				}

				// CALL rel16 (0xE8) - terminator
				if (op === 0xE8) {
					if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const rel = readS16();
					const retIp = (startEip + cursor) & 0xFFFF;
					const target = (retIp + rel) & 0xFFFF;
					if (outTargets) outTargets.push(target, retIp);
					blockTargetEip = target;
					body.i32Const(retIp);
					body.localSet(LOC.TMP_RES);
					emitPush16FromLocal(LOC.TMP_RES);
					body.i32Const(target);
					body.localSet(LOC.NEXT_EIP);
					commit16();
					terminated = true;
					break;
				}

				// RET (0xC3) / RET imm16 (0xC2) - terminator
				if (op === 0xC3 || op === 0xC2) {
					let popExtra = 0;
					if (op === 0xC2) {
						if (cursor + 2 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						popExtra = readU16();
					}
					emitPop16ToLocal(LOC.NEXT_EIP);
					if (popExtra !== 0) {
						body.emitReadReg16(4);
						body.i32Const(popExtra);
						body.op(WASM.I32_ADD);
						body.i32Const(0xFFFF);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_SCRATCH);
						body.emitWriteReg16FromLocal(4, LOC.TMP_SCRATCH);
					}
					commit16();
					terminated = true;
					break;
				}

				// Unsupported 16-bit opcode
				cursor = instrStartCursor;
				body.truncate(codeMark);
				break;
			}
		}
			if (
				pass === 0 &&
				(isSelfLoop || sideExits > 0) &&
				body.spillCount > 0 &&
				(body.dirtyRegsMask !== body.firstSpillMask || (body.dirtyEflags && !body.firstSpillEflags))
			) {
				seedDirtyMask = body.dirtyRegsMask;
				seedDirtyEflags = body.dirtyEflags;
				continue;
			}
			break;
		}
		if (outTargets && !terminated) {
			if (instrCount >= MAX_BLOCK_INSTRS && cursor > 0) {
				outTargets.push(is32 ? ((startEip + cursor) >>> 0) : ((startEip + cursor) & 0xFFFF));
			} else if (cursor < maxBytes) {
				this.scanExtraBranches(codeBuf, codeBase, cursor, maxBytes, startEip, is32, outTargets);
			}
		}

		// Require a self-loop in 16-bit Real Mode (avoids WASM compile overhead on short boot blocks).
		// In 32-bit and 16-bit Protected Mode, allow short terminated blocks (>= 1 insn) and linear blocks (>= 2 insns)
		// so interactive UI code (TEST+Jcc, POP+RET, IAT JMP thunks, Win98 USER/GDI) stays in WASM bursts.
		const allowShort = is32 || isPm16;
		const isCrossPageBridge = cursor > crossPageStop;
		if (!isSelfLoop && (!allowShort || instrCount < 1 || (!terminated && !isCrossPageBridge && instrCount < 2))) return null;

		const endEip = is32 ? ((startEip + cursor) >>> 0) : ((startEip + cursor) & 0xFFFF);

		// Assemble full function: prologue (load touched state) + body (or self-loop) + epilogue (store dirty state)
		const full = new WasmEmitter(stateBase, this.fullScratch);

		const loadMask = body.readRegsMask | body.dirtyRegsMask;
		for (let r = 0; r < 8; r++) {
			if ((loadMask & (1 << r)) !== 0) {
				full.i32LoadState(r * 4);
				full.regSet(r);
			}
		}
		if (body.readEflags || body.dirtyEflags) {
			full.i32LoadState(STATE_OFF.EFLAGS);
			full.localSet(LOC.EFLAGS);
		}
		if (!is32) {
			full.i32LoadState(STATE_OFF.DS_BASE);
			full.localSet(LOC.DS_BASE);
			full.i32LoadState(STATE_OFF.SS_BASE);
			full.localSet(LOC.SS_BASE);
			if (usesEs) {
				full.i32LoadState(STATE_OFF.ES_BASE);
				full.localSet(LOC.ES_BASE);
			}
		} else if (usesFs) {
			full.i32LoadState(STATE_OFF.FS_BASE);
			full.localSet(LOC.FS_BASE);
		}
		if (isPaged && inlineMem) {
			full.i32Const(-1);
			full.localSet(LOC.CACHE_R_VPN);
			full.i32Const(-1);
			full.localSet(LOC.CACHE_W_VPN);
		}

		const storeMask = body.dirtyRegsMask;
		const storeEflags = body.dirtyEflags;
		const emitDirtyEpilogueStores = (): void => {
			for (let r = 0; r < 8; r++) {
				if ((storeMask & (1 << r)) !== 0) {
					full.i32StoreState(r * 4, REG_BASE + r);
				}
			}
			if (storeEflags) {
				full.i32StoreState(STATE_OFF.EFLAGS, LOC.EFLAGS);
			}
			full.i32StoreState(STATE_OFF.NEXT_EIP, LOC.NEXT_EIP);
		};

		const countsInstructions = sideExits > 0 || hadRdtsc;
		if (countsInstructions) {
			// Superblock with side-exits (and optional self-loop): ITERS tracks exact instructions executed.
			full.i32Const(0);
			full.localSet(LOC.ITERS);
			full.i32Const(endEip | 0);
			full.localSet(LOC.NEXT_EIP);

			full.op(WASM.BLOCK);
			full.op(WASM.BLOCK_VOID); // $super_exit
			full.op(WASM.LOOP);
			full.op(WASM.BLOCK_VOID); // $head
			full.appendEmitter(body);

			if (isSelfLoop) {
				full.localSet(LOC.TMP_SCRATCH); // branch condition (0 or 1)
				full.localGet(LOC.ITERS);
				full.i32Const(instrCount);
				full.op(WASM.I32_ADD);
				full.localSet(LOC.ITERS);

				full.localGet(LOC.TMP_SCRATCH);
				full.ifHint(WASM.BLOCK_VOID, 1);
				// Branch taken: if ITERS + instrCount <= MAX_ITERS, continue loop (br 1 -> $head)
				full.localGet(LOC.ITERS);
				full.i32Const(instrCount);
				full.op(WASM.I32_ADD);
				full.localGet(LOC.MAX_ITERS);
				full.op(WASM.I32_LE_S);
				full.brIfHint(1, 1);
				full.i32Const(startEip | 0);
				full.localSet(LOC.NEXT_EIP);
				full.op(WASM.END);
			} else {
				if (!terminated) {
					full.i32Const(endEip | 0);
					full.localSet(LOC.NEXT_EIP);
				}
				full.localGet(LOC.ITERS);
				full.i32Const(instrCount);
				full.op(WASM.I32_ADD);
				full.localSet(LOC.ITERS);
			}

			full.op(WASM.END); // end loop
			full.op(WASM.END); // end block $super_exit

			emitDirtyEpilogueStores();
			full.localGet(LOC.ITERS);
		} else if (isSelfLoop) {
			full.i32Const(0);
			full.localSet(LOC.ITERS);
			full.i32Const(endEip | 0);
			full.localSet(LOC.NEXT_EIP);

			full.op(WASM.LOOP);
			full.op(WASM.BLOCK_VOID);
			full.appendEmitter(body);
			full.localSet(LOC.TMP_SCRATCH); // branch condition (0 or 1)

			full.localGet(LOC.ITERS);
			full.i32Const(1);
			full.op(WASM.I32_ADD);
			full.localSet(LOC.ITERS);

			full.localGet(LOC.TMP_SCRATCH);
			full.ifHint(WASM.BLOCK_VOID, 1);
			full.localGet(LOC.ITERS);
			full.localGet(LOC.MAX_ITERS);
			full.op(WASM.I32_LT_S);
			full.brIfHint(1, 1);
			// Budget exhausted while branch taken -> resume at startEip
			full.i32Const(startEip | 0);
			full.localSet(LOC.NEXT_EIP);
			full.op(WASM.END); // end if

			full.op(WASM.END); // end loop

			emitDirtyEpilogueStores();
			full.localGet(LOC.ITERS);
			full.i32Const(instrCount);
			full.op(WASM.I32_MUL);
		} else {
			full.appendEmitter(body);
			if (!terminated) {
				full.i32Const(endEip | 0);
				full.localSet(LOC.NEXT_EIP);
			}
			emitDirtyEpilogueStores();
			full.i32Const(instrCount);
		}

		if (!terminated) {
			blockFallthroughEip = endEip;
		}
		return {
			key,
			startEip,
			endEip,
			csBase,
			physPage,
			secondPhysPage: cursor > crossPageStop ? secondPhysPage : -1,
			physStart: physPage + pageStartOff,
			physEnd: Math.min(physPage + 0x1000, physPage + pageStartOff + cursor),
			fastSlot: ((startEip ^ (startEip >>> 12) ^ (csBase >>> 4)) & FAST_TABLE_MASK),
			instrCount,
			isSelfLoop,
			countsInstructions,
			is32,
			isPaged,
			isUser,
			usesFs,
			usesEs,
			writesDs,
			usesXmm,
			usesSregs,
			usesRdtsc: hadRdtsc,
			targetEip: blockTargetEip,
			fallthroughEip: blockFallthroughEip,
			code: (outTargets !== undefined || this.aotRecorder !== null || this.asyncCompile)
				? full.buf.slice(0, full.len)
				: full.buf.subarray(0, full.len),
			branchHints: full.branchHints,
		};
	}
}
