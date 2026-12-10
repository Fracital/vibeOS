// vibeDOS x86 16/32-bit Basic Block WebAssembly JIT Compiler.
// Compiles hot 32-bit flat Protected Mode (unpaged and 2-level paged) and 16-bit Real Mode
// basic blocks and tight self-loops directly to WebAssembly.Module binaries.

import {
	DosMemory,
	WASM_META_CPU_STATE_OFF,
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

const FLAG_CF = 0x0001;
const FLAG_PF = 0x0004;
const FLAG_AF = 0x0010;
const FLAG_ZF = 0x0040;
const FLAG_SF = 0x0080;
const FLAG_TF = 0x0100;
const FLAG_IF = 0x0200;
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
	BLOCK_VOID: 0x40,
	BLOCK: 0x02,
	LOOP: 0x03,
	IF: 0x04,
	ELSE: 0x05,
	END: 0x0B,
	BR: 0x0C,
	BR_IF: 0x0D,
	CALL: 0x10,
	SELECT: 0x1B,
	LOCAL_GET: 0x20,
	LOCAL_SET: 0x21,
	LOCAL_TEE: 0x22,
	I32_LOAD: 0x28,
	I32_LOAD8_U: 0x2D,
	I32_LOAD16_U: 0x2F,
	I32_STORE: 0x36,
	I32_STORE8: 0x3A,
	I32_STORE16: 0x3B,
	I32_CONST: 0x41,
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
	I32_POPCNT: 0x69,
	I32_ADD: 0x6A,
	I32_SUB: 0x6B,
	I32_MUL: 0x6C,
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
	I64_OR: 0x84,
	I64_SHL: 0x86,
	I64_SHR_U: 0x88,
	I64_CONST: 0x42,
	I64_EXTEND_I32_U: 0xAD,
} as const;

// Imported function indices in every compiled module.
const IMP = {
	R8: 0,
	R16: 1,
	R32: 2,
	W8: 3,
	W16: 4,
	W32: 5,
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
	EXTRA_LOCALS: 26,
} as const;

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

interface BranchHint {
	offset: number;
	likely: 0 | 1;
}

class WasmEmitter {
	readonly code: number[] = [];
	readonly branchHints: BranchHint[] = [];
	readonly stateBase: number;
	hasCall = false;

	constructor(stateBase = 0) {
		this.stateBase = stateBase >>> 0;
	}

	ifHint(blockType: number, likely: 0 | 1): void {
		this.branchHints.push({ offset: this.code.length, likely });
		this.code.push(WASM.IF, blockType);
	}

	brIfHint(depth: number, likely: 0 | 1): void {
		this.branchHints.push({ offset: this.code.length, likely });
		this.code.push(WASM.BR_IF);
		pushU32Leb(this.code, depth);
	}

	truncate(codeLen: number): void {
		this.code.length = codeLen;
		while (this.branchHints.length > 0 && this.branchHints[this.branchHints.length - 1].offset >= codeLen) {
			this.branchHints.pop();
		}
	}

	appendEmitter(other: WasmEmitter): void {
		const baseOffset = this.code.length;
		const src = other.code;
		for (let i = 0; i < src.length; i++) this.code.push(src[i]);
		const hints = other.branchHints;
		for (let i = 0; i < hints.length; i++) {
			this.branchHints.push({ offset: baseOffset + hints[i].offset, likely: hints[i].likely });
		}
	}

	localGet(idx: number): void {
		this.code.push(WASM.LOCAL_GET);
		pushU32Leb(this.code, idx);
	}

	localSet(idx: number): void {
		this.code.push(WASM.LOCAL_SET);
		pushU32Leb(this.code, idx);
	}

	localTee(idx: number): void {
		this.code.push(WASM.LOCAL_TEE);
		pushU32Leb(this.code, idx);
	}

	i32Const(val: number): void {
		this.code.push(WASM.I32_CONST);
		pushI32Leb(this.code, val | 0);
	}

	i64Const(val: number): void {
		this.code.push(WASM.I64_CONST);
		pushI32Leb(this.code, val | 0);
	}

	i32LoadMem(opcode: number, align: number, offset: number): void {
		this.code.push(opcode, align);
		pushU32Leb(this.code, offset >>> 0);
	}

	i32StoreMem(opcode: number, align: number, offset: number): void {
		this.code.push(opcode, align);
		pushU32Leb(this.code, offset >>> 0);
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

	emitSpillState(eflagsLoc: number, instrEip: number): void {
		for (let r = 0; r < 8; r++) {
			this.i32StoreState(r * 4, REG_BASE + r);
		}
		this.i32StoreState(STATE_OFF.EFLAGS, eflagsLoc);
		this.i32StoreStateConst(STATE_OFF.NEXT_EIP, instrEip);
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
		this.code.push(WASM.TYPE_I32); // $done (result i32)
		this.op(WASM.BLOCK);
		this.code.push(WASM.BLOCK_VOID); // $slow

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
		pushU32Leb(this.code, 2); // br $done with loaded i32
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
		pushU32Leb(this.code, 1); // br $done with loaded i32

		this.op(WASM.END); // end $slow
		this.emitSpillState(LOC.EFLAGS, instrEip);
		this.localGet(LOC.MEM_ADDR);
		this.call(impFn);
		this.i32Const(-1);
		this.localSet(LOC.CACHE_R_VPN);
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
			this.code.push(WASM.BLOCK_VOID); // $done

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

			// In direct RAM range: check jitCodePages[addr >>> 12] === 0 (and same-page if width > 1)
			this.localGet(LOC.MEM_ADDR);
			this.i32Const(12);
			this.op(WASM.I32_SHR_U);
			this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_PAGES_OFF);
			this.op(WASM.I32_EQZ);
			if (width > 1) {
				this.localGet(LOC.MEM_ADDR);
				this.i32Const(0xFFF);
				this.op(WASM.I32_AND);
				this.i32Const(0x1000 - width);
				this.op(WASM.I32_LE_U);
				this.op(WASM.I32_AND);
			}
			this.ifHint(WASM.BLOCK_VOID, 1);
			this.localGet(LOC.MEM_ADDR);
			this.localGet(LOC.MEM_VAL);
			this.i32StoreMem(storeOp, 0, 0);
			this.op(WASM.BR);
			pushU32Leb(this.code, 2); // br $done
			this.op(WASM.END);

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
		this.code.push(WASM.BLOCK_VOID); // $done
		this.op(WASM.BLOCK);
		this.code.push(WASM.BLOCK_VOID); // $slow

		if (width > 1) {
			this.localGet(LOC.MEM_ADDR);
			this.i32Const(0xFFF);
			this.op(WASM.I32_AND);
			this.i32Const(0x1000 - width);
			this.op(WASM.I32_GT_U);
			this.brIfHint(0, 0);
		}

		// vpn = lin >>> 12; slot = vpn & 0xFFF; check tlbTag[slot] === vpn
		this.localGet(LOC.MEM_ADDR);
		this.i32Const(12);
		this.op(WASM.I32_SHR_U);
		this.localTee(LOC.MEM_VPN);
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

		// physPage = tlbPhys[slot]; check jitCodePages[physPage >>> 12] === 0
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.i32LoadMem(WASM.I32_LOAD, 0x02, metaBase + WASM_META_TLB_PHYS_OFF);
		this.localTee(LOC.MEM_PHYS); // physPage
		this.i32Const(12);
		this.op(WASM.I32_SHR_U);
		this.i32LoadMem(WASM.I32_LOAD8_U, 0, metaBase + WASM_META_JIT_PAGES_OFF);
		this.brIfHint(0, 0);

		// HIT: direct WASM store to physPage | (lin & 0xFFF)
		this.localGet(LOC.MEM_PHYS);
		this.localGet(LOC.MEM_ADDR);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);
		this.localGet(LOC.MEM_VAL);
		this.i32StoreMem(storeOp, 0, 0);
		this.op(WASM.BR);
		pushU32Leb(this.code, 1); // br $done

		this.op(WASM.END); // end $slow
		this.emitSpillState(eflagsLoc, instrEip);
		this.localGet(LOC.MEM_ADDR);
		this.localGet(LOC.MEM_VAL);
		this.call(impFn);
		this.i32Const(-1);
		this.localSet(LOC.CACHE_R_VPN);
		this.op(WASM.END); // end $done
	}

	call(fnIdx: number): void {
		this.hasCall = true;
		this.code.push(WASM.CALL);
		pushU32Leb(this.code, fnIdx);
	}

	op(opcode: number): void {
		this.code.push(opcode);
	}

	regGet(r: number): void {
		this.localGet(REG_BASE + r);
	}

	regSet(r: number): void {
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

	// Emit 16-bit Real Mode linear address (segBase + (off & 0xFFFF)) into LOC.TMP_ADDR.
	// If forLea is true, stores only (off & 0xFFFF) without segBase.
	emitAddr16(m: DecodedModRm16, forLea = false): void {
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
			this.localGet(m.useSs ? LOC.SS_BASE : LOC.DS_BASE);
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
	private emitSzpBits(resLoc: number, width: 8 | 16 | 32): void {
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
			this.code.push(WASM.BLOCK_VOID);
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
			this.code.push(WASM.BLOCK_VOID);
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
			this.code.push(WASM.BLOCK_VOID);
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
			this.code.push(WASM.BLOCK_VOID);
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
			this.code.push(WASM.BLOCK_VOID);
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
			this.code.push(WASM.BLOCK_VOID);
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
			this.code.push(WASM.BLOCK_VOID);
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

function buildWasmModuleBytes(
	bodyCode: number[],
	memPages: number,
	memShared: boolean,
	branchHints?: readonly BranchHint[],
): Uint8Array {
	const out: number[] = [
		0x00, 0x61, 0x73, 0x6D, // \0asm
		0x01, 0x00, 0x00, 0x00, // version 1
	];

	// Type section (id=1):
	// type 0: (i32) -> (i32)       [r8, r16, r32, run]
	// type 1: (i32, i32) -> ()     [w8, w16, w32]
	const typeSec: number[] = [
		2,
		0x60, 1, WASM.TYPE_I32, 1, WASM.TYPE_I32,
		0x60, 2, WASM.TYPE_I32, WASM.TYPE_I32, 0,
	];
	pushSection(out, 1, typeSec);

	// Import section (id=2): memory + r8, r16, r32, w8, w16, w32
	const impSec: number[] = [];
	pushU32Leb(impSec, 7);
	// env.memory (min=memPages, max=memPages, shared=memShared)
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
	];
	for (const [name, typeIdx] of impFns) {
		pushAscii(impSec, 'env');
		pushAscii(impSec, name);
		impSec.push(0x00, typeIdx);
	}
	pushSection(out, 2, impSec);

	// Function section (id=3): 1 function of type 0 (index 6)
	pushSection(out, 3, [1, 0]);

	// Export section (id=7): export "run" -> func 6
	const expSec: number[] = [1];
	pushAscii(expSec, 'run');
	expSec.push(0x00, 6);
	pushSection(out, 7, expSec);

	// Locals header: 1 local declaration group: EXTRA_LOCALS of type i32
	const localsHeader: number[] = [];
	pushU32Leb(localsHeader, 1);
	pushU32Leb(localsHeader, LOC.EXTRA_LOCALS);
	localsHeader.push(WASM.TYPE_I32);

	// Custom section (id=0): metadata.code.branch_hint (must precede Code section)
	if (branchHints && branchHints.length > 0) {
		const hintSec: number[] = [];
		pushAscii(hintSec, 'metadata.code.branch_hint');
		pushU32Leb(hintSec, 1); // 1 function
		pushU32Leb(hintSec, 6); // func_idx = 6 (after 6 imported fns r8..w32)
		pushU32Leb(hintSec, branchHints.length);
		for (let i = 0; i < branchHints.length; i++) {
			pushU32Leb(hintSec, localsHeader.length + branchHints[i].offset);
			hintSec.push(1, branchHints[i].likely);
		}
		pushSection(out, 0, hintSec);
	}

	// Code section (id=10)
	const funcBody: number[] = [...localsHeader];
	for (let i = 0; i < bodyCode.length; i++) funcBody.push(bodyCode[i]);
	funcBody.push(WASM.END);

	const codeSec: number[] = [];
	pushU32Leb(codeSec, 1);
	pushU32Leb(codeSec, funcBody.length);
	for (let i = 0; i < funcBody.length; i++) codeSec.push(funcBody[i]);
	pushSection(out, 10, codeSec);

	return new Uint8Array(out);
}

export interface CompiledDosBlock {
	key: number;
	startEip: number;
	endEip: number;
	physPage: number;
	fastSlot: number;
	instrCount: number;
	isSelfLoop: boolean;
	is32: boolean;
	isPaged: boolean;
	isUser: boolean;
	usesFs: boolean;
	fn: (maxIters: number) => number;
}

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

const HOT_THRESHOLD = 48;
const MAX_BLOCK_INSTRS = 64;
const MAX_CACHE_BLOCKS = 4096;
const EVICT_BATCH_BLOCKS = 64;
const MAX_LOOP_ITERS = 16384;
const FAST_TABLE_SIZE = 4096;
const FAST_TABLE_MASK = FAST_TABLE_SIZE - 1;
const DEFAULT_AOT_MAX_BLOCKS = 128;
const DEFAULT_AOT_MAX_TIME_MS = 15;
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
	private readonly uncompilable = new Set<number>();

	private lastSmcVersion = 0;
	private smcInvalidatedInRun = false;

	enabled = true;
	hotThreshold = HOT_THRESHOLD;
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
				16,
			);
		} else {
			this.wasmMem = new WebAssembly.Memory({ initial: 1, maximum: 1 });
			this.metaBase = 0;
			this.memPages = 1;
			this.memShared = false;
			this.inlineMem = false;
			this.stateU32 = new Uint32Array(this.wasmMem.buffer, 0, 16);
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
			},
		};
	}

	private evictOldestBlocks(count = EVICT_BATCH_BLOCKS): void {
		let evicted = 0;
		for (const [k, b] of this.blocks) {
			this.blocks.delete(k);
			const set = this.blocksByPage.get(b.physPage);
			if (set) {
				set.delete(b);
				if (set.size === 0) {
					this.blocksByPage.delete(b.physPage);
					const pageIdx = b.physPage >>> 12;
					if (pageIdx < this.memory.jitCodePages.length) {
						this.memory.jitCodePages[pageIdx] = 0;
					}
				}
			}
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
	}

	invalidatePage(physPage: number): void {
		const page = (physPage & 0xFFFFF000) >>> 0;
		const set = this.blocksByPage.get(page);
		if (set) {
			for (const block of set) {
				this.blocks.delete(block.key);
				if (this.fastBlocks[block.fastSlot] === block) {
					this.fastBlocks[block.fastSlot] = null;
				}
			}
			this.blocksByPage.delete(page);
			this.stats.cacheFlushes++;
		}
		this.uncompilable.clear();
		const pageIdx = page >>> 12;
		if (pageIdx < this.memory.jitCodePages.length) {
			this.memory.jitCodePages[pageIdx] = 0;
		}
	}

	clearCache(): void {
		if (this.blocks.size > 0 || this.uncompilable.size > 0) {
			this.blocks.clear();
			this.blocksByPage.clear();
			this.fastBlocks.fill(null);
			this.hitCounts.fill(0);
			this.uncompilable.clear();
			this.memory.clearJitCodePages();
			this.stats.cacheFlushes++;
		}
		this.lastSmcVersion = this.memory.smcVersion;
	}

	private lookupOrCompile(
		startEip: number,
		csBase: number,
		csSel: number,
		is32: boolean,
		isPaged: boolean,
		isUser: boolean,
	): CompiledDosBlock | null {
		let key: number;
		if (is32) {
			if (isPaged) {
				const vpn = startEip >>> 12;
				const tlbSlot = vpn & 0xFFF;
				if (this.mmu.tlbTag[tlbSlot] !== vpn) return null;
				const flags = this.mmu.tlbFlags[tlbSlot];
				if ((flags & TLB_FLAG_DIRECT_RAM) === 0) return null;
				if (isUser && (flags & TLB_FLAG_USER) === 0) return null;
				const physAddr = (this.mmu.tlbPhys[tlbSlot] | (startEip & 0xFFF)) >>> 0;
				key = (isUser ? 0x4_0000_0000 : 0x3_0000_0000) + physAddr;
			} else {
				key = (isUser ? 0x2_0000_0000 : 0x1_0000_0000) + startEip;
			}
		} else {
			key = (csSel * 0x10000) + startEip;
		}

		const slot = ((startEip ^ (startEip >>> 12) ^ (csBase >>> 4)) & FAST_TABLE_MASK);
		let block = this.fastBlocks[slot];
		if (block && block.key === key && block.startEip === startEip) {
			return block;
		}
		block = this.blocks.get(key) ?? null;
		if (block) {
			if (block.startEip === startEip) {
				this.fastBlocks[slot] = block;
				return block;
			}
			// Same physical address aliased at a different virtual address: fall back safely.
			return null;
		}

		const hits = this.hitCounts[slot] + 1;
		if (hits < this.hotThreshold) {
			this.hitCounts[slot] = hits;
			return null;
		}
		this.hitCounts[slot] = 0;
		if (this.uncompilable.has(key)) return null;

		block = this.compileBlock(key, startEip, csBase, is32, isPaged, isUser);
		if (!block) {
			this.uncompilable.add(key);
			return null;
		}
		if (this.blocks.size >= MAX_CACHE_BLOCKS) {
			this.evictOldestBlocks();
		}
		this.blocks.set(key, block);
		this.trackBlockPage(block);
		this.fastBlocks[slot] = block;
		this.memory.markJitCodePage(
			block.physPage + ((csBase + startEip) & 0xFFF),
			Math.max(16, (block.endEip - block.startEip) & 0xFFF),
		);
		this.lastSmcVersion = this.memory.smcVersion;
		this.stats.compiledBlocks++;
		return block;
	}

	// Returns number of instructions executed by JIT (0 if interpreter should step).
	tryExecute(maxInstructions: number): number {
		return this.tryExecuteBurst(maxInstructions);
	}

	// Executes consecutive compiled blocks in a tight burst without re-syncing registers between blocks.
	tryExecuteBurst(maxInstructions: number): number {
		if (!this.enabled || maxInstructions <= 0) return 0;

		const cpu = this.cpu;
		if ((cpu.eflags & FLAG_TF) !== 0) return 0;
		if (this.inlineMem && (!this.memory.a20Enabled || this.memory.hasLowMmio)) return 0;

		// Flush cache if self-modifying code occurred on a JIT code page.
		if (this.memory.smcVersion !== this.lastSmcVersion) {
			this.clearCache();
		}

		const pm = (this.mmu.cr0 & CR0_PE) !== 0;
		const isPaged = this.mmu.pagingActive;

		let is32 = false;
		let isUser = false;
		let startEip = cpu.eip;
		let csBase = 0;
		let csSel = 0;

		if (pm) {
			if ((cpu.eflags & FLAG_VM) !== 0 || (cpu.cpl !== 0 && cpu.cpl !== 3)) return 0;
			const cs = cpu.segCache[SREG_CS];
			const ds = cpu.segCache[SREG_DS];
			const ss = cpu.segCache[SREG_SS];
			if (
				!cs.is32 || !cs.present || cs.base !== 0 ||
				!ds.present || ds.base !== 0 || !isWritableSegment(ds) ||
				!ss.is32 || !ss.present || ss.base !== 0 || !isWritableSegment(ss)
			) {
				return 0;
			}
			is32 = true;
			isUser = cpu.cpl === 3;
			startEip = cpu.eip >>> 0;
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
		let block = this.lookupOrCompile(startEip, csBase, csSel, is32, isPaged, isUser);
		if (!block || block.instrCount > maxInstructions) return 0;

		const s = this.stateU32;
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
		if (!is32) {
			s[11] = (cpu.sregs[SREG_DS] << 4) >>> 0;
			s[12] = (cpu.sregs[SREG_SS] << 4) >>> 0;
			s[13] = (cpu.sregs[SREG_ES] << 4) >>> 0;
		} else {
			const fs = cpu.segCache[SREG_FS];
			if (block.usesFs && !fs.present) return 0;
			s[14] = fs.present ? (fs.base >>> 0) : 0;
		}

		const mem = this.memory;
		let totalExecuted = 0;
		let remaining = maxInstructions;

		while (block !== null && remaining > 0) {
			if (block.instrCount > remaining) break;
			const maxIters = block.isSelfLoop
				? Math.min(Math.floor(remaining / block.instrCount), MAX_LOOP_ITERS)
				: 1;
			if (maxIters <= 0) break;

			let executed: number;
			this.smcInvalidatedInRun = false;
			try {
				executed = block.fn(maxIters) >>> 0;
			} catch (err) {
				if (err instanceof CpuException) {
					regs[0] = s[0];
					regs[1] = s[1];
					regs[2] = s[2];
					regs[3] = s[3];
					regs[4] = s[4];
					regs[5] = s[5];
					regs[6] = s[6];
					regs[7] = s[7];
					cpu.eflags = s[8] >>> 0;
					const faultEip = is32 ? (s[9] >>> 0) : (s[9] & 0xFFFF);
					cpu.eip = faultEip;
					cpu.cycles += totalExecuted + 1;
					this.stats.jitInstructions += totalExecuted;
					cpu.raiseException(err, faultEip);
					return totalExecuted + 1;
				}
				throw err;
			}

			totalExecuted += executed;
			remaining -= executed;
			this.stats.jitExecutions++;

			if (this.memory.smcVersion !== this.lastSmcVersion) {
				this.clearCache();
				break;
			}
			if (this.smcInvalidatedInRun) {
				break;
			}
			if (remaining <= 0 || cpu.halted || cpu.terminated) break;
			if ((s[8] & FLAG_IF) !== 0 && mem.hasPendingIrq()) break;

			const nextEip = is32 ? (s[9] >>> 0) : (s[9] & 0xFFFF);
			block = this.lookupOrCompile(nextEip, csBase, csSel, is32, isPaged, isUser);
			if (block && is32 && block.usesFs && !cpu.segCache[SREG_FS].present) {
				break;
			}
		}

		regs[0] = s[0];
		regs[1] = s[1];
		regs[2] = s[2];
		regs[3] = s[3];
		regs[4] = s[4];
		regs[5] = s[5];
		regs[6] = s[6];
		regs[7] = s[7];
		cpu.eflags = s[8] >>> 0;
		cpu.eip = is32 ? (s[9] >>> 0) : (s[9] & 0xFFFF);
		cpu.cycles += totalExecuted;
		this.stats.jitInstructions += totalExecuted;
		return totalExecuted;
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

		while (qHead < queue.length && compiledCount < maxBlocks && visited.size < maxVisited) {
			if (this.blocks.size >= MAX_CACHE_BLOCKS) break;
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
			const block = this.compileBlock(
				key,
				item.eip,
				item.csBase,
				is32,
				isPaged,
				item.isUser,
				outTargets,
				pageInfo.physPage,
			);

			if (block) {
				const slot = ((item.eip ^ (item.eip >>> 12) ^ (item.csBase >>> 4)) & FAST_TABLE_MASK);
				this.blocks.set(key, block);
				this.trackBlockPage(block);
				this.fastBlocks[slot] = block;
				this.memory.markJitCodePage(
					block.physPage + ((item.csBase + item.eip) & 0xFFF),
					Math.max(16, (block.endEip - block.startEip) & 0xFFF),
				);
				this.lastSmcVersion = this.memory.smcVersion;
				this.stats.compiledBlocks++;
				this.stats.aotBlocksCompiled++;
				compiledCount++;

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
			// Jcc rel8 (70..7F) / LOOP rel8 (E2)
			if ((op >= 0x70 && op <= 0x7F) || op === 0xE2) {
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
	): CompiledDosBlock | null {
		const startLin = (csBase + startEip) >>> 0;
		const linPage = (startLin & 0xFFFFF000) >>> 0;
		const physPage = pretranslatedPhysPage >= 0
			? pretranslatedPhysPage
			: this.mmu.translateCodePage(linPage, isUser);
		if (physPage < 0) return null;

		const pageStartOff = startLin & 0xFFF;
		const maxBytes = Math.min(0x1000 - pageStartOff, 256);
		if (maxBytes <= 0) return null;

		const ram = this.memory.ram;
		const ramSize = this.memory.ramSize;
		const metaBase = this.metaBase;
		const inlineMem = this.inlineMem;
		const stateBase = metaBase + WASM_META_CPU_STATE_OFF;
		const codeBase = physPage + pageStartOff;

		const body = new WasmEmitter(stateBase);
		let cursor = 0;
		let instrCount = 0;
		let isSelfLoop = false;
		let terminated = false;
		let usesFs = false;
		let currentInstrEip = startEip >>> 0;

		const readU8 = (): number => ram[codeBase + cursor++];
		const readS8 = (): number => ((ram[codeBase + cursor++] << 24) >> 24);
		const readU16 = (): number => {
			const v = ram[codeBase + cursor] | (ram[codeBase + cursor + 1] << 8);
			cursor += 2;
			return v;
		};
		const readS16 = (): number => ((readU16() << 16) >> 16);
		const readU32 = (): number => {
			const v = (
				ram[codeBase + cursor] |
				(ram[codeBase + cursor + 1] << 8) |
				(ram[codeBase + cursor + 2] << 16) |
				(ram[codeBase + cursor + 3] << 24)
			) >>> 0;
			cursor += 4;
			return v;
		};
		const readS32 = (): number => readU32() | 0;

		const decodeModRm32 = (): DecodedModRm32 | null => {
			if (cursor >= maxBytes) return null;
			const b = readU8();
			const mod = (b >> 6) & 3;
			const reg = (b >> 3) & 7;
			const rm = b & 7;
			if (mod === 3) {
				return { mod, reg, rm, isMem: false, hasSib: false, sibScale: 0, sibIndex: 4, sibBase: 0, disp: 0, hasDisp: false, dispOnly: false };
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
			return { mod, reg, rm, isMem: true, hasSib, sibScale, sibIndex, sibBase, disp, hasDisp, dispOnly };
		};

		const decodeModRm16 = (): DecodedModRm16 | null => {
			if (cursor >= maxBytes) return null;
			const b = readU8();
			const mod = (b >> 6) & 3;
			const reg = (b >> 3) & 7;
			const rm = b & 7;
			if (mod === 3) {
				return { mod, reg, rm, isMem: false, disp: 0, useSs: false, dispOnly: false };
			}
			if (mod === 0 && rm === 6) {
				if (cursor + 2 > maxBytes) return null;
				return { mod, reg, rm, isMem: true, disp: readU16(), useSs: false, dispOnly: true };
			}
			let disp = 0;
			if (mod === 1) {
				if (cursor >= maxBytes) return null;
				disp = readS8();
			} else if (mod === 2) {
				if (cursor + 2 > maxBytes) return null;
				disp = readU16();
			}
			const useSs = rm === 2 || rm === 3 || rm === 6;
			return { mod, reg, rm, isMem: true, disp, useSs, dispOnly: false };
		};

		const emitMemLoad = (width: 1 | 2 | 4): void => {
			body.emitInlineLoad(width, inlineMem, isPaged, isUser, ramSize, metaBase, currentInstrEip);
		};

		const emitMemStore = (width: 1 | 2 | 4, eflagsLoc: number = LOC.EFLAGS): void => {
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

		const emitLoadRm16 = (m: DecodedModRm16): void => {
			if (!m.isMem) {
				body.emitReadReg16(m.rm);
			} else {
				body.emitAddr16(m);
				body.localGet(LOC.TMP_ADDR);
				emitMemLoad(2);
			}
		};

		const emitStoreRm16FromLocal = (m: DecodedModRm16, valLoc: number): void => {
			if (!m.isMem) {
				body.emitWriteReg16FromLocal(m.rm, valLoc);
			} else {
				body.localGet(LOC.TMP_ADDR);
				body.localGet(valLoc);
				emitMemStore(2, LOC.EFLAGS);
			}
		};

		const emitLoadRm8_16 = (m: DecodedModRm16): void => {
			if (!m.isMem) {
				body.emitReadReg8(m.rm);
			} else {
				body.emitAddr16(m);
				body.localGet(LOC.TMP_ADDR);
				emitMemLoad(1);
			}
		};

		const emitStoreRm8_16 = (m: DecodedModRm16, valLoc: number): void => {
			if (!m.isMem) {
				body.emitWriteReg8FromLocal(m.rm, valLoc);
			} else {
				body.localGet(LOC.TMP_ADDR);
				body.localGet(valLoc);
				emitMemStore(1, LOC.EFLAGS);
			}
		};

		while (instrCount < MAX_BLOCK_INSTRS && cursor < maxBytes) {
			const instrStartCursor = cursor;
			const codeMark = body.code.length;
			currentInstrEip = (startEip + instrStartCursor) >>> 0;
			let op = readU8();

			if (is32) {
				let useFs = false;
				let op16 = false;
				let hasLock = false;
				let prefixCount = 0;
				while ((op === 0x64 || op === 0x66 || op === 0xF0) && prefixCount < 4) {
					if (op === 0x64) useFs = true;
					else if (op === 0x66) op16 = true;
					else if (op === 0xF0) hasLock = true;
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
				if (useFs) usesFs = true;

				if (op === 0x90) {
					if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					// NOP (including 66 90)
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
					if (hasLock || cursor + 4 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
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
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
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
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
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
					if (!m || m.reg !== 0) { cursor = instrStartCursor; body.truncate(codeMark); break; }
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
					if (hasLock && (!isMemDst || !m.isMem || aluOp === 7)) {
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
					if (hasLock && (!isMemDst || !m.isMem || aluOp === 7)) {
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
					if (hasLock && (!m.isMem || m.reg === 7)) {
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

				// ROL/ROR/RCL/RCR/SHL/SHR/SAR r/m32 by imm8 (0xC1), 1 (0xD1), CL (0xD3)
				if (op === 0xC1 || op === 0xD1 || op === 0xD3) {
					if (hasLock || op16) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					let imm = 1;
					if (op === 0xC1) {
						if (cursor + 1 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						imm = readU8();
					}
					emitLoadRm32(m, useFs);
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
					body.emitShift32(m.reg);
					emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
					instrCount++;
					continue;
				}

				// NOT r/m32/16 (0xF7 /2) / NEG r/m32/16 (0xF7 /3)
				if (op === 0xF7) {
					const m = decodeModRm32();
					if (!m || (m.reg !== 2 && m.reg !== 3) || (hasLock && !m.isMem)) {
						cursor = instrStartCursor;
						body.truncate(codeMark);
						break;
					}
					if (m.reg === 2) {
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
					} else {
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
					}
					instrCount++;
					continue;
				}

				// Group 5 (0xFF): /0 INC r/m32, /1 DEC r/m32, /2 CALL r/m32, /4 JMP r/m32, /6 PUSH r/m32
				if (op === 0xFF) {
					if (op16) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const m = decodeModRm32();
					if (!m) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					if (m.reg === 0 || m.reg === 1) {
						if (hasLock && !m.isMem) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const isDec = m.reg === 1;
						emitLoadRm32(m, useFs);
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
						body.localSet(LOC.TMP_RES);
						if (isDec) body.emitSubFlags(32, false, true);
						else body.emitAddFlags(32, false, true);
						emitStoreRm32FromLocal(m, LOC.TMP_RES, isPaged ? LOC.SAVED_EFLAGS : LOC.EFLAGS);
						instrCount++;
						continue;
					}
					if (m.reg === 2) {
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
					if (m.reg === 4) {
						// Indirect JMP r/m32 (terminator) - common for Win32 IAT thunks (FF 25 ...)
						if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						emitLoadRm32(m, useFs);
						body.localSet(LOC.NEXT_EIP);
						instrCount++;
						terminated = true;
						break;
					}
					if (m.reg === 6) {
						// PUSH r/m32
						if (hasLock) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						emitLoadRm32(m, useFs);
						body.localSet(LOC.TMP_RES);
						body.regGet(4);
						body.i32Const(4);
						body.op(WASM.I32_SUB);
						body.localTee(LOC.TMP_ADDR);
						body.localGet(LOC.TMP_RES);
						emitMemStore(4, LOC.EFLAGS);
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
					if (hasLock || op16 || cursor >= maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
					const op2 = readU8();

					// BSWAP r32 (0F C8..CF)
					if (op2 >= 0xC8 && op2 <= 0xCF) {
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

					// MOVZX r32, r/m8 (0F B6) / MOVZX r32, r/m16 (0F B7)
					// MOVSX r32, r/m8 (0F BE) / MOVSX r32, r/m16 (0F BF)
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
						body.regSet(m.reg);
						instrCount++;
						continue;
					}

					// Jcc rel32 (0F 80..8F) - terminator
					if (op2 >= 0x80 && op2 <= 0x8F) {
						if (cursor + 4 > maxBytes) { cursor = instrStartCursor; body.truncate(codeMark); break; }
						const rel = readS32();
						const fallthrough = (startEip + cursor) >>> 0;
						const target = (fallthrough + rel) >>> 0;
						if (outTargets) outTargets.push(target, fallthrough);
						instrCount++;
						if (target === startEip) {
							isSelfLoop = true;
							body.emitCond(op2 & 0x0F);
							// Leave condition on stack; wrapper handles loop back-edge!
						} else {
							body.i32Const(target | 0);
							body.i32Const(fallthrough | 0);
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

				if (hasLock || op16) {
					cursor = instrStartCursor;
					body.truncate(codeMark);
					break;
				}

				// Jcc rel8 (70..7F) - terminator
				if (op >= 0x70 && op <= 0x7F) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; break; }
					const rel = readS8();
					const fallthrough = (startEip + cursor) >>> 0;
					const target = (fallthrough + rel) >>> 0;
					if (outTargets) outTargets.push(target, fallthrough);
					instrCount++;
					if (target === startEip) {
						isSelfLoop = true;
						body.emitCond(op & 0x0F);
					} else {
						body.i32Const(target | 0);
						body.i32Const(fallthrough | 0);
						body.emitCond(op & 0x0F);
						body.op(WASM.SELECT);
						body.localSet(LOC.NEXT_EIP);
					}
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

				// JMP rel8 (0xEB) / JMP rel32 (0xE9) - terminator
				if (op === 0xEB || op === 0xE9) {
					const immBytes = op === 0xEB ? 1 : 4;
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; break; }
					const rel = op === 0xEB ? readS8() : readS32();
					const target = ((startEip + cursor) + rel) >>> 0;
					if (outTargets) outTargets.push(target);
					instrCount++;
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
				// ---- 16-bit Real Mode ----
				if (op === 0x90) {
					instrCount++;
					continue;
				}

				// MOV r16, imm16 (B8..BF)
				if (op >= 0xB8 && op <= 0xBF) {
					if (cursor + 2 > maxBytes) { cursor = instrStartCursor; break; }
					body.i32Const(readU16());
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg16FromLocal(op & 7, LOC.TMP_RES);
					instrCount++;
					continue;
				}

				// MOV r8, imm8 (B0..B7)
				if (op >= 0xB0 && op <= 0xB7) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; break; }
					body.i32Const(readU8());
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg8FromLocal(op & 7, LOC.TMP_RES);
					instrCount++;
					continue;
				}

				// MOV r/m16, r16 (0x89) / MOV r16, r/m16 (0x8B)
				if (op === 0x89 || op === 0x8B) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; break; }
					if (op === 0x89) {
						body.emitReadReg16(m.reg);
						body.localSet(LOC.TMP_RES);
						if (m.isMem) body.emitAddr16(m);
						emitStoreRm16FromLocal(m, LOC.TMP_RES);
					} else {
						emitLoadRm16(m);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// MOV r/m8, r8 (0x88) / MOV r8, r/m8 (0x8A)
				if (op === 0x88 || op === 0x8A) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; break; }
					if (op === 0x88) {
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_RES);
						if (m.isMem) body.emitAddr16(m);
						emitStoreRm8_16(m, LOC.TMP_RES);
					} else {
						emitLoadRm8_16(m);
						body.localSet(LOC.TMP_RES);
						body.emitWriteReg8FromLocal(m.reg, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// LEA r16, m (0x8D)
				if (op === 0x8D) {
					const m = decodeModRm16();
					if (!m || !m.isMem) { cursor = instrStartCursor; break; }
					body.emitAddr16(m, true);
					body.emitWriteReg16FromLocal(m.reg, LOC.TMP_ADDR);
					instrCount++;
					continue;
				}

				// ALU r/m16, r16 (01,09,11,19,21,29,31,39) and r16, r/m16 (03,0B,13,1B,23,2B,33,3B)
				if (op <= 0x3B && ((op & 7) === 1 || (op & 7) === 3)) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; break; }
					const aluOp = (op >> 3) & 7;
					if ((op & 7) === 1) {
						emitLoadRm16(m);
						body.localSet(LOC.TMP_A);
						body.emitReadReg16(m.reg);
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, 16);
						if (aluOp !== 7) emitStoreRm16FromLocal(m, LOC.TMP_RES);
					} else {
						body.emitReadReg16(m.reg);
						body.localSet(LOC.TMP_A);
						emitLoadRm16(m);
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, 16);
						if (aluOp !== 7) body.emitWriteReg16FromLocal(m.reg, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// ALU r/m8, r8 and r8, r/m8
				if (op <= 0x3A && ((op & 7) === 0 || (op & 7) === 2)) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; break; }
					const aluOp = (op >> 3) & 7;
					if ((op & 7) === 0) {
						emitLoadRm8_16(m);
						body.localSet(LOC.TMP_A);
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, 8);
						if (aluOp !== 7) emitStoreRm8_16(m, LOC.TMP_RES);
					} else {
						body.emitReadReg8(m.reg);
						body.localSet(LOC.TMP_A);
						emitLoadRm8_16(m);
						body.localSet(LOC.TMP_B);
						body.emitAlu(aluOp, 8);
						if (aluOp !== 7) body.emitWriteReg8FromLocal(m.reg, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// ALU AX, imm16 (05..3D)
				if (op <= 0x3D && (op & 7) === 5) {
					if (cursor + 2 > maxBytes) { cursor = instrStartCursor; break; }
					const aluOp = (op >> 3) & 7;
					body.emitReadReg16(0);
					body.localSet(LOC.TMP_A);
					body.i32Const(readU16());
					body.localSet(LOC.TMP_B);
					body.emitAlu(aluOp, 16);
					if (aluOp !== 7) body.emitWriteReg16FromLocal(0, LOC.TMP_RES);
					instrCount++;
					continue;
				}

				// ALU AL, imm8 (04..3C)
				if (op <= 0x3C && (op & 7) === 4) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; break; }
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

				// ALU r/m16, imm16 (0x81) / r/m16, imm8 (0x83) / r/m8, imm8 (0x80)
				if (op === 0x81 || op === 0x83 || op === 0x80) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; break; }
					const immBytes = op === 0x81 ? 2 : 1;
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; break; }
					const imm = op === 0x81 ? readU16() : op === 0x83 ? (readS8() & 0xFFFF) : readU8();
					if (op === 0x80) {
						emitLoadRm8_16(m);
						body.localSet(LOC.TMP_A);
						body.i32Const(imm);
						body.localSet(LOC.TMP_B);
						body.emitAlu(m.reg, 8);
						if (m.reg !== 7) emitStoreRm8_16(m, LOC.TMP_RES);
					} else {
						emitLoadRm16(m);
						body.localSet(LOC.TMP_A);
						body.i32Const(imm);
						body.localSet(LOC.TMP_B);
						body.emitAlu(m.reg, 16);
						if (m.reg !== 7) emitStoreRm16FromLocal(m, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// TEST r/m8, r8 (0x84) / TEST r/m16, r16 (0x85)
				if (op === 0x84 || op === 0x85) {
					const m = decodeModRm16();
					if (!m) { cursor = instrStartCursor; break; }
					if (op === 0x84) {
						emitLoadRm8_16(m);
						body.emitReadReg8(m.reg);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 8);
					} else {
						emitLoadRm16(m);
						body.emitReadReg16(m.reg);
						body.op(WASM.I32_AND);
						body.localSet(LOC.TMP_RES);
						body.emitLogicFlags(LOC.TMP_RES, 16);
					}
					instrCount++;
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
					instrCount++;
					continue;
				}

				// Jcc rel8 (70..7F) - terminator
				if (op >= 0x70 && op <= 0x7F) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; break; }
					const rel = readS8();
					const fallthrough = (startEip + cursor) & 0xFFFF;
					const target = (fallthrough + rel) & 0xFFFF;
					if (outTargets) outTargets.push(target, fallthrough);
					instrCount++;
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

				// LOOP rel8 (0xE2) - terminator
				if (op === 0xE2) {
					if (cursor + 1 > maxBytes) { cursor = instrStartCursor; break; }
					const rel = readS8();
					const fallthrough = (startEip + cursor) & 0xFFFF;
					const target = (fallthrough + rel) & 0xFFFF;
					if (outTargets) outTargets.push(target, fallthrough);
					// CX = (CX - 1) & 0xFFFF
					body.emitReadReg16(1);
					body.i32Const(1);
					body.op(WASM.I32_SUB);
					body.i32Const(0xFFFF);
					body.op(WASM.I32_AND);
					body.localSet(LOC.TMP_RES);
					body.emitWriteReg16FromLocal(1, LOC.TMP_RES);
					instrCount++;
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
					if (cursor + immBytes > maxBytes) { cursor = instrStartCursor; break; }
					const rel = op === 0xEB ? readS8() : readS16();
					const target = ((startEip + cursor) + rel) & 0xFFFF;
					if (outTargets) outTargets.push(target);
					instrCount++;
					body.i32Const(target);
					body.localSet(LOC.NEXT_EIP);
					terminated = true;
					break;
				}

				// Unsupported 16-bit opcode
				cursor = instrStartCursor;
				body.truncate(codeMark);
				break;
			}
		}
		if (outTargets && !terminated) {
			if (instrCount >= MAX_BLOCK_INSTRS && cursor > 0) {
				outTargets.push(is32 ? ((startEip + cursor) >>> 0) : ((startEip + cursor) & 0xFFFF));
			} else if (cursor < maxBytes) {
				this.scanExtraBranches(ram, codeBase, cursor, maxBytes, startEip, is32, outTargets);
			}
		}

		// Require a self-loop in 16-bit Real Mode (avoids WASM compile overhead on short boot blocks),
		// or a self-loop / >= 4 instructions in 32-bit Protected Mode.
		if (!isSelfLoop && (!is32 || instrCount < 4)) return null;

		const endEip = is32 ? ((startEip + cursor) >>> 0) : ((startEip + cursor) & 0xFFFF);

		// Assemble full function: prologue (load state) + body (or self-loop) + epilogue (store state)
		const full = new WasmEmitter(stateBase);
		for (let r = 0; r < 8; r++) {
			full.i32LoadState(r * 4);
			full.regSet(r);
		}
		full.i32LoadState(STATE_OFF.EFLAGS);
		full.localSet(LOC.EFLAGS);
		if (!is32) {
			full.i32LoadState(STATE_OFF.DS_BASE);
			full.localSet(LOC.DS_BASE);
			full.i32LoadState(STATE_OFF.SS_BASE);
			full.localSet(LOC.SS_BASE);
		} else if (usesFs) {
			full.i32LoadState(STATE_OFF.FS_BASE);
			full.localSet(LOC.FS_BASE);
		}
		if (isPaged && inlineMem) {
			full.i32Const(-1);
			full.localSet(LOC.CACHE_R_VPN);
		}

		if (isSelfLoop) {
			// ITERS = 0
			// loop:
			//   <body> (leaves cond i32 on stack)
			//   ITERS++
			//   if cond != 0:
			//     if ITERS < MAX_ITERS: br 0 (loop)
			//     NEXT_EIP = startEip
			//   else:
			//     NEXT_EIP = endEip (fallthrough)
			full.i32Const(0);
			full.localSet(LOC.ITERS);
			full.i32Const(endEip | 0);
			full.localSet(LOC.NEXT_EIP);

			full.op(WASM.LOOP);
			full.code.push(WASM.BLOCK_VOID);
			full.appendEmitter(body);
			full.localSet(LOC.TMP_SCRATCH); // branch condition (0 or 1)

			full.localGet(LOC.ITERS);
			full.i32Const(1);
			full.op(WASM.I32_ADD);
			full.localSet(LOC.ITERS);

			full.localGet(LOC.TMP_SCRATCH);
			full.ifHint(WASM.BLOCK_VOID, 1);
			// Branch taken: if ITERS < MAX_ITERS, continue loop (br 1 jumps to LOOP)
			full.localGet(LOC.ITERS);
			full.localGet(LOC.MAX_ITERS);
			full.op(WASM.I32_LT_S);
			full.brIfHint(1, 1);
			// Budget exhausted while branch taken -> resume at startEip
			full.i32Const(startEip | 0);
			full.localSet(LOC.NEXT_EIP);
			full.op(WASM.END); // end if

			full.op(WASM.END); // end loop

			// Write back state and return ITERS * instrCount
			for (let r = 0; r < 8; r++) {
				full.i32StoreState(r * 4, REG_BASE + r);
			}
			full.i32StoreState(STATE_OFF.EFLAGS, LOC.EFLAGS);
			full.i32StoreState(STATE_OFF.NEXT_EIP, LOC.NEXT_EIP);

			full.localGet(LOC.ITERS);
			full.i32Const(instrCount);
			full.op(WASM.I32_MUL);
		} else {
			full.appendEmitter(body);
			if (!terminated) {
				full.i32Const(endEip | 0);
				full.localSet(LOC.NEXT_EIP);
			}
			for (let r = 0; r < 8; r++) {
				full.i32StoreState(r * 4, REG_BASE + r);
			}
			full.i32StoreState(STATE_OFF.EFLAGS, LOC.EFLAGS);
			full.i32StoreState(STATE_OFF.NEXT_EIP, LOC.NEXT_EIP);

			full.i32Const(instrCount);
		}

		try {
			const bytes = buildWasmModuleBytes(full.code, this.memPages, this.memShared, full.branchHints);
			const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
			const imports = isPaged
				? (isUser ? this.pagedUserImports : this.pagedImports)
				: this.physImports;
			const inst = new WebAssembly.Instance(mod, imports);
			const fn = inst.exports.run as (maxIters: number) => number;
			return {
				key,
				startEip,
				endEip,
				physPage,
				fastSlot: ((startEip ^ (startEip >>> 12) ^ (csBase >>> 4)) & FAST_TABLE_MASK),
				instrCount,
				isSelfLoop,
				is32,
				isPaged,
				isUser,
				usesFs,
				fn,
			};
		} catch {
			return null;
		}
	}
}
