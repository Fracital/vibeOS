// Real 32-bit x86 (i386) CPU state, instruction decoder, and executor.
// Supports the Win32 C-compiler instruction set, ModRM/SIB addressing,
// FS: TEB segment overrides, REP string ops, and HLE thunk trapping.

import {
	CPU_STATE_ADDR,
	CPU_STATE_OFFSETS,
	GuestMemory,
	STACK_TOP,
	TEB_ADDR,
} from './memory';

export const REG = {
	EAX: 0,
	ECX: 1,
	EDX: 2,
	EBX: 3,
	ESP: 4,
	EBP: 5,
	ESI: 6,
	EDI: 7,
} as const;

export const EFLAGS = {
	CF: 0x0001,
	PF: 0x0004,
	AF: 0x0010,
	ZF: 0x0040,
	SF: 0x0080,
	DF: 0x0400,
	OF: 0x0800,
} as const;

const ARITH_FLAGS_MASK = EFLAGS.CF | EFLAGS.PF | EFLAGS.AF | EFLAGS.ZF | EFLAGS.SF | EFLAGS.OF;
const ZSP_FLAGS_MASK = EFLAGS.ZF | EFLAGS.SF | EFLAGS.PF;

export const FPU_SW = {
	C0: 0x0100,
	C1: 0x0200,
	C2: 0x0400,
	TOP_MASK: 0x3800,
	TOP_SHIFT: 11,
	C3: 0x4000,
} as const;

export const CALLBACK_RETURN_SENTINEL = 0xf0ff_fffc;

export type CpuStepResult =
	| { kind: 'ok' }
	| { kind: 'hle'; thunkAddr: number }
	| { kind: 'int3'; eip: number }
	| { kind: 'halted' };

const STEP_OK = Object.freeze({ kind: 'ok' } as const);
const STEP_HALTED = Object.freeze({ kind: 'halted' } as const);

export class X86DecodeError extends Error {
	readonly eip: number;
	readonly opcode: number;
	constructor(message: string, eip: number, opcode: number) {
		super(`${message} at EIP=0x${(eip >>> 0).toString(16).padStart(8, '0')} (op=0x${opcode.toString(16).padStart(2, '0')})`);
		this.name = 'X86DecodeError';
		this.eip = eip >>> 0;
		this.opcode = opcode;
	}
}

// Precomputed 256-entry even parity table for low byte (PF flag).
const PARITY_TABLE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
	let bits = 0;
	let v = i;
	while (v !== 0) {
		bits ^= v & 1;
		v >>>= 1;
	}
	PARITY_TABLE[i] = bits === 0 ? 1 : 0;
}

interface ModRmDecoded {
	mod: number;
	reg: number;
	rm: number;
	isMem: boolean;
	addr: number;
}

export class X86Cpu {
	readonly mem: GuestMemory;
	readonly regs = new Uint32Array(8);
	eip = 0;
	eflags = 0x0000_0202; // IF=1, reserved bit 1=1
	fsBase = TEB_ADDR;
	// Standard Win32 flat ring-3 segment selectors: ES, CS, SS, DS, FS, GS
	readonly segs = new Uint16Array([0x0023, 0x001b, 0x0023, 0x0023, 0x003b, 0x0000]);
	halted = false;
	instructionCount = 0;

	// x87 FPU state (8-slot register stack)
	readonly st = new Float64Array(8);
	fpuTop = 0;
	fpuStatusWord = 0;
	fpuControlWord = 0x037f;
	fpuTagWord = 0xffff;

	// SSE / SSE2 XMM0..XMM7 (8 x 128-bit)
	readonly xmmBuf = new ArrayBuffer(8 * 16);
	readonly xmmF64 = new Float64Array(this.xmmBuf);
	readonly xmmF32 = new Float32Array(this.xmmBuf);
	readonly xmmU32 = new Uint32Array(this.xmmBuf);
	readonly xmmU16 = new Uint16Array(this.xmmBuf);
	readonly xmmU8 = new Uint8Array(this.xmmBuf);

	// Reusable scratch buffers to avoid per-instruction heap allocations in hot loops
	private readonly modRm: ModRmDecoded = { mod: 0, reg: 0, rm: 0, isMem: false, addr: 0 };
	private readonly xmmTmpBuf = new ArrayBuffer(16);
	private readonly xmmTmpU32 = new Uint32Array(this.xmmTmpBuf);
	private readonly xmmTmpU16 = new Uint16Array(this.xmmTmpBuf);
	private readonly xmmTmpF32 = new Float32Array(this.xmmTmpBuf);
	private readonly xmmTmpF64 = new Float64Array(this.xmmTmpBuf);

	constructor(mem: GuestMemory) {
		this.mem = mem;
		this.regs[REG.ESP] = STACK_TOP;
	}

	get eax(): number { return this.regs[REG.EAX]; }
	set eax(v: number) { this.regs[REG.EAX] = v >>> 0; }
	get ecx(): number { return this.regs[REG.ECX]; }
	set ecx(v: number) { this.regs[REG.ECX] = v >>> 0; }
	get edx(): number { return this.regs[REG.EDX]; }
	set edx(v: number) { this.regs[REG.EDX] = v >>> 0; }
	get ebx(): number { return this.regs[REG.EBX]; }
	set ebx(v: number) { this.regs[REG.EBX] = v >>> 0; }
	get esp(): number { return this.regs[REG.ESP]; }
	set esp(v: number) { this.regs[REG.ESP] = v >>> 0; }
	get ebp(): number { return this.regs[REG.EBP]; }
	set ebp(v: number) { this.regs[REG.EBP] = v >>> 0; }
	get esi(): number { return this.regs[REG.ESI]; }
	set esi(v: number) { this.regs[REG.ESI] = v >>> 0; }
	get edi(): number { return this.regs[REG.EDI]; }
	set edi(v: number) { this.regs[REG.EDI] = v >>> 0; }

	syncToMemory(): void {
		for (let i = 0; i < 8; i++) {
			this.mem.writeU32(CPU_STATE_ADDR + i * 4, this.regs[i]);
		}
		this.mem.writeU32(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP, this.eip);
		this.mem.writeU32(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS, this.eflags);
		this.mem.writeU32(CPU_STATE_ADDR + CPU_STATE_OFFSETS.FS_BASE, this.fsBase);
	}

	syncFromMemory(): void {
		for (let i = 0; i < 8; i++) {
			this.regs[i] = this.mem.readU32(CPU_STATE_ADDR + i * 4);
		}
		this.eip = this.mem.readU32(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EIP);
		this.eflags = this.mem.readU32(CPU_STATE_ADDR + CPU_STATE_OFFSETS.EFLAGS);
	}

	push32(val: number): void {
		const sp = (this.regs[REG.ESP] - 4) >>> 0;
		this.regs[REG.ESP] = sp;
		this.mem.writeU32(sp, val >>> 0);
	}

	pop32(): number {
		const sp = this.regs[REG.ESP];
		const val = this.mem.readU32(sp);
		this.regs[REG.ESP] = (sp + 4) >>> 0;
		return val;
	}

	push16(val: number): void {
		const sp = (this.regs[REG.ESP] - 2) >>> 0;
		this.regs[REG.ESP] = sp;
		this.mem.writeU16(sp, val & 0xffff);
	}

	pop16(): number {
		const sp = this.regs[REG.ESP];
		const val = this.mem.readU16(sp);
		this.regs[REG.ESP] = (sp + 2) >>> 0;
		return val;
	}

	private runGuestCallback(
		addr: number,
		args: number[],
		callerClean: boolean,
		onHleThunk?: (thunkAddr: number) => void,
		maxSteps = 5_000_000,
	): number {
		const savedEip = this.eip;
		const savedHalted = this.halted;

		for (let i = args.length - 1; i >= 0; i--) {
			this.push32(args[i] >>> 0);
		}
		this.push32(CALLBACK_RETURN_SENTINEL);
		this.eip = addr >>> 0;
		this.halted = false;

		let returnedNormally = false;
		for (let i = 0; i < maxSteps; i++) {
			if ((this.eip >>> 0) === CALLBACK_RETURN_SENTINEL) {
				returnedNormally = true;
				break;
			}
			const res = this.step();
			if (res.kind === 'hle') {
				if (onHleThunk) {
					onHleThunk(res.thunkAddr);
				} else {
					throw new X86DecodeError('Unhandled HLE thunk during guest callback', this.eip, 0);
				}
			} else if (res.kind === 'halted' || res.kind === 'int3') {
				break;
			}
		}

		if (returnedNormally && callerClean && args.length > 0) {
			this.regs[REG.ESP] = (this.regs[REG.ESP] + args.length * 4) >>> 0;
		}

		const retVal = this.regs[REG.EAX];
		this.eip = savedEip;
		if (!this.halted) {
			this.halted = savedHalted;
		}
		return retVal;
	}

	callGuestStdcall(
		addr: number,
		args: number[] = [],
		onHleThunk?: (thunkAddr: number) => void,
		maxSteps = 5_000_000,
	): number {
		return this.runGuestCallback(addr, args, false, onHleThunk, maxSteps);
	}

	callGuestCdecl(
		addr: number,
		args: number[] = [],
		onHleThunk?: (thunkAddr: number) => void,
		maxSteps = 5_000_000,
	): number {
		return this.runGuestCallback(addr, args, true, onHleThunk, maxSteps);
	}

	private async runGuestCallbackAsync(
		addr: number,
		args: number[],
		callerClean: boolean,
		onHleThunk?: (thunkAddr: number) => Promise<void> | void,
		maxSteps = 5_000_000,
	): Promise<number> {
		const savedEip = this.eip;
		const savedHalted = this.halted;

		for (let i = args.length - 1; i >= 0; i--) {
			this.push32(args[i] >>> 0);
		}
		this.push32(CALLBACK_RETURN_SENTINEL);
		this.eip = addr >>> 0;
		this.halted = false;

		let returnedNormally = false;
		for (let i = 0; i < maxSteps; i++) {
			if ((this.eip >>> 0) === CALLBACK_RETURN_SENTINEL) {
				returnedNormally = true;
				break;
			}
			const res = this.step();
			if (res.kind === 'hle') {
				if (onHleThunk) {
					await onHleThunk(res.thunkAddr);
				} else {
					throw new X86DecodeError('Unhandled HLE thunk during guest callback', this.eip, 0);
				}
			} else if (res.kind === 'halted' || res.kind === 'int3') {
				break;
			}
		}

		if (returnedNormally && callerClean && args.length > 0) {
			this.regs[REG.ESP] = (this.regs[REG.ESP] + args.length * 4) >>> 0;
		}

		const retVal = this.regs[REG.EAX];
		this.eip = savedEip;
		if (!this.halted) {
			this.halted = savedHalted;
		}
		return retVal;
	}

	async callGuestStdcallAsync(
		addr: number,
		args: number[] = [],
		onHleThunk?: (thunkAddr: number) => Promise<void> | void,
		maxSteps = 5_000_000,
	): Promise<number> {
		return this.runGuestCallbackAsync(addr, args, false, onHleThunk, maxSteps);
	}

	async callGuestCdeclAsync(
		addr: number,
		args: number[] = [],
		onHleThunk?: (thunkAddr: number) => Promise<void> | void,
		maxSteps = 5_000_000,
	): Promise<number> {
		return this.runGuestCallbackAsync(addr, args, true, onHleThunk, maxSteps);
	}

	private fetchU8(): number {
		const v = this.mem.readU8(this.eip);
		this.eip = (this.eip + 1) >>> 0;
		return v;
	}

	private fetchI8(): number {
		const v = this.mem.readI8(this.eip);
		this.eip = (this.eip + 1) >>> 0;
		return v;
	}

	private fetchU16(): number {
		const v = this.mem.readU16(this.eip);
		this.eip = (this.eip + 2) >>> 0;
		return v;
	}

	private fetchU32(): number {
		const v = this.mem.readU32(this.eip);
		this.eip = (this.eip + 4) >>> 0;
		return v;
	}

	private fetchI32(): number {
		const v = this.mem.readI32(this.eip);
		this.eip = (this.eip + 4) >>> 0;
		return v;
	}

	private getReg8(idx: number): number {
		if (idx < 4) return this.regs[idx] & 0xff;
		return (this.regs[idx - 4] >>> 8) & 0xff;
	}

	private setReg8(idx: number, val: number): void {
		const b = val & 0xff;
		if (idx < 4) {
			this.regs[idx] = ((this.regs[idx] & 0xffff_ff00) | b) >>> 0;
		} else {
			const r = idx - 4;
			this.regs[r] = ((this.regs[r] & 0xffff_00ff) | (b << 8)) >>> 0;
		}
	}

	private getReg16(idx: number): number {
		return this.regs[idx] & 0xffff;
	}

	private setReg16(idx: number, val: number): void {
		this.regs[idx] = ((this.regs[idx] & 0xffff_0000) | (val & 0xffff)) >>> 0;
	}

	private decodeModRm(segBase: number): ModRmDecoded {
		const byte = this.fetchU8();
		const mod = (byte >>> 6) & 3;
		const reg = (byte >>> 3) & 7;
		const rm = byte & 7;
		const out = this.modRm;
		out.mod = mod;
		out.reg = reg;
		out.rm = rm;

		if (mod === 3) {
			out.isMem = false;
			out.addr = 0;
			return out;
		}

		let addr = 0;
		if (rm === 4) {
			// SIB byte
			const sib = this.fetchU8();
			const scale = (sib >>> 6) & 3;
			const index = (sib >>> 3) & 7;
			const base = sib & 7;
			if (base === 5 && mod === 0) {
				addr = this.fetchU32() | 0;
			} else {
				addr = this.regs[base] | 0;
			}
			if (index !== 4) {
				addr = (addr + (this.regs[index] << scale)) | 0;
			}
		} else if (mod === 0 && rm === 5) {
			addr = this.fetchU32() | 0;
		} else {
			addr = this.regs[rm] | 0;
		}

		if (mod === 1) {
			addr = (addr + this.fetchI8()) | 0;
		} else if (mod === 2) {
			addr = (addr + this.fetchI32()) | 0;
		}

		out.isMem = true;
		out.addr = (addr + segBase) >>> 0;
		return out;
	}

	private readRm8(m: ModRmDecoded): number {
		return m.isMem ? this.mem.readU8(m.addr) : this.getReg8(m.rm);
	}

	private writeRm8(m: ModRmDecoded, val: number): void {
		if (m.isMem) this.mem.writeU8(m.addr, val);
		else this.setReg8(m.rm, val);
	}

	private readRm16(m: ModRmDecoded): number {
		return m.isMem ? this.mem.readU16(m.addr) : this.getReg16(m.rm);
	}

	private writeRm16(m: ModRmDecoded, val: number): void {
		if (m.isMem) this.mem.writeU16(m.addr, val);
		else this.setReg16(m.rm, val);
	}

	private readRm32(m: ModRmDecoded): number {
		return m.isMem ? this.mem.readU32(m.addr) : this.regs[m.rm];
	}

	private writeRm32(m: ModRmDecoded, val: number): void {
		if (m.isMem) this.mem.writeU32(m.addr, val);
		else this.regs[m.rm] = val >>> 0;
	}

	private setFlag(mask: number, cond: boolean): void {
		if (cond) this.eflags = (this.eflags | mask) | 0;
		else this.eflags = (this.eflags & ~mask) | 0;
	}

	private updateZsp(res: number, bits: 8 | 16 | 32): void {
		if (bits === 32) {
			const v = res | 0;
			const zf = v === 0 ? EFLAGS.ZF : 0;
			const sf = (v >>> 31) << 7;
			const pf = PARITY_TABLE[v & 0xff] << 2;
			this.eflags = ((this.eflags & ~ZSP_FLAGS_MASK) | zf | sf | pf) | 0;
			return;
		}
		const v = bits === 8 ? (res & 0xff) : (res & 0xffff);
		const zf = v === 0 ? EFLAGS.ZF : 0;
		const sf = bits === 8 ? (v & EFLAGS.SF) : ((v >>> 8) & EFLAGS.SF);
		const pf = PARITY_TABLE[v & 0xff] << 2;
		this.eflags = ((this.eflags & ~ZSP_FLAGS_MASK) | zf | sf | pf) | 0;
	}

	private aluAdd(a: number, b: number, carryIn: number, bits: 8 | 16 | 32): number {
		if (bits === 32) {
			const ua = a >>> 0;
			const ub = b >>> 0;
			const full = ua + ub + carryIn;
			const res = full | 0;
			const cf = full > 0xffff_ffff ? EFLAGS.CF : 0;
			const of = ((~(ua ^ ub) & (ua ^ res)) >>> 31) << 11;
			const af = (ua ^ ub ^ res) & EFLAGS.AF;
			const zf = res === 0 ? EFLAGS.ZF : 0;
			const sf = (res >>> 31) << 7;
			const pf = PARITY_TABLE[res & 0xff] << 2;
			this.eflags = ((this.eflags & ~ARITH_FLAGS_MASK) | cf | of | af | zf | sf | pf) | 0;
			return res >>> 0;
		}
		const mask = bits === 8 ? 0xff : 0xffff;
		const ua = a & mask;
		const ub = b & mask;
		const full = ua + ub + carryIn;
		const res = full & mask;
		const cf = full > mask ? EFLAGS.CF : 0;
		const signShift = bits === 8 ? 7 : 15;
		const of = (((~(ua ^ ub) & (ua ^ res)) >>> signShift) & 1) << 11;
		const af = (ua ^ ub ^ res) & EFLAGS.AF;
		const zf = res === 0 ? EFLAGS.ZF : 0;
		const sf = bits === 8 ? (res & EFLAGS.SF) : ((res >>> 8) & EFLAGS.SF);
		const pf = PARITY_TABLE[res & 0xff] << 2;
		this.eflags = ((this.eflags & ~ARITH_FLAGS_MASK) | cf | of | af | zf | sf | pf) | 0;
		return res;
	}

	private aluSub(a: number, b: number, borrowIn: number, bits: 8 | 16 | 32): number {
		if (bits === 32) {
			const ua = a >>> 0;
			const ub = b >>> 0;
			const full = ua - ub - borrowIn;
			const res = full | 0;
			const cf = full < 0 ? EFLAGS.CF : 0;
			const of = (((ua ^ ub) & (ua ^ res)) >>> 31) << 11;
			const af = (ua ^ ub ^ res) & EFLAGS.AF;
			const zf = res === 0 ? EFLAGS.ZF : 0;
			const sf = (res >>> 31) << 7;
			const pf = PARITY_TABLE[res & 0xff] << 2;
			this.eflags = ((this.eflags & ~ARITH_FLAGS_MASK) | cf | of | af | zf | sf | pf) | 0;
			return res >>> 0;
		}
		const mask = bits === 8 ? 0xff : 0xffff;
		const ua = a & mask;
		const ub = b & mask;
		const full = ua - ub - borrowIn;
		const res = full & mask;
		const cf = full < 0 ? EFLAGS.CF : 0;
		const signShift = bits === 8 ? 7 : 15;
		const of = ((((ua ^ ub) & (ua ^ res)) >>> signShift) & 1) << 11;
		const af = (ua ^ ub ^ res) & EFLAGS.AF;
		const zf = res === 0 ? EFLAGS.ZF : 0;
		const sf = bits === 8 ? (res & EFLAGS.SF) : ((res >>> 8) & EFLAGS.SF);
		const pf = PARITY_TABLE[res & 0xff] << 2;
		this.eflags = ((this.eflags & ~ARITH_FLAGS_MASK) | cf | of | af | zf | sf | pf) | 0;
		return res;
	}

	private aluLogic(res: number, bits: 8 | 16 | 32): number {
		if (bits === 32) {
			const v = res | 0;
			const zf = v === 0 ? EFLAGS.ZF : 0;
			const sf = (v >>> 31) << 7;
			const pf = PARITY_TABLE[v & 0xff] << 2;
			this.eflags = ((this.eflags & ~ARITH_FLAGS_MASK) | zf | sf | pf) | 0;
			return v >>> 0;
		}
		const v = bits === 8 ? (res & 0xff) : (res & 0xffff);
		const zf = v === 0 ? EFLAGS.ZF : 0;
		const sf = bits === 8 ? (v & EFLAGS.SF) : ((v >>> 8) & EFLAGS.SF);
		const pf = PARITY_TABLE[v & 0xff] << 2;
		this.eflags = ((this.eflags & ~ARITH_FLAGS_MASK) | zf | sf | pf) | 0;
		return v;
	}

	private aluInc(a: number, bits: 8 | 16 | 32): number {
		const savedCf = this.eflags & EFLAGS.CF;
		const res = this.aluAdd(a, 1, 0, bits);
		this.eflags = ((this.eflags & ~EFLAGS.CF) | savedCf) | 0;
		return res;
	}

	private aluDec(a: number, bits: 8 | 16 | 32): number {
		const savedCf = this.eflags & EFLAGS.CF;
		const res = this.aluSub(a, 1, 0, bits);
		this.eflags = ((this.eflags & ~EFLAGS.CF) | savedCf) | 0;
		return res;
	}

	private aluOp(op: number, a: number, b: number, bits: 8 | 16 | 32): number {
		const cf = this.eflags & EFLAGS.CF;
		switch (op & 7) {
			case 0: return this.aluAdd(a, b, 0, bits);
			case 1: return this.aluLogic(a | b, bits);
			case 2: return this.aluAdd(a, b, cf, bits);
			case 3: return this.aluSub(a, b, cf, bits);
			case 4: return this.aluLogic(a & b, bits);
			case 5: return this.aluSub(a, b, 0, bits);
			case 6: return this.aluLogic(a ^ b, bits);
			case 7: this.aluSub(a, b, 0, bits); return a;
			default: return a;
		}
	}

	private evalCond(cc: number): boolean {
		const f = this.eflags | 0;
		switch (cc & 0xf) {
			case 0x0: return (f & EFLAGS.OF) !== 0; // O
			case 0x1: return (f & EFLAGS.OF) === 0; // NO
			case 0x2: return (f & EFLAGS.CF) !== 0; // B/NAE/C
			case 0x3: return (f & EFLAGS.CF) === 0; // NB/AE/NC
			case 0x4: return (f & EFLAGS.ZF) !== 0; // E/Z
			case 0x5: return (f & EFLAGS.ZF) === 0; // NE/NZ
			case 0x6: return (f & (EFLAGS.CF | EFLAGS.ZF)) !== 0; // BE/NA
			case 0x7: return (f & (EFLAGS.CF | EFLAGS.ZF)) === 0; // NBE/A
			case 0x8: return (f & EFLAGS.SF) !== 0; // S
			case 0x9: return (f & EFLAGS.SF) === 0; // NS
			case 0xa: return (f & EFLAGS.PF) !== 0; // P/PE
			case 0xb: return (f & EFLAGS.PF) === 0; // NP/PO
			case 0xc: return ((f & EFLAGS.SF) !== 0) !== ((f & EFLAGS.OF) !== 0); // L/NGE
			case 0xd: return ((f & EFLAGS.SF) !== 0) === ((f & EFLAGS.OF) !== 0); // NL/GE
			case 0xe: return (f & EFLAGS.ZF) !== 0 || (((f & EFLAGS.SF) !== 0) !== ((f & EFLAGS.OF) !== 0)); // LE/NG
			case 0xf: return (f & EFLAGS.ZF) === 0 && (((f & EFLAGS.SF) !== 0) === ((f & EFLAGS.OF) !== 0)); // NLE/G
			default: return false;
		}
	}

	private shiftOp(op: number, val: number, rawCount: number, bits: 8 | 16 | 32): number {
		const count = rawCount & 31;
		if (count === 0) return val;
		const mask = bits === 8 ? 0xff : bits === 16 ? 0xffff : 0xffff_ffff;
		const sign = bits === 8 ? 0x80 : bits === 16 ? 0x8000 : 0x8000_0000;
		const u = (val & mask) >>> 0;
		let res = u;

		switch (op & 7) {
			case 0: { // ROL
				const c = count % bits;
				res = c === 0 ? u : (((u << c) | (u >>> (bits - c))) & mask) >>> 0;
				this.setFlag(EFLAGS.CF, (res & 1) !== 0);
				if (count === 1) this.setFlag(EFLAGS.OF, (((res & sign) !== 0) !== ((res & 1) !== 0)));
				return res;
			}
			case 1: { // ROR
				const c = count % bits;
				res = c === 0 ? u : (((u >>> c) | (u << (bits - c))) & mask) >>> 0;
				this.setFlag(EFLAGS.CF, (res & sign) !== 0);
				if (count === 1) {
					const msb = (res & sign) !== 0;
					const msb2 = (res & (sign >>> 1)) !== 0;
					this.setFlag(EFLAGS.OF, msb !== msb2);
				}
				return res;
			}
			case 2: { // RCL
				const c = count % (bits + 1);
				let cf = (this.eflags & EFLAGS.CF) !== 0;
				for (let i = 0; i < c; i++) {
					const msb = (res & sign) !== 0;
					res = (((res << 1) | (cf ? 1 : 0)) & mask) >>> 0;
					cf = msb;
				}
				this.setFlag(EFLAGS.CF, cf);
				if (count === 1) this.setFlag(EFLAGS.OF, ((res & sign) !== 0) !== cf);
				return res;
			}
			case 3: { // RCR
				const c = count % (bits + 1);
				let cf = (this.eflags & EFLAGS.CF) !== 0;
				if (count === 1) this.setFlag(EFLAGS.OF, ((u & sign) !== 0) !== cf);
				for (let i = 0; i < c; i++) {
					const lsb = (res & 1) !== 0;
					res = ((res >>> 1) | (cf ? sign : 0)) >>> 0;
					cf = lsb;
				}
				this.setFlag(EFLAGS.CF, cf);
				return res;
			}
			case 4:
			case 6: { // SHL / SAL
				if (count > bits) {
					res = 0;
					this.setFlag(EFLAGS.CF, false);
				} else {
					res = ((u << count) & mask) >>> 0;
					this.setFlag(EFLAGS.CF, ((u >>> (bits - count)) & 1) !== 0);
				}
				if (count === 1) this.setFlag(EFLAGS.OF, ((res & sign) !== 0) !== ((this.eflags & EFLAGS.CF) !== 0));
				this.updateZsp(res, bits);
				return res;
			}
			case 5: { // SHR
				if (count > bits) {
					res = 0;
					this.setFlag(EFLAGS.CF, false);
				} else {
					this.setFlag(EFLAGS.CF, ((u >>> (count - 1)) & 1) !== 0);
					res = (u >>> count) >>> 0;
				}
				if (count === 1) this.setFlag(EFLAGS.OF, (u & sign) !== 0);
				this.updateZsp(res, bits);
				return res;
			}
			case 7: { // SAR
				const s = bits === 8 ? (u << 24) >> 24 : bits === 16 ? (u << 16) >> 16 : u | 0;
				if (count >= bits) {
					res = s < 0 ? mask : 0;
					this.setFlag(EFLAGS.CF, s < 0);
				} else {
					this.setFlag(EFLAGS.CF, ((s >> (count - 1)) & 1) !== 0);
					res = ((s >> count) & mask) >>> 0;
				}
				if (count === 1) this.setFlag(EFLAGS.OF, false);
				this.updateZsp(res, bits);
				return res;
			}
			default:
				return u;
		}
	}

	step(): CpuStepResult {
		if (this.halted) return STEP_HALTED;

		if (this.mem.isHleThunk(this.eip)) {
			return { kind: 'hle', thunkAddr: this.eip };
		}

		const startEip = this.eip;
		let segBase = 0;
		let op16 = false;
		let rep: 0 | 0xf2 | 0xf3 = 0;

		// Parse legacy prefixes
		let op = this.fetchU8();
		while (true) {
			if (op === 0x64) {
				segBase = this.fsBase;
				op = this.fetchU8();
			} else if (op === 0x66) {
				op16 = true;
				op = this.fetchU8();
			} else if (op === 0xf2 || op === 0xf3) {
				rep = op;
				op = this.fetchU8();
			} else if (op === 0xf0 || op === 0x26 || op === 0x2e || op === 0x36 || op === 0x3e || op === 0x65) {
				op = this.fetchU8();
			} else {
				break;
			}
		}

		this.instructionCount++;

		// Standard ALU block 0x00..0x3D (ADD, OR, ADC, SBB, AND, SUB, XOR, CMP)
		if ((op & 0xc0) === 0x00 && (op & 7) <= 5) {
			const aluIdx = (op >>> 3) & 7;
			const form = op & 7;
			if (form === 0) {
				const m = this.decodeModRm(segBase);
				const res = this.aluOp(aluIdx, this.readRm8(m), this.getReg8(m.reg), 8);
				if (aluIdx !== 7) this.writeRm8(m, res);
				return STEP_OK;
			}
			if (form === 1) {
				const m = this.decodeModRm(segBase);
				if (op16) {
					const res = this.aluOp(aluIdx, this.readRm16(m), this.getReg16(m.reg), 16);
					if (aluIdx !== 7) this.writeRm16(m, res);
				} else {
					const res = this.aluOp(aluIdx, this.readRm32(m), this.regs[m.reg], 32);
					if (aluIdx !== 7) this.writeRm32(m, res);
				}
				return STEP_OK;
			}
			if (form === 2) {
				const m = this.decodeModRm(segBase);
				const res = this.aluOp(aluIdx, this.getReg8(m.reg), this.readRm8(m), 8);
				if (aluIdx !== 7) this.setReg8(m.reg, res);
				return STEP_OK;
			}
			if (form === 3) {
				const m = this.decodeModRm(segBase);
				if (op16) {
					const res = this.aluOp(aluIdx, this.getReg16(m.reg), this.readRm16(m), 16);
					if (aluIdx !== 7) this.setReg16(m.reg, res);
				} else {
					const res = this.aluOp(aluIdx, this.regs[m.reg], this.readRm32(m), 32);
					if (aluIdx !== 7) this.regs[m.reg] = res;
				}
				return STEP_OK;
			}
			if (form === 4) {
				const imm = this.fetchU8();
				const res = this.aluOp(aluIdx, this.getReg8(0), imm, 8);
				if (aluIdx !== 7) this.setReg8(0, res);
				return STEP_OK;
			}
			if (form === 5) {
				if (op16) {
					const imm = this.fetchU16();
					const res = this.aluOp(aluIdx, this.getReg16(0), imm, 16);
					if (aluIdx !== 7) this.setReg16(0, res);
				} else {
					const imm = this.fetchU32();
					const res = this.aluOp(aluIdx, this.regs[0], imm, 32);
					if (aluIdx !== 7) this.regs[0] = res;
				}
				return STEP_OK;
			}
		}

		// INC r32 (0x40..0x47)
		if (op >= 0x40 && op <= 0x47) {
			const r = op & 7;
			if (op16) this.setReg16(r, this.aluInc(this.getReg16(r), 16));
			else this.regs[r] = this.aluInc(this.regs[r], 32);
			return STEP_OK;
		}

		// DEC r32 (0x48..0x4F)
		if (op >= 0x48 && op <= 0x4f) {
			const r = op & 7;
			if (op16) this.setReg16(r, this.aluDec(this.getReg16(r), 16));
			else this.regs[r] = this.aluDec(this.regs[r], 32);
			return STEP_OK;
		}

		// PUSH r32 / r16 (0x50..0x57)
		if (op >= 0x50 && op <= 0x57) {
			if (op16) this.push16(this.getReg16(op & 7));
			else this.push32(this.regs[op & 7]);
			return STEP_OK;
		}

		// POP r32 / r16 (0x58..0x5F)
		if (op >= 0x58 && op <= 0x5f) {
			if (op16) this.setReg16(op & 7, this.pop16());
			else this.regs[op & 7] = this.pop32();
			return STEP_OK;
		}

		// Jcc rel8 (0x70..0x7F)
		if (op >= 0x70 && op <= 0x7f) {
			const disp = this.fetchI8();
			if (this.evalCond(op & 0xf)) {
				this.eip = (this.eip + disp) >>> 0;
			}
			return STEP_OK;
		}

		// MOV r8, imm8 (0xB0..0xB7)
		if (op >= 0xb0 && op <= 0xb7) {
			this.setReg8(op & 7, this.fetchU8());
			return STEP_OK;
		}

		// MOV r32, imm32 (0xB8..0xBF)
		if (op >= 0xb8 && op <= 0xbf) {
			const r = op & 7;
			if (op16) this.setReg16(r, this.fetchU16());
			else this.regs[r] = this.fetchU32();
			return STEP_OK;
		}

		switch (op) {
			case 0x0f:
				return this.execTwoByte(segBase, op16, rep, startEip);

			case 0x27: { // DAA
				let al = this.getReg8(REG.EAX);
				const oldAl = al;
				const oldCf = (this.eflags & EFLAGS.CF) !== 0;
				this.setFlag(EFLAGS.CF, false);
				if ((al & 0x0f) > 9 || (this.eflags & EFLAGS.AF) !== 0) {
					const sum = al + 6;
					al = sum & 0xff;
					this.setFlag(EFLAGS.CF, oldCf || sum > 0xff);
					this.setFlag(EFLAGS.AF, true);
				} else {
					this.setFlag(EFLAGS.AF, false);
				}
				if (oldAl > 0x99 || oldCf) {
					al = (al + 0x60) & 0xff;
					this.setFlag(EFLAGS.CF, true);
				} else {
					this.setFlag(EFLAGS.CF, false);
				}
				this.setReg8(REG.EAX, al);
				this.updateZsp(al, 8);
				return STEP_OK;
			}

			case 0x2f: { // DAS
				let al = this.getReg8(REG.EAX);
				const oldAl = al;
				const oldCf = (this.eflags & EFLAGS.CF) !== 0;
				this.setFlag(EFLAGS.CF, false);
				if ((al & 0x0f) > 9 || (this.eflags & EFLAGS.AF) !== 0) {
					const diff = al - 6;
					al = diff & 0xff;
					this.setFlag(EFLAGS.CF, oldCf || diff < 0);
					this.setFlag(EFLAGS.AF, true);
				} else {
					this.setFlag(EFLAGS.AF, false);
				}
				if (oldAl > 0x99 || oldCf) {
					al = (al - 0x60) & 0xff;
					this.setFlag(EFLAGS.CF, true);
				}
				this.setReg8(REG.EAX, al);
				this.updateZsp(al, 8);
				return STEP_OK;
			}

			case 0x37: { // AAA
				let al = this.getReg8(REG.EAX);
				let ah = this.getReg8(4);
				if ((al & 0x0f) > 9 || (this.eflags & EFLAGS.AF) !== 0) {
					al = (al + 6) & 0x0f;
					ah = (ah + 1) & 0xff;
					this.setFlag(EFLAGS.AF, true);
					this.setFlag(EFLAGS.CF, true);
				} else {
					al &= 0x0f;
					this.setFlag(EFLAGS.AF, false);
					this.setFlag(EFLAGS.CF, false);
				}
				this.setReg8(REG.EAX, al);
				this.setReg8(4, ah);
				return STEP_OK;
			}

			case 0x3f: { // AAS
				let al = this.getReg8(REG.EAX);
				let ah = this.getReg8(4);
				if ((al & 0x0f) > 9 || (this.eflags & EFLAGS.AF) !== 0) {
					al = (al - 6) & 0x0f;
					ah = (ah - 1) & 0xff;
					this.setFlag(EFLAGS.AF, true);
					this.setFlag(EFLAGS.CF, true);
				} else {
					al &= 0x0f;
					this.setFlag(EFLAGS.AF, false);
					this.setFlag(EFLAGS.CF, false);
				}
				this.setReg8(REG.EAX, al);
				this.setReg8(4, ah);
				return STEP_OK;
			}

			case 0x06: { // PUSH ES
				if (op16) this.push16(this.segs[0]);
				else this.push32(this.segs[0]);
				return STEP_OK;
			}
			case 0x07: { // POP ES
				this.segs[0] = (op16 ? this.pop16() : this.pop32()) & 0xffff;
				return STEP_OK;
			}
			case 0x0e: { // PUSH CS
				if (op16) this.push16(this.segs[1]);
				else this.push32(this.segs[1]);
				return STEP_OK;
			}
			case 0x16: { // PUSH SS
				if (op16) this.push16(this.segs[2]);
				else this.push32(this.segs[2]);
				return STEP_OK;
			}
			case 0x17: { // POP SS
				this.segs[2] = (op16 ? this.pop16() : this.pop32()) & 0xffff;
				return STEP_OK;
			}
			case 0x1e: { // PUSH DS
				if (op16) this.push16(this.segs[3]);
				else this.push32(this.segs[3]);
				return STEP_OK;
			}
			case 0x1f: { // POP DS
				this.segs[3] = (op16 ? this.pop16() : this.pop32()) & 0xffff;
				return STEP_OK;
			}

			case 0x60: { // PUSHAD
				const origEsp = this.regs[REG.ESP];
				this.push32(this.regs[REG.EAX]);
				this.push32(this.regs[REG.ECX]);
				this.push32(this.regs[REG.EDX]);
				this.push32(this.regs[REG.EBX]);
				this.push32(origEsp);
				this.push32(this.regs[REG.EBP]);
				this.push32(this.regs[REG.ESI]);
				this.push32(this.regs[REG.EDI]);
				return STEP_OK;
			}

			case 0x61: { // POPAD
				this.regs[REG.EDI] = this.pop32();
				this.regs[REG.ESI] = this.pop32();
				this.regs[REG.EBP] = this.pop32();
				this.pop32(); // skip ESP
				this.regs[REG.EBX] = this.pop32();
				this.regs[REG.EDX] = this.pop32();
				this.regs[REG.ECX] = this.pop32();
				this.regs[REG.EAX] = this.pop32();
				return STEP_OK;
			}

			case 0x68: { // PUSH imm32 / imm16
				if (op16) this.push16(this.fetchU16());
				else this.push32(this.fetchU32());
				return STEP_OK;
			}

			case 0x69: { // IMUL r32, r/m32, imm32 (or 16-bit)
				const m = this.decodeModRm(segBase);
				if (op16) {
					const src = (this.readRm16(m) << 16) >> 16;
					const imm = (this.fetchU16() << 16) >> 16;
					const full = src * imm;
					const res = full & 0xffff;
					this.setReg16(m.reg, res);
					const ovf = full < -32768 || full > 32767;
					this.setFlag(EFLAGS.CF, ovf);
					this.setFlag(EFLAGS.OF, ovf);
				} else {
					const src = this.readRm32(m) | 0;
					const imm = this.fetchI32();
					const res = Math.imul(src, imm);
					this.regs[m.reg] = res >>> 0;
					const ovf = (src * imm) !== res;
					this.setFlag(EFLAGS.CF, ovf);
					this.setFlag(EFLAGS.OF, ovf);
				}
				return STEP_OK;
			}

			case 0x6a: { // PUSH imm8 (sign-extended)
				const imm = this.fetchI8();
				if (op16) this.push16(imm & 0xffff);
				else this.push32(imm >>> 0);
				return STEP_OK;
			}

			case 0x6b: { // IMUL r32, r/m32, imm8 (or 16-bit)
				const m = this.decodeModRm(segBase);
				if (op16) {
					const src = (this.readRm16(m) << 16) >> 16;
					const imm = this.fetchI8();
					const full = src * imm;
					const res = full & 0xffff;
					this.setReg16(m.reg, res);
					const ovf = full < -32768 || full > 32767;
					this.setFlag(EFLAGS.CF, ovf);
					this.setFlag(EFLAGS.OF, ovf);
				} else {
					const src = this.readRm32(m) | 0;
					const imm = this.fetchI8();
					const res = Math.imul(src, imm);
					this.regs[m.reg] = res >>> 0;
					const ovf = (src * imm) !== res;
					this.setFlag(EFLAGS.CF, ovf);
					this.setFlag(EFLAGS.OF, ovf);
				}
				return STEP_OK;
			}

			case 0x80:
			case 0x82: { // ALU r/m8, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				const res = this.aluOp(m.reg, this.readRm8(m), imm, 8);
				if (m.reg !== 7) this.writeRm8(m, res);
				return STEP_OK;
			}

			case 0x81: { // ALU r/m32, imm32
				const m = this.decodeModRm(segBase);
				if (op16) {
					const imm = this.fetchU16();
					const res = this.aluOp(m.reg, this.readRm16(m), imm, 16);
					if (m.reg !== 7) this.writeRm16(m, res);
				} else {
					const imm = this.fetchU32();
					const res = this.aluOp(m.reg, this.readRm32(m), imm, 32);
					if (m.reg !== 7) this.writeRm32(m, res);
				}
				return STEP_OK;
			}

			case 0x83: { // ALU r/m32, sign-extended imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchI8() >>> 0;
				if (op16) {
					const res = this.aluOp(m.reg, this.readRm16(m), imm & 0xffff, 16);
					if (m.reg !== 7) this.writeRm16(m, res);
				} else {
					const res = this.aluOp(m.reg, this.readRm32(m), imm, 32);
					if (m.reg !== 7) this.writeRm32(m, res);
				}
				return STEP_OK;
			}

			case 0x84: { // TEST r/m8, r8
				const m = this.decodeModRm(segBase);
				this.aluLogic(this.readRm8(m) & this.getReg8(m.reg), 8);
				return STEP_OK;
			}

			case 0x85: { // TEST r/m32, r32
				const m = this.decodeModRm(segBase);
				if (op16) this.aluLogic(this.readRm16(m) & this.getReg16(m.reg), 16);
				else this.aluLogic(this.readRm32(m) & this.regs[m.reg], 32);
				return STEP_OK;
			}

			case 0x86: { // XCHG r/m8, r8
				const m = this.decodeModRm(segBase);
				const a = this.readRm8(m);
				const b = this.getReg8(m.reg);
				this.writeRm8(m, b);
				this.setReg8(m.reg, a);
				return STEP_OK;
			}

			case 0x87: { // XCHG r/m32, r32 (or 16-bit)
				const m = this.decodeModRm(segBase);
				if (op16) {
					const a = this.readRm16(m);
					const b = this.getReg16(m.reg);
					this.writeRm16(m, b);
					this.setReg16(m.reg, a);
				} else {
					const a = this.readRm32(m);
					const b = this.regs[m.reg];
					this.writeRm32(m, b);
					this.regs[m.reg] = a;
				}
				return STEP_OK;
			}

			case 0x88: { // MOV r/m8, r8
				const m = this.decodeModRm(segBase);
				this.writeRm8(m, this.getReg8(m.reg));
				return STEP_OK;
			}

			case 0x89: { // MOV r/m32, r32
				const m = this.decodeModRm(segBase);
				if (op16) this.writeRm16(m, this.getReg16(m.reg));
				else this.writeRm32(m, this.regs[m.reg]);
				return STEP_OK;
			}

			case 0x8a: { // MOV r8, r/m8
				const m = this.decodeModRm(segBase);
				this.setReg8(m.reg, this.readRm8(m));
				return STEP_OK;
			}

			case 0x8b: { // MOV r32, r/m32
				const m = this.decodeModRm(segBase);
				if (op16) this.setReg16(m.reg, this.readRm16(m));
				else this.regs[m.reg] = this.readRm32(m);
				return STEP_OK;
			}

			case 0x8d: { // LEA r32, m
				const m = this.decodeModRm(0);
				this.regs[m.reg] = m.addr;
				return STEP_OK;
			}

			case 0x8f: { // POP r/m32 / r/m16
				const m = this.decodeModRm(segBase);
				if (op16) this.writeRm16(m, this.pop16());
				else this.writeRm32(m, this.pop32());
				return STEP_OK;
			}

			case 0x90: // NOP
				return STEP_OK;

			case 0x91: case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0x97: { // XCHG EAX, r32 (or 16-bit)
				const r = op & 7;
				if (op16) {
					const tmp = this.getReg16(REG.EAX);
					this.setReg16(REG.EAX, this.getReg16(r));
					this.setReg16(r, tmp);
				} else {
					const tmp = this.regs[REG.EAX];
					this.regs[REG.EAX] = this.regs[r];
					this.regs[r] = tmp;
				}
				return STEP_OK;
			}

			case 0x98: { // CWDE / CBW
				if (op16) {
					const al = (this.regs[REG.EAX] << 24) >> 24;
					this.setReg16(REG.EAX, al & 0xffff);
				} else {
					const ax = (this.regs[REG.EAX] << 16) >> 16;
					this.regs[REG.EAX] = ax >>> 0;
				}
				return STEP_OK;
			}

			case 0x99: { // CDQ / CWD
				if (op16) {
					this.setReg16(REG.EDX, (this.regs[REG.EAX] & 0x8000) !== 0 ? 0xffff : 0);
				} else {
					this.regs[REG.EDX] = (this.regs[REG.EAX] & 0x8000_0000) !== 0 ? 0xffff_ffff : 0;
				}
				return STEP_OK;
			}

			case 0x9b: // WAIT / FWAIT
				return STEP_OK;

			case 0x9c: // PUSHFD / PUSHF
				if (op16) this.push16(this.eflags & 0xffff);
				else this.push32(this.eflags);
				return STEP_OK;

			case 0x9d: // POPFD / POPF
				if (op16) {
					this.eflags = (this.eflags & 0xffff_0000) | (this.pop16() & 0x0dd5) | 0x0000_0202;
				} else {
					this.eflags = (this.pop32() & 0x0025_0dd5) | 0x0000_0202;
				}
				return STEP_OK;

			case 0x9e: { // SAHF
				const ah = this.getReg8(4);
				this.eflags = (this.eflags & ~0xd5) | (ah & 0xd5) | 0x02;
				return STEP_OK;
			}

			case 0x9f: { // LAHF
				this.setReg8(4, (this.eflags & 0xd5) | 0x02);
				return STEP_OK;
			}

			case 0xa0: { // MOV AL, [moffs32]
				const addr = (this.fetchU32() + segBase) >>> 0;
				this.setReg8(REG.EAX, this.mem.readU8(addr));
				return STEP_OK;
			}

			case 0xa1: { // MOV EAX, [moffs32]
				const addr = (this.fetchU32() + segBase) >>> 0;
				if (op16) this.setReg16(REG.EAX, this.mem.readU16(addr));
				else this.regs[REG.EAX] = this.mem.readU32(addr);
				return STEP_OK;
			}

			case 0xa2: { // MOV [moffs32], AL
				const addr = (this.fetchU32() + segBase) >>> 0;
				this.mem.writeU8(addr, this.getReg8(REG.EAX));
				return STEP_OK;
			}

			case 0xa3: { // MOV [moffs32], EAX
				const addr = (this.fetchU32() + segBase) >>> 0;
				if (op16) this.mem.writeU16(addr, this.getReg16(REG.EAX));
				else this.mem.writeU32(addr, this.regs[REG.EAX]);
				return STEP_OK;
			}

			case 0xa4: // MOVSB
			case 0xa5: // MOVSD
			case 0xaa: // STOSB
			case 0xab: // STOSD
			case 0xac: // LODSB
			case 0xad: // LODSD
			case 0xa6: // CMPSB
			case 0xa7: // CMPSD
			case 0xae: // SCASB
			case 0xaf: // SCASD
				return this.execStringOp(op, op16, rep);

			case 0xa8: { // TEST AL, imm8
				this.aluLogic(this.getReg8(REG.EAX) & this.fetchU8(), 8);
				return STEP_OK;
			}

			case 0xa9: { // TEST EAX, imm32
				if (op16) this.aluLogic(this.getReg16(REG.EAX) & this.fetchU16(), 16);
				else this.aluLogic(this.regs[REG.EAX] & this.fetchU32(), 32);
				return STEP_OK;
			}

			case 0xc0: { // Shift r/m8, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				this.writeRm8(m, this.shiftOp(m.reg, this.readRm8(m), imm, 8));
				return STEP_OK;
			}

			case 0xc1: { // Shift r/m32, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				if (op16) this.writeRm16(m, this.shiftOp(m.reg, this.readRm16(m), imm, 16));
				else this.writeRm32(m, this.shiftOp(m.reg, this.readRm32(m), imm, 32));
				return STEP_OK;
			}

			case 0xc2: { // RET imm16 (stdcall)
				const imm = this.fetchU16();
				const retAddr = this.pop32();
				this.regs[REG.ESP] = (this.regs[REG.ESP] + imm) >>> 0;
				this.eip = retAddr;
				return STEP_OK;
			}

			case 0xc3: { // RET
				this.eip = this.pop32();
				return STEP_OK;
			}

			case 0xc6: { // MOV r/m8, imm8
				const m = this.decodeModRm(segBase);
				this.writeRm8(m, this.fetchU8());
				return STEP_OK;
			}

			case 0xc7: { // MOV r/m32, imm32
				const m = this.decodeModRm(segBase);
				if (op16) this.writeRm16(m, this.fetchU16());
				else this.writeRm32(m, this.fetchU32());
				return STEP_OK;
			}

			case 0xc8: { // ENTER imm16, imm8
				const allocSize = this.fetchU16();
				const nesting = this.fetchU8() & 31;
				this.push32(this.regs[REG.EBP]);
				const frameTemp = this.regs[REG.ESP];
				if (nesting > 0) {
					for (let i = 1; i < nesting; i++) {
						const ptr = (this.regs[REG.EBP] - i * 4) >>> 0;
						this.push32(this.mem.readU32(ptr));
					}
					this.push32(frameTemp);
				}
				this.regs[REG.EBP] = frameTemp;
				this.regs[REG.ESP] = (this.regs[REG.ESP] - allocSize) >>> 0;
				return STEP_OK;
			}

			case 0xc9: { // LEAVE
				this.regs[REG.ESP] = this.regs[REG.EBP];
				this.regs[REG.EBP] = this.pop32();
				return STEP_OK;
			}

			case 0xcc: // INT3
				return { kind: 'int3', eip: startEip };

			case 0xd0: { // Shift r/m8, 1
				const m = this.decodeModRm(segBase);
				this.writeRm8(m, this.shiftOp(m.reg, this.readRm8(m), 1, 8));
				return STEP_OK;
			}

			case 0xd1: { // Shift r/m32, 1
				const m = this.decodeModRm(segBase);
				if (op16) this.writeRm16(m, this.shiftOp(m.reg, this.readRm16(m), 1, 16));
				else this.writeRm32(m, this.shiftOp(m.reg, this.readRm32(m), 1, 32));
				return STEP_OK;
			}

			case 0xd2: { // Shift r/m8, CL
				const m = this.decodeModRm(segBase);
				this.writeRm8(m, this.shiftOp(m.reg, this.readRm8(m), this.regs[REG.ECX] & 0xff, 8));
				return STEP_OK;
			}

			case 0xd3: { // Shift r/m32, CL
				const m = this.decodeModRm(segBase);
				const cl = this.regs[REG.ECX] & 0xff;
				if (op16) this.writeRm16(m, this.shiftOp(m.reg, this.readRm16(m), cl, 16));
				else this.writeRm32(m, this.shiftOp(m.reg, this.readRm32(m), cl, 32));
				return STEP_OK;
			}

			case 0xd4: { // AAM imm8
				const base = this.fetchU8();
				if (base === 0) throw new X86DecodeError('AAM division by zero', startEip, op);
				const al = this.getReg8(REG.EAX);
				this.setReg8(4, Math.trunc(al / base) & 0xff);
				const newAl = (al % base) & 0xff;
				this.setReg8(REG.EAX, newAl);
				this.updateZsp(newAl, 8);
				return STEP_OK;
			}

			case 0xd5: { // AAD imm8
				const base = this.fetchU8();
				const al = this.getReg8(REG.EAX);
				const ah = this.getReg8(4);
				const res = (al + ah * base) & 0xff;
				this.setReg8(REG.EAX, res);
				this.setReg8(4, 0);
				this.updateZsp(res, 8);
				return STEP_OK;
			}

			case 0xd7: { // XLATB
				const addr = (this.regs[REG.EBX] + this.getReg8(REG.EAX) + segBase) >>> 0;
				this.setReg8(REG.EAX, this.mem.readU8(addr));
				return STEP_OK;
			}

			case 0xd8:
			case 0xd9:
			case 0xda:
			case 0xdb:
			case 0xdc:
			case 0xdd:
			case 0xde:
			case 0xdf:
				return this.execFpu(op, segBase, startEip);

			case 0xe0: { // LOOPNE rel8
				const disp = this.fetchI8();
				const nextEcx = (this.regs[REG.ECX] - 1) >>> 0;
				this.regs[REG.ECX] = nextEcx;
				if (nextEcx !== 0 && (this.eflags & EFLAGS.ZF) === 0) {
					this.eip = (this.eip + disp) >>> 0;
				}
				return STEP_OK;
			}

			case 0xe1: { // LOOPE rel8
				const disp = this.fetchI8();
				const nextEcx = (this.regs[REG.ECX] - 1) >>> 0;
				this.regs[REG.ECX] = nextEcx;
				if (nextEcx !== 0 && (this.eflags & EFLAGS.ZF) !== 0) {
					this.eip = (this.eip + disp) >>> 0;
				}
				return STEP_OK;
			}

			case 0xe2: { // LOOP rel8
				const disp = this.fetchI8();
				const nextEcx = (this.regs[REG.ECX] - 1) >>> 0;
				this.regs[REG.ECX] = nextEcx;
				if (nextEcx !== 0) {
					this.eip = (this.eip + disp) >>> 0;
				}
				return STEP_OK;
			}

			case 0xe3: { // JECXZ / JCXZ rel8
				const disp = this.fetchI8();
				const cnt = op16 ? this.getReg16(REG.ECX) : this.regs[REG.ECX];
				if (cnt === 0) {
					this.eip = (this.eip + disp) >>> 0;
				}
				return STEP_OK;
			}

			case 0xe8: { // CALL rel32
				const disp = this.fetchI32();
				this.push32(this.eip);
				this.eip = (this.eip + disp) >>> 0;
				return STEP_OK;
			}

			case 0xe9: { // JMP rel32
				const disp = this.fetchI32();
				this.eip = (this.eip + disp) >>> 0;
				return STEP_OK;
			}

			case 0xeb: { // JMP rel8
				const disp = this.fetchI8();
				this.eip = (this.eip + disp) >>> 0;
				return STEP_OK;
			}

			case 0xf5: // CMC
				this.eflags ^= EFLAGS.CF;
				return STEP_OK;

			case 0xf6: { // Group 3 (8-bit)
				const m = this.decodeModRm(segBase);
				const v = this.readRm8(m);
				switch (m.reg) {
					case 0:
					case 1:
						this.aluLogic(v & this.fetchU8(), 8);
						return STEP_OK;
					case 2: // NOT
						this.writeRm8(m, (~v) & 0xff);
						return STEP_OK;
					case 3: // NEG
						this.writeRm8(m, this.aluSub(0, v, 0, 8));
						this.setFlag(EFLAGS.CF, v !== 0);
						return STEP_OK;
					case 4: { // MUL r/m8 -> AX = AL * r/m8
						const res = (this.getReg8(REG.EAX) * v) & 0xffff;
						this.setReg16(REG.EAX, res);
						const ovf = (res & 0xff00) !== 0;
						this.setFlag(EFLAGS.CF, ovf);
						this.setFlag(EFLAGS.OF, ovf);
						return STEP_OK;
					}
					case 5: { // IMUL r/m8 -> AX = signed AL * signed r/m8
						const a = (this.getReg8(REG.EAX) << 24) >> 24;
						const b = (v << 24) >> 24;
						const res = a * b;
						this.setReg16(REG.EAX, res & 0xffff);
						const ovf = res < -128 || res > 127;
						this.setFlag(EFLAGS.CF, ovf);
						this.setFlag(EFLAGS.OF, ovf);
						return STEP_OK;
					}
					case 6: { // DIV r/m8
						if (v === 0) throw new X86DecodeError('Division by zero', startEip, op);
						const ax = this.getReg16(REG.EAX);
						const q = Math.trunc(ax / v) & 0xff;
						const r = (ax % v) & 0xff;
						this.setReg8(REG.EAX, q);
						this.setReg8(4, r); // AH
						return STEP_OK;
					}
					case 7: { // IDIV r/m8
						const d = (v << 24) >> 24;
						if (d === 0) throw new X86DecodeError('Signed division by zero', startEip, op);
						const ax = (this.getReg16(REG.EAX) << 16) >> 16;
						const q = Math.trunc(ax / d) & 0xff;
						const r = (ax % d) & 0xff;
						this.setReg8(REG.EAX, q);
						this.setReg8(4, r); // AH
						return STEP_OK;
					}
				}
				break;
			}

			case 0xf7: { // Group 3 (16-bit / 32-bit)
				const m = this.decodeModRm(segBase);
				if (op16) {
					const v = this.readRm16(m);
					switch (m.reg) {
						case 0:
						case 1:
							this.aluLogic(v & this.fetchU16(), 16);
							return STEP_OK;
						case 2: // NOT
							this.writeRm16(m, (~v) & 0xffff);
							return STEP_OK;
						case 3: // NEG
							this.writeRm16(m, this.aluSub(0, v, 0, 16));
							this.setFlag(EFLAGS.CF, v !== 0);
							return STEP_OK;
						case 4: { // MUL r/m16 -> DX:AX
							const full = (this.getReg16(REG.EAX) * v) >>> 0;
							this.setReg16(REG.EAX, full & 0xffff);
							this.setReg16(REG.EDX, (full >>> 16) & 0xffff);
							const ovf = (full >>> 16) !== 0;
							this.setFlag(EFLAGS.CF, ovf);
							this.setFlag(EFLAGS.OF, ovf);
							return STEP_OK;
						}
						case 5: { // IMUL r/m16 -> DX:AX
							const a = (this.getReg16(REG.EAX) << 16) >> 16;
							const b = (v << 16) >> 16;
							const full = a * b;
							this.setReg16(REG.EAX, full & 0xffff);
							this.setReg16(REG.EDX, (full >> 16) & 0xffff);
							const ovf = full < -32768 || full > 32767;
							this.setFlag(EFLAGS.CF, ovf);
							this.setFlag(EFLAGS.OF, ovf);
							return STEP_OK;
						}
						case 6: { // DIV r/m16 -> AX = q, DX = r
							if (v === 0) throw new X86DecodeError('Division by zero', startEip, op);
							const num = ((this.getReg16(REG.EDX) << 16) | this.getReg16(REG.EAX)) >>> 0;
							const q = Math.trunc(num / v) & 0xffff;
							const r = (num % v) & 0xffff;
							this.setReg16(REG.EAX, q);
							this.setReg16(REG.EDX, r);
							return STEP_OK;
						}
						case 7: { // IDIV r/m16 -> AX = q, DX = r
							const d = (v << 16) >> 16;
							if (d === 0) throw new X86DecodeError('Signed division by zero', startEip, op);
							const num = ((this.getReg16(REG.EDX) << 16) | this.getReg16(REG.EAX)) | 0;
							const q = Math.trunc(num / d) & 0xffff;
							const r = (num % d) & 0xffff;
							this.setReg16(REG.EAX, q);
							this.setReg16(REG.EDX, r);
							return STEP_OK;
						}
					}
					break;
				}
				const v = this.readRm32(m);
				switch (m.reg) {
					case 0:
					case 1:
						this.aluLogic(v & this.fetchU32(), 32);
						return STEP_OK;
					case 2: // NOT
						this.writeRm32(m, (~v) >>> 0);
						return STEP_OK;
					case 3: // NEG
						this.writeRm32(m, this.aluSub(0, v, 0, 32));
						this.setFlag(EFLAGS.CF, v !== 0);
						return STEP_OK;
					case 4: { // MUL r/m32 -> EDX:EAX
						const a = this.regs[REG.EAX] >>> 0;
						const b = v >>> 0;
						const aLo = a & 0xffff;
						const aHi = a >>> 16;
						const bLo = b & 0xffff;
						const bHi = b >>> 16;
						const p0 = aLo * bLo;
						const p1 = aLo * bHi;
						const p2 = aHi * bLo;
						const p3 = aHi * bHi;
						const mid = (p0 >>> 16) + (p1 & 0xffff) + (p2 & 0xffff);
						const lo = ((p0 & 0xffff) | ((mid & 0xffff) << 16)) >>> 0;
						const hi = (p3 + (p1 >>> 16) + (p2 >>> 16) + (mid >>> 16)) >>> 0;
						this.regs[REG.EAX] = lo;
						this.regs[REG.EDX] = hi;
						const ovf = hi !== 0;
						this.setFlag(EFLAGS.CF, ovf);
						this.setFlag(EFLAGS.OF, ovf);
						return STEP_OK;
					}
					case 5: { // IMUL r/m32 -> EDX:EAX
						const a = this.regs[REG.EAX] >>> 0;
						const b = v >>> 0;
						const aLo = a & 0xffff;
						const aHi = a >>> 16;
						const bLo = b & 0xffff;
						const bHi = b >>> 16;
						const p0 = aLo * bLo;
						const p1 = aLo * bHi;
						const p2 = aHi * bLo;
						const p3 = aHi * bHi;
						const mid = (p0 >>> 16) + (p1 & 0xffff) + (p2 & 0xffff);
						const lo = ((p0 & 0xffff) | ((mid & 0xffff) << 16)) >>> 0;
						let hi = (p3 + (p1 >>> 16) + (p2 >>> 16) + (mid >>> 16)) >>> 0;
						if ((a & 0x8000_0000) !== 0) hi = (hi - b) >>> 0;
						if ((b & 0x8000_0000) !== 0) hi = (hi - a) >>> 0;
						this.regs[REG.EAX] = lo;
						this.regs[REG.EDX] = hi;
						const ovf = (hi | 0) !== ((lo | 0) >> 31);
						this.setFlag(EFLAGS.CF, ovf);
						this.setFlag(EFLAGS.OF, ovf);
						return STEP_OK;
					}
					case 6: { // DIV r/m32 -> EAX = q, EDX = r
						if (v === 0) throw new X86DecodeError('Division by zero', startEip, op);
						const lo = this.regs[REG.EAX] >>> 0;
						const hi = this.regs[REG.EDX] >>> 0;
						if (hi === 0) {
							this.regs[REG.EAX] = (lo / v) >>> 0;
							this.regs[REG.EDX] = (lo % v) >>> 0;
						} else if (hi < 0x20_0000) {
							const num = hi * 4294967296 + lo;
							this.regs[REG.EAX] = Math.trunc(num / v) >>> 0;
							this.regs[REG.EDX] = (num % v) >>> 0;
						} else {
							const num = (BigInt(hi) << 32n) | BigInt(lo);
							const den = BigInt(v);
							this.regs[REG.EAX] = Number((num / den) & 0xffff_ffffn);
							this.regs[REG.EDX] = Number((num % den) & 0xffff_ffffn);
						}
						return STEP_OK;
					}
					case 7: { // IDIV r/m32 -> EAX = q, EDX = r
						const d = v | 0;
						if (d === 0) throw new X86DecodeError('Signed division by zero', startEip, op);
						const lo = this.regs[REG.EAX] >>> 0;
						const hi = this.regs[REG.EDX] | 0;
						const sLo = lo | 0;
						if (hi === (sLo >> 31)) {
							this.regs[REG.EAX] = Math.trunc(sLo / d) >>> 0;
							this.regs[REG.EDX] = (sLo % d) >>> 0;
						} else if (hi >= -0x1f_ffff && hi < 0x20_0000) {
							const num = hi * 4294967296 + lo;
							this.regs[REG.EAX] = Math.trunc(num / d) >>> 0;
							this.regs[REG.EDX] = (num % d) >>> 0;
						} else {
							const den = BigInt(d);
							const num = (BigInt(hi) << 32n) | BigInt(lo);
							this.regs[REG.EAX] = Number(BigInt.asUintN(32, num / den));
							this.regs[REG.EDX] = Number(BigInt.asUintN(32, num % den));
						}
						return STEP_OK;
					}
				}
				break;
			}

			case 0xf8: // CLC
				this.setFlag(EFLAGS.CF, false);
				return STEP_OK;

			case 0xf9: // STC
				this.setFlag(EFLAGS.CF, true);
				return STEP_OK;

			case 0xfa: // CLI (user-mode no-op)
			case 0xfb: // STI (user-mode no-op)
				return STEP_OK;

			case 0xfc: // CLD
				this.setFlag(EFLAGS.DF, false);
				return STEP_OK;

			case 0xfd: // STD
				this.setFlag(EFLAGS.DF, true);
				return STEP_OK;

			case 0xfe: { // Group 4 (8-bit INC/DEC)
				const m = this.decodeModRm(segBase);
				if (m.reg === 0) {
					this.writeRm8(m, this.aluInc(this.readRm8(m), 8));
					return STEP_OK;
				}
				if (m.reg === 1) {
					this.writeRm8(m, this.aluDec(this.readRm8(m), 8));
					return STEP_OK;
				}
				break;
			}

			case 0xff: { // Group 5 (INC, DEC, CALL r/m32, JMP r/m32, PUSH r/m32)
				const m = this.decodeModRm(segBase);
				switch (m.reg) {
					case 0: // INC r/m
						if (op16) this.writeRm16(m, this.aluInc(this.readRm16(m), 16));
						else this.writeRm32(m, this.aluInc(this.readRm32(m), 32));
						return STEP_OK;
					case 1: // DEC r/m
						if (op16) this.writeRm16(m, this.aluDec(this.readRm16(m), 16));
						else this.writeRm32(m, this.aluDec(this.readRm32(m), 32));
						return STEP_OK;
					case 2: { // CALL r/m32 (used for indirect IAT calls CALL [imm32])
						const target = this.readRm32(m);
						this.push32(this.eip);
						this.eip = target;
						return STEP_OK;
					}
					case 4: { // JMP r/m32 (used for IAT thunks JMP [imm32])
						this.eip = this.readRm32(m);
						return STEP_OK;
					}
					case 6: // PUSH r/m
						if (op16) this.push16(this.readRm16(m));
						else this.push32(this.readRm32(m));
						return STEP_OK;
				}
				break;
			}
		}

		throw new X86DecodeError('Unsupported x86 opcode', startEip, op);
	}

	private execBitTest(opKind: 0 | 1 | 2 | 3, m: ModRmDecoded, rawBit: number, isImm: boolean, op16: boolean): void {
		// opKind: 0=BT, 1=BTS, 2=BTR, 3=BTC
		const bits = op16 ? 16 : 32;
		const bitMask = bits - 1;

		if (!m.isMem) {
			const pos = rawBit & bitMask;
			const val = op16 ? this.getReg16(m.rm) : this.regs[m.rm];
			const bit = ((val >>> pos) & 1) !== 0;
			this.setFlag(EFLAGS.CF, bit);
			if (opKind === 1) {
				const next = (val | (1 << pos)) >>> 0;
				if (op16) this.setReg16(m.rm, next);
				else this.regs[m.rm] = next;
			} else if (opKind === 2) {
				const next = (val & ~(1 << pos)) >>> 0;
				if (op16) this.setReg16(m.rm, next);
				else this.regs[m.rm] = next;
			} else if (opKind === 3) {
				const next = (val ^ (1 << pos)) >>> 0;
				if (op16) this.setReg16(m.rm, next);
				else this.regs[m.rm] = next;
			}
			return;
		}

		let byteAddr: number;
		let bitInByte: number;
		if (isImm) {
			const pos = rawBit & bitMask;
			byteAddr = (m.addr + (pos >>> 3)) >>> 0;
			bitInByte = pos & 7;
		} else {
			const signedBit = op16 ? (rawBit << 16) >> 16 : rawBit | 0;
			const byteOffset = Math.floor(signedBit / 8);
			byteAddr = (m.addr + byteOffset) >>> 0;
			bitInByte = signedBit - byteOffset * 8;
		}
		const b = this.mem.readU8(byteAddr);
		const bit = ((b >>> bitInByte) & 1) !== 0;
		this.setFlag(EFLAGS.CF, bit);
		if (opKind === 1) this.mem.writeU8(byteAddr, b | (1 << bitInByte));
		else if (opKind === 2) this.mem.writeU8(byteAddr, b & ~(1 << bitInByte));
		else if (opKind === 3) this.mem.writeU8(byteAddr, b ^ (1 << bitInByte));
	}

	private execDoubleShift(isRight: boolean, m: ModRmDecoded, regVal: number, rawCount: number, op16: boolean): void {
		const bits = op16 ? 16 : 32;
		const count = (rawCount & 31) % (op16 ? 32 : 32);
		if (count === 0) return;

		const mask = op16 ? 0xffff : 0xffff_ffff;
		const sign = op16 ? 0x8000 : 0x8000_0000;
		const dst = op16 ? this.readRm16(m) : this.readRm32(m);
		const src = (regVal & mask) >>> 0;

		if (count >= bits) {
			// 16-bit operand with count 16..31: shift through src
			const rem = count - bits;
			let res: number;
			let cf: boolean;
			if (isRight) {
				cf = rem === 0 ? ((dst >>> (bits - 1)) & 1) !== 0 : ((src >>> (rem - 1)) & 1) !== 0;
				res = (src >>> rem) & mask;
			} else {
				cf = rem === 0 ? (dst & 1) !== 0 : ((src >>> (bits - rem)) & 1) !== 0;
				res = (src << rem) & mask;
			}
			this.setFlag(EFLAGS.CF, cf);
			this.updateZsp(res, bits);
			if (op16) this.writeRm16(m, res);
			else this.writeRm32(m, res);
			return;
		}

		let res: number;
		let cf: boolean;
		if (isRight) {
			cf = ((dst >>> (count - 1)) & 1) !== 0;
			res = (((dst >>> count) | (src << (bits - count))) & mask) >>> 0;
			if (count === 1) {
				this.setFlag(EFLAGS.OF, ((res & sign) !== 0) !== ((dst & sign) !== 0));
			}
		} else {
			cf = ((dst >>> (bits - count)) & 1) !== 0;
			res = (((dst << count) | (src >>> (bits - count))) & mask) >>> 0;
			if (count === 1) {
				this.setFlag(EFLAGS.OF, ((res & sign) !== 0) !== cf);
			}
		}
		this.setFlag(EFLAGS.CF, cf);
		this.updateZsp(res, bits);
		if (op16) this.writeRm16(m, res);
		else this.writeRm32(m, res);
	}

	private readXmm128(m: ModRmDecoded, out: Uint32Array): void {
		if (m.isMem) {
			out[0] = this.mem.readU32(m.addr);
			out[1] = this.mem.readU32((m.addr + 4) >>> 0);
			out[2] = this.mem.readU32((m.addr + 8) >>> 0);
			out[3] = this.mem.readU32((m.addr + 12) >>> 0);
		} else {
			const off = m.rm * 4;
			out[0] = this.xmmU32[off];
			out[1] = this.xmmU32[off + 1];
			out[2] = this.xmmU32[off + 2];
			out[3] = this.xmmU32[off + 3];
		}
	}

	private writeXmm128(m: ModRmDecoded, srcReg: number): void {
		const off = srcReg * 4;
		if (m.isMem) {
			this.mem.writeU32(m.addr, this.xmmU32[off]);
			this.mem.writeU32((m.addr + 4) >>> 0, this.xmmU32[off + 1]);
			this.mem.writeU32((m.addr + 8) >>> 0, this.xmmU32[off + 2]);
			this.mem.writeU32((m.addr + 12) >>> 0, this.xmmU32[off + 3]);
		} else {
			const dst = m.rm * 4;
			this.xmmU32[dst] = this.xmmU32[off];
			this.xmmU32[dst + 1] = this.xmmU32[off + 1];
			this.xmmU32[dst + 2] = this.xmmU32[off + 2];
			this.xmmU32[dst + 3] = this.xmmU32[off + 3];
		}
	}

	private sseArithOp(op2: number, a: number, b: number): number {
		if (op2 === 0x58) return a + b;
		if (op2 === 0x59) return a * b;
		if (op2 === 0x5c) return a - b;
		// x86 MIN/MAX return the second operand when either input is NaN or both are +/-0.0.
		if (op2 === 0x5d) return a < b ? a : b;
		if (op2 === 0x5f) return a > b ? a : b;
		return a / b;
	}

	private execTwoByte(segBase: number, op16: boolean, rep: 0 | 0xf2 | 0xf3, startEip: number): CpuStepResult {
		const op2 = this.fetchU8();

		// CMOVcc r32/r16, r/m (0x0F 0x40..0x4F)
		if (op2 >= 0x40 && op2 <= 0x4f) {
			const m = this.decodeModRm(segBase);
			if (op16) {
				const val = this.readRm16(m);
				if (this.evalCond(op2 & 0xf)) this.setReg16(m.reg, val);
			} else {
				const val = this.readRm32(m);
				if (this.evalCond(op2 & 0xf)) this.regs[m.reg] = val;
			}
			return STEP_OK;
		}

		// Jcc rel32 (0x0F 0x80..0x8F)
		if (op2 >= 0x80 && op2 <= 0x8f) {
			const disp = this.fetchI32();
			if (this.evalCond(op2 & 0xf)) {
				this.eip = (this.eip + disp) >>> 0;
			}
			return STEP_OK;
		}

		// SETcc r/m8 (0x0F 0x90..0x9F)
		if (op2 >= 0x90 && op2 <= 0x9f) {
			const m = this.decodeModRm(segBase);
			this.writeRm8(m, this.evalCond(op2 & 0xf) ? 1 : 0);
			return STEP_OK;
		}

		// BSWAP r32 (0x0F 0xC8..0xCF)
		if (op2 >= 0xc8 && op2 <= 0xcf) {
			const r = op2 & 7;
			const v = this.regs[r];
			this.regs[r] = (
				((v & 0xff) << 24) |
				((v & 0xff00) << 8) |
				((v >>> 8) & 0xff00) |
				((v >>> 24) & 0xff)
			) >>> 0;
			return STEP_OK;
		}

		switch (op2) {
			// --- Core SSE / SSE2 ---
			case 0x10: { // MOVSS / MOVSD / MOVUPS / MOVUPD xmm, xmm/m
				const m = this.decodeModRm(segBase);
				const dst4 = m.reg * 4;
				const dst2 = m.reg * 2;
				if (rep === 0xf3) { // MOVSS
					if (m.isMem) {
						this.xmmF32[dst4] = this.mem.readF32(m.addr);
						this.xmmU32[dst4 + 1] = 0;
						this.xmmU32[dst4 + 2] = 0;
						this.xmmU32[dst4 + 3] = 0;
					} else {
						this.xmmF32[dst4] = this.xmmF32[m.rm * 4];
					}
				} else if (rep === 0xf2) { // MOVSD
					if (m.isMem) {
						this.xmmF64[dst2] = this.mem.readF64(m.addr);
						this.xmmF64[dst2 + 1] = 0;
					} else {
						this.xmmF64[dst2] = this.xmmF64[m.rm * 2];
					}
				} else { // MOVUPS / MOVUPD
					this.readXmm128(m, this.xmmTmpU32);
					this.xmmU32.set(this.xmmTmpU32, dst4);
				}
				return STEP_OK;
			}

			case 0x11: { // MOVSS / MOVSD / MOVUPS / MOVUPD xmm/m, xmm
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) { // MOVSS
					const val = this.xmmF32[m.reg * 4];
					if (m.isMem) this.mem.writeF32(m.addr, val);
					else this.xmmF32[m.rm * 4] = val;
				} else if (rep === 0xf2) { // MOVSD
					const val = this.xmmF64[m.reg * 2];
					if (m.isMem) this.mem.writeF64(m.addr, val);
					else this.xmmF64[m.rm * 2] = val;
				} else { // MOVUPS / MOVUPD
					this.writeXmm128(m, m.reg);
				}
				return STEP_OK;
			}

			case 0x12: { // MOVLPS / MOVLPD / MOVHLPS / MOVDDUP (F2) / MOVSLDUP (F3)
				const m = this.decodeModRm(segBase);
				const dst4 = m.reg * 4;
				if (rep === 0xf2) { // MOVDDUP xmm1, xmm2/m64
					const lo0 = m.isMem ? this.mem.readU32(m.addr) : this.xmmU32[m.rm * 4];
					const lo1 = m.isMem ? this.mem.readU32((m.addr + 4) >>> 0) : this.xmmU32[m.rm * 4 + 1];
					this.xmmU32[dst4] = lo0;
					this.xmmU32[dst4 + 1] = lo1;
					this.xmmU32[dst4 + 2] = lo0;
					this.xmmU32[dst4 + 3] = lo1;
				} else if (rep === 0xf3) { // MOVSLDUP xmm1, xmm2/m128
					this.readXmm128(m, this.xmmTmpU32);
					const d0 = this.xmmTmpU32[0];
					const d2 = this.xmmTmpU32[2];
					this.xmmU32[dst4] = d0;
					this.xmmU32[dst4 + 1] = d0;
					this.xmmU32[dst4 + 2] = d2;
					this.xmmU32[dst4 + 3] = d2;
				} else if (op16) { // MOVLPD xmm1, m64
					const lo0 = m.isMem ? this.mem.readU32(m.addr) : this.xmmU32[m.rm * 4];
					const lo1 = m.isMem ? this.mem.readU32((m.addr + 4) >>> 0) : this.xmmU32[m.rm * 4 + 1];
					this.xmmU32[dst4] = lo0;
					this.xmmU32[dst4 + 1] = lo1;
				} else if (m.isMem) { // MOVLPS xmm1, m64
					this.xmmU32[dst4] = this.mem.readU32(m.addr);
					this.xmmU32[dst4 + 1] = this.mem.readU32((m.addr + 4) >>> 0);
				} else { // MOVHLPS xmm1, xmm2
					const src4 = m.rm * 4;
					const hi0 = this.xmmU32[src4 + 2];
					const hi1 = this.xmmU32[src4 + 3];
					this.xmmU32[dst4] = hi0;
					this.xmmU32[dst4 + 1] = hi1;
				}
				return STEP_OK;
			}

			case 0x13: { // MOVLPS / MOVLPD m64, xmm
				const m = this.decodeModRm(segBase);
				const src4 = m.reg * 4;
				if (m.isMem) {
					this.mem.writeU32(m.addr, this.xmmU32[src4]);
					this.mem.writeU32((m.addr + 4) >>> 0, this.xmmU32[src4 + 1]);
				} else {
					const dst4 = m.rm * 4;
					this.xmmU32[dst4] = this.xmmU32[src4];
					this.xmmU32[dst4 + 1] = this.xmmU32[src4 + 1];
				}
				return STEP_OK;
			}

			case 0x14: { // UNPCKLPS / UNPCKLPD xmm1, xmm2/m128
				const m = this.decodeModRm(segBase);
				const dst4 = m.reg * 4;
				this.readXmm128(m, this.xmmTmpU32);
				if (op16) { // UNPCKLPD
					this.xmmU32[dst4 + 2] = this.xmmTmpU32[0];
					this.xmmU32[dst4 + 3] = this.xmmTmpU32[1];
				} else { // UNPCKLPS
					const a0 = this.xmmU32[dst4];
					const a1 = this.xmmU32[dst4 + 1];
					this.xmmU32[dst4] = a0;
					this.xmmU32[dst4 + 1] = this.xmmTmpU32[0];
					this.xmmU32[dst4 + 2] = a1;
					this.xmmU32[dst4 + 3] = this.xmmTmpU32[1];
				}
				return STEP_OK;
			}

			case 0x15: { // UNPCKHPS / UNPCKHPD xmm1, xmm2/m128
				const m = this.decodeModRm(segBase);
				const dst4 = m.reg * 4;
				this.readXmm128(m, this.xmmTmpU32);
				if (op16) { // UNPCKHPD
					const a2 = this.xmmU32[dst4 + 2];
					const a3 = this.xmmU32[dst4 + 3];
					this.xmmU32[dst4] = a2;
					this.xmmU32[dst4 + 1] = a3;
					this.xmmU32[dst4 + 2] = this.xmmTmpU32[2];
					this.xmmU32[dst4 + 3] = this.xmmTmpU32[3];
				} else { // UNPCKHPS
					const a2 = this.xmmU32[dst4 + 2];
					const a3 = this.xmmU32[dst4 + 3];
					this.xmmU32[dst4] = a2;
					this.xmmU32[dst4 + 1] = this.xmmTmpU32[2];
					this.xmmU32[dst4 + 2] = a3;
					this.xmmU32[dst4 + 3] = this.xmmTmpU32[3];
				}
				return STEP_OK;
			}

			case 0x16: { // MOVHPS / MOVHPD / MOVLHPS / MOVSHDUP (F3)
				const m = this.decodeModRm(segBase);
				const dst4 = m.reg * 4;
				if (rep === 0xf3) { // MOVSHDUP xmm1, xmm2/m128
					this.readXmm128(m, this.xmmTmpU32);
					const d1 = this.xmmTmpU32[1];
					const d3 = this.xmmTmpU32[3];
					this.xmmU32[dst4] = d1;
					this.xmmU32[dst4 + 1] = d1;
					this.xmmU32[dst4 + 2] = d3;
					this.xmmU32[dst4 + 3] = d3;
				} else if (m.isMem) { // MOVHPS / MOVHPD xmm1, m64
					this.xmmU32[dst4 + 2] = this.mem.readU32(m.addr);
					this.xmmU32[dst4 + 3] = this.mem.readU32((m.addr + 4) >>> 0);
				} else { // MOVLHPS xmm1, xmm2
					const src4 = m.rm * 4;
					const lo0 = this.xmmU32[src4];
					const lo1 = this.xmmU32[src4 + 1];
					this.xmmU32[dst4 + 2] = lo0;
					this.xmmU32[dst4 + 3] = lo1;
				}
				return STEP_OK;
			}

			case 0x17: { // MOVHPS / MOVHPD m64, xmm
				const m = this.decodeModRm(segBase);
				const src4 = m.reg * 4;
				if (m.isMem) {
					this.mem.writeU32(m.addr, this.xmmU32[src4 + 2]);
					this.mem.writeU32((m.addr + 4) >>> 0, this.xmmU32[src4 + 3]);
				} else {
					const dst4 = m.rm * 4;
					this.xmmU32[dst4 + 2] = this.xmmU32[src4 + 2];
					this.xmmU32[dst4 + 3] = this.xmmU32[src4 + 3];
				}
				return STEP_OK;
			}

			case 0x1f: { // Multi-byte NOP
				this.decodeModRm(segBase);
				return STEP_OK;
			}

			case 0x28: { // MOVAPS / MOVAPD xmm, xmm/m128
				const m = this.decodeModRm(segBase);
				this.readXmm128(m, this.xmmTmpU32);
				this.xmmU32.set(this.xmmTmpU32, m.reg * 4);
				return STEP_OK;
			}

			case 0x29: { // MOVAPS / MOVAPD xmm/m128, xmm
				const m = this.decodeModRm(segBase);
				this.writeXmm128(m, m.reg);
				return STEP_OK;
			}

			case 0x2a: { // CVTSI2SS (F3) / CVTSI2SD (F2)
				const m = this.decodeModRm(segBase);
				const iv = this.readRm32(m) | 0;
				if (rep === 0xf3) this.xmmF32[m.reg * 4] = iv;
				else if (rep === 0xf2) this.xmmF64[m.reg * 2] = iv;
				return STEP_OK;
			}

			case 0x2c: { // CVTTSS2SI (F3) / CVTTSD2SI (F2)
				const m = this.decodeModRm(segBase);
				const v = rep === 0xf3
					? (m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4])
					: (m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2]);
				const t = Math.trunc(v);
				this.regs[m.reg] = (!Number.isFinite(t) || t < -2147483648 || t > 2147483647) ? 0x8000_0000 : (t | 0) >>> 0;
				return STEP_OK;
			}

			case 0x2d: { // CVTSS2SI (F3) / CVTSD2SI (F2)
				const m = this.decodeModRm(segBase);
				const v = rep === 0xf3
					? (m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4])
					: (m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2]);
				const r = this.fpuRound(v);
				this.regs[m.reg] = (!Number.isFinite(r) || r < -2147483648 || r > 2147483647) ? 0x8000_0000 : (r | 0) >>> 0;
				return STEP_OK;
			}

			case 0x2e: // UCOMISS / UCOMISD
			case 0x2f: { // COMISS / COMISD
				const m = this.decodeModRm(segBase);
				if (op16) {
					const a = this.xmmF64[m.reg * 2];
					const b = m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2];
					this.fpuCompareFlags(a, b);
				} else {
					const a = this.xmmF32[m.reg * 4];
					const b = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					this.fpuCompareFlags(a, b);
				}
				return STEP_OK;
			}

			case 0x31: { // RDTSC
				const ticks = this.instructionCount * 16;
				this.regs[REG.EAX] = ticks >>> 0;
				this.regs[REG.EDX] = Math.floor(ticks / 4294967296) >>> 0;
				return STEP_OK;
			}

			case 0x51: { // SQRTSS / SQRTSD / SQRTPS / SQRTPD
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) {
					const b = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					this.xmmF32[m.reg * 4] = Math.sqrt(b);
				} else if (rep === 0xf2) {
					const b = m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2];
					this.xmmF64[m.reg * 2] = Math.sqrt(b);
				} else if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					this.xmmF64[m.reg * 2] = Math.sqrt(this.xmmTmpF64[0]);
					this.xmmF64[m.reg * 2 + 1] = Math.sqrt(this.xmmTmpF64[1]);
				} else {
					this.readXmm128(m, this.xmmTmpU32);
					for (let i = 0; i < 4; i++) this.xmmF32[m.reg * 4 + i] = Math.sqrt(this.xmmTmpF32[i]);
				}
				return STEP_OK;
			}

			case 0x54: // ANDPS / ANDPD
			case 0x55: // ANDNPS / ANDNPD
			case 0x56: // ORPS / ORPD
			case 0x57: // XORPS / XORPD
			case 0xef: { // PXOR
				const m = this.decodeModRm(segBase);
				const tmp = this.xmmTmpU32;
				this.readXmm128(m, tmp);
				const dst = m.reg * 4;
				for (let i = 0; i < 4; i++) {
					if (op2 === 0x54) this.xmmU32[dst + i] = (this.xmmU32[dst + i] & tmp[i]) >>> 0;
					else if (op2 === 0x55) this.xmmU32[dst + i] = ((~this.xmmU32[dst + i]) & tmp[i]) >>> 0;
					else if (op2 === 0x56) this.xmmU32[dst + i] = (this.xmmU32[dst + i] | tmp[i]) >>> 0;
					else this.xmmU32[dst + i] = (this.xmmU32[dst + i] ^ tmp[i]) >>> 0;
				}
				return STEP_OK;
			}

			case 0x58: // ADDSS / ADDSD / ADDPS / ADDPD
			case 0x59: // MULSS / MULSD / MULPS / MULPD
			case 0x5c: // SUBSS / SUBSD / SUBPS / SUBPD
			case 0x5d: // MINSS / MINSD / MINPS / MINPD
			case 0x5e: // DIVSS / DIVSD / DIVPS / DIVPD
			case 0x5f: { // MAXSS / MAXSD / MAXPS / MAXPD
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) {
					const b = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					this.xmmF32[m.reg * 4] = this.sseArithOp(op2, this.xmmF32[m.reg * 4], b);
				} else if (rep === 0xf2) {
					const b = m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2];
					this.xmmF64[m.reg * 2] = this.sseArithOp(op2, this.xmmF64[m.reg * 2], b);
				} else if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					this.xmmF64[m.reg * 2] = this.sseArithOp(op2, this.xmmF64[m.reg * 2], this.xmmTmpF64[0]);
					this.xmmF64[m.reg * 2 + 1] = this.sseArithOp(op2, this.xmmF64[m.reg * 2 + 1], this.xmmTmpF64[1]);
				} else {
					this.readXmm128(m, this.xmmTmpU32);
					for (let i = 0; i < 4; i++) {
						this.xmmF32[m.reg * 4 + i] = this.sseArithOp(op2, this.xmmF32[m.reg * 4 + i], this.xmmTmpF32[i]);
					}
				}
				return STEP_OK;
			}

			case 0x5a: { // CVTSS2SD (F3) / CVTSD2SS (F2)
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) {
					const b = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					this.xmmF64[m.reg * 2] = b;
				} else if (rep === 0xf2) {
					const b = m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2];
					this.xmmF32[m.reg * 4] = b;
				}
				return STEP_OK;
			}

			case 0x6e: { // MOVD xmm, r/m32
				const m = this.decodeModRm(segBase);
				const dst = m.reg * 4;
				this.xmmU32[dst] = this.readRm32(m);
				this.xmmU32[dst + 1] = 0;
				this.xmmU32[dst + 2] = 0;
				this.xmmU32[dst + 3] = 0;
				return STEP_OK;
			}

			case 0x6f: { // MOVDQA (66) / MOVDQU (F3) xmm, xmm/m128
				const m = this.decodeModRm(segBase);
				this.readXmm128(m, this.xmmTmpU32);
				this.xmmU32.set(this.xmmTmpU32, m.reg * 4);
				return STEP_OK;
			}

			case 0x70: { // PSHUFD (66) / PSHUFHW (F3) / PSHUFLW (F2) / PSHUFW (NP)
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				if (rep === 0xf3) { // PSHUFHW xmm1, xmm2/m128, imm8
					this.readXmm128(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					this.xmmU16[dst8] = this.xmmTmpU16[0];
					this.xmmU16[dst8 + 1] = this.xmmTmpU16[1];
					this.xmmU16[dst8 + 2] = this.xmmTmpU16[2];
					this.xmmU16[dst8 + 3] = this.xmmTmpU16[3];
					this.xmmU16[dst8 + 4] = this.xmmTmpU16[4 + (imm & 3)];
					this.xmmU16[dst8 + 5] = this.xmmTmpU16[4 + ((imm >>> 2) & 3)];
					this.xmmU16[dst8 + 6] = this.xmmTmpU16[4 + ((imm >>> 4) & 3)];
					this.xmmU16[dst8 + 7] = this.xmmTmpU16[4 + ((imm >>> 6) & 3)];
				} else if (rep === 0xf2) { // PSHUFLW xmm1, xmm2/m128, imm8
					this.readXmm128(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					this.xmmU16[dst8] = this.xmmTmpU16[imm & 3];
					this.xmmU16[dst8 + 1] = this.xmmTmpU16[(imm >>> 2) & 3];
					this.xmmU16[dst8 + 2] = this.xmmTmpU16[(imm >>> 4) & 3];
					this.xmmU16[dst8 + 3] = this.xmmTmpU16[(imm >>> 6) & 3];
					this.xmmU16[dst8 + 4] = this.xmmTmpU16[4];
					this.xmmU16[dst8 + 5] = this.xmmTmpU16[5];
					this.xmmU16[dst8 + 6] = this.xmmTmpU16[6];
					this.xmmU16[dst8 + 7] = this.xmmTmpU16[7];
				} else if (op16) { // PSHUFD xmm1, xmm2/m128, imm8
					this.readXmm128(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					this.xmmU32[dst4] = this.xmmTmpU32[imm & 3];
					this.xmmU32[dst4 + 1] = this.xmmTmpU32[(imm >>> 2) & 3];
					this.xmmU32[dst4 + 2] = this.xmmTmpU32[(imm >>> 4) & 3];
					this.xmmU32[dst4 + 3] = this.xmmTmpU32[(imm >>> 6) & 3];
				} else { // PSHUFW mm1, mm2/m64, imm8
					if (m.isMem) {
						this.xmmTmpU32[0] = this.mem.readU32(m.addr);
						this.xmmTmpU32[1] = this.mem.readU32((m.addr + 4) >>> 0);
					} else {
						const src4 = m.rm * 4;
						this.xmmTmpU32[0] = this.xmmU32[src4];
						this.xmmTmpU32[1] = this.xmmU32[src4 + 1];
					}
					const dst8 = m.reg * 8;
					this.xmmU16[dst8] = this.xmmTmpU16[imm & 3];
					this.xmmU16[dst8 + 1] = this.xmmTmpU16[(imm >>> 2) & 3];
					this.xmmU16[dst8 + 2] = this.xmmTmpU16[(imm >>> 4) & 3];
					this.xmmU16[dst8 + 3] = this.xmmTmpU16[(imm >>> 6) & 3];
				}
				return STEP_OK;
			}

			case 0x7e: { // MOVD r/m32, xmm (66) / MOVQ xmm, xmm/m64 (F3)
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) { // MOVQ xmm, xmm/m64
					const dst = m.reg * 4;
					if (m.isMem) {
						this.xmmU32[dst] = this.mem.readU32(m.addr);
						this.xmmU32[dst + 1] = this.mem.readU32((m.addr + 4) >>> 0);
					} else {
						const src = m.rm * 4;
						this.xmmU32[dst] = this.xmmU32[src];
						this.xmmU32[dst + 1] = this.xmmU32[src + 1];
					}
					this.xmmU32[dst + 2] = 0;
					this.xmmU32[dst + 3] = 0;
				} else { // MOVD r/m32, xmm
					this.writeRm32(m, this.xmmU32[m.reg * 4]);
				}
				return STEP_OK;
			}

			case 0x7f: { // MOVDQA (66) / MOVDQU (F3) xmm/m128, xmm
				const m = this.decodeModRm(segBase);
				this.writeXmm128(m, m.reg);
				return STEP_OK;
			}

			case 0xd6: { // MOVQ xmm/m64, xmm (66)
				const m = this.decodeModRm(segBase);
				const src = m.reg * 4;
				if (m.isMem) {
					this.mem.writeU32(m.addr, this.xmmU32[src]);
					this.mem.writeU32((m.addr + 4) >>> 0, this.xmmU32[src + 1]);
				} else {
					const dst = m.rm * 4;
					this.xmmU32[dst] = this.xmmU32[src];
					this.xmmU32[dst + 1] = this.xmmU32[src + 1];
					this.xmmU32[dst + 2] = 0;
					this.xmmU32[dst + 3] = 0;
				}
				return STEP_OK;
			}

			// --- Integer 0x0F opcodes ---
			case 0xa2: { // CPUID
				const leaf = this.regs[REG.EAX];
				if (leaf === 0) {
					this.regs[REG.EAX] = 1;
					this.regs[REG.EBX] = 0x756e_6547; // "Genu"
					this.regs[REG.EDX] = 0x4965_6e69; // "ineI"
					this.regs[REG.ECX] = 0x6c65_746e; // "ntel"
				} else if (leaf === 1) {
					this.regs[REG.EAX] = 0x0000_0681;
					this.regs[REG.EBX] = 0;
					this.regs[REG.ECX] = 0;
					// FPU(0), TSC(4), CX8(8), CMOV(15), MMX(23), SSE(25), SSE2(26)
					this.regs[REG.EDX] = 0x0680_8111;
				} else {
					this.regs[REG.EAX] = 0;
					this.regs[REG.EBX] = 0;
					this.regs[REG.ECX] = 0;
					this.regs[REG.EDX] = 0;
				}
				return STEP_OK;
			}

			case 0xa3: { // BT r/m, r
				const m = this.decodeModRm(segBase);
				this.execBitTest(0, m, op16 ? this.getReg16(m.reg) : this.regs[m.reg], false, op16);
				return STEP_OK;
			}

			case 0xa4: { // SHLD r/m, r, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				this.execDoubleShift(false, m, op16 ? this.getReg16(m.reg) : this.regs[m.reg], imm, op16);
				return STEP_OK;
			}

			case 0xa5: { // SHLD r/m, r, CL
				const m = this.decodeModRm(segBase);
				this.execDoubleShift(false, m, op16 ? this.getReg16(m.reg) : this.regs[m.reg], this.regs[REG.ECX] & 0xff, op16);
				return STEP_OK;
			}

			case 0xa0: { // PUSH FS
				if (op16) this.push16(this.segs[4]);
				else this.push32(this.segs[4]);
				return STEP_OK;
			}
			case 0xa1: { // POP FS
				this.segs[4] = (op16 ? this.pop16() : this.pop32()) & 0xffff;
				return STEP_OK;
			}
			case 0xa8: { // PUSH GS
				if (op16) this.push16(this.segs[5]);
				else this.push32(this.segs[5]);
				return STEP_OK;
			}
			case 0xa9: { // POP GS
				this.segs[5] = (op16 ? this.pop16() : this.pop32()) & 0xffff;
				return STEP_OK;
			}

			case 0xab: { // BTS r/m, r
				const m = this.decodeModRm(segBase);
				this.execBitTest(1, m, op16 ? this.getReg16(m.reg) : this.regs[m.reg], false, op16);
				return STEP_OK;
			}

			case 0xac: { // SHRD r/m, r, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				this.execDoubleShift(true, m, op16 ? this.getReg16(m.reg) : this.regs[m.reg], imm, op16);
				return STEP_OK;
			}

			case 0xad: { // SHRD r/m, r, CL
				const m = this.decodeModRm(segBase);
				this.execDoubleShift(true, m, op16 ? this.getReg16(m.reg) : this.regs[m.reg], this.regs[REG.ECX] & 0xff, op16);
				return STEP_OK;
			}

			case 0xaf: { // IMUL r32/r16, r/m
				const m = this.decodeModRm(segBase);
				if (op16) {
					const a = (this.getReg16(m.reg) << 16) >> 16;
					const b = (this.readRm16(m) << 16) >> 16;
					const full = a * b;
					this.setReg16(m.reg, full & 0xffff);
					const ovf = full < -32768 || full > 32767;
					this.setFlag(EFLAGS.CF, ovf);
					this.setFlag(EFLAGS.OF, ovf);
				} else {
					const a = this.regs[m.reg] | 0;
					const b = this.readRm32(m) | 0;
					const res = Math.imul(a, b);
					this.regs[m.reg] = res >>> 0;
					const ovf = (a * b) !== res;
					this.setFlag(EFLAGS.CF, ovf);
					this.setFlag(EFLAGS.OF, ovf);
				}
				return STEP_OK;
			}

			case 0xb0: { // CMPXCHG r/m8, r8
				const m = this.decodeModRm(segBase);
				const dst = this.readRm8(m);
				const al = this.getReg8(REG.EAX);
				this.aluSub(al, dst, 0, 8);
				if (al === dst) this.writeRm8(m, this.getReg8(m.reg));
				else this.setReg8(REG.EAX, dst);
				return STEP_OK;
			}

			case 0xb1: { // CMPXCHG r/m32, r32 (or 16-bit)
				const m = this.decodeModRm(segBase);
				if (op16) {
					const dst = this.readRm16(m);
					const ax = this.getReg16(REG.EAX);
					this.aluSub(ax, dst, 0, 16);
					if (ax === dst) this.writeRm16(m, this.getReg16(m.reg));
					else this.setReg16(REG.EAX, dst);
				} else {
					const dst = this.readRm32(m);
					this.aluSub(this.regs[REG.EAX], dst, 0, 32);
					if (this.regs[REG.EAX] === dst) {
						this.writeRm32(m, this.regs[m.reg]);
					} else {
						this.regs[REG.EAX] = dst;
					}
				}
				return STEP_OK;
			}

			case 0xb3: { // BTR r/m, r
				const m = this.decodeModRm(segBase);
				this.execBitTest(2, m, op16 ? this.getReg16(m.reg) : this.regs[m.reg], false, op16);
				return STEP_OK;
			}

			case 0xb6: { // MOVZX r32, r/m8
				const m = this.decodeModRm(segBase);
				const val = this.readRm8(m);
				if (op16) this.setReg16(m.reg, val);
				else this.regs[m.reg] = val;
				return STEP_OK;
			}

			case 0xb7: { // MOVZX r32, r/m16
				const m = this.decodeModRm(segBase);
				this.regs[m.reg] = this.readRm16(m);
				return STEP_OK;
			}

			case 0xba: { // Group 8: BT/BTS/BTR/BTC r/m, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				if (m.reg >= 4 && m.reg <= 7) {
					this.execBitTest((m.reg - 4) as 0 | 1 | 2 | 3, m, imm, true, op16);
					return STEP_OK;
				}
				break;
			}

			case 0xbb: { // BTC r/m, r
				const m = this.decodeModRm(segBase);
				this.execBitTest(3, m, op16 ? this.getReg16(m.reg) : this.regs[m.reg], false, op16);
				return STEP_OK;
			}

			case 0xbc: { // BSF r, r/m
				const m = this.decodeModRm(segBase);
				const src = op16 ? this.readRm16(m) : this.readRm32(m);
				if (src === 0) {
					this.setFlag(EFLAGS.ZF, true);
				} else {
					this.setFlag(EFLAGS.ZF, false);
					const idx = 31 - Math.clz32(src & -src);
					if (op16) this.setReg16(m.reg, idx);
					else this.regs[m.reg] = idx;
				}
				return STEP_OK;
			}

			case 0xbd: { // BSR r, r/m
				const m = this.decodeModRm(segBase);
				const src = op16 ? this.readRm16(m) : this.readRm32(m);
				if (src === 0) {
					this.setFlag(EFLAGS.ZF, true);
				} else {
					this.setFlag(EFLAGS.ZF, false);
					const idx = 31 - Math.clz32(src);
					if (op16) this.setReg16(m.reg, idx);
					else this.regs[m.reg] = idx;
				}
				return STEP_OK;
			}

			case 0xbe: { // MOVSX r32, r/m8
				const m = this.decodeModRm(segBase);
				const val = (this.readRm8(m) << 24) >> 24;
				if (op16) this.setReg16(m.reg, val & 0xffff);
				else this.regs[m.reg] = val >>> 0;
				return STEP_OK;
			}

			case 0xbf: { // MOVSX r32, r/m16
				const m = this.decodeModRm(segBase);
				const val = (this.readRm16(m) << 16) >> 16;
				this.regs[m.reg] = val >>> 0;
				return STEP_OK;
			}

			case 0xc0: { // XADD r/m8, r8
				const m = this.decodeModRm(segBase);
				const dst = this.readRm8(m);
				const src = this.getReg8(m.reg);
				const res = this.aluAdd(dst, src, 0, 8);
				this.setReg8(m.reg, dst);
				this.writeRm8(m, res);
				return STEP_OK;
			}

			case 0xc1: { // XADD r/m32, r32 (or 16-bit)
				const m = this.decodeModRm(segBase);
				if (op16) {
					const dst = this.readRm16(m);
					const src = this.getReg16(m.reg);
					const res = this.aluAdd(dst, src, 0, 16);
					this.setReg16(m.reg, dst);
					this.writeRm16(m, res);
				} else {
					const dst = this.readRm32(m);
					const src = this.regs[m.reg];
					const res = this.aluAdd(dst, src, 0, 32);
					this.regs[m.reg] = dst;
					this.writeRm32(m, res);
				}
				return STEP_OK;
			}
		}

		throw new X86DecodeError(`Unsupported two-byte x86 opcode 0x0F 0x${op2.toString(16).padStart(2, '0')}`, startEip, op2);
	}

	// --- x87 FPU helpers and decoder (0xD8..0xDF) ---

	fpuInit(): void {
		this.st.fill(0);
		this.fpuTop = 0;
		this.fpuStatusWord = 0;
		this.fpuControlWord = 0x037f;
		this.fpuTagWord = 0xffff;
	}

	getFpuStatusWord(): number {
		return (this.fpuStatusWord & ~FPU_SW.TOP_MASK) | ((this.fpuTop & 7) << FPU_SW.TOP_SHIFT);
	}

	private fpuSetTag(physIdx: number, tag: number): void {
		const shift = (physIdx & 7) * 2;
		this.fpuTagWord = (this.fpuTagWord & ~(3 << shift)) | ((tag & 3) << shift);
	}

	private fpuTagForValue(val: number): number {
		if (val === 0) return 1;
		if (!Number.isFinite(val)) return 2;
		return 0;
	}

	fpuGet(i: number): number {
		return this.st[(this.fpuTop + i) & 7];
	}

	fpuSet(i: number, val: number): void {
		const idx = (this.fpuTop + i) & 7;
		this.st[idx] = val;
		this.fpuSetTag(idx, this.fpuTagForValue(val));
	}

	fpuPush(val: number): void {
		this.fpuTop = (this.fpuTop - 1) & 7;
		this.st[this.fpuTop] = val;
		this.fpuSetTag(this.fpuTop, this.fpuTagForValue(val));
		this.fpuStatusWord = this.getFpuStatusWord();
	}

	fpuPop(): number {
		const val = this.st[this.fpuTop];
		this.fpuSetTag(this.fpuTop, 3);
		this.fpuTop = (this.fpuTop + 1) & 7;
		this.fpuStatusWord = this.getFpuStatusWord();
		return val;
	}

	private fpuRound(val: number): number {
		if (!Number.isFinite(val)) return val;
		const rc = (this.fpuControlWord >>> 10) & 3;
		if (rc === 0) {
			// Round to nearest even
			const t = Math.trunc(val);
			const frac = Math.abs(val - t);
			if (frac < 0.5) return t;
			if (frac > 0.5) return val >= 0 ? t + 1 : t - 1;
			return (t % 2 === 0) ? t : (val >= 0 ? t + 1 : t - 1);
		}
		if (rc === 1) return Math.floor(val);
		if (rc === 2) return Math.ceil(val);
		return Math.trunc(val);
	}

	private fpuToInt16(val: number): number {
		if (!Number.isFinite(val) || val < -32768 || val > 32767) return 0x8000;
		return (val | 0) & 0xffff;
	}

	private fpuToInt32(val: number): number {
		if (!Number.isFinite(val) || val < -2147483648 || val > 2147483647) return 0x8000_0000;
		return (val | 0) >>> 0;
	}

	private fpuToInt64(val: number): bigint {
		if (!Number.isFinite(val) || val < -9223372036854775808 || val >= 9223372036854775808) {
			return 0x8000_0000_0000_0000n;
		}
		return BigInt.asUintN(64, BigInt(Math.trunc(val)));
	}

	private fpuCompare(a: number, b: number): void {
		this.fpuStatusWord &= ~(FPU_SW.C0 | FPU_SW.C1 | FPU_SW.C2 | FPU_SW.C3);
		if (Number.isNaN(a) || Number.isNaN(b)) {
			this.fpuStatusWord |= FPU_SW.C0 | FPU_SW.C2 | FPU_SW.C3;
		} else if (a < b) {
			this.fpuStatusWord |= FPU_SW.C0;
		} else if (a === b) {
			this.fpuStatusWord |= FPU_SW.C3;
		}
		this.fpuStatusWord = this.getFpuStatusWord();
	}

	private fpuCompareFlags(a: number, b: number): void {
		this.setFlag(EFLAGS.OF, false);
		this.setFlag(EFLAGS.SF, false);
		this.setFlag(EFLAGS.AF, false);
		if (Number.isNaN(a) || Number.isNaN(b)) {
			this.setFlag(EFLAGS.ZF, true);
			this.setFlag(EFLAGS.PF, true);
			this.setFlag(EFLAGS.CF, true);
		} else if (a < b) {
			this.setFlag(EFLAGS.ZF, false);
			this.setFlag(EFLAGS.PF, false);
			this.setFlag(EFLAGS.CF, true);
		} else if (a === b) {
			this.setFlag(EFLAGS.ZF, true);
			this.setFlag(EFLAGS.PF, false);
			this.setFlag(EFLAGS.CF, false);
		} else {
			this.setFlag(EFLAGS.ZF, false);
			this.setFlag(EFLAGS.PF, false);
			this.setFlag(EFLAGS.CF, false);
		}
	}

	private fpuArithSt0(op: number, src: number): void {
		const a = this.fpuGet(0);
		switch (op & 7) {
			case 0: this.fpuSet(0, a + src); break; // FADD
			case 1: this.fpuSet(0, a * src); break; // FMUL
			case 2: this.fpuCompare(a, src); break; // FCOM
			case 3: this.fpuCompare(a, src); this.fpuPop(); break; // FCOMP
			case 4: this.fpuSet(0, a - src); break; // FSUB
			case 5: this.fpuSet(0, src - a); break; // FSUBR
			case 6: this.fpuSet(0, a / src); break; // FDIV
			case 7: this.fpuSet(0, src / a); break; // FDIVR
		}
	}

	private readF80(addr: number): number {
		const lo = this.mem.readU32(addr);
		const hi = this.mem.readU32((addr + 4) >>> 0);
		const expSign = this.mem.readU16((addr + 8) >>> 0);
		const sign = (expSign & 0x8000) !== 0 ? -1 : 1;
		const exp = expSign & 0x7fff;
		if (exp === 0 && lo === 0 && hi === 0) return sign < 0 ? -0 : 0;
		if (exp === 0x7fff) {
			if (lo === 0 && (hi & 0x7fff_ffff) === 0) return sign * Infinity;
			return NaN;
		}
		const mant = hi * 4294967296 + lo;
		return sign * mant * Math.pow(2, exp - 16383 - 63);
	}

	private writeF80(addr: number, val: number): void {
		if (val === 0) {
			this.mem.writeU32(addr, 0);
			this.mem.writeU32((addr + 4) >>> 0, 0);
			this.mem.writeU16((addr + 8) >>> 0, Object.is(val, -0) ? 0x8000 : 0);
			return;
		}
		const sign = val < 0 ? 0x8000 : 0;
		const abs = Math.abs(val);
		if (!Number.isFinite(abs)) {
			this.mem.writeU32(addr, 0);
			this.mem.writeU32((addr + 4) >>> 0, Number.isNaN(abs) ? 0xc000_0000 : 0x8000_0000);
			this.mem.writeU16((addr + 8) >>> 0, sign | 0x7fff);
			return;
		}
		const exp2 = Math.floor(Math.log2(abs));
		const scaled = abs * Math.pow(2, 63 - exp2);
		const hi = Math.floor(scaled / 4294967296) >>> 0;
		const lo = (scaled - hi * 4294967296) >>> 0;
		this.mem.writeU32(addr, lo);
		this.mem.writeU32((addr + 4) >>> 0, hi);
		this.mem.writeU16((addr + 8) >>> 0, sign | ((exp2 + 16383) & 0x7fff));
	}

	private execFpu(op: number, segBase: number, startEip: number): CpuStepResult {
		const m = this.decodeModRm(segBase);
		const modrmByte = (m.mod << 6) | (m.reg << 3) | m.rm;

		switch (op) {
			case 0xd8: {
				const src = m.isMem ? this.mem.readF32(m.addr) : this.fpuGet(m.rm);
				this.fpuArithSt0(m.reg, src);
				return STEP_OK;
			}

			case 0xd9: {
				if (m.isMem) {
					switch (m.reg) {
						case 0: // FLD m32fp
							this.fpuPush(this.mem.readF32(m.addr));
							return STEP_OK;
						case 2: // FST m32fp
							this.mem.writeF32(m.addr, this.fpuGet(0));
							return STEP_OK;
						case 3: // FSTP m32fp
							this.mem.writeF32(m.addr, this.fpuPop());
							return STEP_OK;
						case 4: // FLDENV
							this.fpuControlWord = this.mem.readU16(m.addr);
							this.fpuStatusWord = this.mem.readU16((m.addr + 4) >>> 0);
							this.fpuTop = (this.fpuStatusWord >>> FPU_SW.TOP_SHIFT) & 7;
							this.fpuTagWord = this.mem.readU16((m.addr + 8) >>> 0);
							return STEP_OK;
						case 5: // FLDCW m16
							this.fpuControlWord = this.mem.readU16(m.addr);
							return STEP_OK;
						case 6: // FNSTENV
							this.mem.writeU16(m.addr, this.fpuControlWord);
							this.mem.writeU16((m.addr + 4) >>> 0, this.getFpuStatusWord());
							this.mem.writeU16((m.addr + 8) >>> 0, this.fpuTagWord);
							return STEP_OK;
						case 7: // FNSTCW m16
							this.mem.writeU16(m.addr, this.fpuControlWord);
							return STEP_OK;
					}
					break;
				}

				if (m.reg === 0) { // FLD ST(i)
					this.fpuPush(this.fpuGet(m.rm));
					return STEP_OK;
				}
				if (m.reg === 1) { // FXCH ST(i)
					const a = this.fpuGet(0);
					const b = this.fpuGet(m.rm);
					this.fpuSet(0, b);
					this.fpuSet(m.rm, a);
					return STEP_OK;
				}
				switch (modrmByte) {
					case 0xd0: // FNOP
						return STEP_OK;
					case 0xe0: // FCHS
						this.fpuSet(0, -this.fpuGet(0));
						return STEP_OK;
					case 0xe1: // FABS
						this.fpuSet(0, Math.abs(this.fpuGet(0)));
						return STEP_OK;
					case 0xe4: // FTST
						this.fpuCompare(this.fpuGet(0), 0);
						return STEP_OK;
					case 0xe5: { // FXAM
						const v = this.fpuGet(0);
						const tag = (this.fpuTagWord >>> (this.fpuTop * 2)) & 3;
						this.fpuStatusWord &= ~(FPU_SW.C0 | FPU_SW.C1 | FPU_SW.C2 | FPU_SW.C3);
						if (v < 0 || Object.is(v, -0)) this.fpuStatusWord |= FPU_SW.C1;
						if (tag === 3) {
							this.fpuStatusWord |= FPU_SW.C3 | FPU_SW.C0;
						} else if (Number.isNaN(v)) {
							this.fpuStatusWord |= FPU_SW.C0;
						} else if (!Number.isFinite(v)) {
							this.fpuStatusWord |= FPU_SW.C2 | FPU_SW.C0;
						} else if (v === 0) {
							this.fpuStatusWord |= FPU_SW.C3;
						} else {
							this.fpuStatusWord |= FPU_SW.C2;
						}
						this.fpuStatusWord = this.getFpuStatusWord();
						return STEP_OK;
					}
					case 0xe8: this.fpuPush(1.0); return STEP_OK; // FLD1
					case 0xe9: this.fpuPush(Math.log2(10)); return STEP_OK; // FLDL2T
					case 0xea: this.fpuPush(Math.LOG2E); return STEP_OK; // FLDL2E
					case 0xeb: this.fpuPush(Math.PI); return STEP_OK; // FLDPI
					case 0xec: this.fpuPush(Math.log10(2)); return STEP_OK; // FLDLG2
					case 0xed: this.fpuPush(Math.LN2); return STEP_OK; // FLDLN2
					case 0xee: this.fpuPush(0.0); return STEP_OK; // FLDZ
					case 0xf0: // F2XM1
						this.fpuSet(0, Math.pow(2, this.fpuGet(0)) - 1);
						return STEP_OK;
					case 0xf1: { // FYL2X
						const x = this.fpuPop();
						this.fpuSet(0, this.fpuGet(0) * Math.log2(x));
						return STEP_OK;
					}
					case 0xf2: // FPTAN
						this.fpuSet(0, Math.tan(this.fpuGet(0)));
						this.fpuPush(1.0);
						this.fpuStatusWord &= ~FPU_SW.C2;
						return STEP_OK;
					case 0xf3: { // FPATAN
						const x = this.fpuPop();
						this.fpuSet(0, Math.atan2(this.fpuGet(0), x));
						return STEP_OK;
					}
					case 0xf4: { // FXTRACT
						const v = this.fpuGet(0);
						if (v === 0) {
							this.fpuSet(0, -Infinity);
							this.fpuPush(v);
						} else {
							const e = Math.floor(Math.log2(Math.abs(v)));
							this.fpuSet(0, e);
							this.fpuPush(v / Math.pow(2, e));
						}
						return STEP_OK;
					}
					case 0xf5: { // FPREM1
						const a = this.fpuGet(0);
						const b = this.fpuGet(1);
						const q = Math.round(a / b);
						this.fpuSet(0, a - q * b);
						this.fpuStatusWord &= ~FPU_SW.C2;
						return STEP_OK;
					}
					case 0xf6: // FDECSTP
						this.fpuTop = (this.fpuTop - 1) & 7;
						this.fpuStatusWord = this.getFpuStatusWord();
						return STEP_OK;
					case 0xf7: // FINCSTP
						this.fpuTop = (this.fpuTop + 1) & 7;
						this.fpuStatusWord = this.getFpuStatusWord();
						return STEP_OK;
					case 0xf8: // FPREM
						this.fpuSet(0, this.fpuGet(0) % this.fpuGet(1));
						this.fpuStatusWord &= ~FPU_SW.C2;
						return STEP_OK;
					case 0xf9: { // FYL2XP1
						const x = this.fpuPop();
						this.fpuSet(0, this.fpuGet(0) * Math.log2(x + 1));
						return STEP_OK;
					}
					case 0xfa: // FSQRT
						this.fpuSet(0, Math.sqrt(this.fpuGet(0)));
						return STEP_OK;
					case 0xfb: { // FSINCOS
						const v = this.fpuGet(0);
						this.fpuSet(0, Math.sin(v));
						this.fpuPush(Math.cos(v));
						this.fpuStatusWord &= ~FPU_SW.C2;
						return STEP_OK;
					}
					case 0xfc: // FRNDINT
						this.fpuSet(0, this.fpuRound(this.fpuGet(0)));
						return STEP_OK;
					case 0xfd: // FSCALE
						this.fpuSet(0, this.fpuGet(0) * Math.pow(2, Math.trunc(this.fpuGet(1))));
						return STEP_OK;
					case 0xfe: // FSIN
						this.fpuSet(0, Math.sin(this.fpuGet(0)));
						this.fpuStatusWord &= ~FPU_SW.C2;
						return STEP_OK;
					case 0xff: // FCOS
						this.fpuSet(0, Math.cos(this.fpuGet(0)));
						this.fpuStatusWord &= ~FPU_SW.C2;
						return STEP_OK;
				}
				break;
			}

			case 0xda: {
				if (m.isMem) {
					this.fpuArithSt0(m.reg, this.mem.readI32(m.addr));
					return STEP_OK;
				}
				if (modrmByte === 0xe9) { // FUCOMPP
					this.fpuCompare(this.fpuGet(0), this.fpuGet(1));
					this.fpuPop();
					this.fpuPop();
					return STEP_OK;
				}
				// FCMOVcc (B=0, E=1, BE=2, U=3)
				const cf = (this.eflags & EFLAGS.CF) !== 0;
				const zf = (this.eflags & EFLAGS.ZF) !== 0;
				const pf = (this.eflags & EFLAGS.PF) !== 0;
				if (m.reg === 0) { if (cf) this.fpuSet(0, this.fpuGet(m.rm)); return STEP_OK; }
				if (m.reg === 1) { if (zf) this.fpuSet(0, this.fpuGet(m.rm)); return STEP_OK; }
				if (m.reg === 2) { if (cf || zf) this.fpuSet(0, this.fpuGet(m.rm)); return STEP_OK; }
				if (m.reg === 3) { if (pf) this.fpuSet(0, this.fpuGet(m.rm)); return STEP_OK; }
				break;
			}

			case 0xdb: {
				if (m.isMem) {
					switch (m.reg) {
						case 0: // FILD m32int
							this.fpuPush(this.mem.readI32(m.addr));
							return STEP_OK;
						case 1: // FISTTP m32int
							this.mem.writeU32(m.addr, this.fpuToInt32(Math.trunc(this.fpuPop())));
							return STEP_OK;
						case 2: // FIST m32int
							this.mem.writeU32(m.addr, this.fpuToInt32(this.fpuRound(this.fpuGet(0))));
							return STEP_OK;
						case 3: // FISTP m32int
							this.mem.writeU32(m.addr, this.fpuToInt32(this.fpuRound(this.fpuPop())));
							return STEP_OK;
						case 5: // FLD m80fp
							this.fpuPush(this.readF80(m.addr));
							return STEP_OK;
						case 7: // FSTP m80fp
							this.writeF80(m.addr, this.fpuPop());
							return STEP_OK;
					}
					break;
				}
				if (modrmByte === 0xe2) { // FNCLEX
					this.fpuStatusWord &= ~0x80ff;
					return STEP_OK;
				}
				if (modrmByte === 0xe3) { // FNINIT
					this.fpuInit();
					return STEP_OK;
				}
				if (m.reg === 5 || m.reg === 6) { // FUCOMI / FCOMI
					this.fpuCompareFlags(this.fpuGet(0), this.fpuGet(m.rm));
					return STEP_OK;
				}
				// FCMOVcc (NB=0, NE=1, NBE=2, NU=3)
				const cf = (this.eflags & EFLAGS.CF) !== 0;
				const zf = (this.eflags & EFLAGS.ZF) !== 0;
				const pf = (this.eflags & EFLAGS.PF) !== 0;
				if (m.reg === 0) { if (!cf) this.fpuSet(0, this.fpuGet(m.rm)); return STEP_OK; }
				if (m.reg === 1) { if (!zf) this.fpuSet(0, this.fpuGet(m.rm)); return STEP_OK; }
				if (m.reg === 2) { if (!cf && !zf) this.fpuSet(0, this.fpuGet(m.rm)); return STEP_OK; }
				if (m.reg === 3) { if (!pf) this.fpuSet(0, this.fpuGet(m.rm)); return STEP_OK; }
				break;
			}

			case 0xdc: {
				if (m.isMem) {
					this.fpuArithSt0(m.reg, this.mem.readF64(m.addr));
					return STEP_OK;
				}
				const a = this.fpuGet(m.rm);
				const b = this.fpuGet(0);
				switch (m.reg) {
					case 0: this.fpuSet(m.rm, a + b); return STEP_OK; // FADD ST(i), ST(0)
					case 1: this.fpuSet(m.rm, a * b); return STEP_OK; // FMUL ST(i), ST(0)
					case 2: this.fpuCompare(b, a); return STEP_OK; // FCOM ST(i)
					case 3: this.fpuCompare(b, a); this.fpuPop(); return STEP_OK; // FCOMP ST(i)
					case 4: this.fpuSet(m.rm, b - a); return STEP_OK; // FSUBR ST(i), ST(0)
					case 5: this.fpuSet(m.rm, a - b); return STEP_OK; // FSUB ST(i), ST(0)
					case 6: this.fpuSet(m.rm, b / a); return STEP_OK; // FDIVR ST(i), ST(0)
					case 7: this.fpuSet(m.rm, a / b); return STEP_OK; // FDIV ST(i), ST(0)
				}
				break;
			}

			case 0xdd: {
				if (m.isMem) {
					switch (m.reg) {
						case 0: // FLD m64fp
							this.fpuPush(this.mem.readF64(m.addr));
							return STEP_OK;
						case 1: // FISTTP m64int
							this.mem.writeU64(m.addr, this.fpuToInt64(Math.trunc(this.fpuPop())));
							return STEP_OK;
						case 2: // FST m64fp
							this.mem.writeF64(m.addr, this.fpuGet(0));
							return STEP_OK;
						case 3: // FSTP m64fp
							this.mem.writeF64(m.addr, this.fpuPop());
							return STEP_OK;
						case 4: // FRSTOR
							this.fpuControlWord = this.mem.readU16(m.addr);
							this.fpuStatusWord = this.mem.readU16((m.addr + 4) >>> 0);
							this.fpuTop = (this.fpuStatusWord >>> FPU_SW.TOP_SHIFT) & 7;
							this.fpuTagWord = this.mem.readU16((m.addr + 8) >>> 0);
							return STEP_OK;
						case 6: // FNSAVE
							this.mem.writeU16(m.addr, this.fpuControlWord);
							this.mem.writeU16((m.addr + 4) >>> 0, this.getFpuStatusWord());
							this.mem.writeU16((m.addr + 8) >>> 0, this.fpuTagWord);
							this.fpuInit();
							return STEP_OK;
						case 7: // FNSTSW m16
							this.mem.writeU16(m.addr, this.getFpuStatusWord());
							return STEP_OK;
					}
					break;
				}
				switch (m.reg) {
					case 0: // FFREE ST(i)
						this.fpuSetTag((this.fpuTop + m.rm) & 7, 3);
						return STEP_OK;
					case 2: // FST ST(i)
						this.fpuSet(m.rm, this.fpuGet(0));
						return STEP_OK;
					case 3: // FSTP ST(i)
						this.fpuSet(m.rm, this.fpuGet(0));
						this.fpuPop();
						return STEP_OK;
					case 4: // FUCOM ST(i)
						this.fpuCompare(this.fpuGet(0), this.fpuGet(m.rm));
						return STEP_OK;
					case 5: // FUCOMP ST(i)
						this.fpuCompare(this.fpuGet(0), this.fpuGet(m.rm));
						this.fpuPop();
						return STEP_OK;
				}
				break;
			}

			case 0xde: {
				if (m.isMem) {
					this.fpuArithSt0(m.reg, this.mem.readI16(m.addr));
					return STEP_OK;
				}
				if (modrmByte === 0xd9) { // FCOMPP
					this.fpuCompare(this.fpuGet(0), this.fpuGet(1));
					this.fpuPop();
					this.fpuPop();
					return STEP_OK;
				}
				const a = this.fpuGet(m.rm);
				const b = this.fpuGet(0);
				switch (m.reg) {
					case 0: this.fpuSet(m.rm, a + b); this.fpuPop(); return STEP_OK; // FADDP
					case 1: this.fpuSet(m.rm, a * b); this.fpuPop(); return STEP_OK; // FMULP
					case 4: this.fpuSet(m.rm, b - a); this.fpuPop(); return STEP_OK; // FSUBRP
					case 5: this.fpuSet(m.rm, a - b); this.fpuPop(); return STEP_OK; // FSUBP
					case 6: this.fpuSet(m.rm, b / a); this.fpuPop(); return STEP_OK; // FDIVRP
					case 7: this.fpuSet(m.rm, a / b); this.fpuPop(); return STEP_OK; // FDIVP
				}
				break;
			}

			case 0xdf: {
				if (m.isMem) {
					switch (m.reg) {
						case 0: // FILD m16int
							this.fpuPush(this.mem.readI16(m.addr));
							return STEP_OK;
						case 1: // FISTTP m16int
							this.mem.writeU16(m.addr, this.fpuToInt16(Math.trunc(this.fpuPop())));
							return STEP_OK;
						case 2: // FIST m16int
							this.mem.writeU16(m.addr, this.fpuToInt16(this.fpuRound(this.fpuGet(0))));
							return STEP_OK;
						case 3: // FISTP m16int
							this.mem.writeU16(m.addr, this.fpuToInt16(this.fpuRound(this.fpuPop())));
							return STEP_OK;
						case 5: // FILD m64int
							this.fpuPush(Number(this.mem.readI64(m.addr)));
							return STEP_OK;
						case 7: // FISTP m64int
							this.mem.writeU64(m.addr, this.fpuToInt64(this.fpuRound(this.fpuPop())));
							return STEP_OK;
					}
					break;
				}
				if (modrmByte === 0xe0) { // FNSTSW AX
					this.setReg16(REG.EAX, this.getFpuStatusWord());
					return STEP_OK;
				}
				if (m.reg === 5 || m.reg === 6) { // FUCOMIP / FCOMIP
					this.fpuCompareFlags(this.fpuGet(0), this.fpuGet(m.rm));
					this.fpuPop();
					return STEP_OK;
				}
				break;
			}
		}

		throw new X86DecodeError(
			`Unsupported x87 FPU opcode 0x${op.toString(16).padStart(2, '0')} /${m.reg} (modrm=0x${modrmByte.toString(16).padStart(2, '0')})`,
			startEip,
			op,
		);
	}

	private execStringOp(op: number, op16: boolean, rep: 0 | 0xf2 | 0xf3): CpuStepResult {
		if (rep !== 0 && this.regs[REG.ECX] === 0) return STEP_OK;
		const isByte = (op & 1) === 0;
		const size = isByte ? 1 : op16 ? 2 : 4;
		const step = (this.eflags & EFLAGS.DF) !== 0 ? -size : size;
		const isCmpOrScas = op === 0xa6 || op === 0xa7 || op === 0xae || op === 0xaf;

		while (true) {
			const esi = this.regs[REG.ESI];
			const edi = this.regs[REG.EDI];
			if (op === 0xa4) {
				this.mem.writeU8(edi, this.mem.readU8(esi));
				this.regs[REG.ESI] = (esi + step) >>> 0;
				this.regs[REG.EDI] = (edi + step) >>> 0;
			} else if (op === 0xa5) {
				if (op16) this.mem.writeU16(edi, this.mem.readU16(esi));
				else this.mem.writeU32(edi, this.mem.readU32(esi));
				this.regs[REG.ESI] = (esi + step) >>> 0;
				this.regs[REG.EDI] = (edi + step) >>> 0;
			} else if (op === 0xaa) {
				this.mem.writeU8(edi, this.getReg8(REG.EAX));
				this.regs[REG.EDI] = (edi + step) >>> 0;
			} else if (op === 0xab) {
				if (op16) this.mem.writeU16(edi, this.getReg16(REG.EAX));
				else this.mem.writeU32(edi, this.regs[REG.EAX]);
				this.regs[REG.EDI] = (edi + step) >>> 0;
			} else if (op === 0xac) {
				this.setReg8(REG.EAX, this.mem.readU8(esi));
				this.regs[REG.ESI] = (esi + step) >>> 0;
			} else if (op === 0xad) {
				if (op16) this.setReg16(REG.EAX, this.mem.readU16(esi));
				else this.regs[REG.EAX] = this.mem.readU32(esi);
				this.regs[REG.ESI] = (esi + step) >>> 0;
			} else if (op === 0xa6) {
				this.aluSub(this.mem.readU8(esi), this.mem.readU8(edi), 0, 8);
				this.regs[REG.ESI] = (esi + step) >>> 0;
				this.regs[REG.EDI] = (edi + step) >>> 0;
			} else if (op === 0xa7) {
				if (op16) this.aluSub(this.mem.readU16(esi), this.mem.readU16(edi), 0, 16);
				else this.aluSub(this.mem.readU32(esi), this.mem.readU32(edi), 0, 32);
				this.regs[REG.ESI] = (esi + step) >>> 0;
				this.regs[REG.EDI] = (edi + step) >>> 0;
			} else if (op === 0xae) {
				this.aluSub(this.getReg8(REG.EAX), this.mem.readU8(edi), 0, 8);
				this.regs[REG.EDI] = (edi + step) >>> 0;
			} else if (op === 0xaf) {
				if (op16) this.aluSub(this.getReg16(REG.EAX), this.mem.readU16(edi), 0, 16);
				else this.aluSub(this.regs[REG.EAX], this.mem.readU32(edi), 0, 32);
				this.regs[REG.EDI] = (edi + step) >>> 0;
			}

			if (rep === 0) return STEP_OK;
			const nextEcx = (this.regs[REG.ECX] - 1) >>> 0;
			this.regs[REG.ECX] = nextEcx;
			if (isCmpOrScas) {
				const zf = (this.eflags & EFLAGS.ZF) !== 0;
				if (rep === 0xf3 && !zf) break;
				if (rep === 0xf2 && zf) break;
			}
			if (nextEcx === 0) break;
		}
		return STEP_OK;
	}
}
