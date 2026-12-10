// Basic-block x86-32 to WebAssembly binary bytecode JIT compiler.
// Compiles straight-line x86 basic blocks (MOV, ADD, SUB, XOR, AND, OR, CMP,
// INC, DEC, LEA, PUSH, POP, NOP, plus terminating JMP/Jcc) directly into valid
// WebAssembly.Module binaries sharing GuestMemory.wasmMemory.

import {
	CPU_STATE_ADDR,
	CPU_STATE_OFFSETS,
	GuestMemory,
} from './memory';
import { EFLAGS, X86Cpu } from './cpu';

// WASM binary opcodes
const WASM = {
	TYPE_I32: 0x7f,
	END: 0x0b,
	SELECT: 0x1b,
	LOCAL_GET: 0x20,
	LOCAL_SET: 0x21,
	LOCAL_TEE: 0x22,
	I32_LOAD: 0x28,
	I32_LOAD8_U: 0x2d,
	I32_LOAD16_U: 0x2f,
	I32_STORE: 0x36,
	I32_CONST: 0x41,
	I32_EQZ: 0x45,
	I32_EQ: 0x46,
	I32_NE: 0x47,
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

// Fixed local indices in the compiled WASM block function
const LOC = {
	EAX: 0,
	ECX: 1,
	EDX: 2,
	EBX: 3,
	ESP: 4,
	EBP: 5,
	ESI: 6,
	EDI: 7,
	EFLAGS: 8,
	TMP_A: 9,
	TMP_B: 10,
	TMP_RES: 11,
	TMP_ADDR: 12,
	NEXT_EIP: 13,
	TMP_SCRATCH: 14,
	COUNT: 15,
} as const;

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

	i32Load8U(offset = 0): void {
		this.code.push(WASM.I32_LOAD8_U, 0x00); // align=1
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

	op(opcode: number): void {
		this.code.push(opcode);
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
				this.localGet(m.sibBase);
			}
			if (m.sibIndex !== 4) {
				this.localGet(m.sibIndex);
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
		this.localGet(m.rm);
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
			this.localGet(m.rm);
		}
	}

	// Assumes value to store is on top of WASM stack, and for memory operands
	// TMP_ADDR was already computed (or compute it before pushing value).
	emitWriteRm32FromLocal(m: DecodedModRm, valueLocal: number): void {
		if (m.isMem) {
			this.localGet(LOC.TMP_ADDR);
			this.localGet(valueLocal);
			this.i32Store(0);
		} else {
			this.localGet(valueLocal);
			this.localSet(m.rm);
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
	wasmBytes: Uint8Array;
	module: WebAssembly.Module;
	run: () => number;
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

function buildWasmModuleBytes(bodyCode: number[]): Uint8Array {
	const out: number[] = [
		0x00, 0x61, 0x73, 0x6d, // \0asm
		0x01, 0x00, 0x00, 0x00, // version 1
	];

	// Section 1: Type section -> 1 func () -> i32
	pushSection(out, 1, [0x01, 0x60, 0x00, 0x01, WASM.TYPE_I32]);

	// Section 2: Import section -> env.mem (memory min 1)
	const impPayload: number[] = [0x01];
	pushAscii(impPayload, 'env');
	pushAscii(impPayload, 'mem');
	impPayload.push(0x02, 0x00, 0x01); // memory, flags=0 (no max), min=1
	pushSection(out, 2, impPayload);

	// Section 3: Function section -> 1 func of type 0
	pushSection(out, 3, [0x01, 0x00]);

	// Section 7: Export section -> "run" -> func 0
	const expPayload: number[] = [0x01];
	pushAscii(expPayload, 'run');
	expPayload.push(0x00, 0x00);
	pushSection(out, 7, expPayload);

	// Section 10: Code section -> 1 body with LOC.COUNT i32 locals
	const funcBody: number[] = [0x01, LOC.COUNT, WASM.TYPE_I32];
	for (let i = 0; i < bodyCode.length; i++) funcBody.push(bodyCode[i]);
	funcBody.push(WASM.END);

	const codePayload: number[] = [0x01];
	pushU32Leb(codePayload, funcBody.length);
	for (let i = 0; i < funcBody.length; i++) codePayload.push(funcBody[i]);
	pushSection(out, 10, codePayload);

	return new Uint8Array(out);
}

const SUPPORTED_ALU_OPS = new Set([0, 1, 4, 5, 6, 7]); // ADD, OR, AND, SUB, XOR, CMP

export function compileBasicBlock(
	mem: GuestMemory,
	startEip: number,
	maxInstructions = 64,
): CompiledWasmBlock | null {
	if (mem.isHleThunk(startEip)) return null;

	const em = new WasmCodeEmitter();

	// Prologue: load EAX..EDI and EFLAGS from CPU_STATE_ADDR
	for (let r = 0; r < 8; r++) {
		em.i32Const(CPU_STATE_ADDR + r * 4);
		em.i32Load(0);
		em.localSet(r);
	}
	em.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	em.i32Load(0);
	em.localSet(LOC.EFLAGS);

	let pc = startEip >>> 0;
	let count = 0;
	let explicitNextEip = false;

	while (count < maxInstructions && pc < mem.byteLength && !mem.isHleThunk(pc)) {
		const op = mem.readU8(pc);

		// NOP
		if (op === 0x90) {
			pc++;
			count++;
			continue;
		}

		// MOV r32, imm32 (0xB8..0xBF)
		if (op >= 0xb8 && op <= 0xbf) {
			const imm = mem.readI32(pc + 1);
			em.i32Const(imm);
			em.localSet(op & 7);
			pc += 5;
			count++;
			continue;
		}

		// INC r32 (0x40..0x47)
		if (op >= 0x40 && op <= 0x47) {
			const r = op & 7;
			em.localGet(r);
			em.localSet(LOC.TMP_A);
			em.i32Const(1);
			em.localSet(LOC.TMP_B);
			em.emitAlu32(0, true);
			em.localGet(LOC.TMP_RES);
			em.localSet(r);
			pc++;
			count++;
			continue;
		}

		// DEC r32 (0x48..0x4F)
		if (op >= 0x48 && op <= 0x4f) {
			const r = op & 7;
			em.localGet(r);
			em.localSet(LOC.TMP_A);
			em.i32Const(1);
			em.localSet(LOC.TMP_B);
			em.emitAlu32(5, true);
			em.localGet(LOC.TMP_RES);
			em.localSet(r);
			pc++;
			count++;
			continue;
		}

		// PUSH r32 (0x50..0x57)
		if (op >= 0x50 && op <= 0x57) {
			const r = op & 7;
			em.localGet(LOC.ESP);
			em.i32Const(4);
			em.op(WASM.I32_SUB);
			em.localTee(LOC.ESP);
			em.localGet(r);
			em.i32Store(0);
			pc++;
			count++;
			continue;
		}

		// POP r32 (0x58..0x5F)
		if (op >= 0x58 && op <= 0x5f) {
			const r = op & 7;
			em.localGet(LOC.ESP);
			em.i32Load(0);
			em.localSet(r);
			em.localGet(LOC.ESP);
			em.i32Const(4);
			em.op(WASM.I32_ADD);
			em.localSet(LOC.ESP);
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

		// MOV r/m32, r32 (0x89)
		if (op === 0x89) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.isMem) em.emitEffectiveAddr(m);
			em.emitWriteRm32FromLocal(m, m.reg);
			pc = nextPc;
			count++;
			continue;
		}

		// MOV r32, r/m32 (0x8B)
		if (op === 0x8b) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			em.emitReadRm32(m);
			em.localSet(m.reg);
			pc = nextPc;
			count++;
			continue;
		}

		// LEA r32, m (0x8D)
		if (op === 0x8d) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (!m.isMem) break;
			em.emitEffectiveAddr(m);
			em.localGet(LOC.TMP_ADDR);
			em.localSet(m.reg);
			pc = nextPc;
			count++;
			continue;
		}

		// MOV r/m32, imm32 (0xC7 /0)
		if (op === 0xc7) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 0) break;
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
			if (!SUPPORTED_ALU_OPS.has(aluIdx)) break;
			const form = op & 7;
			if (form === 1) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				em.emitReadRm32(m);
				em.localSet(LOC.TMP_A);
				em.localGet(m.reg);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(aluIdx);
				if (aluIdx !== 7) em.emitWriteRm32FromLocal(m, LOC.TMP_RES);
				pc = nextPc;
				count++;
				continue;
			}
			if (form === 3) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 1);
				em.localGet(m.reg);
				em.localSet(LOC.TMP_A);
				em.emitReadRm32(m);
				em.localSet(LOC.TMP_B);
				em.emitAlu32(aluIdx);
				if (aluIdx !== 7) {
					em.localGet(LOC.TMP_RES);
					em.localSet(m.reg);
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
			if (!SUPPORTED_ALU_OPS.has(m.reg)) break;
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

		// Block-terminating JMP rel8 (0xEB) or JMP rel32 (0xE9)
		if (op === 0xeb || op === 0xe9) {
			const disp = op === 0xeb ? mem.readI8(pc + 1) : mem.readI32(pc + 1);
			const next = (pc + (op === 0xeb ? 2 : 5)) >>> 0;
			const target = (next + disp) >>> 0;
			em.i32Const(target | 0);
			em.localSet(LOC.NEXT_EIP);
			pc = next;
			count++;
			explicitNextEip = true;
			break;
		}

		// Block-terminating Jcc rel8 (0x70..0x7F)
		if (op >= 0x70 && op <= 0x7f) {
			const disp = mem.readI8(pc + 1);
			const fallthrough = (pc + 2) >>> 0;
			const target = (fallthrough + disp) >>> 0;
			em.i32Const(target | 0);
			em.i32Const(fallthrough | 0);
			em.emitEvalCond(op & 0xf);
			em.op(WASM.SELECT);
			em.localSet(LOC.NEXT_EIP);
			pc = fallthrough;
			count++;
			explicitNextEip = true;
			break;
		}

		// SHL / SHR / SAR r/m32, imm8 (0xC1 /4, /5, /6, /7)
		if (op === 0xc1) {
			const { m, nextPc } = decodeModRmAt(mem, pc + 1);
			if (m.reg !== 4 && m.reg !== 5 && m.reg !== 6 && m.reg !== 7) break;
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

		// Two-byte 0x0F opcodes: Jcc rel32, IMUL r32,r/m32, MOVZX r32,r/m8, MOVZX r32,r/m16
		if (op === 0x0f && pc + 2 <= mem.byteLength) {
			const op2 = mem.readU8(pc + 1);

			// IMUL r32, r/m32 (0x0F 0xAF)
			if (op2 === 0xaf) {
				const { m, nextPc } = decodeModRmAt(mem, pc + 2);
				em.localGet(m.reg);
				em.localSet(LOC.TMP_A);
				em.emitReadRm32(m);
				em.localSet(LOC.TMP_B);
				em.emitImul32();
				em.localGet(LOC.TMP_RES);
				em.localSet(m.reg);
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
				} else if (m.rm < 4) {
					em.localGet(m.rm);
					em.i32Const(0xff);
					em.op(WASM.I32_AND);
				} else {
					em.localGet(m.rm - 4);
					em.i32Const(8);
					em.op(WASM.I32_SHR_U);
					em.i32Const(0xff);
					em.op(WASM.I32_AND);
				}
				em.localSet(m.reg);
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
					em.localGet(m.rm);
					em.i32Const(0xffff);
					em.op(WASM.I32_AND);
				}
				em.localSet(m.reg);
				pc = nextPc;
				count++;
				continue;
			}

			// Block-terminating Jcc rel32 (0x0F 0x80..0x8F)
			if (op2 >= 0x80 && op2 <= 0x8f && pc + 6 <= mem.byteLength) {
				const disp = mem.readI32(pc + 2);
				const fallthrough = (pc + 6) >>> 0;
				const target = (fallthrough + disp) >>> 0;
				em.i32Const(target | 0);
				em.i32Const(fallthrough | 0);
				em.emitEvalCond(op2 & 0xf);
				em.op(WASM.SELECT);
				em.localSet(LOC.NEXT_EIP);
				pc = fallthrough;
				count++;
				explicitNextEip = true;
				break;
			}
		}

		// Unsupported instruction: terminate basic block before this instruction.
		break;
	}

	if (count === 0) return null;

	if (!explicitNextEip) {
		em.i32Const(pc | 0);
		em.localSet(LOC.NEXT_EIP);
	}

	// Epilogue: store EAX..EDI, EFLAGS, and NEXT_EIP back to CPU_STATE_ADDR
	for (let r = 0; r < 8; r++) {
		em.i32Const(CPU_STATE_ADDR + r * 4);
		em.localGet(r);
		em.i32Store(0);
	}
	em.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	em.localGet(LOC.EFLAGS);
	em.i32Store(0);
	em.i32Const(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP);
	em.localGet(LOC.NEXT_EIP);
	em.i32Store(0);

	// Return next EIP
	em.localGet(LOC.NEXT_EIP);

	const wasmBytes = buildWasmModuleBytes(em.code);
	const module = new WebAssembly.Module(wasmBytes as BufferSource);
	const instance = new WebAssembly.Instance(module, {
		env: { mem: mem.wasmMemory },
	});
	const runFn = instance.exports.run as () => number;

	return {
		startEip: startEip >>> 0,
		endEip: pc >>> 0,
		instructionCount: count,
		wasmBytes,
		module,
		run: () => runFn() >>> 0,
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

	tryExecute(cpu: X86Cpu): boolean {
		const eip = cpu.eip >>> 0;
		let block = this.blocks.get(eip);
		if (block === undefined) {
			const count = (this.hits.get(eip) ?? 0) + 1;
			this.hits.set(eip, count);
			if (count < this.threshold) return false;
			block = compileBasicBlock(cpu.mem, eip);
			this.blocks.set(eip, block);
			if (block) this.compiledBlocks++;
		}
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
