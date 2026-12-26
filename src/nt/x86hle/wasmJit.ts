// Basic-block x86-32 to WebAssembly binary bytecode JIT compiler.
// Compiles straight-line x86 basic blocks (MOV, ADD, SUB, XOR, AND, OR, CMP,
// INC, DEC, LEA, PUSH, POP, NOP, plus terminating JMP/Jcc) directly into valid
// WebAssembly.Module binaries sharing GuestMemory.wasmMemory.

import {
	CPU_STATE_ADDR,
	CPU_STATE_OFFSETS,
	GuestMemory,
	WASM_PAGE_SIZE,
} from './memory';
import { EFLAGS, X86Cpu } from './cpu';

// WASM binary opcodes
const WASM = {
	TYPE_I32: 0x7f,
	BLOCK_VOID: 0x40,
	BLOCK: 0x02,
	LOOP: 0x03,
	IF: 0x04,
	ELSE: 0x05,
	END: 0x0b,
	BR: 0x0c,
	BR_IF: 0x0d,
	BR_TABLE: 0x0e,
	CALL: 0x10,
	SELECT: 0x1b,
	LOCAL_GET: 0x20,
	LOCAL_SET: 0x21,
	LOCAL_TEE: 0x22,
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
	I32_LE_U: 0x4d,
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
	I64_EXTEND_I32_S: 0xac,
} as const;

// Imported memory slow-path helper function indices (for high-mapped regions & safe OOB/SEH).
const FN_IMP = {
	R8: 0,
	R16: 1,
	R32: 2,
	W8: 3,
	W16: 4,
	W32: 5,
	RUN: 6,
} as const;

// Fixed local indices in the compiled WASM block function.
// Every compiled function has signature `(param maxIters: i32) -> (result i32)`.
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
	BLOCK_IDX: 17,
	MEM_LIMIT: 18,
	FS_BASE: 19,
	TMP_VAL: 20,
	EXTRA_LOCALS: 20, // locals 1..20 (local 0 is param MAX_ITERS)
} as const;

const REG_BASE = LOC.EAX; // GPR r (0..7) lives at local (REG_BASE + r)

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

function pushSection(out: number[], sectionId: number, payload: number[]): void {
	out.push(sectionId);
	pushU32Leb(out, payload.length);
	for (let i = 0; i < payload.length; i++) out.push(payload[i]);
}

function pushAscii(out: number[], str: string): void {
	pushU32Leb(out, str.length);
	for (let i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0x7f);
}

interface DecodedModRm {
	mod: number;
	reg: number;
	rm: number;
	isMem: boolean;
	sibScale: number;
	sibIndex: number;
	sibBase: number;
	hasSib: boolean;
	disp: number;
	hasDisp: boolean;
	dispOnly: boolean;
}

interface BranchHint {
	offset: number;
	likely: 0 | 1;
}

class WasmCodeEmitter {
	readonly code: number[] = [];
	readonly branchHints: BranchHint[] = [];

	ifHint(blockType: number, likely: 0 | 1): void {
		this.branchHints.push({ offset: this.code.length, likely });
		this.code.push(WASM.IF, blockType);
	}

	brIfHint(depth: number, likely: 0 | 1): void {
		this.branchHints.push({ offset: this.code.length, likely });
		this.code.push(WASM.BR_IF);
		pushU32Leb(this.code, depth);
	}

	appendCode(code: number[], hints: readonly BranchHint[]): void {
		const baseOffset = this.code.length;
		for (let i = 0; i < code.length; i++) this.code.push(code[i]);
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

	i32Load(offset = 0): void {
		this.code.push(WASM.I32_LOAD, 0x02); // align=4 (2^2)
		pushU32Leb(this.code, offset >>> 0);
	}

	i32Load8S(offset = 0): void {
		this.code.push(WASM.I32_LOAD8_S, 0x00);
		pushU32Leb(this.code, offset >>> 0);
	}

	i32Load8U(offset = 0): void {
		this.code.push(WASM.I32_LOAD8_U, 0x00); // align=1
		pushU32Leb(this.code, offset >>> 0);
	}

	i32Load16S(offset = 0): void {
		this.code.push(WASM.I32_LOAD16_S, 0x00);
		pushU32Leb(this.code, offset >>> 0);
	}

	i32Load16U(offset = 0): void {
		this.code.push(WASM.I32_LOAD16_U, 0x00); // align=1 (safe for unaligned x86 loads)
		pushU32Leb(this.code, offset >>> 0);
	}

	i32Store(offset = 0): void {
		this.code.push(WASM.I32_STORE, 0x02);
		pushU32Leb(this.code, offset >>> 0);
	}

	i32Store8(offset = 0): void {
		this.code.push(WASM.I32_STORE8, 0x00);
		pushU32Leb(this.code, offset >>> 0);
	}

	i32Store16(offset = 0): void {
		this.code.push(WASM.I32_STORE16, 0x00);
		pushU32Leb(this.code, offset >>> 0);
	}

	call(funcIdx: number): void {
		this.code.push(WASM.CALL);
		pushU32Leb(this.code, funcIdx);
	}

	op(opcode: number): void {
		this.code.push(opcode);
	}

	// Safe guest memory loads/stores: fast inline linear-memory path when in-bounds,
	// falling back to imported GuestMemory helpers for KUSER_SHARED_DATA, highMappings,
	// or clean GuestMemoryError propagation for SEH.
	// Expects address in addrLocal (default LOC.TMP_ADDR).
	emitGuestLoad32(addrLocal: number = LOC.TMP_ADDR): void {
		this.localGet(addrLocal);
		this.localGet(LOC.MEM_LIMIT);
		this.i32Const(3);
		this.op(WASM.I32_SUB);
		this.op(WASM.I32_LT_U);
		this.ifHint(WASM.TYPE_I32, 1);
		this.localGet(addrLocal);
		this.i32Load(0);
		this.op(WASM.ELSE);
		this.localGet(addrLocal);
		this.call(FN_IMP.R32);
		this.op(WASM.END);
	}

	emitGuestLoad16U(addrLocal: number = LOC.TMP_ADDR): void {
		this.localGet(addrLocal);
		this.localGet(LOC.MEM_LIMIT);
		this.i32Const(1);
		this.op(WASM.I32_SUB);
		this.op(WASM.I32_LT_U);
		this.ifHint(WASM.TYPE_I32, 1);
		this.localGet(addrLocal);
		this.i32Load16U(0);
		this.op(WASM.ELSE);
		this.localGet(addrLocal);
		this.call(FN_IMP.R16);
		this.op(WASM.END);
	}

	emitGuestLoad16S(addrLocal: number = LOC.TMP_ADDR): void {
		this.localGet(addrLocal);
		this.localGet(LOC.MEM_LIMIT);
		this.i32Const(1);
		this.op(WASM.I32_SUB);
		this.op(WASM.I32_LT_U);
		this.ifHint(WASM.TYPE_I32, 1);
		this.localGet(addrLocal);
		this.i32Load16S(0);
		this.op(WASM.ELSE);
		this.localGet(addrLocal);
		this.call(FN_IMP.R16);
		this.i32Const(16);
		this.op(WASM.I32_SHL);
		this.i32Const(16);
		this.op(WASM.I32_SHR_S);
		this.op(WASM.END);
	}

	emitGuestLoad8U(addrLocal: number = LOC.TMP_ADDR): void {
		this.localGet(addrLocal);
		this.localGet(LOC.MEM_LIMIT);
		this.op(WASM.I32_LT_U);
		this.ifHint(WASM.TYPE_I32, 1);
		this.localGet(addrLocal);
		this.i32Load8U(0);
		this.op(WASM.ELSE);
		this.localGet(addrLocal);
		this.call(FN_IMP.R8);
		this.op(WASM.END);
	}

	emitGuestLoad8S(addrLocal: number = LOC.TMP_ADDR): void {
		this.localGet(addrLocal);
		this.localGet(LOC.MEM_LIMIT);
		this.op(WASM.I32_LT_U);
		this.ifHint(WASM.TYPE_I32, 1);
		this.localGet(addrLocal);
		this.i32Load8S(0);
		this.op(WASM.ELSE);
		this.localGet(addrLocal);
		this.call(FN_IMP.R8);
		this.i32Const(24);
		this.op(WASM.I32_SHL);
		this.i32Const(24);
		this.op(WASM.I32_SHR_S);
		this.op(WASM.END);
	}

	emitGuestStore32(addrLocal: number, valLocal: number): void {
		this.localGet(addrLocal);
		this.localGet(LOC.MEM_LIMIT);
		this.i32Const(3);
		this.op(WASM.I32_SUB);
		this.op(WASM.I32_LT_U);
		this.ifHint(WASM.BLOCK_VOID, 1);
		this.localGet(addrLocal);
		this.localGet(valLocal);
		this.i32Store(0);
		this.op(WASM.ELSE);
		this.localGet(addrLocal);
		this.localGet(valLocal);
		this.call(FN_IMP.W32);
		this.op(WASM.END);
	}

	emitGuestStore16(addrLocal: number, valLocal: number): void {
		this.localGet(addrLocal);
		this.localGet(LOC.MEM_LIMIT);
		this.i32Const(1);
		this.op(WASM.I32_SUB);
		this.op(WASM.I32_LT_U);
		this.ifHint(WASM.BLOCK_VOID, 1);
		this.localGet(addrLocal);
		this.localGet(valLocal);
		this.i32Store16(0);
		this.op(WASM.ELSE);
		this.localGet(addrLocal);
		this.localGet(valLocal);
		this.call(FN_IMP.W16);
		this.op(WASM.END);
	}

	emitGuestStore8(addrLocal: number, valLocal: number): void {
		this.localGet(addrLocal);
		this.localGet(LOC.MEM_LIMIT);
		this.op(WASM.I32_LT_U);
		this.ifHint(WASM.BLOCK_VOID, 1);
		this.localGet(addrLocal);
		this.localGet(valLocal);
		this.i32Store8(0);
		this.op(WASM.ELSE);
		this.localGet(addrLocal);
		this.localGet(valLocal);
		this.call(FN_IMP.W8);
		this.op(WASM.END);
	}

	regGet(r: number): void {
		this.localGet(REG_BASE + r);
	}

	regSet(r: number): void {
		this.localSet(REG_BASE + r);
	}

	// Read 8-bit register (0..3 = AL/CL/DL/BL, 4..7 = AH/CH/DH/BH) onto WASM stack (zero-extended).
	emitReadReg8(r: number): void {
		if (r < 4) {
			this.regGet(r);
			this.i32Const(0xff);
			this.op(WASM.I32_AND);
		} else {
			this.regGet(r - 4);
			this.i32Const(8);
			this.op(WASM.I32_SHR_U);
			this.i32Const(0xff);
			this.op(WASM.I32_AND);
		}
	}

	// Write low 8 bits of valueLocal into 8-bit register r (0..7).
	emitWriteReg8FromLocal(r: number, valueLocal: number): void {
		if (r < 4) {
			this.regGet(r);
			this.i32Const(~0xff);
			this.op(WASM.I32_AND);
			this.localGet(valueLocal);
			this.i32Const(0xff);
			this.op(WASM.I32_AND);
			this.op(WASM.I32_OR);
			this.regSet(r);
		} else {
			const base = r - 4;
			this.regGet(base);
			this.i32Const(~0xff00);
			this.op(WASM.I32_AND);
			this.localGet(valueLocal);
			this.i32Const(0xff);
			this.op(WASM.I32_AND);
			this.i32Const(8);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.regSet(base);
		}
	}

	// Emit effective address calculation into LOC.TMP_ADDR.
	emitEffectiveAddr(m: DecodedModRm, fsOverride = false): void {
		if (m.dispOnly) {
			this.i32Const(m.disp);
			if (fsOverride) {
				this.localGet(LOC.FS_BASE);
				this.op(WASM.I32_ADD);
			}
			this.localSet(LOC.TMP_ADDR);
			return;
		}
		if (m.hasSib) {
			if (m.sibBase === 5 && m.mod === 0) {
				this.i32Const(m.disp);
			} else {
				this.regGet(m.sibBase);
			}
			if (m.sibIndex !== 4) {
				this.regGet(m.sibIndex);
				if (m.sibScale !== 0) {
					this.i32Const(m.sibScale);
					this.op(WASM.I32_SHL);
				}
				this.op(WASM.I32_ADD);
			}
			if (m.hasDisp && !(m.sibBase === 5 && m.mod === 0)) {
				this.i32Const(m.disp);
				this.op(WASM.I32_ADD);
			}
			if (fsOverride) {
				this.localGet(LOC.FS_BASE);
				this.op(WASM.I32_ADD);
			}
			this.localSet(LOC.TMP_ADDR);
			return;
		}
		this.regGet(m.rm);
		if (m.hasDisp && m.disp !== 0) {
			this.i32Const(m.disp);
			this.op(WASM.I32_ADD);
		}
		if (fsOverride) {
			this.localGet(LOC.FS_BASE);
			this.op(WASM.I32_ADD);
		}
		this.localSet(LOC.TMP_ADDR);
	}

	emitReadRm32(m: DecodedModRm, fsOverride = false): void {
		if (m.isMem) {
			this.emitEffectiveAddr(m, fsOverride);
			this.emitGuestLoad32(LOC.TMP_ADDR);
		} else {
			this.regGet(m.rm);
		}
	}

	// Assumes value to store is in valueLocal, and for memory operands
	// TMP_ADDR was already computed.
	emitWriteRm32FromLocal(m: DecodedModRm, valueLocal: number): void {
		if (m.isMem) {
			this.emitGuestStore32(LOC.TMP_ADDR, valueLocal);
		} else {
			this.localGet(valueLocal);
			this.regSet(m.rm);
		}
	}

	// Updates ZF, SF, PF in LOC.EFLAGS based on LOC.TMP_RES, preserving other bits
	// according to preserveMask.
	emitUpdateZsp(preserveMask: number): void {
		// eflags = (eflags & preserveMask) | ZF | SF | PF
		this.localGet(LOC.EFLAGS);
		this.i32Const(preserveMask);
		this.op(WASM.I32_AND);

		// ZF: (res == 0) ? 0x40 : 0
		this.i32Const(EFLAGS.ZF);
		this.i32Const(0);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I32_EQZ);
		this.op(WASM.SELECT);
		this.op(WASM.I32_OR);

		// SF: ((res >>> 31) << 7)
		this.localGet(LOC.TMP_RES);
		this.i32Const(31);
		this.op(WASM.I32_SHR_U);
		this.i32Const(7);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);

		// PF: (((popcnt(res & 0xff) & 1) ^ 1) << 2)
		this.localGet(LOC.TMP_RES);
		this.i32Const(0xff);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_POPCNT);
		this.i32Const(1);
		this.op(WASM.I32_AND);
		this.i32Const(1);
		this.op(WASM.I32_XOR);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);

		this.localSet(LOC.EFLAGS);
	}

	// Updates ZF, SF, PF in LOC.EFLAGS based on low 8 bits of LOC.TMP_RES (already masked to 0..255).
	emitUpdateZsp8(preserveMask: number): void {
		this.localGet(LOC.EFLAGS);
		this.i32Const(preserveMask);
		this.op(WASM.I32_AND);

		// ZF: (res == 0) ? 0x40 : 0
		this.i32Const(EFLAGS.ZF);
		this.i32Const(0);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I32_EQZ);
		this.op(WASM.SELECT);
		this.op(WASM.I32_OR);

		// SF: res & 0x80
		this.localGet(LOC.TMP_RES);
		this.i32Const(0x80);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);

		// PF: (((popcnt(res) & 1) ^ 1) << 2)
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I32_POPCNT);
		this.i32Const(1);
		this.op(WASM.I32_AND);
		this.i32Const(1);
		this.op(WASM.I32_XOR);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);

		this.localSet(LOC.EFLAGS);
	}

	// Emits full ALU32 operation on LOC.TMP_A and LOC.TMP_B -> LOC.TMP_RES and updates EFLAGS.
	// When skipFlags is true (proven dead by backward flag-liveness), skips all flag math.
	// aluKind: 0=ADD, 1=OR, 2=ADC, 3=SBB, 4=AND, 5=SUB, 6=XOR, 7=CMP
	emitAlu32(aluKind: number, preserveCf = false, skipFlags = false): void {
		if (skipFlags) {
			if (aluKind === 7) return;
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			if (aluKind === 0) this.op(WASM.I32_ADD);
			else if (aluKind === 2) {
				this.op(WASM.I32_ADD);
				this.localGet(LOC.EFLAGS);
				this.i32Const(1);
				this.op(WASM.I32_AND);
				this.op(WASM.I32_ADD);
			} else if (aluKind === 3) {
				this.op(WASM.I32_SUB);
				this.localGet(LOC.EFLAGS);
				this.i32Const(1);
				this.op(WASM.I32_AND);
				this.op(WASM.I32_SUB);
			} else if (aluKind === 5) this.op(WASM.I32_SUB);
			else if (aluKind === 1) this.op(WASM.I32_OR);
			else if (aluKind === 4) this.op(WASM.I32_AND);
			else this.op(WASM.I32_XOR);
			this.localSet(LOC.TMP_RES);
			return;
		}
		const flagClearMask = ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.AF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF);
		const zspPreserve = preserveCf ? (flagClearMask | EFLAGS.CF) : flagClearMask;

		if (aluKind === 0 || aluKind === 2) {
			// ADD / ADC
			if (aluKind === 2) {
				this.localGet(LOC.EFLAGS);
				this.i32Const(1);
				this.op(WASM.I32_AND);
				this.localSet(LOC.TMP_SCRATCH); // cf in 0..1
			}
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_ADD);
			if (aluKind === 2) {
				this.localGet(LOC.TMP_SCRATCH);
				this.op(WASM.I32_ADD);
			}
			this.localSet(LOC.TMP_RES);

			this.emitUpdateZsp(zspPreserve);

			// AF: (a ^ b ^ res) & 0x10
			this.localGet(LOC.EFLAGS);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_XOR);
			this.localGet(LOC.TMP_RES);
			this.op(WASM.I32_XOR);
			this.i32Const(EFLAGS.AF);
			this.op(WASM.I32_AND);
			this.op(WASM.I32_OR);

			// OF: (((~(a ^ b) & (a ^ res)) >>> 31) << 11)
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_XOR);
			this.i32Const(-1);
			this.op(WASM.I32_XOR);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_RES);
			this.op(WASM.I32_XOR);
			this.op(WASM.I32_AND);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);

			if (!preserveCf) {
				if (aluKind === 2) {
					// CF: cf ? (res <=u a) : (res <u a)
					this.localGet(LOC.TMP_RES);
					this.localGet(LOC.TMP_A);
					this.op(WASM.I32_LE_U);
					this.localGet(LOC.TMP_RES);
					this.localGet(LOC.TMP_A);
					this.op(WASM.I32_LT_U);
					this.localGet(LOC.TMP_SCRATCH);
					this.op(WASM.SELECT);
				} else {
					// CF: res <u a
					this.localGet(LOC.TMP_RES);
					this.localGet(LOC.TMP_A);
					this.op(WASM.I32_LT_U);
				}
				this.op(WASM.I32_OR);
			}
			this.localSet(LOC.EFLAGS);
			return;
		}

		if (aluKind === 3 || aluKind === 5 || aluKind === 7) {
			// SBB / SUB / CMP
			if (aluKind === 3) {
				this.localGet(LOC.EFLAGS);
				this.i32Const(1);
				this.op(WASM.I32_AND);
				this.localSet(LOC.TMP_SCRATCH); // cf in 0..1
			}
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
			if (aluKind === 3) {
				this.localGet(LOC.TMP_SCRATCH);
				this.op(WASM.I32_SUB);
			}
			this.localSet(LOC.TMP_RES);

			this.emitUpdateZsp(zspPreserve);

			// AF
			this.localGet(LOC.EFLAGS);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_XOR);
			this.localGet(LOC.TMP_RES);
			this.op(WASM.I32_XOR);
			this.i32Const(EFLAGS.AF);
			this.op(WASM.I32_AND);
			this.op(WASM.I32_OR);

			// OF: (((a ^ b) & (a ^ res)) >>> 31) << 11
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_XOR);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_RES);
			this.op(WASM.I32_XOR);
			this.op(WASM.I32_AND);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);

			if (!preserveCf) {
				if (aluKind === 3) {
					// CF: cf ? (a <=u b) : (a <u b)
					this.localGet(LOC.TMP_A);
					this.localGet(LOC.TMP_B);
					this.op(WASM.I32_LE_U);
					this.localGet(LOC.TMP_A);
					this.localGet(LOC.TMP_B);
					this.op(WASM.I32_LT_U);
					this.localGet(LOC.TMP_SCRATCH);
					this.op(WASM.SELECT);
				} else {
					// CF: a <u b
					this.localGet(LOC.TMP_A);
					this.localGet(LOC.TMP_B);
					this.op(WASM.I32_LT_U);
				}
				this.op(WASM.I32_OR);
			}
			this.localSet(LOC.EFLAGS);
			return;
		}

		// Logic ops: OR (1), AND (4), XOR (6)
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		if (aluKind === 1) this.op(WASM.I32_OR);
		else if (aluKind === 4) this.op(WASM.I32_AND);
		else this.op(WASM.I32_XOR);
		this.localSet(LOC.TMP_RES);
		this.emitUpdateZsp(flagClearMask);
	}

	// Emits full ALU8 operation on zero-extended 8-bit LOC.TMP_A and LOC.TMP_B -> LOC.TMP_RES (0..255).
	// aluKind: 0=ADD, 1=OR, 4=AND, 5=SUB, 6=XOR, 7=CMP
	emitAlu8(aluKind: number, skipFlags = false): void {
		if (skipFlags) {
			if (aluKind === 7) return;
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			if (aluKind === 0) {
				this.op(WASM.I32_ADD);
				this.i32Const(0xff);
				this.op(WASM.I32_AND);
			} else if (aluKind === 5) {
				this.op(WASM.I32_SUB);
				this.i32Const(0xff);
				this.op(WASM.I32_AND);
			} else if (aluKind === 1) this.op(WASM.I32_OR);
			else if (aluKind === 4) this.op(WASM.I32_AND);
			else this.op(WASM.I32_XOR);
			this.localSet(LOC.TMP_RES);
			return;
		}
		const flagClearMask = ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.AF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF);
		if (aluKind === 0) {
			// ADD8
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_ADD);
			this.localTee(LOC.TMP_SCRATCH); // unmasked sum (0..510)
			this.i32Const(0xff);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_RES);
			this.emitUpdateZsp8(flagClearMask);
			// AF, OF, CF
			this.localGet(LOC.EFLAGS);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_XOR);
			this.localGet(LOC.TMP_RES);
			this.op(WASM.I32_XOR);
			this.i32Const(EFLAGS.AF);
			this.op(WASM.I32_AND);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_XOR);
			this.i32Const(-1);
			this.op(WASM.I32_XOR);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_RES);
			this.op(WASM.I32_XOR);
			this.op(WASM.I32_AND);
			this.i32Const(0x80);
			this.op(WASM.I32_AND);
			this.i32Const(4);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_SCRATCH);
			this.i32Const(8);
			this.op(WASM.I32_SHR_U);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			return;
		}
		if (aluKind === 5 || aluKind === 7) {
			// SUB8 / CMP8
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
			this.i32Const(0xff);
			this.op(WASM.I32_AND);
			this.localSet(LOC.TMP_RES);
			this.emitUpdateZsp8(flagClearMask);
			this.localGet(LOC.EFLAGS);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_XOR);
			this.localGet(LOC.TMP_RES);
			this.op(WASM.I32_XOR);
			this.i32Const(EFLAGS.AF);
			this.op(WASM.I32_AND);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_XOR);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_RES);
			this.op(WASM.I32_XOR);
			this.op(WASM.I32_AND);
			this.i32Const(0x80);
			this.op(WASM.I32_AND);
			this.i32Const(4);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_LT_U);
			this.op(WASM.I32_OR);
			this.localSet(LOC.EFLAGS);
			return;
		}
		// OR8 / AND8 / XOR8
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		if (aluKind === 1) this.op(WASM.I32_OR);
		else if (aluKind === 4) this.op(WASM.I32_AND);
		else this.op(WASM.I32_XOR);
		this.localSet(LOC.TMP_RES);
		this.emitUpdateZsp8(flagClearMask);
	}

	// Emits IMUL r32 = TMP_A * TMP_B -> TMP_RES and updates CF/OF exactly.
	emitImul32(skipFlags = false): void {
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I32_MUL);
		this.localSet(LOC.TMP_RES);
		if (skipFlags) return;

		// ovf = (i64.extend_i32_s(TMP_A) * i64.extend_i32_s(TMP_B)) != i64.extend_i32_s(TMP_RES)
		this.localGet(LOC.EFLAGS);
		this.i32Const(~(EFLAGS.CF | EFLAGS.OF));
		this.op(WASM.I32_AND);

		this.i32Const(EFLAGS.CF | EFLAGS.OF);
		this.i32Const(0);
		this.localGet(LOC.TMP_A);
		this.op(WASM.I64_EXTEND_I32_S);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I64_EXTEND_I32_S);
		this.op(WASM.I64_MUL);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I64_EXTEND_I32_S);
		this.op(WASM.I64_NE);
		this.op(WASM.SELECT);
		this.op(WASM.I32_OR);
		this.localSet(LOC.EFLAGS);
	}

	// Emits 32-bit shift by immediate count (1..31) on LOC.TMP_A -> LOC.TMP_RES with exact EFLAGS.
	// shiftKind: 4/6=SHL, 5=SHR, 7=SAR
	emitShift32Imm(shiftKind: number, count: number, skipFlags = false): void {
		const preserveMask = count === 1
			? ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF)
			: ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.ZF | EFLAGS.SF);

		this.localGet(LOC.TMP_A);
		this.i32Const(count);
		if (shiftKind === 5) this.op(WASM.I32_SHR_U);
		else if (shiftKind === 7) this.op(WASM.I32_SHR_S);
		else this.op(WASM.I32_SHL);
		this.localSet(LOC.TMP_RES);
		if (skipFlags) return;

		this.emitUpdateZsp(preserveMask);

		// Update CF (and OF when count === 1)
		this.localGet(LOC.EFLAGS);
		this.localGet(LOC.TMP_A);
		if (shiftKind === 5 || shiftKind === 7) {
			if (count > 1) {
				this.i32Const(count - 1);
				this.op(WASM.I32_SHR_U);
			}
			this.i32Const(1);
			this.op(WASM.I32_AND);
		} else {
			this.i32Const(32 - count);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
		}
		this.op(WASM.I32_OR);

		if (count === 1) {
			if (shiftKind === 4 || shiftKind === 6) {
				// OF = ((TMP_RES ^ TMP_A) >>> 31) << 11
				this.localGet(LOC.TMP_RES);
				this.localGet(LOC.TMP_A);
				this.op(WASM.I32_XOR);
				this.i32Const(31);
				this.op(WASM.I32_SHR_U);
				this.i32Const(11);
				this.op(WASM.I32_SHL);
				this.op(WASM.I32_OR);
			} else if (shiftKind === 5) {
				// OF = (TMP_A >>> 31) << 11
				this.localGet(LOC.TMP_A);
				this.i32Const(31);
				this.op(WASM.I32_SHR_U);
				this.i32Const(11);
				this.op(WASM.I32_SHL);
				this.op(WASM.I32_OR);
			}
			// SAR count=1: OF = 0 (already cleared by preserveMask)
		}

		this.localSet(LOC.EFLAGS);
	}

	// Emits 32-bit shift by CL (ECX & 31) on LOC.TMP_A -> LOC.TMP_RES with exact EFLAGS.
	// When count == 0, TMP_RES = TMP_A and EFLAGS is unchanged.
	// shiftKind: 4/6=SHL, 5=SHR, 7=SAR
	emitShift32Cl(shiftKind: number, skipFlags = false): void {
		if (skipFlags) {
			// WASM shift opcodes mask the shift amount by & 31 natively, so count == 0 yields TMP_A.
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.ECX);
			if (shiftKind === 5) this.op(WASM.I32_SHR_U);
			else if (shiftKind === 7) this.op(WASM.I32_SHR_S);
			else this.op(WASM.I32_SHL);
			this.localSet(LOC.TMP_RES);
			return;
		}
		// TMP_SCRATCH = ECX & 31
		this.localGet(LOC.ECX);
		this.i32Const(31);
		this.op(WASM.I32_AND);
		this.localSet(LOC.TMP_SCRATCH);

		// Default TMP_RES = TMP_A (used when count == 0)
		this.localGet(LOC.TMP_A);
		this.localSet(LOC.TMP_RES);

		// if (TMP_SCRATCH != 0)
		this.localGet(LOC.TMP_SCRATCH);
		this.ifHint(WASM.BLOCK_VOID, 1);

		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_SCRATCH);
		if (shiftKind === 5) this.op(WASM.I32_SHR_U);
		else if (shiftKind === 7) this.op(WASM.I32_SHR_S);
		else this.op(WASM.I32_SHL);
		this.localSet(LOC.TMP_RES);

		// Preserve OF unless count == 1; clear CF, PF, ZF, SF
		const preserveMask = ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.ZF | EFLAGS.SF);
		this.emitUpdateZsp(preserveMask);

		// CF
		this.localGet(LOC.EFLAGS);
		this.localGet(LOC.TMP_A);
		if (shiftKind === 5 || shiftKind === 7) {
			this.localGet(LOC.TMP_SCRATCH);
			this.i32Const(1);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
		} else {
			this.i32Const(32);
			this.localGet(LOC.TMP_SCRATCH);
			this.op(WASM.I32_SUB);
			this.op(WASM.I32_SHR_U);
			this.i32Const(1);
			this.op(WASM.I32_AND);
		}
		this.op(WASM.I32_OR);
		this.localSet(LOC.EFLAGS);

		// if (TMP_SCRATCH == 1) update OF
		this.localGet(LOC.TMP_SCRATCH);
		this.i32Const(1);
		this.op(WASM.I32_EQ);
		this.code.push(WASM.IF, WASM.BLOCK_VOID);
		this.localGet(LOC.EFLAGS);
		this.i32Const(~EFLAGS.OF);
		this.op(WASM.I32_AND);
		if (shiftKind === 4 || shiftKind === 6) {
			this.localGet(LOC.TMP_RES);
			this.localGet(LOC.TMP_A);
			this.op(WASM.I32_XOR);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
		} else if (shiftKind === 5) {
			this.localGet(LOC.TMP_A);
			this.i32Const(31);
			this.op(WASM.I32_SHR_U);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.op(WASM.I32_OR);
		}
		this.localSet(LOC.EFLAGS);
		this.op(WASM.END); // end if count == 1

		this.op(WASM.END); // end if count != 0
	}

	// Leaves 1 (true) or 0 (false) on WASM stack for x86 condition code cc (0..15).
	emitEvalCond(cc: number): void {
		const flagBit = (mask: number): void => {
			this.localGet(LOC.EFLAGS);
			this.i32Const(mask);
			this.op(WASM.I32_AND);
			this.i32Const(0);
			this.op(WASM.I32_NE);
		};
		const invert = (cc & 1) === 1;
		switch (cc & 0xe) {
			case 0x0: // O / NO
				flagBit(EFLAGS.OF);
				break;
			case 0x2: // B / AE
				flagBit(EFLAGS.CF);
				break;
			case 0x4: // E / NE
				flagBit(EFLAGS.ZF);
				break;
			case 0x6: // BE / A
				flagBit(EFLAGS.CF);
				flagBit(EFLAGS.ZF);
				this.op(WASM.I32_OR);
				break;
			case 0x8: // S / NS
				flagBit(EFLAGS.SF);
				break;
			case 0xa: // P / NP
				flagBit(EFLAGS.PF);
				break;
			case 0xc: // L / GE: SF != OF
				flagBit(EFLAGS.SF);
				flagBit(EFLAGS.OF);
				this.op(WASM.I32_XOR);
				break;
			case 0xe: // LE / G: ZF || (SF != OF)
				flagBit(EFLAGS.ZF);
				flagBit(EFLAGS.SF);
				flagBit(EFLAGS.OF);
				this.op(WASM.I32_XOR);
				this.op(WASM.I32_OR);
				break;
		}
		if (invert) {
			this.op(WASM.I32_EQZ);
		}
	}
}

export interface CompiledWasmBlock {
	startEip: number;
	endEip: number;
	rangeMinEip: number;
	rangeMaxEip: number;
	instructionCount: number;
	isSelfLoop: boolean;
	isRegion: boolean;
	regionTried: boolean;
	execHits: number;
	wasmBytes: Uint8Array;
	module: WebAssembly.Module;
	run: () => number;
	runLoop: (maxIters: number) => number;
	runRegion: ((maxInsns: number) => number) | null;
}

export interface WasmJitStats {
	compiledBlocks: number;
	jitExecutions: number;
	jitInstructionsExecuted: number;
	// background mode: compiles handed to WebAssembly.compile, and how many were installed
	asyncQueued?: number;
	asyncInstalled?: number;
}

interface PendingCompile {
	token: number;
	minEip: number;
	maxEip: number;
	// times the interpreter ran the block while its compile was in flight
	hits: number;
	// kept so a promotion compiles the same bytes synchronously instead of generating them again
	bytes: Uint8Array;
	build: BlockBuilder;
}

// A block still interpreted this many times after its asynchronous compile started is
// compiled synchronously after all: WebAssembly.compile results land only when the host
// yields a macrotask, which batch runs and back-to-back frames may not do for a long time.
const PENDING_SYNC_HITS = 8;
const ASYNC_MIN_BYTES = 4096;
const MAX_PENDING_COMPILES = 64;

function decodeModRmAt(mem: GuestMemory, pc: number): { m: DecodedModRm; nextPc: number } {
	let p = pc >>> 0;
	const byte = mem.readU8(p++);
	const mod = (byte >>> 6) & 3;
	const reg = (byte >>> 3) & 7;
	const rm = byte & 7;

	if (mod === 3) {
		return {
			m: { mod, reg, rm, isMem: false, sibScale: 0, sibIndex: 4, sibBase: 0, hasSib: false, disp: 0, hasDisp: false, dispOnly: false },
			nextPc: p,
		};
	}

	let hasSib = false;
	let sibScale = 0;
	let sibIndex = 4;
	let sibBase = 0;
	let dispOnly = false;
	let disp = 0;
	let hasDisp = false;

	if (rm === 4) {
		hasSib = true;
		const sib = mem.readU8(p++);
		sibScale = (sib >>> 6) & 3;
		sibIndex = (sib >>> 3) & 7;
		sibBase = sib & 7;
		if (sibBase === 5 && mod === 0) {
			disp = mem.readI32(p);
			p += 4;
			hasDisp = true;
		}
	} else if (mod === 0 && rm === 5) {
		dispOnly = true;
		disp = mem.readI32(p);
		p += 4;
		hasDisp = true;
	}

	if (mod === 1) {
		disp = mem.readI8(p++);
		hasDisp = true;
	} else if (mod === 2) {
		disp = mem.readI32(p);
		p += 4;
		hasDisp = true;
	}

	return {
		m: { mod, reg, rm, isMem: true, sibScale, sibIndex, sibBase, hasSib, disp, hasDisp, dispOnly },
		nextPc: p,
	};
}

const envImportsCache = new WeakMap<GuestMemory, WebAssembly.Imports>();

function getWasmEnvImports(mem: GuestMemory): WebAssembly.Imports {
	let cached = envImportsCache.get(mem);
	if (!cached) {
		cached = {
			env: {
				mem: mem.wasmMemory,
				r8: (addr: number) => mem.readU8(addr >>> 0),
				r16: (addr: number) => mem.readU16(addr >>> 0),
				r32: (addr: number) => mem.readI32(addr >>> 0),
				w8: (addr: number, val: number) => mem.writeU8(addr >>> 0, val & 0xff),
				w16: (addr: number, val: number) => mem.writeU16(addr >>> 0, val & 0xffff),
				w32: (addr: number, val: number) => mem.writeU32(addr >>> 0, val >>> 0),
			},
		};
		envImportsCache.set(mem, cached);
	}
	return cached;
}

function buildWasmModuleBytes(
	bodyCode: number[],
	isShared = false,
	maximumPages = 0,
	branchHints?: readonly BranchHint[],
): Uint8Array {
	const out: number[] = [
		0x00, 0x61, 0x73, 0x6d, // \0asm
		0x01, 0x00, 0x00, 0x00, // version 1
	];

	// Section 1: Type section
	// type 0: (i32) -> i32   (run, r8, r16, r32)
	// type 1: (i32, i32) -> () (w8, w16, w32)
	pushSection(out, 1, [
		0x02,
		0x60, 0x01, WASM.TYPE_I32, 0x01, WASM.TYPE_I32,
		0x60, 0x02, WASM.TYPE_I32, WASM.TYPE_I32, 0x00,
	]);

	// Section 2: Import section -> env.mem + 6 memory slow-path helpers (func 0..5)
	const impPayload: number[] = [0x07];
	pushAscii(impPayload, 'env');
	pushAscii(impPayload, 'mem');
	if (isShared) {
		impPayload.push(0x02, 0x03, 0x01); // memory, flags=0x03 (shared + max), min=1
		pushU32Leb(impPayload, Math.max(1, maximumPages >>> 0));
	} else {
		impPayload.push(0x02, 0x00, 0x01); // memory, flags=0 (no max), min=1
	}
	const pushFuncImp = (name: string, typeIdx: number): void => {
		pushAscii(impPayload, 'env');
		pushAscii(impPayload, name);
		impPayload.push(0x00, typeIdx);
	};
	pushFuncImp('r8', 0);
	pushFuncImp('r16', 0);
	pushFuncImp('r32', 0);
	pushFuncImp('w8', 1);
	pushFuncImp('w16', 1);
	pushFuncImp('w32', 1);
	pushSection(out, 2, impPayload);

	// Section 3: Function section -> 1 defined func of type 0 (func idx = FN_IMP.RUN = 6)
	pushSection(out, 3, [0x01, 0x00]);

	// Section 7: Export section -> "run" -> func 6
	const expPayload: number[] = [0x01];
	pushAscii(expPayload, 'run');
	expPayload.push(0x00, FN_IMP.RUN);
	pushSection(out, 7, expPayload);

	// Custom section (id=0): metadata.code.branch_hint (must precede Code section)
	const localsHeader = [0x01, LOC.EXTRA_LOCALS, WASM.TYPE_I32];
	if (branchHints && branchHints.length > 0) {
		const hintPayload: number[] = [];
		pushAscii(hintPayload, 'metadata.code.branch_hint');
		pushU32Leb(hintPayload, 1); // 1 function
		pushU32Leb(hintPayload, FN_IMP.RUN); // func_idx = 6 (after 6 imported functions)
		pushU32Leb(hintPayload, branchHints.length);
		for (let i = 0; i < branchHints.length; i++) {
			pushU32Leb(hintPayload, localsHeader.length + branchHints[i].offset);
			hintPayload.push(1, branchHints[i].likely);
		}
		pushSection(out, 0, hintPayload);
	}

	// Section 10: Code section -> 1 body with LOC.EXTRA_LOCALS i32 locals
	const funcBody: number[] = [...localsHeader];
	for (let i = 0; i < bodyCode.length; i++) funcBody.push(bodyCode[i]);
	funcBody.push(WASM.END);

	const codePayload: number[] = [0x01];
	pushU32Leb(codePayload, funcBody.length);
	for (let i = 0; i < funcBody.length; i++) codePayload.push(funcBody[i]);
	pushSection(out, 10, codePayload);

	return new Uint8Array(out);
}

const SUPPORTED_ALU_OPS = new Set([0, 1, 2, 3, 4, 5, 6, 7]); // ADD, OR, ADC, SBB, AND, SUB, XOR, CMP
const SUPPORTED_ALU8_OPS = new Set([0, 1, 4, 5, 6, 7]); // ADD, OR, AND, SUB, XOR, CMP
const ARITH_FLAGS = EFLAGS.CF | EFLAGS.PF | EFLAGS.AF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF;
const INC_DEC_FLAGS = EFLAGS.PF | EFLAGS.AF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF;
const IMUL_FLAGS = EFLAGS.CF | EFLAGS.OF;
const SHIFT1_FLAGS = EFLAGS.CF | EFLAGS.PF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF;
const SHIFTN_FLAGS = EFLAGS.CF | EFLAGS.PF | EFLAGS.ZF | EFLAGS.SF;

function condFlagMask(cc: number): number {
	switch (cc & 0xe) {
		case 0x0: return EFLAGS.OF;
		case 0x2: return EFLAGS.CF;
		case 0x4: return EFLAGS.ZF;
		case 0x6: return EFLAGS.CF | EFLAGS.ZF;
		case 0x8: return EFLAGS.SF;
		case 0xa: return EFLAGS.PF;
		case 0xc: return EFLAGS.SF | EFLAGS.OF;
		case 0xe: return EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF;
		default: return ARITH_FLAGS;
	}
}

interface DecodedStep {
	flagReads: number;
	flagKills: number;
	flagModifies: number;
	emit: (em: WasmCodeEmitter, skipFlags: boolean) => void;
}

type BlockTerm =
	| { kind: 'fallthrough'; target: number }
	| { kind: 'call'; target: number }
	| { kind: 'jmp'; target: number }
	| { kind: 'jcc'; cc: number; target: number; fallthrough: number }
	| { kind: 'dynamic' };

interface DecodedBlockBody {
	entryEip: number;
	endEip: number;
	count: number;
	usesFs: boolean;
	code: number[];
	branchHints: BranchHint[];
	term: BlockTerm;
}

function decodeBasicBlockBody(
	mem: GuestMemory,
	startEip: number,
	maxInstructions = 64,
): DecodedBlockBody | null {
	const entryEip = startEip >>> 0;
	if (mem.isHleThunk(entryEip) || !mem.isMapped(entryEip, 1)) return null;

	const steps: DecodedStep[] = [];
	const pushStep = (
		flagReads: number,
		flagKills: number,
		flagModifies: number,
		emit: (em: WasmCodeEmitter, skipFlags: boolean) => void,
	): void => {
		steps.push({ flagReads, flagKills, flagModifies, emit });
	};

	let pc = entryEip;
	let count = 0;
	let usesFs = false;
	let term: BlockTerm | null = null;

	while (count < maxInstructions && mem.isMapped(pc, 1) && !mem.isHleThunk(pc)) {
		const instrStart = pc;
		try {
		let op = mem.readU8(pc);
		let op16 = false;
		let fsOverride = false;
		while (op === 0x26 || op === 0x2e || op === 0x36 || op === 0x3e || op === 0x64 || op === 0xf0 || op === 0x66) {
			if (op === 0x66) op16 = true;
			if (op === 0x64) {
				fsOverride = true;
				usesFs = true;
			}
			pc++;
			if (!mem.isMapped(pc, 1)) {
				pc = instrStart;
				op = -1;
				break;
			}
			op = mem.readU8(pc);
		}
		if (op < 0) break;

		// 16-bit operand-size prefix (0x66) subset
		if (op16) {
			// 66 90: 2-byte NOP
			if (op === 0x90) {
				pc++;
				count++;
				continue;
			}
			// 66 0F 1F: multi-byte NOP
			if (op === 0x0f && mem.isMapped(pc + 1, 1) && mem.readU8(pc + 1) === 0x1f) {
				const { nextPc } = decodeModRmAt(mem, pc + 2);
				pc = nextPc;
				count++;
				continue;
			}
			// 66 89: MOV r/m16, r16
			if (op === 0x89) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				const fs = fsOverride;
				pushStep(0, 0, 0, (em) => {
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestStore16(LOC.TMP_ADDR, REG_BASE + m.reg);
					} else {
						em.regGet(m.rm);
						em.i32Const(~0xffff);
						em.op(WASM.I32_AND);
						em.regGet(m.reg);
						em.i32Const(0xffff);
						em.op(WASM.I32_AND);
						em.op(WASM.I32_OR);
						em.regSet(m.rm);
					}
				});
				pc = nextPc;
				count++;
				continue;
			}
			// 66 8B: MOV r16, r/m16
			if (op === 0x8b) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				const fs = fsOverride;
				pushStep(0, 0, 0, (em) => {
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestLoad16U(LOC.TMP_ADDR);
					} else {
						em.regGet(m.rm);
						em.i32Const(0xffff);
						em.op(WASM.I32_AND);
					}
					em.localSet(LOC.TMP_RES);
					em.regGet(m.reg);
					em.i32Const(~0xffff);
					em.op(WASM.I32_AND);
					em.localGet(LOC.TMP_RES);
					em.op(WASM.I32_OR);
					em.regSet(m.reg);
				});
				pc = nextPc;
				count++;
				continue;
			}
			// 66 C7 /0: MOV r/m16, imm16
			if (op === 0xc7) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				if (m.reg !== 0) {
					pc = instrStart;
					break;
				}
				const imm = mem.readU16(nextPc);
				const fs = fsOverride;
				pushStep(0, 0, 0, (em) => {
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.i32Const(imm);
						em.localSet(LOC.TMP_VAL);
						em.emitGuestStore16(LOC.TMP_ADDR, LOC.TMP_VAL);
					} else {
						em.regGet(m.rm);
						em.i32Const(~0xffff);
						em.op(WASM.I32_AND);
						em.i32Const(imm);
						em.op(WASM.I32_OR);
						em.regSet(m.rm);
					}
				});
				pc = nextPc + 2;
				count++;
				continue;
			}
			pc = instrStart;
			break;
		}

		// NOP
		if (op === 0x90) {
			pc++;
			count++;
			continue;
		}

		// XCHG EAX, r32 (0x91..0x97)
		if (op >= 0x91 && op <= 0x97) {
			const r = op & 7;
			pushStep(0, 0, 0, (em) => {
				em.localGet(LOC.EAX);
				em.localSet(LOC.TMP_SCRATCH);
				em.regGet(r);
				em.localSet(LOC.EAX);
				em.localGet(LOC.TMP_SCRATCH);
				em.regSet(r);
			});
			pc++;
			count++;
			continue;
		}

		// CDQ (0x99): EDX = sign-extend(EAX)
		if (op === 0x99) {
			pushStep(0, 0, 0, (em) => {
				em.localGet(LOC.EAX);
				em.i32Const(31);
				em.op(WASM.I32_SHR_S);
				em.localSet(LOC.EDX);
			});
			pc++;
			count++;
			continue;
		}

		// MOV r8, imm8 (0xB0..0xB7)
		if (op >= 0xb0 && op <= 0xb7) {
			const r = op & 7;
			const imm = mem.readU8(pc + 1);
			pushStep(0, 0, 0, (em) => {
				em.i32Const(imm);
				em.localSet(LOC.TMP_RES);
				em.emitWriteReg8FromLocal(r, LOC.TMP_RES);
			});
			pc += 2;
			count++;
			continue;
		}

		// MOV r32, imm32 (0xB8..0xBF)
		if (op >= 0xb8 && op <= 0xbf) {
			const r = op & 7;
			const imm = mem.readI32(pc + 1);
			pushStep(0, 0, 0, (em) => {
				em.i32Const(imm);
				em.regSet(r);
			});
			pc += 5;
			count++;
			continue;
		}

		// INC r32 (0x40..0x47)
		if (op >= 0x40 && op <= 0x47) {
			const r = op & 7;
			pushStep(0, INC_DEC_FLAGS, INC_DEC_FLAGS, (em, skipFlags) => {
				if (skipFlags) {
					em.regGet(r);
					em.i32Const(1);
					em.op(WASM.I32_ADD);
					em.regSet(r);
					return;
				}
				em.regGet(r);
				em.localSet(LOC.TMP_A);
				em.i32Const(1);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(0, true, false);
				em.localGet(LOC.TMP_RES);
				em.regSet(r);
			});
			pc++;
			count++;
			continue;
		}

		// DEC r32 (0x48..0x4F)
		if (op >= 0x48 && op <= 0x4f) {
			const r = op & 7;
			pushStep(0, INC_DEC_FLAGS, INC_DEC_FLAGS, (em, skipFlags) => {
				if (skipFlags) {
					em.regGet(r);
					em.i32Const(1);
					em.op(WASM.I32_SUB);
					em.regSet(r);
					return;
				}
				em.regGet(r);
				em.localSet(LOC.TMP_A);
				em.i32Const(1);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(5, true, false);
				em.localGet(LOC.TMP_RES);
				em.regSet(r);
			});
			pc++;
			count++;
			continue;
		}

		// PUSH r32 (0x50..0x57)
		if (op >= 0x50 && op <= 0x57) {
			const r = op & 7;
			pushStep(0, 0, 0, (em) => {
				if (r === 4) {
					// PUSH ESP pushes original ESP value before decrement
					em.localGet(LOC.ESP);
					em.localSet(LOC.TMP_VAL);
					em.localGet(LOC.ESP);
					em.i32Const(4);
					em.op(WASM.I32_SUB);
					em.localSet(LOC.ESP);
					em.emitGuestStore32(LOC.ESP, LOC.TMP_VAL);
				} else {
					em.localGet(LOC.ESP);
					em.i32Const(4);
					em.op(WASM.I32_SUB);
					em.localSet(LOC.ESP);
					em.emitGuestStore32(LOC.ESP, REG_BASE + r);
				}
			});
			pc++;
			count++;
			continue;
		}

		// POP r32 (0x58..0x5F)
		if (op >= 0x58 && op <= 0x5f) {
			const r = op & 7;
			pushStep(0, 0, 0, (em) => {
				if (r === 4) {
					// POP ESP overwrites ESP directly without post-increment
					em.emitGuestLoad32(LOC.ESP);
					em.localSet(LOC.ESP);
				} else {
					em.emitGuestLoad32(LOC.ESP);
					em.regSet(r);
					em.localGet(LOC.ESP);
					em.i32Const(4);
					em.op(WASM.I32_ADD);
					em.localSet(LOC.ESP);
				}
			});
			pc++;
			count++;
			continue;
		}

		// LEAVE (0xC9): ESP = EBP; EBP = pop32()
		if (op === 0xc9) {
			pushStep(0, 0, 0, (em) => {
				em.localGet(LOC.EBP);
				em.localSet(LOC.ESP);
				em.emitGuestLoad32(LOC.ESP);
				em.localSet(LOC.EBP);
				em.localGet(LOC.ESP);
				em.i32Const(4);
				em.op(WASM.I32_ADD);
				em.localSet(LOC.ESP);
			});
			pc++;
			count++;
			continue;
		}

		// PUSH imm32 (0x68)
		if (op === 0x68) {
			const imm = mem.readI32(pc + 1);
			pushStep(0, 0, 0, (em) => {
				em.localGet(LOC.ESP);
				em.i32Const(4);
				em.op(WASM.I32_SUB);
				em.localSet(LOC.ESP);
				em.i32Const(imm);
				em.localSet(LOC.TMP_VAL);
				em.emitGuestStore32(LOC.ESP, LOC.TMP_VAL);
			});
			pc += 5;
			count++;
			continue;
		}

		// PUSH imm8 (0x6A)
		if (op === 0x6a) {
			const imm = mem.readI8(pc + 1);
			pushStep(0, 0, 0, (em) => {
				em.localGet(LOC.ESP);
				em.i32Const(4);
				em.op(WASM.I32_SUB);
				em.localSet(LOC.ESP);
				em.i32Const(imm);
				em.localSet(LOC.TMP_VAL);
				em.emitGuestStore32(LOC.ESP, LOC.TMP_VAL);
			});
			pc += 2;
			count++;
			continue;
		}

		// IMUL r32, r/m32, imm32 (0x69) or imm8 (0x6B)
		if (op === 0x69 || op === 0x6b) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const imm = op === 0x69 ? mem.readI32(nextPc) : mem.readI8(nextPc);
			const fs = fsOverride;
			pushStep(0, IMUL_FLAGS, IMUL_FLAGS, (em, skipFlags) => {
				em.emitReadRm32(m, fs);
				em.localSet(LOC.TMP_A);
				em.i32Const(imm);
				em.localSet(LOC.TMP_B);
				em.emitImul32(skipFlags);
				em.localGet(LOC.TMP_RES);
				em.regSet(m.reg);
			});
			pc = nextPc + (op === 0x69 ? 4 : 1);
			count++;
			continue;
		}

		// TEST r/m8, r8 (0x84)
		if (op === 0x84) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const fs = fsOverride;
			pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
				if (skipFlags) return;
				if (m.isMem) {
					em.emitEffectiveAddr(m, fs);
					em.emitGuestLoad8U(LOC.TMP_ADDR);
				} else {
					em.emitReadReg8(m.rm);
				}
				em.emitReadReg8(m.reg);
				em.op(WASM.I32_AND);
				em.localSet(LOC.TMP_RES);
				em.emitUpdateZsp8(~ARITH_FLAGS);
			});
			pc = nextPc;
			count++;
			continue;
		}

		// TEST AL, imm8 (0xA8)
		if (op === 0xa8) {
			const imm = mem.readU8(pc + 1);
			pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
				if (skipFlags) return;
				em.emitReadReg8(0);
				em.i32Const(imm);
				em.op(WASM.I32_AND);
				em.localSet(LOC.TMP_RES);
				em.emitUpdateZsp8(~ARITH_FLAGS);
			});
			pc += 2;
			count++;
			continue;
		}

		// ALU r/m8, imm8 (0x80 /0,/1,/4,/5,/6,/7)
		if (op === 0x80) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (!SUPPORTED_ALU8_OPS.has(m.reg)) {
				pc = instrStart;
				break;
			}
			const imm = mem.readU8(nextPc);
			const fs = fsOverride;
			pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
				if (m.reg === 7 && skipFlags) return;
				if (m.isMem) {
					em.emitEffectiveAddr(m, fs);
					em.emitGuestLoad8U(LOC.TMP_ADDR);
				} else {
					em.emitReadReg8(m.rm);
				}
				em.localSet(LOC.TMP_A);
				em.i32Const(imm);
				em.localSet(LOC.TMP_B);
				em.emitAlu8(m.reg, skipFlags);
				if (m.reg !== 7) {
					if (m.isMem) {
						em.emitGuestStore8(LOC.TMP_ADDR, LOC.TMP_RES);
					} else {
						em.emitWriteReg8FromLocal(m.rm, LOC.TMP_RES);
					}
				}
			});
			pc = nextPc + 1;
			count++;
			continue;
		}

		// MOV r/m8, imm8 (0xC6 /0)
		if (op === 0xc6) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 0) {
				pc = instrStart;
				break;
			}
			const imm = mem.readU8(nextPc);
			const fs = fsOverride;
			pushStep(0, 0, 0, (em) => {
				if (m.isMem) {
					em.emitEffectiveAddr(m, fs);
					em.i32Const(imm);
					em.localSet(LOC.TMP_VAL);
					em.emitGuestStore8(LOC.TMP_ADDR, LOC.TMP_VAL);
				} else {
					em.i32Const(imm);
					em.localSet(LOC.TMP_RES);
					em.emitWriteReg8FromLocal(m.rm, LOC.TMP_RES);
				}
			});
			pc = nextPc + 1;
			count++;
			continue;
		}

		// TEST r/m32, r32 (0x85)
		if (op === 0x85) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const fs = fsOverride;
			pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
				if (skipFlags) return;
				em.emitReadRm32(m, fs);
				em.localSet(LOC.TMP_A);
				em.regGet(m.reg);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(4, false, false); // AND sets ZF/SF/PF and clears CF/OF
			});
			pc = nextPc;
			count++;
			continue;
		}

		// XCHG r32, r/m32 (0x87)
		if (op === 0x87) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const fs = fsOverride;
			pushStep(0, 0, 0, (em) => {
				em.emitReadRm32(m, fs);
				em.localSet(LOC.TMP_SCRATCH);
				em.regGet(m.reg);
				em.localSet(LOC.TMP_VAL);
				em.emitWriteRm32FromLocal(m, LOC.TMP_VAL);
				em.localGet(LOC.TMP_SCRATCH);
				em.regSet(m.reg);
			});
			pc = nextPc;
			count++;
			continue;
		}

		// TEST EAX, imm32 (0xA9)
		if (op === 0xa9) {
			const imm = mem.readI32(pc + 1);
			pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
				if (skipFlags) return;
				em.localGet(LOC.EAX);
				em.localSet(LOC.TMP_A);
				em.i32Const(imm);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(4, false, false);
			});
			pc += 5;
			count++;
			continue;
		}

		// MOV r/m8, r8 (0x88)
		if (op === 0x88) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const fs = fsOverride;
			pushStep(0, 0, 0, (em) => {
				em.emitReadReg8(m.reg);
				em.localSet(LOC.TMP_RES);
				if (m.isMem) {
					em.emitEffectiveAddr(m, fs);
					em.emitGuestStore8(LOC.TMP_ADDR, LOC.TMP_RES);
				} else {
					em.emitWriteReg8FromLocal(m.rm, LOC.TMP_RES);
				}
			});
			pc = nextPc;
			count++;
			continue;
		}

		// MOV r8, r/m8 (0x8A)
		if (op === 0x8a) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const fs = fsOverride;
			pushStep(0, 0, 0, (em) => {
				if (m.isMem) {
					em.emitEffectiveAddr(m, fs);
					em.emitGuestLoad8U(LOC.TMP_ADDR);
				} else {
					em.emitReadReg8(m.rm);
				}
				em.localSet(LOC.TMP_RES);
				em.emitWriteReg8FromLocal(m.reg, LOC.TMP_RES);
			});
			pc = nextPc;
			count++;
			continue;
		}

		// MOV r/m32, r32 (0x89)
		if (op === 0x89) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const fs = fsOverride;
			pushStep(0, 0, 0, (em) => {
				if (m.isMem) em.emitEffectiveAddr(m, fs);
				em.emitWriteRm32FromLocal(m, REG_BASE + m.reg);
			});
			pc = nextPc;
			count++;
			continue;
		}

		// MOV r32, r/m32 (0x8B)
		if (op === 0x8b) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const fs = fsOverride;
			pushStep(0, 0, 0, (em) => {
				em.emitReadRm32(m, fs);
				em.regSet(m.reg);
			});
			pc = nextPc;
			count++;
			continue;
		}

		// LEA r32, m (0x8D)
		if (op === 0x8d) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (!m.isMem) { pc = instrStart; break; }
			pushStep(0, 0, 0, (em) => {
				em.emitEffectiveAddr(m, false);
				em.localGet(LOC.TMP_ADDR);
				em.regSet(m.reg);
			});
			pc = nextPc;
			count++;
			continue;
		}

		// MOV EAX, [moffs32] (0xA1)
		if (op === 0xa1) {
			const addr = mem.readI32(pc + 1);
			const fs = fsOverride;
			pushStep(0, 0, 0, (em) => {
				em.i32Const(addr);
				if (fs) {
					em.localGet(LOC.FS_BASE);
					em.op(WASM.I32_ADD);
				}
				em.localSet(LOC.TMP_ADDR);
				em.emitGuestLoad32(LOC.TMP_ADDR);
				em.localSet(LOC.EAX);
			});
			pc += 5;
			count++;
			continue;
		}

		// MOV [moffs32], EAX (0xA3)
		if (op === 0xa3) {
			const addr = mem.readI32(pc + 1);
			const fs = fsOverride;
			pushStep(0, 0, 0, (em) => {
				em.i32Const(addr);
				if (fs) {
					em.localGet(LOC.FS_BASE);
					em.op(WASM.I32_ADD);
				}
				em.localSet(LOC.TMP_ADDR);
				em.emitGuestStore32(LOC.TMP_ADDR, LOC.EAX);
			});
			pc += 5;
			count++;
			continue;
		}

		// MOV r/m32, imm32 (0xC7 /0)
		if (op === 0xc7) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 0) { pc = instrStart; break; }
			const imm = mem.readI32(nextPc);
			const fs = fsOverride;
			pushStep(0, 0, 0, (em) => {
				if (m.isMem) em.emitEffectiveAddr(m, fs);
				em.i32Const(imm);
				em.localSet(LOC.TMP_RES);
				em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
			});
			pc = nextPc + 4;
			count++;
			continue;
		}

		// Standard 8-bit ALU: ADD/OR/AND/SUB/XOR/CMP (r/m8,r8 | r8,r/m8 | AL,imm8)
		if ((op & 0xc0) === 0x00 && ((op & 7) === 0 || (op & 7) === 2 || (op & 7) === 4)) {
			const aluIdx = (op >>> 3) & 7;
			if (!SUPPORTED_ALU8_OPS.has(aluIdx)) { pc = instrStart; break; }
			const form = op & 7;
			const fs = fsOverride;
			if (form === 0) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
					if (aluIdx === 7 && skipFlags) return;
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestLoad8U(LOC.TMP_ADDR);
					} else {
						em.emitReadReg8(m.rm);
					}
					em.localSet(LOC.TMP_A);
					em.emitReadReg8(m.reg);
					em.localSet(LOC.TMP_B);
					em.emitAlu8(aluIdx, skipFlags);
					if (aluIdx !== 7) {
						if (m.isMem) em.emitGuestStore8(LOC.TMP_ADDR, LOC.TMP_RES);
						else em.emitWriteReg8FromLocal(m.rm, LOC.TMP_RES);
					}
				});
				pc = nextPc;
				count++;
				continue;
			}
			if (form === 2) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
					if (aluIdx === 7 && skipFlags) return;
					em.emitReadReg8(m.reg);
					em.localSet(LOC.TMP_A);
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestLoad8U(LOC.TMP_ADDR);
					} else {
						em.emitReadReg8(m.rm);
					}
					em.localSet(LOC.TMP_B);
					em.emitAlu8(aluIdx, skipFlags);
					if (aluIdx !== 7) em.emitWriteReg8FromLocal(m.reg, LOC.TMP_RES);
				});
				pc = nextPc;
				count++;
				continue;
			}
			if (form === 4) {
				const imm = mem.readU8(pc + 1);
				pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
					if (aluIdx === 7 && skipFlags) return;
					em.emitReadReg8(0);
					em.localSet(LOC.TMP_A);
					em.i32Const(imm);
					em.localSet(LOC.TMP_B);
					em.emitAlu8(aluIdx, skipFlags);
					if (aluIdx !== 7) em.emitWriteReg8FromLocal(0, LOC.TMP_RES);
				});
				pc += 2;
				count++;
				continue;
			}
		}

		// Standard 32-bit ALU: ADD/OR/ADC/SBB/AND/SUB/XOR/CMP (r/m32,r32 | r32,r/m32 | EAX,imm32)
		if ((op & 0xc0) === 0x00 && ((op & 7) === 1 || (op & 7) === 3 || (op & 7) === 5)) {
			const aluIdx = (op >>> 3) & 7;
			if (!SUPPORTED_ALU_OPS.has(aluIdx)) { pc = instrStart; break; }
			const readsCf = (aluIdx === 2 || aluIdx === 3) ? EFLAGS.CF : 0;
			const form = op & 7;
			const fs = fsOverride;
			if (form === 1) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				pushStep(readsCf, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
					if (aluIdx === 7 && skipFlags) return;
					em.emitReadRm32(m, fs);
					em.localSet(LOC.TMP_A);
					em.regGet(m.reg);
					em.localSet(LOC.TMP_B);
					em.emitAlu32(aluIdx, false, skipFlags);
					if (aluIdx !== 7) em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
				});
				pc = nextPc;
				count++;
				continue;
			}
			if (form === 3) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				pushStep(readsCf, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
					if (aluIdx === 7 && skipFlags) return;
					em.regGet(m.reg);
					em.localSet(LOC.TMP_A);
					em.emitReadRm32(m, fs);
					em.localSet(LOC.TMP_B);
					em.emitAlu32(aluIdx, false, skipFlags);
					if (aluIdx !== 7) {
						em.localGet(LOC.TMP_RES);
						em.regSet(m.reg);
					}
				});
				pc = nextPc;
				count++;
				continue;
			}
			if (form === 5) {
				const imm = mem.readI32(pc + 1);
				pushStep(readsCf, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
					if (aluIdx === 7 && skipFlags) return;
					em.localGet(LOC.EAX);
					em.localSet(LOC.TMP_A);
					em.i32Const(imm);
					em.localSet(LOC.TMP_B);
					em.emitAlu32(aluIdx, false, skipFlags);
					if (aluIdx !== 7) {
						em.localGet(LOC.TMP_RES);
						em.localSet(LOC.EAX);
					}
				});
				pc += 5;
				count++;
				continue;
			}
		}

		// ALU r/m32, imm32 (0x81) or sign-extended imm8 (0x83)
		if (op === 0x81 || op === 0x83) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (!SUPPORTED_ALU_OPS.has(m.reg)) { pc = instrStart; break; }
			const readsCf = (m.reg === 2 || m.reg === 3) ? EFLAGS.CF : 0;
			const imm = op === 0x81 ? mem.readI32(nextPc) : mem.readI8(nextPc);
			const fs = fsOverride;
			pushStep(readsCf, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
				if (m.reg === 7 && skipFlags) return;
				em.emitReadRm32(m, fs);
				em.localSet(LOC.TMP_A);
				em.i32Const(imm);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(m.reg, false, skipFlags);
				if (m.reg !== 7) em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
			});
			pc = nextPc + (op === 0x81 ? 4 : 1);
			count++;
			continue;
		}

		// Unary Group 3 8-bit: TEST r/m8, imm8 (0xF6 /0)
		if (op === 0xf6) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg === 0 || m.reg === 1) {
				const imm = mem.readU8(nextPc);
				const fs = fsOverride;
				pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
					if (skipFlags) return;
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestLoad8U(LOC.TMP_ADDR);
					} else {
						em.emitReadReg8(m.rm);
					}
					em.i32Const(imm);
					em.op(WASM.I32_AND);
					em.localSet(LOC.TMP_RES);
					em.emitUpdateZsp8(~ARITH_FLAGS);
				});
				pc = nextPc + 1;
				count++;
				continue;
			}
			pc = instrStart;
			break;
		}

		// Unary Group 3 32-bit: TEST r/m32, imm32 (0xF7 /0,/1), NOT (0xF7 /2), NEG (0xF7 /3)
		if (op === 0xf7) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const fs = fsOverride;
			if (m.reg === 0 || m.reg === 1) {
				const imm = mem.readI32(nextPc);
				pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
					if (skipFlags) return;
					em.emitReadRm32(m, fs);
					em.localSet(LOC.TMP_A);
					em.i32Const(imm);
					em.localSet(LOC.TMP_B);
					em.emitAlu32(4, false, false);
				});
				pc = nextPc + 4;
				count++;
				continue;
			}
			if (m.reg === 2) {
				// NOT r/m32 (no flags affected)
				pushStep(0, 0, 0, (em) => {
					em.emitReadRm32(m, fs);
					em.i32Const(-1);
					em.op(WASM.I32_XOR);
					em.localSet(LOC.TMP_RES);
					em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
				});
				pc = nextPc;
				count++;
				continue;
			}
			if (m.reg === 3) {
				// NEG r/m32: 0 - op (sets CF = (op != 0), plus standard SUB flags)
				pushStep(0, ARITH_FLAGS, ARITH_FLAGS, (em, skipFlags) => {
					em.emitReadRm32(m, fs);
					em.localSet(LOC.TMP_B);
					em.i32Const(0);
					em.localSet(LOC.TMP_A);
					em.emitAlu32(5, false, skipFlags);
					em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
				});
				pc = nextPc;
				count++;
				continue;
			}
			pc = instrStart;
			break;
		}

		// Group 5 (0xFF): /0 INC r/m32, /1 DEC r/m32, /2 CALL r/m32, /4 JMP r/m32, /6 PUSH r/m32
		if (op === 0xff) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const fs = fsOverride;
			if (m.reg === 0 || m.reg === 1) {
				const aluKind = m.reg === 0 ? 0 : 5;
				pushStep(0, INC_DEC_FLAGS, INC_DEC_FLAGS, (em, skipFlags) => {
					em.emitReadRm32(m, fs);
					if (skipFlags) {
						em.i32Const(1);
						em.op(aluKind === 0 ? WASM.I32_ADD : WASM.I32_SUB);
						em.localSet(LOC.TMP_RES);
					} else {
						em.localSet(LOC.TMP_A);
						em.i32Const(1);
						em.localSet(LOC.TMP_B);
						em.emitAlu32(aluKind, true, false);
					}
					em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
				});
				pc = nextPc;
				count++;
				continue;
			}
			if (m.reg === 6) {
				// PUSH r/m32
				pushStep(0, 0, 0, (em) => {
					em.emitReadRm32(m, fs);
					em.localSet(LOC.TMP_VAL);
					em.localGet(LOC.ESP);
					em.i32Const(4);
					em.op(WASM.I32_SUB);
					em.localSet(LOC.ESP);
					em.emitGuestStore32(LOC.ESP, LOC.TMP_VAL);
				});
				pc = nextPc;
				count++;
				continue;
			}
			if (m.reg === 2) {
				// Block-terminating indirect CALL r/m32 (e.g. CALL DWORD PTR [IAT])
				const retAddr = nextPc >>> 0;
				pushStep(0, 0, 0, (em) => {
					em.emitReadRm32(m, fs);
					em.localSet(LOC.NEXT_EIP);
					em.localGet(LOC.ESP);
					em.i32Const(4);
					em.op(WASM.I32_SUB);
					em.localSet(LOC.ESP);
					em.i32Const(retAddr | 0);
					em.localSet(LOC.TMP_VAL);
					em.emitGuestStore32(LOC.ESP, LOC.TMP_VAL);
				});
				pc = retAddr;
				count++;
				term = { kind: 'dynamic' };
				break;
			}
			if (m.reg === 4) {
				// Block-terminating indirect JMP r/m32 (e.g. switch jump table / IAT thunk)
				pushStep(0, 0, 0, (em) => {
					em.emitReadRm32(m, fs);
					em.localSet(LOC.NEXT_EIP);
				});
				pc = nextPc;
				count++;
				term = { kind: 'dynamic' };
				break;
			}
			pc = instrStart;
			break;
		}

		// Block-terminating CALL rel32 (0xE8)
		if (op === 0xe8) {
			const disp = mem.readI32(pc + 1);
			const retAddr = (pc + 5) >>> 0;
			const target = (retAddr + disp) >>> 0;
			pushStep(0, 0, 0, (em) => {
				em.localGet(LOC.ESP);
				em.i32Const(4);
				em.op(WASM.I32_SUB);
				em.localSet(LOC.ESP);
				em.i32Const(retAddr | 0);
				em.localSet(LOC.TMP_VAL);
				em.emitGuestStore32(LOC.ESP, LOC.TMP_VAL);
			});
			pc = retAddr;
			count++;
			term = { kind: 'call', target };
			break;
		}

		// Block-terminating RET (0xC3) or RET imm16 (0xC2)
		if (op === 0xc3 || op === 0xc2) {
			const imm16 = op === 0xc2 ? mem.readU16(pc + 1) : 0;
			pushStep(0, 0, 0, (em) => {
				em.emitGuestLoad32(LOC.ESP);
				em.localSet(LOC.NEXT_EIP);
				em.localGet(LOC.ESP);
				em.i32Const(4 + imm16);
				em.op(WASM.I32_ADD);
				em.localSet(LOC.ESP);
			});
			pc += op === 0xc2 ? 3 : 1;
			count++;
			term = { kind: 'dynamic' };
			break;
		}

		// Block-terminating JMP rel8 (0xEB) or JMP rel32 (0xE9)
		if (op === 0xeb || op === 0xe9) {
			const disp = op === 0xeb ? mem.readI8(pc + 1) : mem.readI32(pc + 1);
			const next = (pc + (op === 0xeb ? 2 : 5)) >>> 0;
			const target = (next + disp) >>> 0;
			pc = next;
			count++;
			term = { kind: 'jmp', target };
			break;
		}

		// Block-terminating Jcc rel8 (0x70..0x7F)
		if (op >= 0x70 && op <= 0x7f) {
			const disp = mem.readI8(pc + 1);
			const fallthrough = (pc + 2) >>> 0;
			const target = (fallthrough + disp) >>> 0;
			const cc = op & 0xf;
			pc = fallthrough;
			count++;
			term = { kind: 'jcc', cc, target, fallthrough };
			break;
		}

		// SHL / SHR / SAR r/m32, imm8 (0xC1 /4, /5, /6, /7)
		if (op === 0xc1) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 4 && m.reg !== 5 && m.reg !== 6 && m.reg !== 7) { pc = instrStart; break; }
			const rawCount = mem.readU8(nextPc) & 31;
			const fs = fsOverride;
			if (rawCount !== 0) {
				const flags = rawCount === 1 ? SHIFT1_FLAGS : SHIFTN_FLAGS;
				pushStep(0, flags, flags, (em, skipFlags) => {
					em.emitReadRm32(m, fs);
					em.localSet(LOC.TMP_A);
					em.emitShift32Imm(m.reg, rawCount, skipFlags);
					em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
				});
			}
			pc = nextPc + 1;
			count++;
			continue;
		}

		// SHL / SHR / SAR r/m32, 1 (0xD1 /4, /5, /6, /7)
		if (op === 0xd1) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 4 && m.reg !== 5 && m.reg !== 6 && m.reg !== 7) { pc = instrStart; break; }
			const fs = fsOverride;
			pushStep(0, SHIFT1_FLAGS, SHIFT1_FLAGS, (em, skipFlags) => {
				em.emitReadRm32(m, fs);
				em.localSet(LOC.TMP_A);
				em.emitShift32Imm(m.reg, 1, skipFlags);
				em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
			});
			pc = nextPc;
			count++;
			continue;
		}

		// SHL / SHR / SAR r/m32, CL (0xD3 /4, /5, /6, /7)
		if (op === 0xd3) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 4 && m.reg !== 5 && m.reg !== 6 && m.reg !== 7) { pc = instrStart; break; }
			const fs = fsOverride;
			// count==0 preserves all flags at runtime, so flagKills is 0; flagModifies is SHIFT1_FLAGS.
			pushStep(0, 0, SHIFT1_FLAGS, (em, skipFlags) => {
				em.emitReadRm32(m, fs);
				em.localSet(LOC.TMP_A);
				em.emitShift32Cl(m.reg, skipFlags);
				em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
			});
			pc = nextPc;
			count++;
			continue;
		}

		// Two-byte 0x0F opcodes: NOP, CMOVcc, SETcc, Jcc rel32, IMUL r32,r/m32, MOVZX/MOVSX, BSWAP
		if (op === 0x0f && mem.isMapped(pc + 1, 1)) {
			const op2 = mem.readU8(pc + 1);
			const fs = fsOverride;

			// Multi-byte NOP (0x0F 0x1F /0)
			if (op2 === 0x1f) {
				const { nextPc } = decodeModRmAt(mem, pc + 2);
				pc = nextPc;
				count++;
				continue;
			}

			// BSWAP r32 (0x0F 0xC8..0xCF)
			if (op2 >= 0xc8 && op2 <= 0xcf) {
				const r = op2 & 7;
				pushStep(0, 0, 0, (em) => {
					em.regGet(r);
					em.localSet(LOC.TMP_A);
					// ((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24)
					em.localGet(LOC.TMP_A);
					em.i32Const(24);
					em.op(WASM.I32_SHL);
					em.localGet(LOC.TMP_A);
					em.i32Const(0xff00);
					em.op(WASM.I32_AND);
					em.i32Const(8);
					em.op(WASM.I32_SHL);
					em.op(WASM.I32_OR);
					em.localGet(LOC.TMP_A);
					em.i32Const(8);
					em.op(WASM.I32_SHR_U);
					em.i32Const(0xff00);
					em.op(WASM.I32_AND);
					em.op(WASM.I32_OR);
					em.localGet(LOC.TMP_A);
					em.i32Const(24);
					em.op(WASM.I32_SHR_U);
					em.op(WASM.I32_OR);
					em.regSet(r);
				});
				pc += 2;
				count++;
				continue;
			}

			// CMOVcc r32, r/m32 (0x0F 0x40..0x4F)
			if (op2 >= 0x40 && op2 <= 0x4f) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				const cc = op2 & 0xf;
				pushStep(condFlagMask(cc), 0, 0, (em) => {
					em.emitReadRm32(m, fs);
					em.regGet(m.reg);
					em.emitEvalCond(cc);
					em.op(WASM.SELECT);
					em.regSet(m.reg);
				});
				pc = nextPc;
				count++;
				continue;
			}

			// SETcc r/m8 (0x0F 0x90..0x9F)
			if (op2 >= 0x90 && op2 <= 0x9f) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				const cc = op2 & 0xf;
				pushStep(condFlagMask(cc), 0, 0, (em) => {
					em.emitEvalCond(cc);
					em.localSet(LOC.TMP_RES);
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestStore8(LOC.TMP_ADDR, LOC.TMP_RES);
					} else {
						em.emitWriteReg8FromLocal(m.rm, LOC.TMP_RES);
					}
				});
				pc = nextPc;
				count++;
				continue;
			}

			// IMUL r32, r/m32 (0x0F 0xAF)
			if (op2 === 0xaf) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				pushStep(0, IMUL_FLAGS, IMUL_FLAGS, (em, skipFlags) => {
					em.regGet(m.reg);
					em.localSet(LOC.TMP_A);
					em.emitReadRm32(m, fs);
					em.localSet(LOC.TMP_B);
					em.emitImul32(skipFlags);
					em.localGet(LOC.TMP_RES);
					em.regSet(m.reg);
				});
				pc = nextPc;
				count++;
				continue;
			}

			// MOVZX r32, r/m8 (0x0F 0xB6)
			if (op2 === 0xb6) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				pushStep(0, 0, 0, (em) => {
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestLoad8U(LOC.TMP_ADDR);
					} else {
						em.emitReadReg8(m.rm);
					}
					em.regSet(m.reg);
				});
				pc = nextPc;
				count++;
				continue;
			}

			// MOVZX r32, r/m16 (0x0F 0xB7)
			if (op2 === 0xb7) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				pushStep(0, 0, 0, (em) => {
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestLoad16U(LOC.TMP_ADDR);
					} else {
						em.regGet(m.rm);
						em.i32Const(0xffff);
						em.op(WASM.I32_AND);
					}
					em.regSet(m.reg);
				});
				pc = nextPc;
				count++;
				continue;
			}

			// MOVSX r32, r/m8 (0x0F 0xBE)
			if (op2 === 0xbe) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				pushStep(0, 0, 0, (em) => {
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestLoad8S(LOC.TMP_ADDR);
					} else {
						em.emitReadReg8(m.rm);
						em.i32Const(24);
						em.op(WASM.I32_SHL);
						em.i32Const(24);
						em.op(WASM.I32_SHR_S);
					}
					em.regSet(m.reg);
				});
				pc = nextPc;
				count++;
				continue;
			}

			// MOVSX r32, r/m16 (0x0F 0xBF)
			if (op2 === 0xbf) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				pushStep(0, 0, 0, (em) => {
					if (m.isMem) {
						em.emitEffectiveAddr(m, fs);
						em.emitGuestLoad16S(LOC.TMP_ADDR);
					} else {
						em.regGet(m.rm);
						em.i32Const(16);
						em.op(WASM.I32_SHL);
						em.i32Const(16);
						em.op(WASM.I32_SHR_S);
					}
					em.regSet(m.reg);
				});
				pc = nextPc;
				count++;
				continue;
			}

			// Block-terminating Jcc rel32 (0x0F 0x80..0x8F)
			if (op2 >= 0x80 && op2 <= 0x8f && mem.isMapped(pc + 2, 4)) {
				const disp = mem.readI32(pc + 2);
				const fallthrough = (pc + 6) >>> 0;
				const target = (fallthrough + disp) >>> 0;
				const cc = op2 & 0xf;
				pc = fallthrough;
				count++;
				term = { kind: 'jcc', cc, target, fallthrough };
				break;
			}
		}

		// Unsupported instruction: terminate basic block before this instruction.
		pc = instrStart;
		break;
		} catch {
			// Decoding crossed unmapped/segment boundary: cleanly end block before this instruction.
			pc = instrStart;
			break;
		}
	}

	if (count === 0) return null;

	// Backward flag-liveness pass: all arithmetic flags are live at block exit
	// (including for terminating Jcc and across block/region boundaries).
	const skipFlagArr = new Uint8Array(steps.length);
	let liveFlags = ARITH_FLAGS;
	for (let i = steps.length - 1; i >= 0; i--) {
		const s = steps[i];
		if (s.flagModifies !== 0 && (liveFlags & s.flagModifies) === 0) {
			skipFlagArr[i] = 1;
		}
		liveFlags = (liveFlags & ~s.flagKills) | s.flagReads;
	}

	const em = new WasmCodeEmitter();
	for (let i = 0; i < steps.length; i++) {
		steps[i].emit(em, skipFlagArr[i] === 1);
	}

	return {
		entryEip,
		endEip: pc >>> 0,
		count,
		usesFs,
		code: em.code,
		branchHints: em.branchHints,
		term: term ?? { kind: 'fallthrough', target: pc >>> 0 },
	};
}

export function compileBasicBlock(
	mem: GuestMemory,
	startEip: number,
	maxInstructions = 64,
): CompiledWasmBlock | null {
	const body = decodeBasicBlockBody(mem, startEip, maxInstructions);
	if (!body) return null;

	const { entryEip, endEip, count, usesFs, code, branchHints, term } = body;
	const selfLoop = term.kind === 'jcc' && term.target === entryEip
		? { cc: term.cc, fallthrough: term.fallthrough }
		: null;

	// Assemble final function: prologue + [loop] body [end loop] + epilogue
	const fn = new WasmCodeEmitter();

	// Prologue: load EAX..EDI, EFLAGS, MEM_LIMIT (and FS_BASE if needed)
	for (let r = 0; r < 8; r++) {
		fn.i32Const(CPU_STATE_ADDR + r * 4);
		fn.i32Load(0);
		fn.regSet(r);
	}
	fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	fn.i32Load(0);
	fn.localSet(LOC.EFLAGS);
	fn.code.push(WASM.MEMORY_SIZE, 0x00);
	fn.i32Const(16);
	fn.op(WASM.I32_SHL);
	fn.localSet(LOC.MEM_LIMIT);
	if (usesFs) {
		fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.FS_BASE);
		fn.i32Load(0);
		fn.localSet(LOC.FS_BASE);
	}

	if (selfLoop) {
		fn.i32Const(0);
		fn.localSet(LOC.ITERS);

		// loop (void)
		fn.code.push(WASM.LOOP, WASM.BLOCK_VOID);
		fn.appendCode(code, branchHints);

		// ITERS++
		fn.localGet(LOC.ITERS);
		fn.i32Const(1);
		fn.op(WASM.I32_ADD);
		fn.localSet(LOC.ITERS);

		// TMP_SCRATCH = cond
		fn.emitEvalCond(selfLoop.cc);
		fn.localTee(LOC.TMP_SCRATCH);

		// continue loop if cond && (ITERS < MAX_ITERS)
		fn.localGet(LOC.ITERS);
		fn.localGet(LOC.MAX_ITERS);
		fn.op(WASM.I32_LT_S);
		fn.op(WASM.I32_AND);
		fn.brIfHint(0, 1);

		fn.op(WASM.END); // end loop

		// NEXT_EIP = TMP_SCRATCH ? entryEip : fallthrough
		fn.i32Const(entryEip | 0);
		fn.i32Const(selfLoop.fallthrough | 0);
		fn.localGet(LOC.TMP_SCRATCH);
		fn.op(WASM.SELECT);
		fn.localSet(LOC.NEXT_EIP);
	} else {
		fn.appendCode(code, branchHints);
		if (term.kind === 'fallthrough' || term.kind === 'jmp' || term.kind === 'call') {
			fn.i32Const(term.target | 0);
			fn.localSet(LOC.NEXT_EIP);
		} else if (term.kind === 'jcc') {
			fn.i32Const(term.target | 0);
			fn.i32Const(term.fallthrough | 0);
			fn.emitEvalCond(term.cc);
			fn.op(WASM.SELECT);
			fn.localSet(LOC.NEXT_EIP);
		}
	}

	// Epilogue: store EAX..EDI, EFLAGS, and NEXT_EIP back to CPU_STATE_ADDR
	for (let r = 0; r < 8; r++) {
		fn.i32Const(CPU_STATE_ADDR + r * 4);
		fn.regGet(r);
		fn.i32Store(0);
	}
	fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	fn.localGet(LOC.EFLAGS);
	fn.i32Store(0);
	fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP);
	fn.localGet(LOC.NEXT_EIP);
	fn.i32Store(0);

	// Return ITERS for self-loop blocks, NEXT_EIP for straight-line blocks
	fn.localGet(selfLoop ? LOC.ITERS : LOC.NEXT_EIP);

	const maximumPages = Math.max(1, Math.ceil(mem.maxBytes / WASM_PAGE_SIZE));
	const wasmBytes = buildWasmModuleBytes(fn.code, mem.isShared, maximumPages, fn.branchHints);
	return finishOrDefer(wasmBytes, entryEip, endEip, (module) => buildBasicBlock(module, mem, wasmBytes, entryEip, endEip, count, selfLoop !== null));
}

function buildBasicBlock(
	module: WebAssembly.Module,
	mem: GuestMemory,
	wasmBytes: Uint8Array,
	entryEip: number,
	endEip: number,
	count: number,
	isSelfLoop: boolean,
): CompiledWasmBlock {
	const instance = new WebAssembly.Instance(module, getWasmEnvImports(mem));
	const runFn = instance.exports.run as (maxIters: number) => number;

	return {
		startEip: entryEip,
		endEip,
		rangeMinEip: entryEip,
		rangeMaxEip: endEip,
		instructionCount: count,
		isSelfLoop,
		isRegion: false,
		regionTried: false,
		execHits: 0,
		wasmBytes,
		module,
		run: isSelfLoop
			? () => {
					runFn(1);
					return mem.readU32(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP);
			  }
			: () => runFn(1) >>> 0,
		runLoop: isSelfLoop
			? (maxIters: number) => runFn(maxIters | 0) >>> 0
			: () => {
					runFn(1);
					return 1;
			  },
		runRegion: null,
	};
}

// Tier-2 multi-block WASM region compiler: compiles a local CFG loop (up to maxBlocks
// basic blocks connected by JMP/Jcc/fallthrough) into a single WASM function with a
// br_table dispatch loop, keeping all x86 registers in WASM locals across loop iterations.
export function compileRegion(
	mem: GuestMemory,
	startEip: number,
	maxBlocks = 48,
	maxBackRadius = 1024,
	maxFwdRadius = 2048,
): CompiledWasmBlock | null {
	const entryEip = startEip >>> 0;
	if (mem.isHleThunk(entryEip) || !mem.isMapped(entryEip, 1)) return null;

	const minAddr = entryEip > maxBackRadius ? (entryEip - maxBackRadius) >>> 0 : 0;
	const maxAddr = (entryEip + maxFwdRadius) >>> 0;

	const blocks: DecodedBlockBody[] = [];
	const idxByEip = new Map<number, number>();
	const queue: number[] = [entryEip];

	while (queue.length > 0 && blocks.length < maxBlocks) {
		const eip = queue.shift()! >>> 0;
		if (idxByEip.has(eip)) continue;
		if (eip < minAddr || eip >= maxAddr || mem.isHleThunk(eip) || !mem.isMapped(eip, 1)) continue;

		const body = decodeBasicBlockBody(mem, eip, 64);
		if (!body) continue;

		const idx = blocks.length;
		idxByEip.set(eip, idx);
		blocks.push(body);

		const t = body.term;
		if (t.kind === 'fallthrough' || t.kind === 'jmp') {
			if (!idxByEip.has(t.target) && t.target >= minAddr && t.target < maxAddr) {
				queue.push(t.target);
			}
		} else if (t.kind === 'jcc') {
			if (!idxByEip.has(t.fallthrough) && t.fallthrough >= minAddr && t.fallthrough < maxAddr) {
				queue.push(t.fallthrough);
			}
			if (!idxByEip.has(t.target) && t.target >= minAddr && t.target < maxAddr) {
				queue.push(t.target);
			}
		}
	}

	if (blocks.length < 2) return null;

	// Only promote to a region if there is at least one internal backward edge (loop).
	let hasBackEdge = false;
	let regionUsesFs = false;
	let regionMinEip = blocks[0].entryEip;
	let regionMaxEip = blocks[0].endEip;
	for (const b of blocks) {
		if (b.usesFs) regionUsesFs = true;
		if (b.entryEip < regionMinEip) regionMinEip = b.entryEip;
		if (b.endEip > regionMaxEip) regionMaxEip = b.endEip;
		const t = b.term;
		if (t.kind === 'jmp' && idxByEip.has(t.target) && t.target <= b.entryEip) {
			hasBackEdge = true;
		}
		if (t.kind === 'jcc' && idxByEip.has(t.target) && t.target <= b.entryEip) {
			hasBackEdge = true;
		}
	}
	if (!hasBackEdge) return null;

	const fn = new WasmCodeEmitter();

	// Prologue: load EAX..EDI, EFLAGS, MEM_LIMIT (and FS_BASE if needed) once
	for (let r = 0; r < 8; r++) {
		fn.i32Const(CPU_STATE_ADDR + r * 4);
		fn.i32Load(0);
		fn.regSet(r);
	}
	fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	fn.i32Load(0);
	fn.localSet(LOC.EFLAGS);
	fn.code.push(WASM.MEMORY_SIZE, 0x00);
	fn.i32Const(16);
	fn.op(WASM.I32_SHL);
	fn.localSet(LOC.MEM_LIMIT);
	if (regionUsesFs) {
		fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.FS_BASE);
		fn.i32Load(0);
		fn.localSet(LOC.FS_BASE);
	}
	fn.i32Const(0);
	fn.localSet(LOC.ITERS);
	fn.i32Const(0);
	fn.localSet(LOC.BLOCK_IDX);

	const n = blocks.length;
	const emitEdgeTransfer = (target: number, dispatchDepth: number, exitDepth: number): void => {
		const targetIdx = idxByEip.get(target);
		if (targetIdx !== undefined) {
			fn.localGet(LOC.ITERS);
			fn.localGet(LOC.MAX_ITERS);
			fn.op(WASM.I32_LT_S);
			fn.ifHint(WASM.BLOCK_VOID, 1);
			fn.i32Const(targetIdx);
			fn.localSet(LOC.BLOCK_IDX);
			fn.code.push(WASM.BR);
			pushU32Leb(fn.code, dispatchDepth + 1);
			fn.op(WASM.END);
		}
		fn.i32Const(target | 0);
		fn.localSet(LOC.NEXT_EIP);
		fn.code.push(WASM.BR);
		pushU32Leb(fn.code, exitDepth);
	};

	// block $exit { loop $dispatch { block $b_{n-1} { ... block $b_0 { br_table } ... } } }
	fn.code.push(WASM.BLOCK, WASM.BLOCK_VOID);
	fn.code.push(WASM.LOOP, WASM.BLOCK_VOID);
	for (let i = 0; i < n; i++) {
		fn.code.push(WASM.BLOCK, WASM.BLOCK_VOID);
	}

	fn.localGet(LOC.BLOCK_IDX);
	fn.code.push(WASM.BR_TABLE);
	pushU32Leb(fn.code, n);
	for (let i = 0; i < n; i++) pushU32Leb(fn.code, i);
	pushU32Leb(fn.code, 0); // default label

	for (let i = 0; i < n; i++) {
		fn.op(WASM.END); // close block $b_i
		const b = blocks[i];
		const dispatchDepth = n - 1 - i;
		const exitDepth = n - i;

		fn.appendCode(b.code, b.branchHints);

		// ITERS += b.count
		fn.localGet(LOC.ITERS);
		fn.i32Const(b.count);
		fn.op(WASM.I32_ADD);
		fn.localSet(LOC.ITERS);

		const t = b.term;
		if (t.kind === 'dynamic') {
			fn.code.push(WASM.BR);
			pushU32Leb(fn.code, exitDepth);
		} else if (t.kind === 'fallthrough' || t.kind === 'jmp' || t.kind === 'call') {
			emitEdgeTransfer(t.target, dispatchDepth, exitDepth);
		} else if (t.kind === 'jcc') {
			fn.emitEvalCond(t.cc);
			fn.code.push(WASM.IF, WASM.BLOCK_VOID);
			emitEdgeTransfer(t.target, dispatchDepth + 1, exitDepth + 1);
			fn.op(WASM.END);
			emitEdgeTransfer(t.fallthrough, dispatchDepth, exitDepth);
		}
	}

	fn.op(WASM.END); // end loop $dispatch
	fn.op(WASM.END); // end block $exit

	// Epilogue: store EAX..EDI, EFLAGS, NEXT_EIP once and return ITERS
	for (let r = 0; r < 8; r++) {
		fn.i32Const(CPU_STATE_ADDR + r * 4);
		fn.regGet(r);
		fn.i32Store(0);
	}
	fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	fn.localGet(LOC.EFLAGS);
	fn.i32Store(0);
	fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP);
	fn.localGet(LOC.NEXT_EIP);
	fn.i32Store(0);
	fn.localGet(LOC.ITERS);

	const maximumPages = Math.max(1, Math.ceil(mem.maxBytes / WASM_PAGE_SIZE));
	const wasmBytes = buildWasmModuleBytes(fn.code, mem.isShared, maximumPages, fn.branchHints);
	const firstEnd = blocks[0].endEip;
	const firstCount = blocks[0].count;
	return finishOrDefer(wasmBytes, regionMinEip, regionMaxEip, (module) => {
		const instance = new WebAssembly.Instance(module, getWasmEnvImports(mem));
		const runFn = instance.exports.run as (maxInsns: number) => number;
		return buildRegionBlock(module, mem, wasmBytes, runFn, entryEip, firstEnd, firstCount, regionMinEip, regionMaxEip);
	});
}

function buildRegionBlock(
	module: WebAssembly.Module,
	mem: GuestMemory,
	wasmBytes: Uint8Array,
	runFn: (maxInsns: number) => number,
	entryEip: number,
	firstEnd: number,
	firstCount: number,
	regionMinEip: number,
	regionMaxEip: number,
): CompiledWasmBlock {
	return {
		startEip: entryEip,
		endEip: firstEnd,
		rangeMinEip: regionMinEip,
		rangeMaxEip: regionMaxEip,
		instructionCount: firstCount,
		isSelfLoop: false,
		isRegion: true,
		regionTried: true,
		execHits: 0,
		wasmBytes,
		module,
		run: () => {
			runFn(firstCount);
			return mem.readU32(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP);
		},
		runLoop: (maxIters: number) => runFn(maxIters | 0) >>> 0,
		runRegion: (maxInsns: number) => runFn(maxInsns | 0) >>> 0,
	};
}

// Background compilation. While a WasmJitCache in background mode compiles, it points
// deferSink at itself: finishOrDefer then hands the module bytes and the block builder over
// instead of calling the synchronous WebAssembly.Module constructor, the cache compiles them
// with WebAssembly.compile (V8 does that off the main thread) and installs the block when
// the promise resolves, between frames. The guest keeps interpreting the block meanwhile.
type BlockBuilder = (module: WebAssembly.Module) => CompiledWasmBlock;
let deferSink: ((bytes: Uint8Array, minEip: number, maxEip: number, build: BlockBuilder) => void) | null = null;
let lastCompileDeferred = false;

function finishOrDefer(wasmBytes: Uint8Array, minEip: number, maxEip: number, build: BlockBuilder): CompiledWasmBlock | null {
	if (deferSink) {
		deferSink(wasmBytes, minEip, maxEip, build);
		lastCompileDeferred = true;
		return null;
	}
	return build(new WebAssembly.Module(wasmBytes as BufferSource));
}

const FAST_TABLE_SIZE = 8192;
const FAST_TABLE_MASK = FAST_TABLE_SIZE - 1;
const EMPTY_EIP_TAG = 0xffff_ffff;
const DEFAULT_MAX_COMPILED_BLOCKS = 4096;
// Once a process compiles more than this many distinct blocks (e.g. multi-DLL C++/Qt5 apps),
// switch to non-blocking async WebAssembly.compile with a higher hot threshold so synchronous
// module compilation never stalls the main thread or thrashes the 4096-entry cache.
const ADAPTIVE_BG_BLOCKS = 256;
const ADAPTIVE_HOT_THRESHOLD = 64;

export class WasmJitCache {
	private readonly blocks = new Map<number, CompiledWasmBlock | null>();
	private readonly blocksByPage = new Map<number, Set<number>>();
	private readonly failedEips = new Set<number>();
	private readonly fastBlocks: (CompiledWasmBlock | null)[] = new Array<CompiledWasmBlock | null>(FAST_TABLE_SIZE).fill(null);
	private readonly fastBlockTags = new Uint32Array(FAST_TABLE_SIZE).fill(EMPTY_EIP_TAG);
	private readonly hitCounts = new Uint16Array(FAST_TABLE_SIZE);
	private readonly hitTags = new Uint32Array(FAST_TABLE_SIZE).fill(EMPTY_EIP_TAG);
	private readonly subscribedMemories = new WeakSet<GuestMemory>();
	readonly threshold: number;
	readonly maxCompiledBlocks: number;
	private compiledBlocks = 0;
	private jitExecutions = 0;
	private jitInstructionsExecuted = 0;
	// background mode: compiles go through WebAssembly.compile and install later (deferSink)
	readonly background: boolean;
	private readonly pendingBlocks = new Map<number, PendingCompile>();
	private readonly pendingRegions = new Map<number, PendingCompile>();
	private compileToken = 0;
	private asyncQueued = 0;
	private asyncInstalled = 0;

	constructor(threshold = 2, maxCompiledBlocks = DEFAULT_MAX_COMPILED_BLOCKS, options: { background?: boolean } = {}) {
		this.threshold = Math.max(1, threshold | 0);
		this.maxCompiledBlocks = Math.max(1, maxCompiledBlocks | 0);
		this.background = options.background ?? false;
	}

	private indexBlockPages(eip: number, block: CompiledWasmBlock): void {
		const firstPage = block.rangeMinEip >>> 12;
		const lastPage = ((block.rangeMaxEip > 0 ? block.rangeMaxEip - 1 : 0) >>> 12);
		for (let p = firstPage; p <= lastPage; p++) {
			let set = this.blocksByPage.get(p);
			if (!set) {
				set = new Set<number>();
				this.blocksByPage.set(p, set);
			}
			set.add(eip);
		}
	}

	private unindexBlockPages(eip: number, block: CompiledWasmBlock): void {
		const firstPage = block.rangeMinEip >>> 12;
		const lastPage = ((block.rangeMaxEip > 0 ? block.rangeMaxEip - 1 : 0) >>> 12);
		for (let p = firstPage; p <= lastPage; p++) {
			const set = this.blocksByPage.get(p);
			if (set) {
				set.delete(eip);
				if (set.size === 0) this.blocksByPage.delete(p);
			}
		}
	}

	private isAsyncMode(): boolean {
		return this.background || this.compiledBlocks >= ADAPTIVE_BG_BLOCKS;
	}

	private effectiveThreshold(): number {
		return this.compiledBlocks >= ADAPTIVE_BG_BLOCKS
			? Math.max(this.threshold, ADAPTIVE_HOT_THRESHOLD)
			: this.threshold;
	}

	// Runs `compile` with deferSink pointed at this cache. Returns the block when it was built
	// synchronously (or null when the code cannot be compiled), or 'pending' when it was handed
	// to WebAssembly.compile; the block is installed when that resolves unless the code under
	// it was written in the meantime.
	private compileMaybeDeferred(eip: number, region: boolean, compile: () => CompiledWasmBlock | null): CompiledWasmBlock | null | 'pending' {
		if (!this.isAsyncMode()) return compile();
		const pending = region ? this.pendingRegions : this.pendingBlocks;
		if (pending.has(eip)) {
			// Stay non-blocking in background mode so X86HleJit keeps running while
			// WebAssembly.compile finishes off the main thread.
			return 'pending';
		}
		// Bound concurrent in-flight WebAssembly.compile jobs before encoding bytecode
		// so large binaries do not waste CPU building modules that cannot be queued.
		if (this.pendingCompiles >= MAX_PENDING_COMPILES) return 'pending';
		const holder: { job: { bytes: Uint8Array; minEip: number; maxEip: number; build: BlockBuilder } | null } = { job: null };
		deferSink = (bytes, minEip, maxEip, build) => {
			holder.job = { bytes, minEip, maxEip, build };
		};
		lastCompileDeferred = false;
		let built: CompiledWasmBlock | null;
		try {
			built = compile();
		} finally {
			deferSink = null;
		}
		const job = holder.job;
		if (!lastCompileDeferred || job === null) return built;
		const token = ++this.compileToken;
		pending.set(eip, { token, minEip: job.minEip, maxEip: job.maxEip, hits: 0, bytes: job.bytes, build: job.build });
		this.asyncQueued++;
		WebAssembly.compile(job.bytes as BufferSource).then(
			(module) => {
				const p = pending.get(eip);
				if (!p || p.token !== token) return;
				pending.delete(eip);
				this.install(eip, job.build(module), region);
				this.asyncInstalled++;
			},
			() => {
				const p = pending.get(eip);
				if (p && p.token === token) pending.delete(eip);
			},
		);
		return 'pending';
	}

	get pendingCompiles(): number {
		return this.pendingBlocks.size + this.pendingRegions.size;
	}

	private install(eip: number, block: CompiledWasmBlock, region: boolean): void {
		if (region) {
			const prev = this.blocks.get(eip);
			if (prev) this.unindexBlockPages(eip, prev);
			this.blocks.delete(eip);
		} else {
			this.evictOldestIfFull();
		}
		this.blocks.set(eip, block);
		this.indexBlockPages(eip, block);
		const slot = (eip ^ (eip >>> 12)) & FAST_TABLE_MASK;
		this.fastBlocks[slot] = block;
		this.fastBlockTags[slot] = eip;
		this.compiledBlocks++;
	}

	private ensureSmcSubscription(mem: GuestMemory): void {
		if (!this.subscribedMemories.has(mem)) {
			this.subscribedMemories.add(mem);
			mem.addCodeInvalidationListener((addr, len) => {
				this.invalidateRange(addr, len);
			});
		}
	}

	invalidateRange(addr: number, len: number): void {
		if (len <= 0) return;
		const start = addr >>> 0;
		const end = (start + (len >>> 0)) >>> 0;
		if (this.pendingBlocks.size > 0) {
			for (const [eip, p] of this.pendingBlocks) {
				if (p.minEip < end && p.maxEip > start) this.pendingBlocks.delete(eip);
			}
		}
		if (this.pendingRegions.size > 0) {
			for (const [eip, p] of this.pendingRegions) {
				if (p.minEip < end && p.maxEip > start) this.pendingRegions.delete(eip);
			}
		}
		if (this.failedEips.size > 0) {
			for (const feip of this.failedEips) {
				if (feip >= start && feip < end) this.failedEips.delete(feip);
			}
		}
		if (this.blocks.size === 0) return;
		const firstPage = start >>> 12;
		const lastPage = ((end > 0 ? end - 1 : 0) >>> 12);
		for (let p = firstPage; p <= lastPage; p++) {
			const pageSet = this.blocksByPage.get(p);
			if (!pageSet) continue;
			for (const eip of pageSet) {
				const block = this.blocks.get(eip);
				if (block === undefined || block === null) {
					pageSet.delete(eip);
					if (block === null && eip >= start && eip < end) {
						this.blocks.delete(eip);
					}
					continue;
				}
				if (block.rangeMinEip < end && block.rangeMaxEip > start) {
					this.blocks.delete(eip);
					this.unindexBlockPages(eip, block);
					const slot = (eip ^ (eip >>> 12)) & FAST_TABLE_MASK;
					const fast = this.fastBlocks[slot];
					if (fast !== null && fast.startEip === eip) {
						this.fastBlocks[slot] = null;
						this.fastBlockTags[slot] = EMPTY_EIP_TAG;
					}
					if (this.hitTags[slot] === eip) {
						this.hitCounts[slot] = 0;
						this.hitTags[slot] = EMPTY_EIP_TAG;
					}
				}
			}
		}
	}

	private evictOldestIfFull(): void {
		while (this.blocks.size >= this.maxCompiledBlocks) {
			const oldest = this.blocks.keys().next();
			if (oldest.done) break;
			const oldEip = oldest.value;
			const oldBlock = this.blocks.get(oldEip);
			if (oldBlock) this.unindexBlockPages(oldEip, oldBlock);
			this.blocks.delete(oldEip);
			const oldSlot = (oldEip ^ (oldEip >>> 12)) & FAST_TABLE_MASK;
			const fast = this.fastBlocks[oldSlot];
			if (fast !== null && fast.startEip === oldEip) {
				this.fastBlocks[oldSlot] = null;
				this.fastBlockTags[oldSlot] = EMPTY_EIP_TAG;
			}
			if (this.hitTags[oldSlot] === oldEip) {
				this.hitCounts[oldSlot] = 0;
				this.hitTags[oldSlot] = EMPTY_EIP_TAG;
			}
		}
	}

	private getOrCompile(mem: GuestMemory, eip: number): CompiledWasmBlock | null {
		this.ensureSmcSubscription(mem);
		const slot = (eip ^ (eip >>> 12)) & FAST_TABLE_MASK;
		if (this.fastBlockTags[slot] === eip) {
			const fast = this.fastBlocks[slot];
			if (fast !== null) return fast;
		}
		const existing = this.blocks.get(eip);
		if (existing !== undefined) {
			if (existing !== null) {
				this.fastBlocks[slot] = existing;
				this.fastBlockTags[slot] = eip;
			}
			return existing;
		}
		if (this.failedEips.has(eip)) {
			return null;
		}
		// Tagged hit counter prevents hash-collision aliasing across large C++ binaries
		// from triggering spurious compiles on 1-hit cold blocks.
		const thresh = this.effectiveThreshold();
		if (this.hitTags[slot] === eip) {
			const count = this.hitCounts[slot] + 1;
			if (count < thresh) {
				this.hitCounts[slot] = count;
				return null;
			}
			this.hitCounts[slot] = 0;
		} else {
			this.hitTags[slot] = eip;
			if (thresh > 1) {
				this.hitCounts[slot] = 1;
				return null;
			}
			this.hitCounts[slot] = 0;
		}
		const built = this.compileMaybeDeferred(eip, false, () => compileBasicBlock(mem, eip));
		if (built === 'pending') return null;
		if (built === null) {
			this.failedEips.add(eip);
			return null;
		}
		this.evictOldestIfFull();
		this.blocks.set(eip, built);
		this.indexBlockPages(eip, built);
		this.fastBlocks[slot] = built;
		this.fastBlockTags[slot] = eip;
		this.compiledBlocks++;
		return built;
	}

	tryExecute(cpu: X86Cpu): boolean {
		const eip = cpu.eip >>> 0;
		const block = this.getOrCompile(cpu.mem, eip);
		if (!block) return false;

		cpu.syncToMemory();
		const nextEip = block.run();
		cpu.syncFromMemory();
		cpu.eip = nextEip;
		cpu.instructionCount += block.instructionCount;
		this.jitExecutions++;
		this.jitInstructionsExecuted += block.instructionCount;
		return true;
	}

	// Chained zero-sync burst execution: syncs CPU registers to WASM memory once,
	// runs consecutive compiled basic blocks (including inlined self-loops and
	// Tier-2 hot regions) directly through CPU_STATE_ADDR, and syncs registers
	// back once when leaving JIT. Stops immediately if stopAtAddr is reached,
	// and can dispatch synchronous HLE thunks in-place via onSyncHleThunk.
	tryExecuteBurst(
		cpu: X86Cpu,
		maxInstructions: number,
		stopAtAddr?: number,
		onSyncHleThunk?: (cpu: X86Cpu, thunkAddr: number) => boolean,
	): number {
		const mem = cpu.mem;
		let eip = cpu.eip >>> 0;
		const stopAddr = stopAtAddr !== undefined ? (stopAtAddr >>> 0) : -1;
		if (eip === stopAddr) return 0;

		let block = this.getOrCompile(mem, eip);
		if (!block) return 0;

		cpu.syncToMemory();
		let executed = 0;
		const eipAddr = CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP;

		while (block !== null && executed < maxInstructions) {
			if (block.isRegion && block.runRegion !== null) {
				const budget = Math.max(1, Math.min(200_000, maxInstructions - executed));
				const insns = block.runRegion(budget);
				executed += insns;
				this.jitExecutions++;
				this.jitInstructionsExecuted += insns;
				eip = mem.readU32(eipAddr);
			} else if (block.isSelfLoop) {
				const maxIters = Math.max(1, Math.min(4096, Math.floor((maxInstructions - executed) / block.instructionCount)));
				const iters = block.runLoop(maxIters);
				const insns = iters * block.instructionCount;
				executed += insns;
				this.jitExecutions += iters;
				this.jitInstructionsExecuted += insns;
				eip = mem.readU32(eipAddr);
			} else {
				const hits = (block.execHits + 1) | 0;
				block.execHits = hits;
				if (!block.regionTried && hits >= 32) {
					block.regionTried = true;
					const built = this.compileMaybeDeferred(eip, true, () => compileRegion(mem, eip));
					const region = built === 'pending' ? null : built;
					if (region !== null) {
						this.unindexBlockPages(eip, block);
						this.blocks.delete(eip);
						this.blocks.set(eip, region);
						this.indexBlockPages(eip, region);
						const slot = (eip ^ (eip >>> 12)) & FAST_TABLE_MASK;
						this.fastBlocks[slot] = region;
						this.fastBlockTags[slot] = eip;
						this.compiledBlocks++;
						block = region;
						continue;
					}
				}
				eip = block.run();
				executed += block.instructionCount;
				this.jitExecutions++;
				this.jitInstructionsExecuted += block.instructionCount;
			}
			if (eip === stopAddr) break;
			if (mem.isHleThunk(eip)) {
				if (onSyncHleThunk) {
					cpu.syncFromMemory();
					cpu.eip = eip;
					if (onSyncHleThunk(cpu, eip)) {
						executed++;
						eip = cpu.eip >>> 0;
						if (cpu.halted || eip === stopAddr || executed >= maxInstructions || mem.isHleThunk(eip)) {
							cpu.instructionCount += executed;
							return executed;
						}
						block = this.getOrCompile(mem, eip);
						if (!block) {
							cpu.instructionCount += executed;
							return executed;
						}
						cpu.syncToMemory();
						continue;
					}
					cpu.instructionCount += executed;
					return executed;
				}
				break;
			}
			block = this.getOrCompile(mem, eip);
		}

		cpu.syncFromMemory();
		cpu.eip = eip;
		cpu.instructionCount += executed;
		return executed;
	}

	invalidateAll(): void {
		this.blocks.clear();
		this.blocksByPage.clear();
		this.failedEips.clear();
		this.fastBlocks.fill(null);
		this.fastBlockTags.fill(EMPTY_EIP_TAG);
		this.hitCounts.fill(0);
		this.hitTags.fill(EMPTY_EIP_TAG);
		this.pendingBlocks.clear();
		this.pendingRegions.clear();
	}

	getStats(): WasmJitStats {
		return {
			compiledBlocks: this.compiledBlocks,
			jitExecutions: this.jitExecutions,
			jitInstructionsExecuted: this.jitInstructionsExecuted,
			asyncQueued: this.asyncQueued,
			asyncInstalled: this.asyncInstalled,
		};
	}
}
