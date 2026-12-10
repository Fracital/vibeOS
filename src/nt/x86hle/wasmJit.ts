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
	END: 0x0b,
	BR: 0x0c,
	BR_IF: 0x0d,
	BR_TABLE: 0x0e,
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
	I32_CONST: 0x41,
	I32_EQZ: 0x45,
	I32_EQ: 0x46,
	I32_NE: 0x47,
	I32_LT_S: 0x48,
	I32_LT_U: 0x49,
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

// Fixed local indices in the compiled WASM block function.
// For self-loop functions, local 0 is the `maxIters` parameter, so we use
// LOC.MAX_ITERS = 0 (param) or keep locals shifted? Even simpler: every compiled
// function has signature `(param maxIters: i32) -> (result i32)` so local indices
// are identical for both straight-line and self-loop blocks!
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
	EXTRA_LOCALS: 17, // locals 1..17 (local 0 is param MAX_ITERS)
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

class WasmCodeEmitter {
	readonly code: number[] = [];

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

	op(opcode: number): void {
		this.code.push(opcode);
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
	emitEffectiveAddr(m: DecodedModRm): void {
		if (m.dispOnly) {
			this.i32Const(m.disp);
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
			this.localSet(LOC.TMP_ADDR);
			return;
		}
		this.regGet(m.rm);
		if (m.hasDisp && m.disp !== 0) {
			this.i32Const(m.disp);
			this.op(WASM.I32_ADD);
		}
		this.localSet(LOC.TMP_ADDR);
	}

	emitReadRm32(m: DecodedModRm): void {
		if (m.isMem) {
			this.emitEffectiveAddr(m);
			this.localGet(LOC.TMP_ADDR);
			this.i32Load(0);
		} else {
			this.regGet(m.rm);
		}
	}

	// Assumes value to store is in valueLocal, and for memory operands
	// TMP_ADDR was already computed.
	emitWriteRm32FromLocal(m: DecodedModRm, valueLocal: number): void {
		if (m.isMem) {
			this.localGet(LOC.TMP_ADDR);
			this.localGet(valueLocal);
			this.i32Store(0);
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
	// aluKind: 0=ADD, 1=OR, 4=AND, 5=SUB, 6=XOR, 7=CMP
	emitAlu32(aluKind: number, preserveCf = false): void {
		const flagClearMask = ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.AF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF);
		const zspPreserve = preserveCf ? (flagClearMask | EFLAGS.CF) : flagClearMask;

		if (aluKind === 0) {
			// ADD
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_ADD);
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
				// CF: res <u a
				this.localGet(LOC.TMP_RES);
				this.localGet(LOC.TMP_A);
				this.op(WASM.I32_LT_U);
				this.op(WASM.I32_OR);
			}
			this.localSet(LOC.EFLAGS);
			return;
		}

		if (aluKind === 5 || aluKind === 7) {
			// SUB / CMP
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I32_SUB);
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
				// CF: a <u b
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I32_LT_U);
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

	// Emits IMUL r32 = TMP_A * TMP_B -> TMP_RES and updates CF/OF exactly.
	emitImul32(): void {
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I32_MUL);
		this.localSet(LOC.TMP_RES);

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
	emitShift32Imm(shiftKind: number, count: number): void {
		const preserveMask = count === 1
			? ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF)
			: ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.ZF | EFLAGS.SF);

		this.localGet(LOC.TMP_A);
		this.i32Const(count);
		if (shiftKind === 5) this.op(WASM.I32_SHR_U);
		else if (shiftKind === 7) this.op(WASM.I32_SHR_S);
		else this.op(WASM.I32_SHL);
		this.localSet(LOC.TMP_RES);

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
	emitShift32Cl(shiftKind: number): void {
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
		this.code.push(WASM.IF, WASM.BLOCK_VOID);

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
	instructionCount: number;
	isSelfLoop: boolean;
	isRegion?: boolean;
	regionTried?: boolean;
	execHits?: number;
	wasmBytes: Uint8Array;
	module: WebAssembly.Module;
	run: () => number;
	runLoop: (maxIters: number) => number;
	runRegion?: (maxInsns: number) => number;
}

export interface WasmJitStats {
	compiledBlocks: number;
	jitExecutions: number;
	jitInstructionsExecuted: number;
}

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

function buildWasmModuleBytes(bodyCode: number[], isShared = false, maximumPages = 0): Uint8Array {
	const out: number[] = [
		0x00, 0x61, 0x73, 0x6d, // \0asm
		0x01, 0x00, 0x00, 0x00, // version 1
	];

	// Section 1: Type section -> 1 func (i32) -> i32
	pushSection(out, 1, [0x01, 0x60, 0x01, WASM.TYPE_I32, 0x01, WASM.TYPE_I32]);

	// Section 2: Import section -> env.mem (shared with max when SharedArrayBuffer-backed)
	const impPayload: number[] = [0x01];
	pushAscii(impPayload, 'env');
	pushAscii(impPayload, 'mem');
	if (isShared) {
		impPayload.push(0x02, 0x03, 0x01); // memory, flags=0x03 (shared + max), min=1
		pushU32Leb(impPayload, Math.max(1, maximumPages >>> 0));
	} else {
		impPayload.push(0x02, 0x00, 0x01); // memory, flags=0 (no max), min=1
	}
	pushSection(out, 2, impPayload);

	// Section 3: Function section -> 1 func of type 0
	pushSection(out, 3, [0x01, 0x00]);

	// Section 7: Export section -> "run" -> func 0
	const expPayload: number[] = [0x01];
	pushAscii(expPayload, 'run');
	expPayload.push(0x00, 0x00);
	pushSection(out, 7, expPayload);

	// Section 10: Code section -> 1 body with LOC.EXTRA_LOCALS i32 locals
	const funcBody: number[] = [0x01, LOC.EXTRA_LOCALS, WASM.TYPE_I32];
	for (let i = 0; i < bodyCode.length; i++) funcBody.push(bodyCode[i]);
	funcBody.push(WASM.END);

	const codePayload: number[] = [0x01];
	pushU32Leb(codePayload, funcBody.length);
	for (let i = 0; i < funcBody.length; i++) codePayload.push(funcBody[i]);
	pushSection(out, 10, codePayload);

	return new Uint8Array(out);
}

const SUPPORTED_ALU_OPS = new Set([0, 1, 4, 5, 6, 7]); // ADD, OR, AND, SUB, XOR, CMP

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
	code: number[];
	term: BlockTerm;
}

function decodeBasicBlockBody(
	mem: GuestMemory,
	startEip: number,
	maxInstructions = 64,
): DecodedBlockBody | null {
	const entryEip = startEip >>> 0;
	if (mem.isHleThunk(entryEip)) return null;

	const em = new WasmCodeEmitter();

	let pc = entryEip;
	let count = 0;
	let term: BlockTerm | null = null;

	while (count < maxInstructions && pc < mem.byteLength && !mem.isHleThunk(pc)) {
		const instrStart = pc;
		let op = mem.readU8(pc);
		let op16 = false;
		while (op === 0x26 || op === 0x2e || op === 0x36 || op === 0x3e || op === 0xf0 || op === 0x66) {
			if (op === 0x66) op16 = true;
			pc++;
			if (pc >= mem.byteLength) {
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
			if (op === 0x0f && pc + 2 <= mem.byteLength && mem.readU8(pc + 1) === 0x1f) {
				const { nextPc } = decodeModRmAt(mem, pc + 2);
				pc = nextPc;
				count++;
				continue;
			}
			// 66 89: MOV r/m16, r16
			if (op === 0x89) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				if (m.isMem) {
					em.emitEffectiveAddr(m);
					em.localGet(LOC.TMP_ADDR);
					em.regGet(m.reg);
					em.i32Store16(0);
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
				pc = nextPc;
				count++;
				continue;
			}
			// 66 8B: MOV r16, r/m16
			if (op === 0x8b) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				if (m.isMem) {
					em.emitEffectiveAddr(m);
					em.localGet(LOC.TMP_ADDR);
					em.i32Load16U(0);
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
				if (m.isMem) {
					em.emitEffectiveAddr(m);
					em.localGet(LOC.TMP_ADDR);
					em.i32Const(imm);
					em.i32Store16(0);
				} else {
					em.regGet(m.rm);
					em.i32Const(~0xffff);
					em.op(WASM.I32_AND);
					em.i32Const(imm);
					em.op(WASM.I32_OR);
					em.regSet(m.rm);
				}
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

		// CDQ (0x99): EDX = sign-extend(EAX)
		if (op === 0x99) {
			em.localGet(LOC.EAX);
			em.i32Const(31);
			em.op(WASM.I32_SHR_S);
			em.localSet(LOC.EDX);
			pc++;
			count++;
			continue;
		}

		// MOV r32, imm32 (0xB8..0xBF)
		if (op >= 0xb8 && op <= 0xbf) {
			const imm = mem.readI32(pc + 1);
			em.i32Const(imm);
			em.regSet(op & 7);
			pc += 5;
			count++;
			continue;
		}

		// INC r32 (0x40..0x47)
		if (op >= 0x40 && op <= 0x47) {
			const r = op & 7;
			em.regGet(r);
			em.localSet(LOC.TMP_A);
			em.i32Const(1);
			em.localSet(LOC.TMP_B);
			em.emitAlu32(0, true);
			em.localGet(LOC.TMP_RES);
			em.regSet(r);
			pc++;
			count++;
			continue;
		}

		// DEC r32 (0x48..0x4F)
		if (op >= 0x48 && op <= 0x4f) {
			const r = op & 7;
			em.regGet(r);
			em.localSet(LOC.TMP_A);
			em.i32Const(1);
			em.localSet(LOC.TMP_B);
			em.emitAlu32(5, true);
			em.localGet(LOC.TMP_RES);
			em.regSet(r);
			pc++;
			count++;
			continue;
		}

		// PUSH r32 (0x50..0x57)
		if (op >= 0x50 && op <= 0x57) {
			const r = op & 7;
			if (r === 4) {
				// PUSH ESP pushes original ESP value before decrement
				em.localGet(LOC.ESP);
				em.localSet(LOC.TMP_SCRATCH);
				em.localGet(LOC.ESP);
				em.i32Const(4);
				em.op(WASM.I32_SUB);
				em.localTee(LOC.ESP);
				em.localGet(LOC.TMP_SCRATCH);
				em.i32Store(0);
			} else {
				em.localGet(LOC.ESP);
				em.i32Const(4);
				em.op(WASM.I32_SUB);
				em.localTee(LOC.ESP);
				em.regGet(r);
				em.i32Store(0);
			}
			pc++;
			count++;
			continue;
		}

		// POP r32 (0x58..0x5F)
		if (op >= 0x58 && op <= 0x5f) {
			const r = op & 7;
			if (r === 4) {
				// POP ESP overwrites ESP directly without post-increment
				em.localGet(LOC.ESP);
				em.i32Load(0);
				em.localSet(LOC.ESP);
			} else {
				em.localGet(LOC.ESP);
				em.i32Load(0);
				em.regSet(r);
				em.localGet(LOC.ESP);
				em.i32Const(4);
				em.op(WASM.I32_ADD);
				em.localSet(LOC.ESP);
			}
			pc++;
			count++;
			continue;
		}

		// PUSH imm32 (0x68)
		if (op === 0x68) {
			const imm = mem.readI32(pc + 1);
			em.localGet(LOC.ESP);
			em.i32Const(4);
			em.op(WASM.I32_SUB);
			em.localTee(LOC.ESP);
			em.i32Const(imm);
			em.i32Store(0);
			pc += 5;
			count++;
			continue;
		}

		// PUSH imm8 (0x6A)
		if (op === 0x6a) {
			const imm = mem.readI8(pc + 1);
			em.localGet(LOC.ESP);
			em.i32Const(4);
			em.op(WASM.I32_SUB);
			em.localTee(LOC.ESP);
			em.i32Const(imm);
			em.i32Store(0);
			pc += 2;
			count++;
			continue;
		}

		// IMUL r32, r/m32, imm32 (0x69) or imm8 (0x6B)
		if (op === 0x69 || op === 0x6b) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			const imm = op === 0x69 ? mem.readI32(nextPc) : mem.readI8(nextPc);
			em.emitReadRm32(m);
			em.localSet(LOC.TMP_A);
			em.i32Const(imm);
			em.localSet(LOC.TMP_B);
			em.emitImul32();
			em.localGet(LOC.TMP_RES);
			em.regSet(m.reg);
			pc = nextPc + (op === 0x69 ? 4 : 1);
			count++;
			continue;
		}

		// TEST r/m8, r8 (0x84)
		if (op === 0x84) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.isMem) {
				em.emitEffectiveAddr(m);
				em.localGet(LOC.TMP_ADDR);
				em.i32Load8U(0);
			} else {
				em.emitReadReg8(m.rm);
			}
			em.emitReadReg8(m.reg);
			em.op(WASM.I32_AND);
			em.localSet(LOC.TMP_RES);
			const flagClearMask = ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.AF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF);
			em.emitUpdateZsp8(flagClearMask);
			pc = nextPc;
			count++;
			continue;
		}

		// CMP r/m8, imm8 (0x80 /7)
		if (op === 0x80) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 7) {
				pc = instrStart;
				break;
			}
			const imm = mem.readU8(nextPc);
			if (m.isMem) {
				em.emitEffectiveAddr(m);
				em.localGet(LOC.TMP_ADDR);
				em.i32Load8U(0);
			} else {
				em.emitReadReg8(m.rm);
			}
			em.localSet(LOC.TMP_A);
			em.i32Const(imm);
			em.localSet(LOC.TMP_B);
			em.localGet(LOC.TMP_A);
			em.localGet(LOC.TMP_B);
			em.op(WASM.I32_SUB);
			em.i32Const(0xff);
			em.op(WASM.I32_AND);
			em.localSet(LOC.TMP_RES);
			const flagClearMask = ~(EFLAGS.CF | EFLAGS.PF | EFLAGS.AF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF);
			em.emitUpdateZsp8(flagClearMask);
			// AF, OF, CF
			em.localGet(LOC.EFLAGS);
			em.localGet(LOC.TMP_A);
			em.localGet(LOC.TMP_B);
			em.op(WASM.I32_XOR);
			em.localGet(LOC.TMP_RES);
			em.op(WASM.I32_XOR);
			em.i32Const(EFLAGS.AF);
			em.op(WASM.I32_AND);
			em.op(WASM.I32_OR);
			em.localGet(LOC.TMP_A);
			em.localGet(LOC.TMP_B);
			em.op(WASM.I32_XOR);
			em.localGet(LOC.TMP_A);
			em.localGet(LOC.TMP_RES);
			em.op(WASM.I32_XOR);
			em.op(WASM.I32_AND);
			em.i32Const(0x80);
			em.op(WASM.I32_AND);
			em.i32Const(4);
			em.op(WASM.I32_SHL);
			em.op(WASM.I32_OR);
			em.localGet(LOC.TMP_A);
			em.localGet(LOC.TMP_B);
			em.op(WASM.I32_LT_U);
			em.op(WASM.I32_OR);
			em.localSet(LOC.EFLAGS);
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
			if (m.isMem) {
				em.emitEffectiveAddr(m);
				em.localGet(LOC.TMP_ADDR);
				em.i32Const(imm);
				em.i32Store8(0);
			} else {
				em.i32Const(imm);
				em.localSet(LOC.TMP_RES);
				em.emitWriteReg8FromLocal(m.rm, LOC.TMP_RES);
			}
			pc = nextPc + 1;
			count++;
			continue;
		}

		// TEST r/m32, r32 (0x85)
		if (op === 0x85) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			em.emitReadRm32(m);
			em.localSet(LOC.TMP_A);
			em.regGet(m.reg);
			em.localSet(LOC.TMP_B);
			em.emitAlu32(4); // AND sets ZF/SF/PF and clears CF/OF
			pc = nextPc;
			count++;
			continue;
		}

		// TEST EAX, imm32 (0xA9)
		if (op === 0xa9) {
			const imm = mem.readI32(pc + 1);
			em.localGet(LOC.EAX);
			em.localSet(LOC.TMP_A);
			em.i32Const(imm);
			em.localSet(LOC.TMP_B);
			em.emitAlu32(4);
			pc += 5;
			count++;
			continue;
		}

		// MOV r/m8, r8 (0x88)
		if (op === 0x88) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			em.emitReadReg8(m.reg);
			em.localSet(LOC.TMP_RES);
			if (m.isMem) {
				em.emitEffectiveAddr(m);
				em.localGet(LOC.TMP_ADDR);
				em.localGet(LOC.TMP_RES);
				em.i32Store8(0);
			} else {
				em.emitWriteReg8FromLocal(m.rm, LOC.TMP_RES);
			}
			pc = nextPc;
			count++;
			continue;
		}

		// MOV r8, r/m8 (0x8A)
		if (op === 0x8a) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.isMem) {
				em.emitEffectiveAddr(m);
				em.localGet(LOC.TMP_ADDR);
				em.i32Load8U(0);
			} else {
				em.emitReadReg8(m.rm);
			}
			em.localSet(LOC.TMP_RES);
			em.emitWriteReg8FromLocal(m.reg, LOC.TMP_RES);
			pc = nextPc;
			count++;
			continue;
		}

		// MOV r/m32, r32 (0x89)
		if (op === 0x89) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.isMem) em.emitEffectiveAddr(m);
			em.emitWriteRm32FromLocal(m, REG_BASE + m.reg);
			pc = nextPc;
			count++;
			continue;
		}

		// MOV r32, r/m32 (0x8B)
		if (op === 0x8b) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			em.emitReadRm32(m);
			em.regSet(m.reg);
			pc = nextPc;
			count++;
			continue;
		}

		// LEA r32, m (0x8D)
		if (op === 0x8d) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (!m.isMem) { pc = instrStart; break; }
			em.emitEffectiveAddr(m);
			em.localGet(LOC.TMP_ADDR);
			em.regSet(m.reg);
			pc = nextPc;
			count++;
			continue;
		}

		// MOV EAX, [moffs32] (0xA1)
		if (op === 0xa1) {
			const addr = mem.readI32(pc + 1);
			em.i32Const(addr);
			em.i32Load(0);
			em.localSet(LOC.EAX);
			pc += 5;
			count++;
			continue;
		}

		// MOV [moffs32], EAX (0xA3)
		if (op === 0xa3) {
			const addr = mem.readI32(pc + 1);
			em.i32Const(addr);
			em.localGet(LOC.EAX);
			em.i32Store(0);
			pc += 5;
			count++;
			continue;
		}

		// MOV r/m32, imm32 (0xC7 /0)
		if (op === 0xc7) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 0) { pc = instrStart; break; }
			const imm = mem.readI32(nextPc);
			if (m.isMem) em.emitEffectiveAddr(m);
			em.i32Const(imm);
			em.localSet(LOC.TMP_RES);
			em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
			pc = nextPc + 4;
			count++;
			continue;
		}

		// Standard 32-bit ALU: ADD/OR/AND/SUB/XOR/CMP (r/m32,r32 | r32,r/m32 | EAX,imm32)
		if ((op & 0xc0) === 0x00 && ((op & 7) === 1 || (op & 7) === 3 || (op & 7) === 5)) {
			const aluIdx = (op >>> 3) & 7;
			if (!SUPPORTED_ALU_OPS.has(aluIdx)) { pc = instrStart; break; }
			const form = op & 7;
			if (form === 1) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				em.emitReadRm32(m);
				em.localSet(LOC.TMP_A);
				em.regGet(m.reg);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(aluIdx);
				if (aluIdx !== 7) em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
				pc = nextPc;
				count++;
				continue;
			}
			if (form === 3) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				em.regGet(m.reg);
				em.localSet(LOC.TMP_A);
				em.emitReadRm32(m);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(aluIdx);
				if (aluIdx !== 7) {
					em.localGet(LOC.TMP_RES);
					em.regSet(m.reg);
				}
				pc = nextPc;
				count++;
				continue;
			}
			if (form === 5) {
				const imm = mem.readI32(pc + 1);
				em.localGet(LOC.EAX);
				em.localSet(LOC.TMP_A);
				em.i32Const(imm);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(aluIdx);
				if (aluIdx !== 7) {
					em.localGet(LOC.TMP_RES);
					em.localSet(LOC.EAX);
				}
				pc += 5;
				count++;
				continue;
			}
		}

		// ALU r/m32, imm32 (0x81) or sign-extended imm8 (0x83)
		if (op === 0x81 || op === 0x83) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (!SUPPORTED_ALU_OPS.has(m.reg)) { pc = instrStart; break; }
			const imm = op === 0x81 ? mem.readI32(nextPc) : mem.readI8(nextPc);
			em.emitReadRm32(m);
			em.localSet(LOC.TMP_A);
			em.i32Const(imm);
			em.localSet(LOC.TMP_B);
			em.emitAlu32(m.reg);
			if (m.reg !== 7) em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
			pc = nextPc + (op === 0x81 ? 4 : 1);
			count++;
			continue;
		}

		// Block-terminating CALL rel32 (0xE8)
		if (op === 0xe8) {
			const disp = mem.readI32(pc + 1);
			const retAddr = (pc + 5) >>> 0;
			const target = (retAddr + disp) >>> 0;
			em.localGet(LOC.ESP);
			em.i32Const(4);
			em.op(WASM.I32_SUB);
			em.localTee(LOC.ESP);
			em.i32Const(retAddr | 0);
			em.i32Store(0);
			pc = retAddr;
			count++;
			term = { kind: 'call', target };
			break;
		}

		// Block-terminating RET (0xC3) or RET imm16 (0xC2)
		if (op === 0xc3 || op === 0xc2) {
			const imm16 = op === 0xc2 ? mem.readU16(pc + 1) : 0;
			em.localGet(LOC.ESP);
			em.i32Load(0);
			em.localSet(LOC.NEXT_EIP);
			em.localGet(LOC.ESP);
			em.i32Const(4 + imm16);
			em.op(WASM.I32_ADD);
			em.localSet(LOC.ESP);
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
			if (rawCount !== 0) {
				em.emitReadRm32(m);
				em.localSet(LOC.TMP_A);
				em.emitShift32Imm(m.reg, rawCount);
				em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
			}
			pc = nextPc + 1;
			count++;
			continue;
		}

		// SHL / SHR / SAR r/m32, 1 (0xD1 /4, /5, /6, /7)
		if (op === 0xd1) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 4 && m.reg !== 5 && m.reg !== 6 && m.reg !== 7) { pc = instrStart; break; }
			em.emitReadRm32(m);
			em.localSet(LOC.TMP_A);
			em.emitShift32Imm(m.reg, 1);
			em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
			pc = nextPc;
			count++;
			continue;
		}

		// SHL / SHR / SAR r/m32, CL (0xD3 /4, /5, /6, /7)
		if (op === 0xd3) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 4 && m.reg !== 5 && m.reg !== 6 && m.reg !== 7) { pc = instrStart; break; }
			em.emitReadRm32(m);
			em.localSet(LOC.TMP_A);
			em.emitShift32Cl(m.reg);
			em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
			pc = nextPc;
			count++;
			continue;
		}

		// Two-byte 0x0F opcodes: NOP, CMOVcc, SETcc, Jcc rel32, IMUL r32,r/m32, MOVZX/MOVSX
		if (op === 0x0f && pc + 2 <= mem.byteLength) {
			const op2 = mem.readU8(pc + 1);

			// Multi-byte NOP (0x0F 0x1F /0)
			if (op2 === 0x1f) {
				const { nextPc } = decodeModRmAt(mem, pc + 2);
				pc = nextPc;
				count++;
				continue;
			}

			// CMOVcc r32, r/m32 (0x0F 0x40..0x4F)
			if (op2 >= 0x40 && op2 <= 0x4f) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				em.emitReadRm32(m);
				em.regGet(m.reg);
				em.emitEvalCond(op2 & 0xf);
				em.op(WASM.SELECT);
				em.regSet(m.reg);
				pc = nextPc;
				count++;
				continue;
			}

			// SETcc r/m8 (0x0F 0x90..0x9F)
			if (op2 >= 0x90 && op2 <= 0x9f) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				em.emitEvalCond(op2 & 0xf);
				em.localSet(LOC.TMP_RES);
				if (m.isMem) {
					em.emitEffectiveAddr(m);
					em.localGet(LOC.TMP_ADDR);
					em.localGet(LOC.TMP_RES);
					em.i32Store8(0);
				} else {
					em.emitWriteReg8FromLocal(m.rm, LOC.TMP_RES);
				}
				pc = nextPc;
				count++;
				continue;
			}

			// IMUL r32, r/m32 (0x0F 0xAF)
			if (op2 === 0xaf) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				em.regGet(m.reg);
				em.localSet(LOC.TMP_A);
				em.emitReadRm32(m);
				em.localSet(LOC.TMP_B);
				em.emitImul32();
				em.localGet(LOC.TMP_RES);
				em.regSet(m.reg);
				pc = nextPc;
				count++;
				continue;
			}

			// MOVZX r32, r/m8 (0x0F 0xB6)
			if (op2 === 0xb6) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				if (m.isMem) {
					em.emitEffectiveAddr(m);
					em.localGet(LOC.TMP_ADDR);
					em.i32Load8U(0);
				} else {
					em.emitReadReg8(m.rm);
				}
				em.regSet(m.reg);
				pc = nextPc;
				count++;
				continue;
			}

			// MOVZX r32, r/m16 (0x0F 0xB7)
			if (op2 === 0xb7) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				if (m.isMem) {
					em.emitEffectiveAddr(m);
					em.localGet(LOC.TMP_ADDR);
					em.i32Load16U(0);
				} else {
					em.regGet(m.rm);
					em.i32Const(0xffff);
					em.op(WASM.I32_AND);
				}
				em.regSet(m.reg);
				pc = nextPc;
				count++;
				continue;
			}

			// MOVSX r32, r/m8 (0x0F 0xBE)
			if (op2 === 0xbe) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				if (m.isMem) {
					em.emitEffectiveAddr(m);
					em.localGet(LOC.TMP_ADDR);
					em.i32Load8S(0);
				} else {
					em.emitReadReg8(m.rm);
					em.i32Const(24);
					em.op(WASM.I32_SHL);
					em.i32Const(24);
					em.op(WASM.I32_SHR_S);
				}
				em.regSet(m.reg);
				pc = nextPc;
				count++;
				continue;
			}

			// MOVSX r32, r/m16 (0x0F 0xBF)
			if (op2 === 0xbf) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				if (m.isMem) {
					em.emitEffectiveAddr(m);
					em.localGet(LOC.TMP_ADDR);
					em.i32Load16S(0);
				} else {
					em.regGet(m.rm);
					em.i32Const(16);
					em.op(WASM.I32_SHL);
					em.i32Const(16);
					em.op(WASM.I32_SHR_S);
				}
				em.regSet(m.reg);
				pc = nextPc;
				count++;
				continue;
			}

			// Block-terminating Jcc rel32 (0x0F 0x80..0x8F)
			if (op2 >= 0x80 && op2 <= 0x8f && pc + 6 <= mem.byteLength) {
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
	}

	if (count === 0) return null;
	return {
		entryEip,
		endEip: pc >>> 0,
		count,
		code: em.code,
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

	const { entryEip, endEip, count, code, term } = body;
	const selfLoop = term.kind === 'jcc' && term.target === entryEip
		? { cc: term.cc, fallthrough: term.fallthrough }
		: null;

	// Assemble final function: prologue + [loop] body [end loop] + epilogue
	const fn = new WasmCodeEmitter();

	// Prologue: load EAX..EDI and EFLAGS from CPU_STATE_ADDR
	for (let r = 0; r < 8; r++) {
		fn.i32Const(CPU_STATE_ADDR + r * 4);
		fn.i32Load(0);
		fn.regSet(r);
	}
	fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	fn.i32Load(0);
	fn.localSet(LOC.EFLAGS);

	if (selfLoop) {
		fn.i32Const(0);
		fn.localSet(LOC.ITERS);

		// loop (void)
		fn.code.push(WASM.LOOP, WASM.BLOCK_VOID);
		for (let i = 0; i < code.length; i++) fn.code.push(code[i]);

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
		fn.code.push(WASM.BR_IF, 0x00);

		fn.op(WASM.END); // end loop

		// NEXT_EIP = TMP_SCRATCH ? entryEip : fallthrough
		fn.i32Const(entryEip | 0);
		fn.i32Const(selfLoop.fallthrough | 0);
		fn.localGet(LOC.TMP_SCRATCH);
		fn.op(WASM.SELECT);
		fn.localSet(LOC.NEXT_EIP);
	} else {
		for (let i = 0; i < code.length; i++) fn.code.push(code[i]);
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
	const wasmBytes = buildWasmModuleBytes(fn.code, mem.isShared, maximumPages);
	const module = new WebAssembly.Module(wasmBytes as BufferSource);
	const instance = new WebAssembly.Instance(module, {
		env: { mem: mem.wasmMemory },
	});
	const runFn = instance.exports.run as (maxIters: number) => number;
	const isSelfLoop = selfLoop !== null;

	return {
		startEip: entryEip,
		endEip,
		instructionCount: count,
		isSelfLoop,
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
	};
}

// Tier-2 multi-block WASM region compiler: compiles a local CFG loop (up to maxBlocks
// basic blocks connected by JMP/Jcc/fallthrough) into a single WASM function with a
// br_table dispatch loop, keeping all x86 registers in WASM locals across loop iterations.
export function compileRegion(
	mem: GuestMemory,
	startEip: number,
	maxBlocks = 24,
	maxBackRadius = 256,
	maxFwdRadius = 512,
): CompiledWasmBlock | null {
	const entryEip = startEip >>> 0;
	if (mem.isHleThunk(entryEip)) return null;

	const minAddr = entryEip > maxBackRadius ? (entryEip - maxBackRadius) >>> 0 : 0;
	const maxAddr = Math.min(mem.byteLength, (entryEip + maxFwdRadius) >>> 0);

	const blocks: DecodedBlockBody[] = [];
	const idxByEip = new Map<number, number>();
	const queue: number[] = [entryEip];

	while (queue.length > 0 && blocks.length < maxBlocks) {
		const eip = queue.shift()! >>> 0;
		if (idxByEip.has(eip)) continue;
		if (eip < minAddr || eip >= maxAddr || mem.isHleThunk(eip)) continue;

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
	for (const b of blocks) {
		const t = b.term;
		if (t.kind === 'jmp' && idxByEip.has(t.target) && t.target <= b.entryEip) {
			hasBackEdge = true;
			break;
		}
		if (t.kind === 'jcc' && idxByEip.has(t.target) && t.target <= b.entryEip) {
			hasBackEdge = true;
			break;
		}
	}
	if (!hasBackEdge) return null;

	const fn = new WasmCodeEmitter();

	// Prologue: load EAX..EDI and EFLAGS once
	for (let r = 0; r < 8; r++) {
		fn.i32Const(CPU_STATE_ADDR + r * 4);
		fn.i32Load(0);
		fn.regSet(r);
	}
	fn.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	fn.i32Load(0);
	fn.localSet(LOC.EFLAGS);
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
			fn.code.push(WASM.IF, WASM.BLOCK_VOID);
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

		for (let k = 0; k < b.code.length; k++) fn.code.push(b.code[k]);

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
	const wasmBytes = buildWasmModuleBytes(fn.code, mem.isShared, maximumPages);
	const module = new WebAssembly.Module(wasmBytes as BufferSource);
	const instance = new WebAssembly.Instance(module, {
		env: { mem: mem.wasmMemory },
	});
	const runFn = instance.exports.run as (maxInsns: number) => number;

	return {
		startEip: entryEip,
		endEip: blocks[0].endEip,
		instructionCount: blocks[0].count,
		isSelfLoop: false,
		isRegion: true,
		regionTried: true,
		wasmBytes,
		module,
		run: () => {
			runFn(blocks[0].count);
			return mem.readU32(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP);
		},
		runLoop: (maxIters: number) => runFn(maxIters | 0) >>> 0,
		runRegion: (maxInsns: number) => runFn(maxInsns | 0) >>> 0,
	};
}

export class WasmJitCache {
	private readonly blocks = new Map<number, CompiledWasmBlock | null>();
	private readonly hits = new Map<number, number>();
	readonly threshold: number;
	private compiledBlocks = 0;
	private jitExecutions = 0;
	private jitInstructionsExecuted = 0;

	constructor(threshold = 2) {
		this.threshold = Math.max(1, threshold);
	}

	private getOrCompile(mem: GuestMemory, eip: number): CompiledWasmBlock | null {
		let block = this.blocks.get(eip);
		if (block === undefined) {
			const count = (this.hits.get(eip) ?? 0) + 1;
			this.hits.set(eip, count);
			if (count < this.threshold) return null;
			block = compileBasicBlock(mem, eip);
			this.blocks.set(eip, block);
			if (block) this.compiledBlocks++;
		}
		return block;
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
	// runs consecutive compiled basic blocks (including inlined self-loops) directly
	// through CPU_STATE_ADDR, and syncs registers back once when leaving JIT.
	tryExecuteBurst(cpu: X86Cpu, maxInstructions: number): number {
		const mem = cpu.mem;
		let eip = cpu.eip >>> 0;
		let block = this.getOrCompile(mem, eip);
		if (!block) return 0;

		cpu.syncToMemory();
		let executed = 0;
		const eipAddr = CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP;

		while (block && executed < maxInstructions) {
			if (block.isRegion && block.runRegion) {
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
				const hits = (block.execHits ?? 0) + 1;
				block.execHits = hits;
				if (!block.regionTried && hits >= 64) {
					block.regionTried = true;
					const region = compileRegion(mem, eip);
					if (region) {
						this.blocks.set(eip, region);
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
			if (mem.isHleThunk(eip)) break;
			block = this.getOrCompile(mem, eip);
		}

		cpu.syncFromMemory();
		cpu.eip = eip;
		cpu.instructionCount += executed;
		return executed;
	}

	invalidateAll(): void {
		this.blocks.clear();
		this.hits.clear();
	}

	getStats(): WasmJitStats {
		return {
			compiledBlocks: this.compiledBlocks,
			jitExecutions: this.jitExecutions,
			jitInstructionsExecuted: this.jitInstructionsExecuted,
		};
	}
}
