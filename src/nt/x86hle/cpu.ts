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
import { X86HleJit, type X86JitStats } from './x86Jit';
import { defaultAotWasmLoader, type LoadedAotModule } from './aotWasmLoader';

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
	jitEnabled = true;
	readonly jit: X86HleJit;
	private interpInstructionCount = 0;

	// x87 FPU state (8-slot register stack)
	readonly st = new Float64Array(8);
	fpuTop = 0;
	fpuStatusWord = 0;
	fpuControlWord = 0x037f;
	fpuTagWord = 0xffff;

	// MMX MM0..MM7 (8 x 64-bit, kept separate from XMM0..XMM7 so MMX never clobbers XMM)
	readonly mmBuf = new ArrayBuffer(8 * 8);
	readonly mmU32 = new Uint32Array(this.mmBuf);
	readonly mmI32 = new Int32Array(this.mmBuf);
	readonly mmU16 = new Uint16Array(this.mmBuf);
	readonly mmI16 = new Int16Array(this.mmBuf);
	readonly mmU8 = new Uint8Array(this.mmBuf);
	readonly mmI8 = new Int8Array(this.mmBuf);

	// SSE / SSE2 XMM0..XMM7 (8 x 128-bit)
	readonly xmmBuf = new ArrayBuffer(8 * 16);
	readonly xmmF64 = new Float64Array(this.xmmBuf);
	readonly xmmF32 = new Float32Array(this.xmmBuf);
	readonly xmmU32 = new Uint32Array(this.xmmBuf);
	readonly xmmI32 = new Int32Array(this.xmmBuf);
	readonly xmmU16 = new Uint16Array(this.xmmBuf);
	readonly xmmI16 = new Int16Array(this.xmmBuf);
	readonly xmmU8 = new Uint8Array(this.xmmBuf);
	readonly xmmI8 = new Int8Array(this.xmmBuf);
	mxcsr = 0x1f80;

	// Reusable scratch buffers to avoid per-instruction heap allocations in hot loops
	private readonly modRm: ModRmDecoded = { mod: 0, reg: 0, rm: 0, isMem: false, addr: 0 };
	private addr16 = false;
	private readonly xmmTmpBuf = new ArrayBuffer(16);
	private readonly xmmTmpU32 = new Uint32Array(this.xmmTmpBuf);
	private readonly xmmTmpI32 = new Int32Array(this.xmmTmpBuf);
	private readonly xmmTmpU16 = new Uint16Array(this.xmmTmpBuf);
	private readonly xmmTmpI16 = new Int16Array(this.xmmTmpBuf);
	private readonly xmmTmpU8 = new Uint8Array(this.xmmTmpBuf);
	private readonly xmmTmpI8 = new Int8Array(this.xmmTmpBuf);
	private readonly xmmTmpF32 = new Float32Array(this.xmmTmpBuf);
	private readonly xmmTmpF64 = new Float64Array(this.xmmTmpBuf);
	private readonly xmmTmp2Buf = new ArrayBuffer(16);
	private readonly xmmTmp2U8 = new Uint8Array(this.xmmTmp2Buf);
	private readonly xmmTmp2U16 = new Uint16Array(this.xmmTmp2Buf);
	private readonly xmmTmp2I16 = new Int16Array(this.xmmTmp2Buf);
	private readonly xmmTmp2U32 = new Uint32Array(this.xmmTmp2Buf);
	private readonly xmmTmp2I32 = new Int32Array(this.xmmTmp2Buf);

	constructor(mem: GuestMemory) {
		this.mem = mem;
		this.regs[REG.ESP] = STACK_TOP;
		this.jit = new X86HleJit();
		this.mem.addCodeInvalidationListener((addr, len) => this.jit.invalidateRange(addr, len));
	}

	get jitStats(): X86JitStats {
		return this.jit.getStats(this.interpInstructionCount);
	}

	attachAotModule(mod: LoadedAotModule): void {
		this.jit.attachAotModule(mod);
	}

	prefetchAotForPe(peBytes: Uint8Array, loadBase: number, knownSha256?: string): Promise<void> {
		if (!this.jitEnabled) return Promise.resolve();
		return defaultAotWasmLoader.prefetchForPeBytes(
			peBytes,
			this.mem,
			loadBase,
			(mod) => this.jit.attachAotModule(mod),
			knownSha256,
		);
	}

	stepBurst(maxSteps: number, onSyncHle?: (cpu: X86Cpu, thunkAddr: number) => boolean): number {
		if (!this.jitEnabled || maxSteps <= 0 || this.halted) return 0;
		return this.jit.runJitBurst(this, maxSteps, onSyncHle);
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
		for (let i = 0; i < maxSteps; ) {
			if ((this.eip >>> 0) === CALLBACK_RETURN_SENTINEL) {
				returnedNormally = true;
				break;
			}
			if (this.jitEnabled) {
				const ran = this.jit.runJitBurst(this, maxSteps - i);
				if (ran > 0) {
					i += ran;
					continue;
				}
			}
			i++;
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
		for (let i = 0; i < maxSteps; ) {
			if ((this.eip >>> 0) === CALLBACK_RETURN_SENTINEL) {
				returnedNormally = true;
				break;
			}
			if (this.jitEnabled) {
				const ran = this.jit.runJitBurst(this, maxSteps - i);
				if (ran > 0) {
					i += ran;
					continue;
				}
			}
			i++;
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

		if (this.addr16) {
			let ea = 0;
			if (mod === 0 && rm === 6) {
				ea = this.fetchU16();
			} else {
				const bx = this.regs[REG.EBX] & 0xffff;
				const bp = this.regs[REG.EBP] & 0xffff;
				const si = this.regs[REG.ESI] & 0xffff;
				const di = this.regs[REG.EDI] & 0xffff;
				switch (rm) {
					case 0: ea = bx + si; break;
					case 1: ea = bx + di; break;
					case 2: ea = bp + si; break;
					case 3: ea = bp + di; break;
					case 4: ea = si; break;
					case 5: ea = di; break;
					case 6: ea = bp; break;
					case 7: ea = bx; break;
				}
				if (mod === 1) ea += this.fetchI8();
				else if (mod === 2) ea += this.fetchU16();
			}
			out.isMem = true;
			out.addr = ((ea & 0xffff) + segBase) >>> 0;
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
		this.addr16 = false;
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
			} else if (op === 0x67) {
				this.addr16 = true;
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
		this.interpInstructionCount++;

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

			case 0x60: { // PUSHAD / PUSHA
				if (op16) {
					const origSp = this.getReg16(REG.ESP);
					this.push16(this.getReg16(REG.EAX));
					this.push16(this.getReg16(REG.ECX));
					this.push16(this.getReg16(REG.EDX));
					this.push16(this.getReg16(REG.EBX));
					this.push16(origSp);
					this.push16(this.getReg16(REG.EBP));
					this.push16(this.getReg16(REG.ESI));
					this.push16(this.getReg16(REG.EDI));
				} else {
					const origEsp = this.regs[REG.ESP];
					this.push32(this.regs[REG.EAX]);
					this.push32(this.regs[REG.ECX]);
					this.push32(this.regs[REG.EDX]);
					this.push32(this.regs[REG.EBX]);
					this.push32(origEsp);
					this.push32(this.regs[REG.EBP]);
					this.push32(this.regs[REG.ESI]);
					this.push32(this.regs[REG.EDI]);
				}
				return STEP_OK;
			}

			case 0x61: { // POPAD / POPA
				if (op16) {
					this.setReg16(REG.EDI, this.pop16());
					this.setReg16(REG.ESI, this.pop16());
					this.setReg16(REG.EBP, this.pop16());
					this.pop16(); // skip SP
					this.setReg16(REG.EBX, this.pop16());
					this.setReg16(REG.EDX, this.pop16());
					this.setReg16(REG.ECX, this.pop16());
					this.setReg16(REG.EAX, this.pop16());
				} else {
					this.regs[REG.EDI] = this.pop32();
					this.regs[REG.ESI] = this.pop32();
					this.regs[REG.EBP] = this.pop32();
					this.pop32(); // skip ESP
					this.regs[REG.EBX] = this.pop32();
					this.regs[REG.EDX] = this.pop32();
					this.regs[REG.ECX] = this.pop32();
					this.regs[REG.EAX] = this.pop32();
				}
				return STEP_OK;
			}

			case 0x62: { // BOUND r32/r16, m32&32/m16&16
				const m = this.decodeModRm(segBase);
				if (m.isMem) {
					if (op16) {
						const idx = (this.getReg16(m.reg) << 16) >> 16;
						const lo = this.mem.readI16(m.addr);
						const hi = this.mem.readI16((m.addr + 2) >>> 0);
						if (idx < lo || idx > hi) {
							this.halted = true;
							return { kind: 'int3', eip: startEip };
						}
					} else {
						const idx = this.regs[m.reg] | 0;
						const lo = this.mem.readI32(m.addr);
						const hi = this.mem.readI32((m.addr + 4) >>> 0);
						if (idx < lo || idx > hi) {
							this.halted = true;
							return { kind: 'int3', eip: startEip };
						}
					}
				}
				return STEP_OK;
			}

			case 0x63: { // ARPL r/m16, r16
				const m = this.decodeModRm(segBase);
				const dst = this.readRm16(m);
				const src = this.getReg16(m.reg);
				if ((dst & 3) < (src & 3)) {
					this.setFlag(EFLAGS.ZF, true);
					this.writeRm16(m, (dst & ~3) | (src & 3));
				} else {
					this.setFlag(EFLAGS.ZF, false);
				}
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

			case 0x6c: // INSB (ring-3 HLE safe port read -> 0xFF)
			case 0x6d: // INSW / INSD
			case 0x6e: // OUTSB (ring-3 HLE safe no-op)
			case 0x6f: { // OUTSW / OUTSD
				if (rep !== 0 && this.regs[REG.ECX] === 0) return STEP_OK;
				const isByte = (op & 1) === 0;
				const size = isByte ? 1 : op16 ? 2 : 4;
				const delta = (this.eflags & EFLAGS.DF) !== 0 ? -size : size;
				while (true) {
					if (op === 0x6c) {
						this.mem.writeU8(this.regs[REG.EDI], 0xff);
						this.regs[REG.EDI] = (this.regs[REG.EDI] + delta) >>> 0;
					} else if (op === 0x6d) {
						if (op16) this.mem.writeU16(this.regs[REG.EDI], 0xffff);
						else this.mem.writeU32(this.regs[REG.EDI], 0xffff_ffff);
						this.regs[REG.EDI] = (this.regs[REG.EDI] + delta) >>> 0;
					} else {
						this.regs[REG.ESI] = (this.regs[REG.ESI] + delta) >>> 0;
					}
					if (rep === 0) return STEP_OK;
					const nextEcx = (this.regs[REG.ECX] - 1) >>> 0;
					this.regs[REG.ECX] = nextEcx;
					if (nextEcx === 0) break;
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

			case 0x8c: { // MOV r/m16, Sreg
				const m = this.decodeModRm(segBase);
				const segVal = this.segs[m.reg % 6] ?? 0;
				if (m.isMem || op16) this.writeRm16(m, segVal);
				else this.regs[m.rm] = segVal;
				return STEP_OK;
			}

			case 0x8d: { // LEA r32, m
				const m = this.decodeModRm(0);
				if (op16) this.setReg16(m.reg, m.addr & 0xffff);
				else this.regs[m.reg] = m.addr;
				return STEP_OK;
			}

			case 0x8e: { // MOV Sreg, r/m16
				const m = this.decodeModRm(segBase);
				const val = this.readRm16(m);
				if (m.reg < 6) this.segs[m.reg] = val;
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

			case 0x9a: { // CALL ptr16:32 / ptr16:16 (far call)
				const off = op16 ? this.fetchU16() : this.fetchU32();
				const sel = this.fetchU16();
				if (op16) {
					this.push16(this.segs[1]);
					this.push16(this.eip & 0xffff);
				} else {
					this.push32(this.segs[1]);
					this.push32(this.eip);
				}
				this.segs[1] = sel;
				this.eip = off >>> 0;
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

			case 0xa0: { // MOV AL, [moffs32/16]
				const addr = ((this.addr16 ? this.fetchU16() : this.fetchU32()) + segBase) >>> 0;
				this.setReg8(REG.EAX, this.mem.readU8(addr));
				return STEP_OK;
			}

			case 0xa1: { // MOV EAX, [moffs32/16]
				const addr = ((this.addr16 ? this.fetchU16() : this.fetchU32()) + segBase) >>> 0;
				if (op16) this.setReg16(REG.EAX, this.mem.readU16(addr));
				else this.regs[REG.EAX] = this.mem.readU32(addr);
				return STEP_OK;
			}

			case 0xa2: { // MOV [moffs32/16], AL
				const addr = ((this.addr16 ? this.fetchU16() : this.fetchU32()) + segBase) >>> 0;
				this.mem.writeU8(addr, this.getReg8(REG.EAX));
				return STEP_OK;
			}

			case 0xa3: { // MOV [moffs32/16], EAX
				const addr = ((this.addr16 ? this.fetchU16() : this.fetchU32()) + segBase) >>> 0;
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

			case 0xca: { // RETF imm16
				const imm = this.fetchU16();
				if (op16) {
					const retIp = this.pop16();
					this.segs[1] = this.pop16();
					this.eip = retIp;
				} else {
					const retIp = this.pop32();
					this.segs[1] = this.pop32() & 0xffff;
					this.eip = retIp;
				}
				this.regs[REG.ESP] = (this.regs[REG.ESP] + imm) >>> 0;
				return STEP_OK;
			}

			case 0xcb: { // RETF
				if (op16) {
					const retIp = this.pop16();
					this.segs[1] = this.pop16();
					this.eip = retIp;
				} else {
					const retIp = this.pop32();
					this.segs[1] = this.pop32() & 0xffff;
					this.eip = retIp;
				}
				return STEP_OK;
			}

			case 0xcc: // INT3
				return { kind: 'int3', eip: startEip };

			case 0xcd: { // INT imm8
				const vec = this.fetchU8();
				if (vec === 0x03 || vec === 0x29) {
					return { kind: 'int3', eip: startEip };
				}
				return STEP_OK;
			}

			case 0xcf: { // IRET / IRETD
				if (op16) {
					this.eip = this.pop16();
					this.segs[1] = this.pop16();
					this.eflags = (this.eflags & 0xffff_0000) | (this.pop16() & 0x0dd5) | 0x0000_0202;
				} else {
					this.eip = this.pop32();
					this.segs[1] = this.pop32() & 0xffff;
					this.eflags = (this.pop32() & 0x0025_0dd5) | 0x0000_0202;
				}
				return STEP_OK;
			}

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

			case 0xe4: { // IN AL, imm8 (ring-3 HLE safe fallback)
				this.fetchU8();
				this.setReg8(REG.EAX, 0xff);
				return STEP_OK;
			}

			case 0xe5: { // IN AX/EAX, imm8 (ring-3 HLE safe fallback)
				this.fetchU8();
				if (op16) this.setReg16(REG.EAX, 0xffff);
				else this.regs[REG.EAX] = 0xffff_ffff;
				return STEP_OK;
			}

			case 0xe6: // OUT imm8, AL (ring-3 HLE safe no-op)
			case 0xe7: { // OUT imm8, AX/EAX
				this.fetchU8();
				return STEP_OK;
			}

			case 0xe8: { // CALL rel32 / rel16
				if (op16) {
					const disp = (this.fetchU16() << 16) >> 16;
					this.push16(this.eip & 0xffff);
					this.eip = ((this.eip + disp) & 0xffff) >>> 0;
				} else {
					const disp = this.fetchI32();
					this.push32(this.eip);
					this.eip = (this.eip + disp) >>> 0;
				}
				return STEP_OK;
			}

			case 0xe9: { // JMP rel32 / rel16
				if (op16) {
					const disp = (this.fetchU16() << 16) >> 16;
					this.eip = ((this.eip + disp) & 0xffff) >>> 0;
				} else {
					const disp = this.fetchI32();
					this.eip = (this.eip + disp) >>> 0;
				}
				return STEP_OK;
			}

			case 0xea: { // JMP ptr16:32 / ptr16:16 (far jump)
				const off = op16 ? this.fetchU16() : this.fetchU32();
				const sel = this.fetchU16();
				this.segs[1] = sel;
				this.eip = off >>> 0;
				return STEP_OK;
			}

			case 0xeb: { // JMP rel8
				const disp = this.fetchI8();
				this.eip = (this.eip + disp) >>> 0;
				return STEP_OK;
			}

			case 0xec: { // IN AL, DX (ring-3 HLE safe fallback)
				this.setReg8(REG.EAX, 0xff);
				return STEP_OK;
			}

			case 0xed: { // IN AX/EAX, DX (ring-3 HLE safe fallback)
				if (op16) this.setReg16(REG.EAX, 0xffff);
				else this.regs[REG.EAX] = 0xffff_ffff;
				return STEP_OK;
			}

			case 0xee: // OUT DX, AL (ring-3 HLE safe no-op)
			case 0xef: // OUT DX, AX/EAX
				return STEP_OK;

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

			case 0xc4: { // 3-byte VEX prefix (when byte1[7:6] == 11) OR LES r32/r16, m16:32/16
				const v1 = this.fetchU8();
				if ((v1 & 0xc0) === 0xc0) {
					return this.execVex3(v1, segBase, startEip);
				}
				this.eip = (this.eip - 1) >>> 0;
				const m = this.decodeModRm(segBase);
				if (m.isMem) {
					if (op16) {
						this.setReg16(m.reg, this.mem.readU16(m.addr));
						this.segs[0] = this.mem.readU16((m.addr + 2) >>> 0);
					} else {
						this.regs[m.reg] = this.mem.readU32(m.addr);
						this.segs[0] = this.mem.readU16((m.addr + 4) >>> 0);
					}
				}
				return STEP_OK;
			}

			case 0xc5: { // 2-byte VEX prefix (when byte1[7:6] == 11) OR LDS r32/r16, m16:32/16
				const v1 = this.fetchU8();
				if ((v1 & 0xc0) === 0xc0) {
					return this.execVex2(v1, segBase, startEip);
				}
				this.eip = (this.eip - 1) >>> 0;
				const m = this.decodeModRm(segBase);
				if (m.isMem) {
					if (op16) {
						this.setReg16(m.reg, this.mem.readU16(m.addr));
						this.segs[3] = this.mem.readU16((m.addr + 2) >>> 0);
					} else {
						this.regs[m.reg] = this.mem.readU32(m.addr);
						this.segs[3] = this.mem.readU16((m.addr + 4) >>> 0);
					}
				}
				return STEP_OK;
			}

			case 0xce: { // INTO
				if ((this.eflags & EFLAGS.OF) !== 0) {
					this.halted = true;
					return { kind: 'int3', eip: startEip };
				}
				return STEP_OK;
			}

			case 0xd6: { // SALC / SETALC
				this.setReg8(REG.EAX, (this.eflags & EFLAGS.CF) !== 0 ? 0xff : 0x00);
				return STEP_OK;
			}

			case 0xf1: { // INT1 / ICEBP
				return { kind: 'int3', eip: startEip };
			}

			case 0xf4: { // HLT
				this.halted = true;
				return STEP_HALTED;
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
						const target = op16 ? this.readRm16(m) : this.readRm32(m);
						if (op16) this.push16(this.eip & 0xffff);
						else this.push32(this.eip);
						this.eip = target;
						return STEP_OK;
					}
					case 3: { // CALL m16:32 / m16:16 (far indirect call)
						if (m.isMem) {
							const off = op16 ? this.mem.readU16(m.addr) : this.mem.readU32(m.addr);
							const sel = this.mem.readU16((m.addr + (op16 ? 2 : 4)) >>> 0);
							if (op16) {
								this.push16(this.segs[1]);
								this.push16(this.eip & 0xffff);
							} else {
								this.push32(this.segs[1]);
								this.push32(this.eip);
							}
							this.segs[1] = sel;
							this.eip = off >>> 0;
							return STEP_OK;
						}
						break;
					}
					case 4: { // JMP r/m32 (used for IAT thunks JMP [imm32])
						this.eip = op16 ? this.readRm16(m) : this.readRm32(m);
						return STEP_OK;
					}
					case 5: { // JMP m16:32 / m16:16 (far indirect jump)
						if (m.isMem) {
							const off = op16 ? this.mem.readU16(m.addr) : this.mem.readU32(m.addr);
							const sel = this.mem.readU16((m.addr + (op16 ? 2 : 4)) >>> 0);
							this.segs[1] = sel;
							this.eip = off >>> 0;
							return STEP_OK;
						}
						break;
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

	private execVex2(v1: number, segBase: number, startEip: number): CpuStepResult {
		const op = this.fetchU8();
		const vvvv = ((~v1) >>> 3) & 7;
		const pp = v1 & 3;
		if (op === 0x77) { // VZEROUPPER / VZEROALL
			if ((v1 & 0x04) !== 0) {
				// VZEROALL clears XMM0..XMM7
				this.xmmU32.fill(0);
			}
			return STEP_OK;
		}
		const m = this.decodeModRm(segBase);
		if (op === 0x10 || op === 0x28 || op === 0x6f) { // VMOVUPS/VMOVUPD/VMOVAPS/VMOVAPD/VMOVDQA/VMOVDQU xmm, xmm/m128
			if (pp === 0 || pp === 1 || (op === 0x6f && pp === 2)) {
				this.readXmm128(m, this.xmmTmpU32);
				this.xmmU32.set(this.xmmTmpU32, m.reg * 4);
				return STEP_OK;
			}
		}
		if (op === 0x11 || op === 0x29 || op === 0x7f) { // VMOVUPS/VMOVUPD/VMOVAPS/VMOVAPD/VMOVDQA/VMOVDQU xmm/m128, xmm
			if (pp === 0 || pp === 1 || (op === 0x7f && pp === 2)) {
				this.writeXmm128(m, m.reg);
				return STEP_OK;
			}
		}
		if (op === 0xef && pp === 1) { // VPXOR xmm1, xmm2, xmm3/m128
			this.readXmm128(m, this.xmmTmpU32);
			const dst = m.reg * 4;
			const src1 = vvvv * 4;
			for (let i = 0; i < 4; i++) this.xmmU32[dst + i] = (this.xmmU32[src1 + i] ^ this.xmmTmpU32[i]) >>> 0;
			return STEP_OK;
		}
		if (op === 0xeb && pp === 1) { // VPOR xmm1, xmm2, xmm3/m128
			this.readXmm128(m, this.xmmTmpU32);
			const dst = m.reg * 4;
			const src1 = vvvv * 4;
			for (let i = 0; i < 4; i++) this.xmmU32[dst + i] = (this.xmmU32[src1 + i] | this.xmmTmpU32[i]) >>> 0;
			return STEP_OK;
		}
		if (op === 0xdb && pp === 1) { // VPAND xmm1, xmm2, xmm3/m128
			this.readXmm128(m, this.xmmTmpU32);
			const dst = m.reg * 4;
			const src1 = vvvv * 4;
			for (let i = 0; i < 4; i++) this.xmmU32[dst + i] = (this.xmmU32[src1 + i] & this.xmmTmpU32[i]) >>> 0;
			return STEP_OK;
		}
		throw new X86DecodeError(`Unsupported VEX2 opcode pp=${pp} op=0x${op.toString(16)}`, startEip, op);
	}

	private execVex3(v1: number, segBase: number, startEip: number): CpuStepResult {
		const v2 = this.fetchU8();
		const op = this.fetchU8();
		const mapSelect = v1 & 0x1f;
		const vvvv = ((~v2) >>> 3) & 7;
		const pp = v2 & 3;
		const m = this.decodeModRm(segBase);

		// BMI1: VEX.LZ.0F38.W0 (mapSelect === 2, pp === 0)
		if (mapSelect === 2 && pp === 0) {
			if (op === 0xf2) { // ANDN r32a, r32b, r/m32
				const src1 = this.regs[vvvv];
				const src2 = this.readRm32(m);
				const res = ((~src1) & src2) >>> 0;
				this.regs[m.reg] = res;
				this.setFlag(EFLAGS.SF, (res & 0x8000_0000) !== 0);
				this.setFlag(EFLAGS.ZF, res === 0);
				this.setFlag(EFLAGS.CF, false);
				this.setFlag(EFLAGS.OF, false);
				return STEP_OK;
			}
			if (op === 0xf3) {
				const src = this.readRm32(m);
				if (m.reg === 1) { // BLSR r32a, r/m32
					const res = (src & ((src - 1) >>> 0)) >>> 0;
					this.regs[vvvv] = res;
					this.setFlag(EFLAGS.SF, (res & 0x8000_0000) !== 0);
					this.setFlag(EFLAGS.ZF, res === 0);
					this.setFlag(EFLAGS.CF, src === 0);
					this.setFlag(EFLAGS.OF, false);
					return STEP_OK;
				}
				if (m.reg === 2) { // BLSMSK r32a, r/m32
					const res = (src ^ ((src - 1) >>> 0)) >>> 0;
					this.regs[vvvv] = res;
					this.setFlag(EFLAGS.SF, (res & 0x8000_0000) !== 0);
					this.setFlag(EFLAGS.ZF, false);
					this.setFlag(EFLAGS.CF, src === 0);
					this.setFlag(EFLAGS.OF, false);
					return STEP_OK;
				}
				if (m.reg === 3) { // BLSI r32a, r/m32
					const res = (src & ((-src) >>> 0)) >>> 0;
					this.regs[vvvv] = res;
					this.setFlag(EFLAGS.SF, (res & 0x8000_0000) !== 0);
					this.setFlag(EFLAGS.ZF, res === 0);
					this.setFlag(EFLAGS.CF, src !== 0);
					this.setFlag(EFLAGS.OF, false);
					return STEP_OK;
				}
			}
			if (op === 0xf7) { // BEXTR r32a, r/m32, r32b
				const src1 = this.readRm32(m);
				const ctrl = this.regs[vvvv];
				const start = ctrl & 0xff;
				const len = (ctrl >>> 8) & 0xff;
				let res = 0;
				if (start < 32 && len > 0) {
					const shifted = src1 >>> start;
					res = len >= 32 ? shifted : (shifted & ((1 << len) - 1)) >>> 0;
				}
				this.regs[m.reg] = res;
				this.setFlag(EFLAGS.ZF, res === 0);
				this.setFlag(EFLAGS.CF, false);
				this.setFlag(EFLAGS.OF, false);
				return STEP_OK;
			}
		}

		throw new X86DecodeError(`Unsupported VEX3 opcode map=${mapSelect} pp=${pp} op=0x${op.toString(16)}`, startEip, op);
	}

	private readMm64(m: ModRmDecoded, out: Uint32Array): void {
		if (m.isMem) {
			out[0] = this.mem.readU32(m.addr);
			out[1] = this.mem.readU32((m.addr + 4) >>> 0);
		} else {
			const off = m.rm * 2;
			out[0] = this.mmU32[off];
			out[1] = this.mmU32[off + 1];
		}
		out[2] = 0;
		out[3] = 0;
	}

	private readMm32(m: ModRmDecoded, out: Uint32Array): void {
		if (m.isMem) {
			out[0] = this.mem.readU32(m.addr);
		} else {
			out[0] = this.mmU32[m.rm * 2];
		}
		out[1] = 0;
		out[2] = 0;
		out[3] = 0;
	}

	private writeMm64(m: ModRmDecoded, srcReg: number): void {
		const off = srcReg * 2;
		if (m.isMem) {
			this.mem.writeU32(m.addr, this.mmU32[off]);
			this.mem.writeU32((m.addr + 4) >>> 0, this.mmU32[off + 1]);
		} else {
			const dst = m.rm * 2;
			this.mmU32[dst] = this.mmU32[off];
			this.mmU32[dst + 1] = this.mmU32[off + 1];
		}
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

			case 0x00: { // Group 6: SLDT, STR, LLDT, LTR, VERR, VERW
				const m = this.decodeModRm(segBase);
				switch (m.reg) {
					case 0: // SLDT r/m16|32
						if (m.isMem || op16) this.writeRm16(m, 0);
						else this.regs[m.rm] = 0;
						return STEP_OK;
					case 1: // STR r/m16|32
						if (m.isMem || op16) this.writeRm16(m, 0x0040);
						else this.regs[m.rm] = 0x0040;
						return STEP_OK;
					case 2: // LLDT r/m16
					case 3: // LTR r/m16
						return STEP_OK;
					case 4: // VERR r/m16
					case 5: { // VERW r/m16
						const sel = this.readRm16(m);
						this.setFlag(EFLAGS.ZF, (sel & 0xfffc) !== 0);
						return STEP_OK;
					}
				}
				return STEP_OK;
			}

			case 0x01: { // Group 7: RDTSCP, XGETBV, SMSW, SGDT, SIDT, SLDT, STR
				const m = this.decodeModRm(segBase);
				const modrmByte = (m.mod << 6) | (m.reg << 3) | m.rm;
				if (modrmByte === 0xf9) { // RDTSCP
					const ticks = this.instructionCount * 16;
					this.regs[REG.EAX] = ticks >>> 0;
					this.regs[REG.EDX] = Math.floor(ticks / 4294967296) >>> 0;
					this.regs[REG.ECX] = 0;
					return STEP_OK;
				}
				if (modrmByte === 0xd0) { // XGETBV
					// XCR0 = x87 (1) | SSE (2) = 0x3
					this.regs[REG.EAX] = 0x3;
					this.regs[REG.EDX] = 0;
					return STEP_OK;
				}
				if (m.reg === 4) { // SMSW r/m16|32
					const msw = 0x0031; // PE | ET | NE
					if (m.isMem || op16) this.writeRm16(m, msw);
					else this.regs[m.rm] = msw;
					return STEP_OK;
				}
				if (m.isMem && (m.reg === 0 || m.reg === 1)) { // SGDT / SIDT m6
					this.mem.writeU16(m.addr, 0x00ff);
					this.mem.writeU32((m.addr + 2) >>> 0, 0);
					return STEP_OK;
				}
				return STEP_OK;
			}

			case 0x02: { // LAR r32/r16, r/m16
				const m = this.decodeModRm(segBase);
				const sel = this.readRm16(m);
				if ((sel & 0xfffc) !== 0) {
					const ar = (sel & 0xfffc) === 0x0018 ? 0x00cf_fb00 : 0x00cf_f300;
					if (op16) this.setReg16(m.reg, ar & 0xffff);
					else this.regs[m.reg] = ar;
					this.setFlag(EFLAGS.ZF, true);
				} else {
					this.setFlag(EFLAGS.ZF, false);
				}
				return STEP_OK;
			}

			case 0x03: { // LSL r32/r16, r/m16
				const m = this.decodeModRm(segBase);
				const sel = this.readRm16(m);
				if ((sel & 0xfffc) !== 0) {
					if (op16) this.setReg16(m.reg, 0xffff);
					else this.regs[m.reg] = 0xffff_ffff;
					this.setFlag(EFLAGS.ZF, true);
				} else {
					this.setFlag(EFLAGS.ZF, false);
				}
				return STEP_OK;
			}

			case 0x05: // SYSCALL (ring-3 HLE no-op)
			case 0x06: // CLTS
			case 0x08: // INVD
			case 0x09: // WBINVD
			case 0x30: // WRMSR
			case 0x34: // SYSENTER
			case 0x35: // SYSEXIT
				return STEP_OK;

			case 0x32: // RDMSR
			case 0x33: { // RDPMC
				this.regs[REG.EAX] = 0;
				this.regs[REG.EDX] = 0;
				return STEP_OK;
			}

			case 0x20: // MOV r32, CRn
			case 0x21: { // MOV r32, DRn
				const m = this.decodeModRm(segBase);
				this.regs[m.rm] = (op2 === 0x20 && m.reg === 0) ? 0x8005_0033 : 0;
				return STEP_OK;
			}

			case 0x22: // MOV CRn, r32
			case 0x23: { // MOV DRn, r32
				this.decodeModRm(segBase);
				return STEP_OK;
			}

			case 0x0d: // PREFETCHW / NOP
			case 0x18: // PREFETCH* / HINT_NOP
			case 0x19: // HINT_NOP
			case 0x1a: // HINT_NOP
			case 0x1b: // HINT_NOP
			case 0x1c: // HINT_NOP
			case 0x1d: // HINT_NOP
			case 0x1e: // HINT_NOP / ENDBR32 / ENDBR64
			case 0x1f: { // Multi-byte NOP
				this.decodeModRm(segBase);
				return STEP_OK;
			}

			case 0x0e: { // FEMMS (3DNow! fast EMMS)
				this.fpuTagWord = 0xffff;
				this.fpuTop = 0;
				return STEP_OK;
			}

			case 0x28: { // MOVAPS / MOVAPD xmm, xmm/m128
				const m = this.decodeModRm(segBase);
				this.readXmm128(m, this.xmmTmpU32);
				this.xmmU32.set(this.xmmTmpU32, m.reg * 4);
				return STEP_OK;
			}

			case 0x29: // MOVAPS / MOVAPD xmm/m128, xmm
			case 0x2b: { // MOVNTPS / MOVNTPD m128, xmm
				const m = this.decodeModRm(segBase);
				this.writeXmm128(m, m.reg);
				return STEP_OK;
			}

			case 0xe7: { // MOVNTDQ m128, xmm (66) / MOVNTQ m64, mm (NP)
				const m = this.decodeModRm(segBase);
				if (op16) this.writeXmm128(m, m.reg);
				else this.writeMm64(m, m.reg);
				return STEP_OK;
			}

			case 0x2a: { // CVTSI2SS (F3) / CVTSI2SD (F2) / CVTPI2PD (66) / CVTPI2PS (NP)
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) {
					this.xmmF32[m.reg * 4] = this.readRm32(m) | 0;
				} else if (rep === 0xf2) {
					this.xmmF64[m.reg * 2] = this.readRm32(m) | 0;
				} else if (op16) { // CVTPI2PD xmm, mm/m64
					this.readMm64(m, this.xmmTmpU32);
					this.xmmF64[m.reg * 2] = this.xmmTmpI32[0];
					this.xmmF64[m.reg * 2 + 1] = this.xmmTmpI32[1];
				} else { // CVTPI2PS xmm, mm/m64
					this.readMm64(m, this.xmmTmpU32);
					this.xmmF32[m.reg * 4] = this.xmmTmpI32[0];
					this.xmmF32[m.reg * 4 + 1] = this.xmmTmpI32[1];
				}
				return STEP_OK;
			}

			case 0x2c: { // CVTTSS2SI (F3) / CVTTSD2SI (F2) / CVTTPD2PI (66) / CVTTPS2PI (NP)
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3 || rep === 0xf2) {
					const v = rep === 0xf3
						? (m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4])
						: (m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2]);
					const t = Math.trunc(v);
					this.regs[m.reg] = (!Number.isFinite(t) || t < -2147483648 || t > 2147483647) ? 0x8000_0000 : (t | 0) >>> 0;
				} else if (op16) { // CVTTPD2PI mm, xmm/m128
					this.readXmm128(m, this.xmmTmpU32);
					for (let i = 0; i < 2; i++) {
						const t = Math.trunc(this.xmmTmpF64[i]);
						this.mmU32[m.reg * 2 + i] = (!Number.isFinite(t) || t < -2147483648 || t > 2147483647) ? 0x8000_0000 : (t | 0) >>> 0;
					}
				} else { // CVTTPS2PI mm, xmm/m64
					const f0 = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					const f1 = m.isMem ? this.mem.readF32((m.addr + 4) >>> 0) : this.xmmF32[m.rm * 4 + 1];
					const t0 = Math.trunc(f0);
					const t1 = Math.trunc(f1);
					this.mmU32[m.reg * 2] = (!Number.isFinite(t0) || t0 < -2147483648 || t0 > 2147483647) ? 0x8000_0000 : (t0 | 0) >>> 0;
					this.mmU32[m.reg * 2 + 1] = (!Number.isFinite(t1) || t1 < -2147483648 || t1 > 2147483647) ? 0x8000_0000 : (t1 | 0) >>> 0;
				}
				return STEP_OK;
			}

			case 0x2d: { // CVTSS2SI (F3) / CVTSD2SI (F2) / CVTPD2PI (66) / CVTPS2PI (NP)
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3 || rep === 0xf2) {
					const v = rep === 0xf3
						? (m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4])
						: (m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2]);
					const r = this.sseRound(v, 4);
					this.regs[m.reg] = (!Number.isFinite(r) || r < -2147483648 || r > 2147483647) ? 0x8000_0000 : (r | 0) >>> 0;
				} else if (op16) { // CVTPD2PI mm, xmm/m128
					this.readXmm128(m, this.xmmTmpU32);
					for (let i = 0; i < 2; i++) {
						const r = this.sseRound(this.xmmTmpF64[i], 4);
						this.mmU32[m.reg * 2 + i] = (!Number.isFinite(r) || r < -2147483648 || r > 2147483647) ? 0x8000_0000 : (r | 0) >>> 0;
					}
				} else { // CVTPS2PI mm, xmm/m64
					const f0 = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					const f1 = m.isMem ? this.mem.readF32((m.addr + 4) >>> 0) : this.xmmF32[m.rm * 4 + 1];
					const r0 = this.sseRound(f0, 4);
					const r1 = this.sseRound(f1, 4);
					this.mmU32[m.reg * 2] = (!Number.isFinite(r0) || r0 < -2147483648 || r0 > 2147483647) ? 0x8000_0000 : (r0 | 0) >>> 0;
					this.mmU32[m.reg * 2 + 1] = (!Number.isFinite(r1) || r1 < -2147483648 || r1 > 2147483647) ? 0x8000_0000 : (r1 | 0) >>> 0;
				}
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

			case 0x38: // Three-byte 0F 38 (SSSE3 / SSE4.1 / MOVBE / CRC32)
				return this.execThreeByte38(segBase, op16, rep, startEip);

			case 0x3a: // Three-byte 0F 3A (SSSE3 / SSE4.1 / SSE4.2)
				return this.execThreeByte3A(segBase, op16, rep, startEip);

			case 0x50: { // MOVMSKPS / MOVMSKPD r32, xmm
				const m = this.decodeModRm(segBase);
				const src4 = m.rm * 4;
				if (op16) { // MOVMSKPD
					const b0 = (this.xmmU32[src4 + 1] >>> 31) & 1;
					const b1 = (this.xmmU32[src4 + 3] >>> 31) & 1;
					this.regs[m.reg] = (b0 | (b1 << 1)) >>> 0;
				} else { // MOVMSKPS
					const b0 = (this.xmmU32[src4] >>> 31) & 1;
					const b1 = (this.xmmU32[src4 + 1] >>> 31) & 1;
					const b2 = (this.xmmU32[src4 + 2] >>> 31) & 1;
					const b3 = (this.xmmU32[src4 + 3] >>> 31) & 1;
					this.regs[m.reg] = (b0 | (b1 << 1) | (b2 << 2) | (b3 << 3)) >>> 0;
				}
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

			case 0x52: { // RSQRTSS (F3) / RSQRTPS (NP)
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) {
					const b = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					this.xmmF32[m.reg * 4] = 1 / Math.sqrt(b);
				} else {
					this.readXmm128(m, this.xmmTmpU32);
					for (let i = 0; i < 4; i++) this.xmmF32[m.reg * 4 + i] = 1 / Math.sqrt(this.xmmTmpF32[i]);
				}
				return STEP_OK;
			}

			case 0x53: { // RCPSS (F3) / RCPPS (NP)
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) {
					const b = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					this.xmmF32[m.reg * 4] = 1 / b;
				} else {
					this.readXmm128(m, this.xmmTmpU32);
					for (let i = 0; i < 4; i++) this.xmmF32[m.reg * 4 + i] = 1 / this.xmmTmpF32[i];
				}
				return STEP_OK;
			}

			case 0x54: // ANDPS / ANDPD
			case 0x55: // ANDNPS / ANDNPD
			case 0x56: // ORPS / ORPD
			case 0x57: { // XORPS / XORPD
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

			case 0xef: { // PXOR xmm/mm
				const m = this.decodeModRm(segBase);
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst = m.reg * 4;
					for (let i = 0; i < 4; i++) this.xmmU32[dst + i] = (this.xmmU32[dst + i] ^ this.xmmTmpU32[i]) >>> 0;
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst = m.reg * 2;
					this.mmU32[dst] = (this.mmU32[dst] ^ this.xmmTmpU32[0]) >>> 0;
					this.mmU32[dst + 1] = (this.mmU32[dst + 1] ^ this.xmmTmpU32[1]) >>> 0;
				}
				return STEP_OK;
			}

			case 0x7c: { // HADDPS (F2) / HADDPD (66)
				const m = this.decodeModRm(segBase);
				this.readXmm128(m, this.xmmTmpU32);
				if (rep === 0xf2) { // HADDPS
					const dst4 = m.reg * 4;
					const a0 = this.xmmF32[dst4], a1 = this.xmmF32[dst4 + 1];
					const a2 = this.xmmF32[dst4 + 2], a3 = this.xmmF32[dst4 + 3];
					this.xmmF32[dst4] = a0 + a1;
					this.xmmF32[dst4 + 1] = a2 + a3;
					this.xmmF32[dst4 + 2] = this.xmmTmpF32[0] + this.xmmTmpF32[1];
					this.xmmF32[dst4 + 3] = this.xmmTmpF32[2] + this.xmmTmpF32[3];
				} else { // HADDPD
					const dst2 = m.reg * 2;
					const a0 = this.xmmF64[dst2], a1 = this.xmmF64[dst2 + 1];
					this.xmmF64[dst2] = a0 + a1;
					this.xmmF64[dst2 + 1] = this.xmmTmpF64[0] + this.xmmTmpF64[1];
				}
				return STEP_OK;
			}

			case 0x7d: { // HSUBPS (F2) / HSUBPD (66)
				const m = this.decodeModRm(segBase);
				this.readXmm128(m, this.xmmTmpU32);
				if (rep === 0xf2) { // HSUBPS
					const dst4 = m.reg * 4;
					const a0 = this.xmmF32[dst4], a1 = this.xmmF32[dst4 + 1];
					const a2 = this.xmmF32[dst4 + 2], a3 = this.xmmF32[dst4 + 3];
					this.xmmF32[dst4] = a0 - a1;
					this.xmmF32[dst4 + 1] = a2 - a3;
					this.xmmF32[dst4 + 2] = this.xmmTmpF32[0] - this.xmmTmpF32[1];
					this.xmmF32[dst4 + 3] = this.xmmTmpF32[2] - this.xmmTmpF32[3];
				} else { // HSUBPD
					const dst2 = m.reg * 2;
					const a0 = this.xmmF64[dst2], a1 = this.xmmF64[dst2 + 1];
					this.xmmF64[dst2] = a0 - a1;
					this.xmmF64[dst2 + 1] = this.xmmTmpF64[0] - this.xmmTmpF64[1];
				}
				return STEP_OK;
			}

			case 0xd0: { // ADDSUBPS (F2) / ADDSUBPD (66)
				const m = this.decodeModRm(segBase);
				this.readXmm128(m, this.xmmTmpU32);
				if (rep === 0xf2) { // ADDSUBPS
					const dst4 = m.reg * 4;
					this.xmmF32[dst4] -= this.xmmTmpF32[0];
					this.xmmF32[dst4 + 1] += this.xmmTmpF32[1];
					this.xmmF32[dst4 + 2] -= this.xmmTmpF32[2];
					this.xmmF32[dst4 + 3] += this.xmmTmpF32[3];
				} else { // ADDSUBPD
					const dst2 = m.reg * 2;
					this.xmmF64[dst2] -= this.xmmTmpF64[0];
					this.xmmF64[dst2 + 1] += this.xmmTmpF64[1];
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

			case 0x5a: { // CVTSS2SD (F3) / CVTSD2SS (F2) / CVTPD2PS (66) / CVTPS2PD (NP)
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) {
					const b = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					this.xmmF64[m.reg * 2] = b;
				} else if (rep === 0xf2) {
					const b = m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2];
					this.xmmF32[m.reg * 4] = b;
				} else if (op16) { // CVTPD2PS
					this.readXmm128(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					this.xmmF32[dst4] = this.xmmTmpF64[0];
					this.xmmF32[dst4 + 1] = this.xmmTmpF64[1];
					this.xmmU32[dst4 + 2] = 0;
					this.xmmU32[dst4 + 3] = 0;
				} else { // CVTPS2PD
					const f0 = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					const f1 = m.isMem ? this.mem.readF32((m.addr + 4) >>> 0) : this.xmmF32[m.rm * 4 + 1];
					this.xmmF64[m.reg * 2] = f0;
					this.xmmF64[m.reg * 2 + 1] = f1;
				}
				return STEP_OK;
			}

			case 0x5b: { // CVTDQ2PS (NP) / CVTPS2DQ (66) / CVTTPS2DQ (F3)
				const m = this.decodeModRm(segBase);
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				if (rep === 0xf3) { // CVTTPS2DQ
					for (let i = 0; i < 4; i++) {
						const t = Math.trunc(this.xmmTmpF32[i]);
						this.xmmU32[dst4 + i] = (!Number.isFinite(t) || t < -2147483648 || t > 2147483647) ? 0x8000_0000 : (t | 0) >>> 0;
					}
				} else if (op16) { // CVTPS2DQ
					for (let i = 0; i < 4; i++) {
						const r = this.sseRound(this.xmmTmpF32[i], 4);
						this.xmmU32[dst4 + i] = (!Number.isFinite(r) || r < -2147483648 || r > 2147483647) ? 0x8000_0000 : (r | 0) >>> 0;
					}
				} else { // CVTDQ2PS
					for (let i = 0; i < 4; i++) {
						this.xmmF32[dst4 + i] = this.xmmTmpI32[i];
					}
				}
				return STEP_OK;
			}

			case 0x60: // PUNPCKLBW
			case 0x61: // PUNPCKLWD
			case 0x62: // PUNPCKLDQ
			case 0x63: // PACKSSWB
			case 0x64: // PCMPGTB
			case 0x65: // PCMPGTW
			case 0x66: // PCMPGTD
			case 0x67: // PACKUSWB
			case 0x68: // PUNPCKHBW
			case 0x69: // PUNPCKHWD
			case 0x6a: // PUNPCKHDQ
			case 0x6b: // PACKSSDW
			case 0x6c: // PUNPCKLQDQ
			case 0x6d: // PUNPCKHQDQ
			case 0x71: // PSRLW / PSRAW / PSLLW imm8
			case 0x72: // PSRLD / PSRAD / PSLLD imm8
			case 0x73: // PSRLQ / PSRLDQ / PSLLQ / PSLLDQ imm8
			case 0x74: // PCMPEQB
			case 0x75: // PCMPEQW
			case 0x76: // PCMPEQD
			case 0xd1: // PSRLW xmm, xmm/m128
			case 0xd2: // PSRLD xmm, xmm/m128
			case 0xd3: // PSRLQ xmm, xmm/m128
			case 0xd4: // PADDQ
			case 0xd5: // PMULLW
			case 0xd8: // PSUBUSB
			case 0xd9: // PSUBUSW
			case 0xda: // PMINUB
			case 0xdb: // PAND
			case 0xdc: // PADDUSB
			case 0xdd: // PADDUSW
			case 0xde: // PMAXUB
			case 0xdf: // PANDN
			case 0xe0: // PAVGB
			case 0xe1: // PSRAW xmm, xmm/m128
			case 0xe2: // PSRAD xmm, xmm/m128
			case 0xe3: // PAVGW
			case 0xe4: // PMULHUW
			case 0xe5: // PMULHW
			case 0xe6: // CVTTPD2DQ / CVTDQ2PD / CVTPD2DQ
			case 0xe8: // PSUBSB
			case 0xe9: // PSUBSW
			case 0xea: // PMINSW
			case 0xeb: // POR
			case 0xec: // PADDSB
			case 0xed: // PADDSW
			case 0xee: // PMAXSW
			case 0xf0: // LDDQU
			case 0xf1: // PSLLW xmm, xmm/m128
			case 0xf2: // PSLLD xmm, xmm/m128
			case 0xf3: // PSLLQ xmm, xmm/m128
			case 0xf4: // PMULUDQ
			case 0xf5: // PMADDWD
			case 0xf6: // PSADBW
			case 0xf8: // PSUBB
			case 0xf9: // PSUBW
			case 0xfa: // PSUBD
			case 0xfb: // PSUBQ
			case 0xfc: // PADDB
			case 0xfd: // PADDW
			case 0xfe: // PADDD
				return this.execSse2Int(op2, segBase, op16, rep, startEip);

			case 0x77: { // EMMS
				this.fpuTagWord = 0xffff;
				this.fpuTop = 0;
				return STEP_OK;
			}

			case 0x6e: { // MOVD xmm/mm, r/m32
				const m = this.decodeModRm(segBase);
				const val = this.readRm32(m);
				if (op16) {
					const dst = m.reg * 4;
					this.xmmU32[dst] = val;
					this.xmmU32[dst + 1] = 0;
					this.xmmU32[dst + 2] = 0;
					this.xmmU32[dst + 3] = 0;
				} else {
					const dst = m.reg * 2;
					this.mmU32[dst] = val;
					this.mmU32[dst + 1] = 0;
				}
				return STEP_OK;
			}

			case 0x6f: { // MOVDQA (66) / MOVDQU (F3) xmm, xmm/m128 / MOVQ (NP) mm, mm/m64
				const m = this.decodeModRm(segBase);
				if (op16 || rep === 0xf3) {
					this.readXmm128(m, this.xmmTmpU32);
					this.xmmU32.set(this.xmmTmpU32, m.reg * 4);
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst = m.reg * 2;
					this.mmU32[dst] = this.xmmTmpU32[0];
					this.mmU32[dst + 1] = this.xmmTmpU32[1];
				}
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
					this.readMm64(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					this.mmU16[dst4] = this.xmmTmpU16[imm & 3];
					this.mmU16[dst4 + 1] = this.xmmTmpU16[(imm >>> 2) & 3];
					this.mmU16[dst4 + 2] = this.xmmTmpU16[(imm >>> 4) & 3];
					this.mmU16[dst4 + 3] = this.xmmTmpU16[(imm >>> 6) & 3];
				}
				return STEP_OK;
			}

			case 0x7e: { // MOVD r/m32, xmm (66) / MOVQ xmm, xmm/m64 (F3) / MOVD r/m32, mm (NP)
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
				} else if (op16) { // MOVD r/m32, xmm
					this.writeRm32(m, this.xmmU32[m.reg * 4]);
				} else { // MOVD r/m32, mm
					this.writeRm32(m, this.mmU32[m.reg * 2]);
				}
				return STEP_OK;
			}

			case 0x7f: { // MOVDQA (66) / MOVDQU (F3) xmm/m128, xmm / MOVQ (NP) mm/m64, mm
				const m = this.decodeModRm(segBase);
				if (op16 || rep === 0xf3) this.writeXmm128(m, m.reg);
				else this.writeMm64(m, m.reg);
				return STEP_OK;
			}

			case 0xd6: { // MOVQ xmm/m64, xmm (66) / MOVQ2DQ xmm, mm (F3) / MOVDQ2Q mm, xmm (F2)
				const m = this.decodeModRm(segBase);
				if (rep === 0xf3) { // MOVQ2DQ xmm, mm
					const dst = m.reg * 4;
					const src = m.rm * 2;
					this.xmmU32[dst] = this.mmU32[src];
					this.xmmU32[dst + 1] = this.mmU32[src + 1];
					this.xmmU32[dst + 2] = 0;
					this.xmmU32[dst + 3] = 0;
				} else if (rep === 0xf2) { // MOVDQ2Q mm, xmm
					const dst = m.reg * 2;
					const src = m.rm * 4;
					this.mmU32[dst] = this.xmmU32[src];
					this.mmU32[dst + 1] = this.xmmU32[src + 1];
				} else { // MOVQ xmm/m64, xmm (66)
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
				}
				return STEP_OK;
			}

			case 0xd7: { // PMOVMSKB r32, xmm (66) / mm (NP)
				const m = this.decodeModRm(segBase);
				let mask = 0;
				if (op16) {
					const base = m.rm * 16;
					for (let i = 0; i < 16; i++) {
						if ((this.xmmU8[base + i] & 0x80) !== 0) mask |= 1 << i;
					}
				} else {
					const base = m.rm * 8;
					for (let i = 0; i < 8; i++) {
						if ((this.mmU8[base + i] & 0x80) !== 0) mask |= 1 << i;
					}
				}
				this.regs[m.reg] = mask >>> 0;
				return STEP_OK;
			}

			case 0xf7: { // MASKMOVDQU xmm1, xmm2 (66) / MASKMOVQ mm1, mm2 (NP)
				const m = this.decodeModRm(segBase);
				const baseAddr = (segBase + this.regs[REG.EDI]) >>> 0;
				if (op16) {
					const src16 = m.reg * 16;
					const msk16 = m.rm * 16;
					for (let i = 0; i < 16; i++) {
						if ((this.xmmU8[msk16 + i] & 0x80) !== 0) {
							this.mem.writeU8((baseAddr + i) >>> 0, this.xmmU8[src16 + i]);
						}
					}
				} else {
					const src8 = m.reg * 8;
					const msk8 = m.rm * 8;
					for (let i = 0; i < 8; i++) {
						if ((this.mmU8[msk8 + i] & 0x80) !== 0) {
							this.mem.writeU8((baseAddr + i) >>> 0, this.mmU8[src8 + i]);
						}
					}
				}
				return STEP_OK;
			}

			// --- Integer 0x0F opcodes ---
			case 0xa2: { // CPUID
				const leaf = this.regs[REG.EAX];
				const subleaf = this.regs[REG.ECX];
				if (leaf === 0) {
					this.regs[REG.EAX] = 7;
					this.regs[REG.EBX] = 0x756e_6547; // "Genu"
					this.regs[REG.EDX] = 0x4965_6e69; // "ineI"
					this.regs[REG.ECX] = 0x6c65_746e; // "ntel"
				} else if (leaf === 1) {
					this.regs[REG.EAX] = 0x0003_06a9;
					this.regs[REG.EBX] = 0x0001_0800;
					// SSE3(0), SSSE3(9), SSE4.1(19), SSE4.2(20), MOVBE(22), POPCNT(23), RDRAND(30)
					this.regs[REG.ECX] = 0x40d8_0201;
					// FPU(0), TSC(4), CX8(8), CMOV(15), CLFSH(19), MMX(23), FXSR(24), SSE(25), SSE2(26)
					this.regs[REG.EDX] = 0x0788_8111;
				} else if (leaf === 7 && subleaf === 0) {
					this.regs[REG.EAX] = 0;
					// BMI1(3)
					this.regs[REG.EBX] = 0x0000_0008;
					this.regs[REG.ECX] = 0;
					this.regs[REG.EDX] = 0;
				} else if (leaf === 0x8000_0000) {
					this.regs[REG.EAX] = 0x8000_0001;
					this.regs[REG.EBX] = 0;
					this.regs[REG.ECX] = 0;
					this.regs[REG.EDX] = 0;
				} else if (leaf === 0x8000_0001) {
					this.regs[REG.EAX] = 0;
					this.regs[REG.EBX] = 0;
					// LZCNT(5)
					this.regs[REG.ECX] = 0x0000_0020;
					// RDTSCP(27)
					this.regs[REG.EDX] = 0x0800_0000;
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

			case 0xae: { // FXSAVE, FXRSTOR, LDMXCSR, STMXCSR, XSAVE, XRSTOR, XSAVEOPT, CLWB, LFENCE, MFENCE, SFENCE, CLFLUSH, CLFLUSHOPT
				const m = this.decodeModRm(segBase);
				if (!m.isMem) {
					if (m.reg === 5 || m.reg === 6 || m.reg === 7) {
						// LFENCE / MFENCE / SFENCE
						return STEP_OK;
					}
					break;
				}
				switch (m.reg) {
					case 0: // FXSAVE m512byte
					case 4: // XSAVE m512+byte
					case 6: { // XSAVEOPT / CLWB (66)
						if (m.reg === 6 && op16) return STEP_OK; // CLWB
						this.mem.writeU16(m.addr, this.fpuControlWord);
						this.mem.writeU16((m.addr + 2) >>> 0, this.getFpuStatusWord());
						let abridgedTag = 0;
						for (let i = 0; i < 8; i++) {
							if (((this.fpuTagWord >>> (i * 2)) & 3) !== 3) abridgedTag |= 1 << i;
						}
						this.mem.writeU8((m.addr + 4) >>> 0, abridgedTag);
						this.mem.writeU32((m.addr + 24) >>> 0, this.mxcsr);
						this.mem.writeU32((m.addr + 28) >>> 0, 0xffff); // MXCSR_MASK
						for (let i = 0; i < 8; i++) {
							this.writeF80((m.addr + 32 + i * 16) >>> 0, this.st[(this.fpuTop + i) & 7]);
						}
						for (let i = 0; i < 32; i++) {
							this.mem.writeU32((m.addr + 160 + i * 4) >>> 0, this.xmmU32[i]);
						}
						if (m.reg === 4) {
							this.mem.writeU32((m.addr + 512) >>> 0, 0x3); // XSTATE_BV: x87 | SSE
							this.mem.writeU32((m.addr + 516) >>> 0, 0);
						}
						return STEP_OK;
					}
					case 1: // FXRSTOR m512byte
					case 5: { // XRSTOR m512+byte
						this.fpuControlWord = this.mem.readU16(m.addr);
						this.fpuStatusWord = this.mem.readU16((m.addr + 2) >>> 0);
						this.fpuTop = (this.fpuStatusWord >>> FPU_SW.TOP_SHIFT) & 7;
						const abridgedTag = this.mem.readU8((m.addr + 4) >>> 0);
						let tagWord = 0;
						for (let i = 0; i < 8; i++) {
							tagWord |= ((abridgedTag & (1 << i)) !== 0 ? 0 : 3) << (i * 2);
						}
						this.fpuTagWord = tagWord;
						this.mxcsr = this.mem.readU32((m.addr + 24) >>> 0);
						for (let i = 0; i < 8; i++) {
							this.st[(this.fpuTop + i) & 7] = this.readF80((m.addr + 32 + i * 16) >>> 0);
						}
						for (let i = 0; i < 32; i++) {
							this.xmmU32[i] = this.mem.readU32((m.addr + 160 + i * 4) >>> 0);
						}
						return STEP_OK;
					}
					case 2: // LDMXCSR m32
						this.mxcsr = this.mem.readU32(m.addr);
						return STEP_OK;
					case 3: // STMXCSR m32
						this.mem.writeU32(m.addr, this.mxcsr);
						return STEP_OK;
					case 7: // CLFLUSH / CLFLUSHOPT m8
						return STEP_OK;
				}
				break;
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

			case 0xb2: // LSS r32/r16, m16:32/16
			case 0xb4: // LFS r32/r16, m16:32/16
			case 0xb5: { // LGS r32/r16, m16:32/16
				const m = this.decodeModRm(segBase);
				if (m.isMem) {
					const segIdx = op2 === 0xb2 ? 2 : op2 === 0xb4 ? 4 : 5;
					if (op16) {
						this.setReg16(m.reg, this.mem.readU16(m.addr));
						this.segs[segIdx] = this.mem.readU16((m.addr + 2) >>> 0);
					} else {
						this.regs[m.reg] = this.mem.readU32(m.addr);
						this.segs[segIdx] = this.mem.readU16((m.addr + 4) >>> 0);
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

			case 0xb8: { // F3 0F B8: POPCNT r, r/m
				if (rep === 0xf3) {
					const m = this.decodeModRm(segBase);
					const src = op16 ? this.readRm16(m) : this.readRm32(m);
					let v = src >>> 0;
					v = v - ((v >>> 1) & 0x5555_5555);
					v = (v & 0x3333_3333) + ((v >>> 2) & 0x3333_3333);
					const cnt = Math.imul((v + (v >>> 4)) & 0x0f0f_0f0f, 0x0101_0101) >>> 24;
					if (op16) this.setReg16(m.reg, cnt);
					else this.regs[m.reg] = cnt;
					this.eflags = ((this.eflags & ~ARITH_FLAGS_MASK) | (src === 0 ? EFLAGS.ZF : 0)) | 0;
					return STEP_OK;
				}
				break;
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

			case 0xbc: { // BSF r, r/m (or F3: TZCNT r, r/m)
				const m = this.decodeModRm(segBase);
				const src = op16 ? this.readRm16(m) : this.readRm32(m);
				if (rep === 0xf3) { // TZCNT
					const bits = op16 ? 16 : 32;
					const res = src === 0 ? bits : (31 - Math.clz32(src & -src));
					if (op16) this.setReg16(m.reg, res);
					else this.regs[m.reg] = res;
					this.setFlag(EFLAGS.CF, src === 0);
					this.setFlag(EFLAGS.ZF, res === 0);
					return STEP_OK;
				}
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

			case 0xbd: { // BSR r, r/m (or F3: LZCNT r, r/m)
				const m = this.decodeModRm(segBase);
				const src = op16 ? this.readRm16(m) : this.readRm32(m);
				if (rep === 0xf3) { // LZCNT
					const bits = op16 ? 16 : 32;
					const res = src === 0 ? bits : (op16 ? (Math.clz32(src) - 16) : Math.clz32(src));
					if (op16) this.setReg16(m.reg, res);
					else this.regs[m.reg] = res;
					this.setFlag(EFLAGS.CF, src === 0);
					this.setFlag(EFLAGS.ZF, res === 0);
					return STEP_OK;
				}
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

			case 0xc2: { // CMPPS / CMPPD / CMPSS / CMPSD
				const m = this.decodeModRm(segBase);
				const pred = this.fetchU8() & 7;
				const dst4 = m.reg * 4;
				const dst2 = m.reg * 2;
				if (rep === 0xf3) { // CMPSS
					const b = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
					this.xmmU32[dst4] = this.sseCmpPred(this.xmmF32[dst4], b, pred) ? 0xffff_ffff : 0;
				} else if (rep === 0xf2) { // CMPSD
					const b = m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2];
					const mask = this.sseCmpPred(this.xmmF64[dst2], b, pred) ? 0xffff_ffff : 0;
					this.xmmU32[dst4] = mask;
					this.xmmU32[dst4 + 1] = mask;
				} else if (op16) { // CMPPD
					this.readXmm128(m, this.xmmTmpU32);
					const m0 = this.sseCmpPred(this.xmmF64[dst2], this.xmmTmpF64[0], pred) ? 0xffff_ffff : 0;
					const m1 = this.sseCmpPred(this.xmmF64[dst2 + 1], this.xmmTmpF64[1], pred) ? 0xffff_ffff : 0;
					this.xmmU32[dst4] = m0;
					this.xmmU32[dst4 + 1] = m0;
					this.xmmU32[dst4 + 2] = m1;
					this.xmmU32[dst4 + 3] = m1;
				} else { // CMPPS
					this.readXmm128(m, this.xmmTmpU32);
					for (let i = 0; i < 4; i++) {
						this.xmmU32[dst4 + i] = this.sseCmpPred(this.xmmF32[dst4 + i], this.xmmTmpF32[i], pred) ? 0xffff_ffff : 0;
					}
				}
				return STEP_OK;
			}

			case 0xc3: { // MOVNTI m32, r32
				const m = this.decodeModRm(segBase);
				this.writeRm32(m, this.regs[m.reg]);
				return STEP_OK;
			}

			case 0xc4: { // PINSRW xmm/mm, r32/m16, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				const val = m.isMem ? this.mem.readU16(m.addr) : (this.regs[m.rm] & 0xffff);
				if (op16) this.xmmU16[m.reg * 8 + (imm & 7)] = val;
				else this.mmU16[m.reg * 4 + (imm & 3)] = val;
				return STEP_OK;
			}

			case 0xc5: { // PEXTRW r32, xmm/mm, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				this.regs[m.reg] = op16
					? this.xmmU16[m.rm * 8 + (imm & 7)]
					: this.mmU16[m.rm * 4 + (imm & 3)];
				return STEP_OK;
			}

			case 0xc6: { // SHUFPS / SHUFPD xmm1, xmm2/m128, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				const a0 = this.xmmU32[dst4];
				const a1 = this.xmmU32[dst4 + 1];
				const a2 = this.xmmU32[dst4 + 2];
				const a3 = this.xmmU32[dst4 + 3];
				if (op16) { // SHUFPD
					if ((imm & 1) !== 0) {
						this.xmmU32[dst4] = a2;
						this.xmmU32[dst4 + 1] = a3;
					} else {
						this.xmmU32[dst4] = a0;
						this.xmmU32[dst4 + 1] = a1;
					}
					if ((imm & 2) !== 0) {
						this.xmmU32[dst4 + 2] = this.xmmTmpU32[2];
						this.xmmU32[dst4 + 3] = this.xmmTmpU32[3];
					} else {
						this.xmmU32[dst4 + 2] = this.xmmTmpU32[0];
						this.xmmU32[dst4 + 3] = this.xmmTmpU32[1];
					}
				} else { // SHUFPS
					const s0 = imm & 3;
					const s1 = (imm >>> 2) & 3;
					this.xmmU32[dst4] = s0 === 0 ? a0 : s0 === 1 ? a1 : s0 === 2 ? a2 : a3;
					this.xmmU32[dst4 + 1] = s1 === 0 ? a0 : s1 === 1 ? a1 : s1 === 2 ? a2 : a3;
					this.xmmU32[dst4 + 2] = this.xmmTmpU32[(imm >>> 4) & 3];
					this.xmmU32[dst4 + 3] = this.xmmTmpU32[(imm >>> 6) & 3];
				}
				return STEP_OK;
			}

			case 0xc7: { // Group 9: CMPXCHG8B m64 (/1), RDRAND r (/6), RDSEED r (/7)
				const m = this.decodeModRm(segBase);
				if (m.isMem && m.reg === 1) { // CMPXCHG8B m64
					const lo = this.mem.readU32(m.addr);
					const hi = this.mem.readU32((m.addr + 4) >>> 0);
					if (lo === this.regs[REG.EAX] && hi === this.regs[REG.EDX]) {
						this.setFlag(EFLAGS.ZF, true);
						this.mem.writeU32(m.addr, this.regs[REG.EBX]);
						this.mem.writeU32((m.addr + 4) >>> 0, this.regs[REG.ECX]);
					} else {
						this.setFlag(EFLAGS.ZF, false);
						this.regs[REG.EAX] = lo;
						this.regs[REG.EDX] = hi;
					}
					return STEP_OK;
				}
				if (!m.isMem && (m.reg === 6 || m.reg === 7)) { // RDRAND / RDSEED
					const rnd = (Math.floor(Math.random() * 0x1_0000_0000) ^ (this.instructionCount * 0x9e37_79b9)) >>> 0;
					if (op16) this.setReg16(m.rm, rnd & 0xffff);
					else this.regs[m.rm] = rnd;
					this.eflags = ((this.eflags & ~ARITH_FLAGS_MASK) | EFLAGS.CF) | 0;
					return STEP_OK;
				}
				break;
			}
			case 0x0b: {
				// UD2: intentional undefined instruction trap (e.g. Chromium CHECK / IMMEDIATE_CRASH)
				this.halted = true;
				return { kind: 'int3', eip: startEip };
			}
			case 0xb9: // UD1 r32, r/m32
			case 0xff: { // UD0 r32, r/m32
				this.decodeModRm(segBase);
				this.halted = true;
				return { kind: 'int3', eip: startEip };
			}
		}

		throw new X86DecodeError(`Unsupported two-byte x86 opcode 0x0F 0x${op2.toString(16).padStart(2, '0')}`, startEip, op2);
	}

	private sseCmpPred(a: number, b: number, pred: number): boolean {
		switch (pred & 7) {
			case 0: return a === b;
			case 1: return a < b;
			case 2: return a <= b;
			case 3: return Number.isNaN(a) || Number.isNaN(b);
			case 4: return !(a === b);
			case 5: return !(a < b);
			case 6: return !(a <= b);
			case 7: return !Number.isNaN(a) && !Number.isNaN(b);
			default: return false;
		}
	}

	private sseRound(val: number, imm: number): number {
		if (!Number.isFinite(val)) return val;
		const mode = (imm & 4) !== 0 ? ((this.mxcsr >>> 13) & 3) : (imm & 3);
		if (mode === 0) {
			const t = Math.trunc(val);
			const frac = Math.abs(val - t);
			if (frac < 0.5) return t;
			if (frac > 0.5) return val >= 0 ? t + 1 : t - 1;
			return (t % 2 === 0) ? t : (val >= 0 ? t + 1 : t - 1);
		}
		if (mode === 1) return Math.floor(val);
		if (mode === 2) return Math.ceil(val);
		return Math.trunc(val);
	}

	private crc32Byte(crc: number, byte: number): number {
		let c = (crc ^ (byte & 0xff)) >>> 0;
		for (let i = 0; i < 8; i++) {
			c = (c & 1) !== 0 ? ((c >>> 1) ^ 0x82f6_3b78) >>> 0 : (c >>> 1);
		}
		return c;
	}

	private readXmmLowBytes(m: ModRmDecoded, count: number): void {
		if (m.isMem) {
			for (let i = 0; i < count; i++) {
				this.xmmTmpU8[i] = this.mem.readU8((m.addr + i) >>> 0);
			}
		} else {
			const base = m.rm * 16;
			for (let i = 0; i < count; i++) {
				this.xmmTmpU8[i] = this.xmmU8[base + i];
			}
		}
	}

	private execMmxInt(op2: number, m: ModRmDecoded, startEip: number): CpuStepResult {
		const dst8 = m.reg * 8;
		const dst4 = m.reg * 4;
		const dst2 = m.reg * 2;
		const clampI8 = (v: number): number => (v < -128 ? -128 : v > 127 ? 127 : v);
		const clampU8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);
		const clampI16 = (v: number): number => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
		const clampU16 = (v: number): number => (v < 0 ? 0 : v > 65535 ? 65535 : v);

		if (op2 === 0x71 || op2 === 0x72 || op2 === 0x73) {
			const imm = this.fetchU8();
			const r4 = m.rm * 4;
			const r2 = m.rm * 2;
			if (op2 === 0x71) {
				if (m.reg === 2) { // PSRLW mm, imm8
					for (let i = 0; i < 4; i++) this.mmU16[r4 + i] = imm >= 16 ? 0 : (this.mmU16[r4 + i] >>> imm);
					return STEP_OK;
				}
				if (m.reg === 4) { // PSRAW mm, imm8
					const sh = imm >= 16 ? 15 : imm;
					for (let i = 0; i < 4; i++) this.mmI16[r4 + i] = this.mmI16[r4 + i] >> sh;
					return STEP_OK;
				}
				if (m.reg === 6) { // PSLLW mm, imm8
					for (let i = 0; i < 4; i++) this.mmU16[r4 + i] = imm >= 16 ? 0 : ((this.mmU16[r4 + i] << imm) & 0xffff);
					return STEP_OK;
				}
			} else if (op2 === 0x72) {
				if (m.reg === 2) { // PSRLD mm, imm8
					for (let i = 0; i < 2; i++) this.mmU32[r2 + i] = imm >= 32 ? 0 : (this.mmU32[r2 + i] >>> imm);
					return STEP_OK;
				}
				if (m.reg === 4) { // PSRAD mm, imm8
					const sh = imm >= 32 ? 31 : imm;
					for (let i = 0; i < 2; i++) this.mmI32[r2 + i] = this.mmI32[r2 + i] >> sh;
					return STEP_OK;
				}
				if (m.reg === 6) { // PSLLD mm, imm8
					for (let i = 0; i < 2; i++) this.mmU32[r2 + i] = imm >= 32 ? 0 : ((this.mmU32[r2 + i] << imm) >>> 0);
					return STEP_OK;
				}
			} else {
				const lo = this.mmU32[r2];
				const hi = this.mmU32[r2 + 1];
				if (m.reg === 2) { // PSRLQ mm, imm8
					if (imm >= 64) { this.mmU32[r2] = 0; this.mmU32[r2 + 1] = 0; }
					else if (imm >= 32) { this.mmU32[r2] = hi >>> (imm - 32); this.mmU32[r2 + 1] = 0; }
					else if (imm > 0) { this.mmU32[r2] = ((lo >>> imm) | (hi << (32 - imm))) >>> 0; this.mmU32[r2 + 1] = hi >>> imm; }
					return STEP_OK;
				}
				if (m.reg === 6) { // PSLLQ mm, imm8
					if (imm >= 64) { this.mmU32[r2] = 0; this.mmU32[r2 + 1] = 0; }
					else if (imm >= 32) { this.mmU32[r2] = 0; this.mmU32[r2 + 1] = (lo << (imm - 32)) >>> 0; }
					else if (imm > 0) { this.mmU32[r2] = (lo << imm) >>> 0; this.mmU32[r2 + 1] = ((hi << imm) | (lo >>> (32 - imm))) >>> 0; }
					return STEP_OK;
				}
			}
			throw new X86DecodeError(`Unsupported MMX shift 0x0F 0x${op2.toString(16)} /${m.reg}`, startEip, op2);
		}

		if (op2 === 0x60 || op2 === 0x61 || op2 === 0x62) {
			this.readMm32(m, this.xmmTmpU32);
		} else {
			this.readMm64(m, this.xmmTmpU32);
		}

		switch (op2) {
			case 0x60: { // PUNPCKLBW mm, mm/m32
				for (let i = 0; i < 4; i++) this.xmmTmp2U8[i] = this.mmU8[dst8 + i];
				for (let i = 0; i < 4; i++) {
					this.mmU8[dst8 + i * 2] = this.xmmTmp2U8[i];
					this.mmU8[dst8 + i * 2 + 1] = this.xmmTmpU8[i];
				}
				return STEP_OK;
			}
			case 0x68: { // PUNPCKHBW mm, mm/m64
				for (let i = 0; i < 4; i++) this.xmmTmp2U8[i] = this.mmU8[dst8 + 4 + i];
				for (let i = 0; i < 4; i++) {
					this.mmU8[dst8 + i * 2] = this.xmmTmp2U8[i];
					this.mmU8[dst8 + i * 2 + 1] = this.xmmTmpU8[4 + i];
				}
				return STEP_OK;
			}
			case 0x61: { // PUNPCKLWD mm, mm/m32
				const a0 = this.mmU16[dst4], a1 = this.mmU16[dst4 + 1];
				this.mmU16[dst4] = a0; this.mmU16[dst4 + 1] = this.xmmTmpU16[0];
				this.mmU16[dst4 + 2] = a1; this.mmU16[dst4 + 3] = this.xmmTmpU16[1];
				return STEP_OK;
			}
			case 0x69: { // PUNPCKHWD mm, mm/m64
				const a2 = this.mmU16[dst4 + 2], a3 = this.mmU16[dst4 + 3];
				this.mmU16[dst4] = a2; this.mmU16[dst4 + 1] = this.xmmTmpU16[2];
				this.mmU16[dst4 + 2] = a3; this.mmU16[dst4 + 3] = this.xmmTmpU16[3];
				return STEP_OK;
			}
			case 0x62: { // PUNPCKLDQ mm, mm/m32
				this.mmU32[dst2 + 1] = this.xmmTmpU32[0];
				return STEP_OK;
			}
			case 0x6a: { // PUNPCKHDQ mm, mm/m64
				this.mmU32[dst2] = this.mmU32[dst2 + 1];
				this.mmU32[dst2 + 1] = this.xmmTmpU32[1];
				return STEP_OK;
			}
			case 0x63: { // PACKSSWB mm, mm/m64
				for (let i = 0; i < 4; i++) this.xmmTmp2U8[i] = clampI8(this.mmI16[dst4 + i]) & 0xff;
				for (let i = 0; i < 4; i++) this.xmmTmp2U8[4 + i] = clampI8(this.xmmTmpI16[i]) & 0xff;
				for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = this.xmmTmp2U8[i];
				return STEP_OK;
			}
			case 0x67: { // PACKUSWB mm, mm/m64
				for (let i = 0; i < 4; i++) this.xmmTmp2U8[i] = clampU8(this.mmI16[dst4 + i]);
				for (let i = 0; i < 4; i++) this.xmmTmp2U8[4 + i] = clampU8(this.xmmTmpI16[i]);
				for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = this.xmmTmp2U8[i];
				return STEP_OK;
			}
			case 0x6b: { // PACKSSDW mm, mm/m64
				const w0 = clampI16(this.mmI32[dst2]);
				const w1 = clampI16(this.mmI32[dst2 + 1]);
				this.mmI16[dst4] = w0; this.mmI16[dst4 + 1] = w1;
				this.mmI16[dst4 + 2] = clampI16(this.xmmTmpI32[0]);
				this.mmI16[dst4 + 3] = clampI16(this.xmmTmpI32[1]);
				return STEP_OK;
			}
			case 0x64: // PCMPGTB
				for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = this.mmI8[dst8 + i] > this.xmmTmpI8[i] ? 0xff : 0;
				return STEP_OK;
			case 0x65: // PCMPGTW
				for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = this.mmI16[dst4 + i] > this.xmmTmpI16[i] ? 0xffff : 0;
				return STEP_OK;
			case 0x66: // PCMPGTD
				for (let i = 0; i < 2; i++) this.mmU32[dst2 + i] = this.mmI32[dst2 + i] > this.xmmTmpI32[i] ? 0xffff_ffff : 0;
				return STEP_OK;
			case 0x74: // PCMPEQB
				for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = this.mmU8[dst8 + i] === this.xmmTmpU8[i] ? 0xff : 0;
				return STEP_OK;
			case 0x75: // PCMPEQW
				for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = this.mmU16[dst4 + i] === this.xmmTmpU16[i] ? 0xffff : 0;
				return STEP_OK;
			case 0x76: // PCMPEQD
				for (let i = 0; i < 2; i++) this.mmU32[dst2 + i] = this.mmU32[dst2 + i] === this.xmmTmpU32[i] ? 0xffff_ffff : 0;
				return STEP_OK;
			case 0xd1: { // PSRLW mm, mm/m64
				const c = this.xmmTmpU32[1] !== 0 ? 16 : this.xmmTmpU32[0];
				for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = c >= 16 ? 0 : (this.mmU16[dst4 + i] >>> c);
				return STEP_OK;
			}
			case 0xd2: { // PSRLD mm, mm/m64
				const c = this.xmmTmpU32[1] !== 0 ? 32 : this.xmmTmpU32[0];
				for (let i = 0; i < 2; i++) this.mmU32[dst2 + i] = c >= 32 ? 0 : (this.mmU32[dst2 + i] >>> c);
				return STEP_OK;
			}
			case 0xd3: { // PSRLQ mm, mm/m64
				const c = this.xmmTmpU32[1] !== 0 ? 64 : this.xmmTmpU32[0];
				const lo = this.mmU32[dst2], hi = this.mmU32[dst2 + 1];
				if (c >= 64) { this.mmU32[dst2] = 0; this.mmU32[dst2 + 1] = 0; }
				else if (c >= 32) { this.mmU32[dst2] = hi >>> (c - 32); this.mmU32[dst2 + 1] = 0; }
				else if (c > 0) { this.mmU32[dst2] = ((lo >>> c) | (hi << (32 - c))) >>> 0; this.mmU32[dst2 + 1] = hi >>> c; }
				return STEP_OK;
			}
			case 0xe1: { // PSRAW mm, mm/m64
				const c = this.xmmTmpU32[1] !== 0 || this.xmmTmpU32[0] >= 16 ? 15 : this.xmmTmpU32[0];
				for (let i = 0; i < 4; i++) this.mmI16[dst4 + i] = this.mmI16[dst4 + i] >> c;
				return STEP_OK;
			}
			case 0xe2: { // PSRAD mm, mm/m64
				const c = this.xmmTmpU32[1] !== 0 || this.xmmTmpU32[0] >= 32 ? 31 : this.xmmTmpU32[0];
				for (let i = 0; i < 2; i++) this.mmI32[dst2 + i] = this.mmI32[dst2 + i] >> c;
				return STEP_OK;
			}
			case 0xf1: { // PSLLW mm, mm/m64
				const c = this.xmmTmpU32[1] !== 0 ? 16 : this.xmmTmpU32[0];
				for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = c >= 16 ? 0 : ((this.mmU16[dst4 + i] << c) & 0xffff);
				return STEP_OK;
			}
			case 0xf2: { // PSLLD mm, mm/m64
				const c = this.xmmTmpU32[1] !== 0 ? 32 : this.xmmTmpU32[0];
				for (let i = 0; i < 2; i++) this.mmU32[dst2 + i] = c >= 32 ? 0 : ((this.mmU32[dst2 + i] << c) >>> 0);
				return STEP_OK;
			}
			case 0xf3: { // PSLLQ mm, mm/m64
				const c = this.xmmTmpU32[1] !== 0 ? 64 : this.xmmTmpU32[0];
				const lo = this.mmU32[dst2], hi = this.mmU32[dst2 + 1];
				if (c >= 64) { this.mmU32[dst2] = 0; this.mmU32[dst2 + 1] = 0; }
				else if (c >= 32) { this.mmU32[dst2] = 0; this.mmU32[dst2 + 1] = (lo << (c - 32)) >>> 0; }
				else if (c > 0) { this.mmU32[dst2] = (lo << c) >>> 0; this.mmU32[dst2 + 1] = ((hi << c) | (lo >>> (32 - c))) >>> 0; }
				return STEP_OK;
			}
			case 0xd4: { // PADDQ mm, mm/m64
				const lo = this.mmU32[dst2] + this.xmmTmpU32[0];
				this.mmU32[dst2] = lo >>> 0;
				this.mmU32[dst2 + 1] = (this.mmU32[dst2 + 1] + this.xmmTmpU32[1] + (lo > 0xffff_ffff ? 1 : 0)) >>> 0;
				return STEP_OK;
			}
			case 0xfb: { // PSUBQ mm, mm/m64
				const lo = this.mmU32[dst2] - this.xmmTmpU32[0];
				this.mmU32[dst2] = lo >>> 0;
				this.mmU32[dst2 + 1] = (this.mmU32[dst2 + 1] - this.xmmTmpU32[1] - (lo < 0 ? 1 : 0)) >>> 0;
				return STEP_OK;
			}
			case 0xd5: // PMULLW
				for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = (this.mmI16[dst4 + i] * this.xmmTmpI16[i]) & 0xffff;
				return STEP_OK;
			case 0xe4: // PMULHUW
				for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = ((this.mmU16[dst4 + i] * this.xmmTmpU16[i]) >>> 16) & 0xffff;
				return STEP_OK;
			case 0xe5: // PMULHW
				for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = ((this.mmI16[dst4 + i] * this.xmmTmpI16[i]) >> 16) & 0xffff;
				return STEP_OK;
			case 0xf4: { // PMULUDQ
				const prod = BigInt(this.mmU32[dst2]) * BigInt(this.xmmTmpU32[0]);
				this.mmU32[dst2] = Number(prod & 0xffff_ffffn);
				this.mmU32[dst2 + 1] = Number((prod >> 32n) & 0xffff_ffffn);
				return STEP_OK;
			}
			case 0xf5: { // PMADDWD
				for (let i = 0; i < 2; i++) {
					const p0 = this.mmI16[dst4 + i * 2] * this.xmmTmpI16[i * 2];
					const p1 = this.mmI16[dst4 + i * 2 + 1] * this.xmmTmpI16[i * 2 + 1];
					this.mmI32[dst2 + i] = (p0 + p1) | 0;
				}
				return STEP_OK;
			}
			case 0xf6: { // PSADBW
				let s0 = 0;
				for (let i = 0; i < 8; i++) s0 += Math.abs(this.mmU8[dst8 + i] - this.xmmTmpU8[i]);
				this.mmU32[dst2] = s0 & 0xffff;
				this.mmU32[dst2 + 1] = 0;
				return STEP_OK;
			}
			case 0xd8: for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = clampU8(this.mmU8[dst8 + i] - this.xmmTmpU8[i]); return STEP_OK;
			case 0xd9: for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = clampU16(this.mmU16[dst4 + i] - this.xmmTmpU16[i]); return STEP_OK;
			case 0xdc: for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = clampU8(this.mmU8[dst8 + i] + this.xmmTmpU8[i]); return STEP_OK;
			case 0xdd: for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = clampU16(this.mmU16[dst4 + i] + this.xmmTmpU16[i]); return STEP_OK;
			case 0xe8: for (let i = 0; i < 8; i++) this.mmI8[dst8 + i] = clampI8(this.mmI8[dst8 + i] - this.xmmTmpI8[i]); return STEP_OK;
			case 0xe9: for (let i = 0; i < 4; i++) this.mmI16[dst4 + i] = clampI16(this.mmI16[dst4 + i] - this.xmmTmpI16[i]); return STEP_OK;
			case 0xec: for (let i = 0; i < 8; i++) this.mmI8[dst8 + i] = clampI8(this.mmI8[dst8 + i] + this.xmmTmpI8[i]); return STEP_OK;
			case 0xed: for (let i = 0; i < 4; i++) this.mmI16[dst4 + i] = clampI16(this.mmI16[dst4 + i] + this.xmmTmpI16[i]); return STEP_OK;
			case 0xda: for (let i = 0; i < 8; i++) if (this.xmmTmpU8[i] < this.mmU8[dst8 + i]) this.mmU8[dst8 + i] = this.xmmTmpU8[i]; return STEP_OK;
			case 0xde: for (let i = 0; i < 8; i++) if (this.xmmTmpU8[i] > this.mmU8[dst8 + i]) this.mmU8[dst8 + i] = this.xmmTmpU8[i]; return STEP_OK;
			case 0xea: for (let i = 0; i < 4; i++) if (this.xmmTmpI16[i] < this.mmI16[dst4 + i]) this.mmI16[dst4 + i] = this.xmmTmpI16[i]; return STEP_OK;
			case 0xee: for (let i = 0; i < 4; i++) if (this.xmmTmpI16[i] > this.mmI16[dst4 + i]) this.mmI16[dst4 + i] = this.xmmTmpI16[i]; return STEP_OK;
			case 0xdb:
				this.mmU32[dst2] = (this.mmU32[dst2] & this.xmmTmpU32[0]) >>> 0;
				this.mmU32[dst2 + 1] = (this.mmU32[dst2 + 1] & this.xmmTmpU32[1]) >>> 0;
				return STEP_OK;
			case 0xdf:
				this.mmU32[dst2] = ((~this.mmU32[dst2]) & this.xmmTmpU32[0]) >>> 0;
				this.mmU32[dst2 + 1] = ((~this.mmU32[dst2 + 1]) & this.xmmTmpU32[1]) >>> 0;
				return STEP_OK;
			case 0xeb:
				this.mmU32[dst2] = (this.mmU32[dst2] | this.xmmTmpU32[0]) >>> 0;
				this.mmU32[dst2 + 1] = (this.mmU32[dst2 + 1] | this.xmmTmpU32[1]) >>> 0;
				return STEP_OK;
			case 0xe0: for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = (this.mmU8[dst8 + i] + this.xmmTmpU8[i] + 1) >>> 1; return STEP_OK;
			case 0xe3: for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = (this.mmU16[dst4 + i] + this.xmmTmpU16[i] + 1) >>> 1; return STEP_OK;
			case 0xf8: for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = (this.mmU8[dst8 + i] - this.xmmTmpU8[i]) & 0xff; return STEP_OK;
			case 0xf9: for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = (this.mmU16[dst4 + i] - this.xmmTmpU16[i]) & 0xffff; return STEP_OK;
			case 0xfa: for (let i = 0; i < 2; i++) this.mmU32[dst2 + i] = (this.mmU32[dst2 + i] - this.xmmTmpU32[i]) >>> 0; return STEP_OK;
			case 0xfc: for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = (this.mmU8[dst8 + i] + this.xmmTmpU8[i]) & 0xff; return STEP_OK;
			case 0xfd: for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = (this.mmU16[dst4 + i] + this.xmmTmpU16[i]) & 0xffff; return STEP_OK;
			case 0xfe: for (let i = 0; i < 2; i++) this.mmU32[dst2 + i] = (this.mmU32[dst2 + i] + this.xmmTmpU32[i]) >>> 0; return STEP_OK;
		}
		throw new X86DecodeError(`Unsupported MMX opcode 0x0F 0x${op2.toString(16).padStart(2, '0')}`, startEip, op2);
	}

	private execSse2Int(op2: number, segBase: number, op16: boolean, rep: 0 | 0xf2 | 0xf3, startEip: number): CpuStepResult {
		const m = this.decodeModRm(segBase);
		if (!op16 && rep === 0) {
			return this.execMmxInt(op2, m, startEip);
		}
		const dst16 = m.reg * 16;
		const dst8 = m.reg * 8;
		const dst4 = m.reg * 4;
		const dst2 = m.reg * 2;

		const clampI8 = (v: number): number => (v < -128 ? -128 : v > 127 ? 127 : v);
		const clampU8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);
		const clampI16 = (v: number): number => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
		const clampU16 = (v: number): number => (v < 0 ? 0 : v > 65535 ? 65535 : v);

		// Immediate shift groups (0x71, 0x72, 0x73) operate on m.rm as destination
		if (op2 === 0x71 || op2 === 0x72 || op2 === 0x73) {
			const imm = this.fetchU8();
			const r16 = m.rm * 16;
			const r8 = m.rm * 8;
			const r4 = m.rm * 4;
			if (op2 === 0x71) { // word shifts
				if (m.reg === 2) { // PSRLW
					for (let i = 0; i < 8; i++) this.xmmU16[r8 + i] = imm >= 16 ? 0 : (this.xmmU16[r8 + i] >>> imm);
					return STEP_OK;
				}
				if (m.reg === 4) { // PSRAW
					const sh = imm >= 16 ? 15 : imm;
					for (let i = 0; i < 8; i++) this.xmmI16[r8 + i] = this.xmmI16[r8 + i] >> sh;
					return STEP_OK;
				}
				if (m.reg === 6) { // PSLLW
					for (let i = 0; i < 8; i++) this.xmmU16[r8 + i] = imm >= 16 ? 0 : ((this.xmmU16[r8 + i] << imm) & 0xffff);
					return STEP_OK;
				}
			} else if (op2 === 0x72) { // dword shifts
				if (m.reg === 2) { // PSRLD
					for (let i = 0; i < 4; i++) this.xmmU32[r4 + i] = imm >= 32 ? 0 : (this.xmmU32[r4 + i] >>> imm);
					return STEP_OK;
				}
				if (m.reg === 4) { // PSRAD
					const sh = imm >= 32 ? 31 : imm;
					for (let i = 0; i < 4; i++) this.xmmI32[r4 + i] = this.xmmI32[r4 + i] >> sh;
					return STEP_OK;
				}
				if (m.reg === 6) { // PSLLD
					for (let i = 0; i < 4; i++) this.xmmU32[r4 + i] = imm >= 32 ? 0 : ((this.xmmU32[r4 + i] << imm) >>> 0);
					return STEP_OK;
				}
			} else { // 0x73 qword / byte shifts
				if (m.reg === 2) { // PSRLQ
					for (let q = 0; q < 2; q++) {
						const lo = this.xmmU32[r4 + q * 2];
						const hi = this.xmmU32[r4 + q * 2 + 1];
						if (imm >= 64) {
							this.xmmU32[r4 + q * 2] = 0;
							this.xmmU32[r4 + q * 2 + 1] = 0;
						} else if (imm >= 32) {
							this.xmmU32[r4 + q * 2] = hi >>> (imm - 32);
							this.xmmU32[r4 + q * 2 + 1] = 0;
						} else if (imm > 0) {
							this.xmmU32[r4 + q * 2] = ((lo >>> imm) | (hi << (32 - imm))) >>> 0;
							this.xmmU32[r4 + q * 2 + 1] = hi >>> imm;
						}
					}
					return STEP_OK;
				}
				if (m.reg === 3) { // PSRLDQ (byte shift right)
					const n = imm > 16 ? 16 : imm;
					for (let i = 0; i < 16; i++) this.xmmTmp2U8[i] = this.xmmU8[r16 + i];
					for (let i = 0; i < 16; i++) this.xmmU8[r16 + i] = i + n < 16 ? this.xmmTmp2U8[i + n] : 0;
					return STEP_OK;
				}
				if (m.reg === 6) { // PSLLQ
					for (let q = 0; q < 2; q++) {
						const lo = this.xmmU32[r4 + q * 2];
						const hi = this.xmmU32[r4 + q * 2 + 1];
						if (imm >= 64) {
							this.xmmU32[r4 + q * 2] = 0;
							this.xmmU32[r4 + q * 2 + 1] = 0;
						} else if (imm >= 32) {
							this.xmmU32[r4 + q * 2] = 0;
							this.xmmU32[r4 + q * 2 + 1] = (lo << (imm - 32)) >>> 0;
						} else if (imm > 0) {
							this.xmmU32[r4 + q * 2] = (lo << imm) >>> 0;
							this.xmmU32[r4 + q * 2 + 1] = ((hi << imm) | (lo >>> (32 - imm))) >>> 0;
						}
					}
					return STEP_OK;
				}
				if (m.reg === 7) { // PSLLDQ (byte shift left)
					const n = imm > 16 ? 16 : imm;
					for (let i = 0; i < 16; i++) this.xmmTmp2U8[i] = this.xmmU8[r16 + i];
					for (let i = 0; i < 16; i++) this.xmmU8[r16 + i] = i >= n ? this.xmmTmp2U8[i - n] : 0;
					return STEP_OK;
				}
			}
			throw new X86DecodeError(`Unsupported SSE2 shift 0x0F 0x${op2.toString(16)} /${m.reg}`, startEip, op2);
		}

		if (op2 === 0xe6 && rep === 0xf3) { // CVTDQ2PD xmm, xmm/m64 (64-bit memory operand)
			this.readXmmLowBytes(m, 8);
			this.xmmF64[dst2] = this.xmmTmpI32[0];
			this.xmmF64[dst2 + 1] = this.xmmTmpI32[1];
			return STEP_OK;
		}

		this.readXmm128(m, this.xmmTmpU32);

		switch (op2) {
			case 0xf0: // LDDQU
				this.xmmU32.set(this.xmmTmpU32, dst4);
				return STEP_OK;

			case 0x60: { // PUNPCKLBW
				for (let i = 0; i < 8; i++) this.xmmTmp2U8[i] = this.xmmU8[dst16 + i];
				for (let i = 0; i < 8; i++) {
					this.xmmU8[dst16 + i * 2] = this.xmmTmp2U8[i];
					this.xmmU8[dst16 + i * 2 + 1] = this.xmmTmpU8[i];
				}
				return STEP_OK;
			}
			case 0x68: { // PUNPCKHBW
				for (let i = 0; i < 8; i++) this.xmmTmp2U8[i] = this.xmmU8[dst16 + 8 + i];
				for (let i = 0; i < 8; i++) {
					this.xmmU8[dst16 + i * 2] = this.xmmTmp2U8[i];
					this.xmmU8[dst16 + i * 2 + 1] = this.xmmTmpU8[8 + i];
				}
				return STEP_OK;
			}
			case 0x61: { // PUNPCKLWD
				const a0 = this.xmmU16[dst8];
				const a1 = this.xmmU16[dst8 + 1];
				const a2 = this.xmmU16[dst8 + 2];
				const a3 = this.xmmU16[dst8 + 3];
				this.xmmU16[dst8] = a0; this.xmmU16[dst8 + 1] = this.xmmTmpU16[0];
				this.xmmU16[dst8 + 2] = a1; this.xmmU16[dst8 + 3] = this.xmmTmpU16[1];
				this.xmmU16[dst8 + 4] = a2; this.xmmU16[dst8 + 5] = this.xmmTmpU16[2];
				this.xmmU16[dst8 + 6] = a3; this.xmmU16[dst8 + 7] = this.xmmTmpU16[3];
				return STEP_OK;
			}
			case 0x69: { // PUNPCKHWD
				const a4 = this.xmmU16[dst8 + 4];
				const a5 = this.xmmU16[dst8 + 5];
				const a6 = this.xmmU16[dst8 + 6];
				const a7 = this.xmmU16[dst8 + 7];
				this.xmmU16[dst8] = a4; this.xmmU16[dst8 + 1] = this.xmmTmpU16[4];
				this.xmmU16[dst8 + 2] = a5; this.xmmU16[dst8 + 3] = this.xmmTmpU16[5];
				this.xmmU16[dst8 + 4] = a6; this.xmmU16[dst8 + 5] = this.xmmTmpU16[6];
				this.xmmU16[dst8 + 6] = a7; this.xmmU16[dst8 + 7] = this.xmmTmpU16[7];
				return STEP_OK;
			}
			case 0x62: { // PUNPCKLDQ
				const a0 = this.xmmU32[dst4];
				const a1 = this.xmmU32[dst4 + 1];
				this.xmmU32[dst4] = a0;
				this.xmmU32[dst4 + 1] = this.xmmTmpU32[0];
				this.xmmU32[dst4 + 2] = a1;
				this.xmmU32[dst4 + 3] = this.xmmTmpU32[1];
				return STEP_OK;
			}
			case 0x6a: { // PUNPCKHDQ
				const a2 = this.xmmU32[dst4 + 2];
				const a3 = this.xmmU32[dst4 + 3];
				this.xmmU32[dst4] = a2;
				this.xmmU32[dst4 + 1] = this.xmmTmpU32[2];
				this.xmmU32[dst4 + 2] = a3;
				this.xmmU32[dst4 + 3] = this.xmmTmpU32[3];
				return STEP_OK;
			}
			case 0x6c: { // PUNPCKLQDQ
				this.xmmU32[dst4 + 2] = this.xmmTmpU32[0];
				this.xmmU32[dst4 + 3] = this.xmmTmpU32[1];
				return STEP_OK;
			}
			case 0x6d: { // PUNPCKHQDQ
				this.xmmU32[dst4] = this.xmmU32[dst4 + 2];
				this.xmmU32[dst4 + 1] = this.xmmU32[dst4 + 3];
				this.xmmU32[dst4 + 2] = this.xmmTmpU32[2];
				this.xmmU32[dst4 + 3] = this.xmmTmpU32[3];
				return STEP_OK;
			}
			case 0x63: { // PACKSSWB
				for (let i = 0; i < 8; i++) this.xmmTmp2U8[i] = clampI8(this.xmmI16[dst8 + i]) & 0xff;
				for (let i = 0; i < 8; i++) this.xmmTmp2U8[8 + i] = clampI8(this.xmmTmpI16[i]) & 0xff;
				for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = this.xmmTmp2U8[i];
				return STEP_OK;
			}
			case 0x67: { // PACKUSWB
				for (let i = 0; i < 8; i++) this.xmmTmp2U8[i] = clampU8(this.xmmI16[dst8 + i]);
				for (let i = 0; i < 8; i++) this.xmmTmp2U8[8 + i] = clampU8(this.xmmTmpI16[i]);
				for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = this.xmmTmp2U8[i];
				return STEP_OK;
			}
			case 0x6b: { // PACKSSDW
				const w0 = clampI16(this.xmmI32[dst4]);
				const w1 = clampI16(this.xmmI32[dst4 + 1]);
				const w2 = clampI16(this.xmmI32[dst4 + 2]);
				const w3 = clampI16(this.xmmI32[dst4 + 3]);
				this.xmmI16[dst8] = w0; this.xmmI16[dst8 + 1] = w1;
				this.xmmI16[dst8 + 2] = w2; this.xmmI16[dst8 + 3] = w3;
				for (let i = 0; i < 4; i++) this.xmmI16[dst8 + 4 + i] = clampI16(this.xmmTmpI32[i]);
				return STEP_OK;
			}

			case 0x64: // PCMPGTB
				for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = this.xmmI8[dst16 + i] > this.xmmTmpI8[i] ? 0xff : 0;
				return STEP_OK;
			case 0x65: // PCMPGTW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = this.xmmI16[dst8 + i] > this.xmmTmpI16[i] ? 0xffff : 0;
				return STEP_OK;
			case 0x66: // PCMPGTD
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = this.xmmI32[dst4 + i] > this.xmmTmpI32[i] ? 0xffff_ffff : 0;
				return STEP_OK;
			case 0x74: // PCMPEQB
				for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = this.xmmU8[dst16 + i] === this.xmmTmpU8[i] ? 0xff : 0;
				return STEP_OK;
			case 0x75: // PCMPEQW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = this.xmmU16[dst8 + i] === this.xmmTmpU16[i] ? 0xffff : 0;
				return STEP_OK;
			case 0x76: // PCMPEQD
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = this.xmmU32[dst4 + i] === this.xmmTmpU32[i] ? 0xffff_ffff : 0;
				return STEP_OK;

			case 0xd1: { // PSRLW xmm, xmm/m128
				const c = this.xmmTmpU32[1] !== 0 ? 16 : this.xmmTmpU32[0];
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = c >= 16 ? 0 : (this.xmmU16[dst8 + i] >>> c);
				return STEP_OK;
			}
			case 0xd2: { // PSRLD xmm, xmm/m128
				const c = this.xmmTmpU32[1] !== 0 ? 32 : this.xmmTmpU32[0];
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = c >= 32 ? 0 : (this.xmmU32[dst4 + i] >>> c);
				return STEP_OK;
			}
			case 0xd3: { // PSRLQ xmm, xmm/m128
				const c = this.xmmTmpU32[1] !== 0 ? 64 : this.xmmTmpU32[0];
				for (let q = 0; q < 2; q++) {
					const lo = this.xmmU32[dst4 + q * 2];
					const hi = this.xmmU32[dst4 + q * 2 + 1];
					if (c >= 64) { this.xmmU32[dst4 + q * 2] = 0; this.xmmU32[dst4 + q * 2 + 1] = 0; }
					else if (c >= 32) { this.xmmU32[dst4 + q * 2] = hi >>> (c - 32); this.xmmU32[dst4 + q * 2 + 1] = 0; }
					else if (c > 0) { this.xmmU32[dst4 + q * 2] = ((lo >>> c) | (hi << (32 - c))) >>> 0; this.xmmU32[dst4 + q * 2 + 1] = hi >>> c; }
				}
				return STEP_OK;
			}
			case 0xe1: { // PSRAW xmm, xmm/m128
				const c = this.xmmTmpU32[1] !== 0 || this.xmmTmpU32[0] >= 16 ? 15 : this.xmmTmpU32[0];
				for (let i = 0; i < 8; i++) this.xmmI16[dst8 + i] = this.xmmI16[dst8 + i] >> c;
				return STEP_OK;
			}
			case 0xe2: { // PSRAD xmm, xmm/m128
				const c = this.xmmTmpU32[1] !== 0 || this.xmmTmpU32[0] >= 32 ? 31 : this.xmmTmpU32[0];
				for (let i = 0; i < 4; i++) this.xmmI32[dst4 + i] = this.xmmI32[dst4 + i] >> c;
				return STEP_OK;
			}
			case 0xf1: { // PSLLW xmm, xmm/m128
				const c = this.xmmTmpU32[1] !== 0 ? 16 : this.xmmTmpU32[0];
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = c >= 16 ? 0 : ((this.xmmU16[dst8 + i] << c) & 0xffff);
				return STEP_OK;
			}
			case 0xf2: { // PSLLD xmm, xmm/m128
				const c = this.xmmTmpU32[1] !== 0 ? 32 : this.xmmTmpU32[0];
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = c >= 32 ? 0 : ((this.xmmU32[dst4 + i] << c) >>> 0);
				return STEP_OK;
			}
			case 0xf3: { // PSLLQ xmm, xmm/m128
				const c = this.xmmTmpU32[1] !== 0 ? 64 : this.xmmTmpU32[0];
				for (let q = 0; q < 2; q++) {
					const lo = this.xmmU32[dst4 + q * 2];
					const hi = this.xmmU32[dst4 + q * 2 + 1];
					if (c >= 64) { this.xmmU32[dst4 + q * 2] = 0; this.xmmU32[dst4 + q * 2 + 1] = 0; }
					else if (c >= 32) { this.xmmU32[dst4 + q * 2] = 0; this.xmmU32[dst4 + q * 2 + 1] = (lo << (c - 32)) >>> 0; }
					else if (c > 0) { this.xmmU32[dst4 + q * 2] = (lo << c) >>> 0; this.xmmU32[dst4 + q * 2 + 1] = ((hi << c) | (lo >>> (32 - c))) >>> 0; }
				}
				return STEP_OK;
			}

			case 0xd4: { // PADDQ
				for (let q = 0; q < 2; q++) {
					const aLo = this.xmmU32[dst4 + q * 2];
					const aHi = this.xmmU32[dst4 + q * 2 + 1];
					const bLo = this.xmmTmpU32[q * 2];
					const bHi = this.xmmTmpU32[q * 2 + 1];
					const lo = aLo + bLo;
					this.xmmU32[dst4 + q * 2] = lo >>> 0;
					this.xmmU32[dst4 + q * 2 + 1] = (aHi + bHi + (lo > 0xffff_ffff ? 1 : 0)) >>> 0;
				}
				return STEP_OK;
			}
			case 0xfb: { // PSUBQ
				for (let q = 0; q < 2; q++) {
					const aLo = this.xmmU32[dst4 + q * 2];
					const aHi = this.xmmU32[dst4 + q * 2 + 1];
					const bLo = this.xmmTmpU32[q * 2];
					const bHi = this.xmmTmpU32[q * 2 + 1];
					const lo = aLo - bLo;
					this.xmmU32[dst4 + q * 2] = lo >>> 0;
					this.xmmU32[dst4 + q * 2 + 1] = (aHi - bHi - (lo < 0 ? 1 : 0)) >>> 0;
				}
				return STEP_OK;
			}
			case 0xd5: // PMULLW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = (this.xmmI16[dst8 + i] * this.xmmTmpI16[i]) & 0xffff;
				return STEP_OK;
			case 0xe4: // PMULHUW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = ((this.xmmU16[dst8 + i] * this.xmmTmpU16[i]) >>> 16) & 0xffff;
				return STEP_OK;
			case 0xe5: // PMULHW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = ((this.xmmI16[dst8 + i] * this.xmmTmpI16[i]) >> 16) & 0xffff;
				return STEP_OK;
			case 0xf4: { // PMULUDQ
				for (let q = 0; q < 2; q++) {
					const prod = BigInt(this.xmmU32[dst4 + q * 2]) * BigInt(this.xmmTmpU32[q * 2]);
					this.xmmU32[dst4 + q * 2] = Number(prod & 0xffff_ffffn);
					this.xmmU32[dst4 + q * 2 + 1] = Number((prod >> 32n) & 0xffff_ffffn);
				}
				return STEP_OK;
			}
			case 0xf5: { // PMADDWD
				for (let i = 0; i < 4; i++) {
					const p0 = this.xmmI16[dst8 + i * 2] * this.xmmTmpI16[i * 2];
					const p1 = this.xmmI16[dst8 + i * 2 + 1] * this.xmmTmpI16[i * 2 + 1];
					this.xmmI32[dst4 + i] = (p0 + p1) | 0;
				}
				return STEP_OK;
			}
			case 0xf6: { // PSADBW
				let s0 = 0;
				let s1 = 0;
				for (let i = 0; i < 8; i++) s0 += Math.abs(this.xmmU8[dst16 + i] - this.xmmTmpU8[i]);
				for (let i = 8; i < 16; i++) s1 += Math.abs(this.xmmU8[dst16 + i] - this.xmmTmpU8[i]);
				this.xmmU32[dst4] = s0 & 0xffff;
				this.xmmU32[dst4 + 1] = 0;
				this.xmmU32[dst4 + 2] = s1 & 0xffff;
				this.xmmU32[dst4 + 3] = 0;
				return STEP_OK;
			}

			case 0xd8: // PSUBUSB
				for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = clampU8(this.xmmU8[dst16 + i] - this.xmmTmpU8[i]);
				return STEP_OK;
			case 0xd9: // PSUBUSW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = clampU16(this.xmmU16[dst8 + i] - this.xmmTmpU16[i]);
				return STEP_OK;
			case 0xdc: // PADDUSB
				for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = clampU8(this.xmmU8[dst16 + i] + this.xmmTmpU8[i]);
				return STEP_OK;
			case 0xdd: // PADDUSW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = clampU16(this.xmmU16[dst8 + i] + this.xmmTmpU16[i]);
				return STEP_OK;
			case 0xe8: // PSUBSB
				for (let i = 0; i < 16; i++) this.xmmI8[dst16 + i] = clampI8(this.xmmI8[dst16 + i] - this.xmmTmpI8[i]);
				return STEP_OK;
			case 0xe9: // PSUBSW
				for (let i = 0; i < 8; i++) this.xmmI16[dst8 + i] = clampI16(this.xmmI16[dst8 + i] - this.xmmTmpI16[i]);
				return STEP_OK;
			case 0xec: // PADDSB
				for (let i = 0; i < 16; i++) this.xmmI8[dst16 + i] = clampI8(this.xmmI8[dst16 + i] + this.xmmTmpI8[i]);
				return STEP_OK;
			case 0xed: // PADDSW
				for (let i = 0; i < 8; i++) this.xmmI16[dst8 + i] = clampI16(this.xmmI16[dst8 + i] + this.xmmTmpI16[i]);
				return STEP_OK;

			case 0xda: // PMINUB
				for (let i = 0; i < 16; i++) if (this.xmmTmpU8[i] < this.xmmU8[dst16 + i]) this.xmmU8[dst16 + i] = this.xmmTmpU8[i];
				return STEP_OK;
			case 0xde: // PMAXUB
				for (let i = 0; i < 16; i++) if (this.xmmTmpU8[i] > this.xmmU8[dst16 + i]) this.xmmU8[dst16 + i] = this.xmmTmpU8[i];
				return STEP_OK;
			case 0xea: // PMINSW
				for (let i = 0; i < 8; i++) if (this.xmmTmpI16[i] < this.xmmI16[dst8 + i]) this.xmmI16[dst8 + i] = this.xmmTmpI16[i];
				return STEP_OK;
			case 0xee: // PMAXSW
				for (let i = 0; i < 8; i++) if (this.xmmTmpI16[i] > this.xmmI16[dst8 + i]) this.xmmI16[dst8 + i] = this.xmmTmpI16[i];
				return STEP_OK;

			case 0xdb: // PAND
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = (this.xmmU32[dst4 + i] & this.xmmTmpU32[i]) >>> 0;
				return STEP_OK;
			case 0xdf: // PANDN
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = ((~this.xmmU32[dst4 + i]) & this.xmmTmpU32[i]) >>> 0;
				return STEP_OK;
			case 0xeb: // POR
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = (this.xmmU32[dst4 + i] | this.xmmTmpU32[i]) >>> 0;
				return STEP_OK;

			case 0xe0: // PAVGB
				for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = (this.xmmU8[dst16 + i] + this.xmmTmpU8[i] + 1) >>> 1;
				return STEP_OK;
			case 0xe3: // PAVGW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = (this.xmmU16[dst8 + i] + this.xmmTmpU16[i] + 1) >>> 1;
				return STEP_OK;

			case 0xe6: { // CVTTPD2DQ (66) / CVTDQ2PD (F3) / CVTPD2DQ (F2)
				if (rep === 0xf3) { // CVTDQ2PD
					this.xmmF64[dst2] = this.xmmTmpI32[0];
					this.xmmF64[dst2 + 1] = this.xmmTmpI32[1];
				} else if (rep === 0xf2) { // CVTPD2DQ
					for (let i = 0; i < 2; i++) {
						const r = this.sseRound(this.xmmTmpF64[i], 4);
						this.xmmU32[dst4 + i] = (!Number.isFinite(r) || r < -2147483648 || r > 2147483647) ? 0x8000_0000 : (r | 0) >>> 0;
					}
					this.xmmU32[dst4 + 2] = 0;
					this.xmmU32[dst4 + 3] = 0;
				} else if (op16) { // CVTTPD2DQ
					for (let i = 0; i < 2; i++) {
						const t = Math.trunc(this.xmmTmpF64[i]);
						this.xmmU32[dst4 + i] = (!Number.isFinite(t) || t < -2147483648 || t > 2147483647) ? 0x8000_0000 : (t | 0) >>> 0;
					}
					this.xmmU32[dst4 + 2] = 0;
					this.xmmU32[dst4 + 3] = 0;
				}
				return STEP_OK;
			}

			case 0xf8: // PSUBB
				for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = (this.xmmU8[dst16 + i] - this.xmmTmpU8[i]) & 0xff;
				return STEP_OK;
			case 0xf9: // PSUBW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = (this.xmmU16[dst8 + i] - this.xmmTmpU16[i]) & 0xffff;
				return STEP_OK;
			case 0xfa: // PSUBD
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = (this.xmmU32[dst4 + i] - this.xmmTmpU32[i]) >>> 0;
				return STEP_OK;
			case 0xfc: // PADDB
				for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = (this.xmmU8[dst16 + i] + this.xmmTmpU8[i]) & 0xff;
				return STEP_OK;
			case 0xfd: // PADDW
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = (this.xmmU16[dst8 + i] + this.xmmTmpU16[i]) & 0xffff;
				return STEP_OK;
			case 0xfe: // PADDD
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = (this.xmmU32[dst4 + i] + this.xmmTmpU32[i]) >>> 0;
				return STEP_OK;
		}

		throw new X86DecodeError(`Unsupported SSE2 integer opcode 0x0F 0x${op2.toString(16).padStart(2, '0')}`, startEip, op2);
	}

	private execThreeByte38(segBase: number, op16: boolean, rep: 0 | 0xf2 | 0xf3, startEip: number): CpuStepResult {
		const op3 = this.fetchU8();
		const m = this.decodeModRm(segBase);

		const clampI16 = (v: number): number => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
		const clampU16 = (v: number): number => (v < 0 ? 0 : v > 65535 ? 65535 : v);

		switch (op3) {
			case 0x00: { // PSHUFB xmm1/mm1, xmm2/mm2/m128/m64
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst16 = m.reg * 16;
					for (let i = 0; i < 16; i++) this.xmmTmp2U8[i] = this.xmmU8[dst16 + i];
					for (let i = 0; i < 16; i++) {
						const ctrl = this.xmmTmpU8[i];
						this.xmmU8[dst16 + i] = (ctrl & 0x80) !== 0 ? 0 : this.xmmTmp2U8[ctrl & 0x0f];
					}
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) this.xmmTmp2U8[i] = this.mmU8[dst8 + i];
					for (let i = 0; i < 8; i++) {
						const ctrl = this.xmmTmpU8[i];
						this.mmU8[dst8 + i] = (ctrl & 0x80) !== 0 ? 0 : this.xmmTmp2U8[ctrl & 0x07];
					}
				}
				return STEP_OK;
			}

			case 0x01: { // PHADDW
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) this.xmmTmp2I16[i] = this.xmmI16[dst8 + i];
					for (let i = 0; i < 4; i++) this.xmmU16[dst8 + i] = (this.xmmTmp2I16[i * 2] + this.xmmTmp2I16[i * 2 + 1]) & 0xffff;
					for (let i = 0; i < 4; i++) this.xmmU16[dst8 + 4 + i] = (this.xmmTmpI16[i * 2] + this.xmmTmpI16[i * 2 + 1]) & 0xffff;
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					for (let i = 0; i < 4; i++) this.xmmTmp2I16[i] = this.mmI16[dst4 + i];
					this.mmU16[dst4] = (this.xmmTmp2I16[0] + this.xmmTmp2I16[1]) & 0xffff;
					this.mmU16[dst4 + 1] = (this.xmmTmp2I16[2] + this.xmmTmp2I16[3]) & 0xffff;
					this.mmU16[dst4 + 2] = (this.xmmTmpI16[0] + this.xmmTmpI16[1]) & 0xffff;
					this.mmU16[dst4 + 3] = (this.xmmTmpI16[2] + this.xmmTmpI16[3]) & 0xffff;
				}
				return STEP_OK;
			}

			case 0x02: { // PHADDD
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					const a0 = this.xmmI32[dst4], a1 = this.xmmI32[dst4 + 1];
					const a2 = this.xmmI32[dst4 + 2], a3 = this.xmmI32[dst4 + 3];
					this.xmmI32[dst4] = (a0 + a1) | 0;
					this.xmmI32[dst4 + 1] = (a2 + a3) | 0;
					this.xmmI32[dst4 + 2] = (this.xmmTmpI32[0] + this.xmmTmpI32[1]) | 0;
					this.xmmI32[dst4 + 3] = (this.xmmTmpI32[2] + this.xmmTmpI32[3]) | 0;
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst2 = m.reg * 2;
					const a0 = this.mmI32[dst2], a1 = this.mmI32[dst2 + 1];
					this.mmI32[dst2] = (a0 + a1) | 0;
					this.mmI32[dst2 + 1] = (this.xmmTmpI32[0] + this.xmmTmpI32[1]) | 0;
				}
				return STEP_OK;
			}

			case 0x03: { // PHADDSW
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) this.xmmTmp2I16[i] = this.xmmI16[dst8 + i];
					for (let i = 0; i < 4; i++) this.xmmI16[dst8 + i] = clampI16(this.xmmTmp2I16[i * 2] + this.xmmTmp2I16[i * 2 + 1]);
					for (let i = 0; i < 4; i++) this.xmmI16[dst8 + 4 + i] = clampI16(this.xmmTmpI16[i * 2] + this.xmmTmpI16[i * 2 + 1]);
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					for (let i = 0; i < 4; i++) this.xmmTmp2I16[i] = this.mmI16[dst4 + i];
					this.mmI16[dst4] = clampI16(this.xmmTmp2I16[0] + this.xmmTmp2I16[1]);
					this.mmI16[dst4 + 1] = clampI16(this.xmmTmp2I16[2] + this.xmmTmp2I16[3]);
					this.mmI16[dst4 + 2] = clampI16(this.xmmTmpI16[0] + this.xmmTmpI16[1]);
					this.mmI16[dst4 + 3] = clampI16(this.xmmTmpI16[2] + this.xmmTmpI16[3]);
				}
				return STEP_OK;
			}

			case 0x04: { // PMADDUBSW
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst16 = m.reg * 16;
					const dst8 = m.reg * 8;
					for (let i = 0; i < 16; i++) this.xmmTmp2U8[i] = this.xmmU8[dst16 + i];
					for (let i = 0; i < 8; i++) {
						const p0 = this.xmmTmp2U8[i * 2] * this.xmmTmpI8[i * 2];
						const p1 = this.xmmTmp2U8[i * 2 + 1] * this.xmmTmpI8[i * 2 + 1];
						this.xmmI16[dst8 + i] = clampI16(p0 + p1);
					}
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					const dst4 = m.reg * 4;
					for (let i = 0; i < 8; i++) this.xmmTmp2U8[i] = this.mmU8[dst8 + i];
					for (let i = 0; i < 4; i++) {
						const p0 = this.xmmTmp2U8[i * 2] * this.xmmTmpI8[i * 2];
						const p1 = this.xmmTmp2U8[i * 2 + 1] * this.xmmTmpI8[i * 2 + 1];
						this.mmI16[dst4 + i] = clampI16(p0 + p1);
					}
				}
				return STEP_OK;
			}

			case 0x05: { // PHSUBW
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) this.xmmTmp2I16[i] = this.xmmI16[dst8 + i];
					for (let i = 0; i < 4; i++) this.xmmU16[dst8 + i] = (this.xmmTmp2I16[i * 2] - this.xmmTmp2I16[i * 2 + 1]) & 0xffff;
					for (let i = 0; i < 4; i++) this.xmmU16[dst8 + 4 + i] = (this.xmmTmpI16[i * 2] - this.xmmTmpI16[i * 2 + 1]) & 0xffff;
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					for (let i = 0; i < 4; i++) this.xmmTmp2I16[i] = this.mmI16[dst4 + i];
					this.mmU16[dst4] = (this.xmmTmp2I16[0] - this.xmmTmp2I16[1]) & 0xffff;
					this.mmU16[dst4 + 1] = (this.xmmTmp2I16[2] - this.xmmTmp2I16[3]) & 0xffff;
					this.mmU16[dst4 + 2] = (this.xmmTmpI16[0] - this.xmmTmpI16[1]) & 0xffff;
					this.mmU16[dst4 + 3] = (this.xmmTmpI16[2] - this.xmmTmpI16[3]) & 0xffff;
				}
				return STEP_OK;
			}

			case 0x06: { // PHSUBD
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					const a0 = this.xmmI32[dst4], a1 = this.xmmI32[dst4 + 1];
					const a2 = this.xmmI32[dst4 + 2], a3 = this.xmmI32[dst4 + 3];
					this.xmmI32[dst4] = (a0 - a1) | 0;
					this.xmmI32[dst4 + 1] = (a2 - a3) | 0;
					this.xmmI32[dst4 + 2] = (this.xmmTmpI32[0] - this.xmmTmpI32[1]) | 0;
					this.xmmI32[dst4 + 3] = (this.xmmTmpI32[2] - this.xmmTmpI32[3]) | 0;
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst2 = m.reg * 2;
					const a0 = this.mmI32[dst2], a1 = this.mmI32[dst2 + 1];
					this.mmI32[dst2] = (a0 - a1) | 0;
					this.mmI32[dst2 + 1] = (this.xmmTmpI32[0] - this.xmmTmpI32[1]) | 0;
				}
				return STEP_OK;
			}

			case 0x07: { // PHSUBSW
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) this.xmmTmp2I16[i] = this.xmmI16[dst8 + i];
					for (let i = 0; i < 4; i++) this.xmmI16[dst8 + i] = clampI16(this.xmmTmp2I16[i * 2] - this.xmmTmp2I16[i * 2 + 1]);
					for (let i = 0; i < 4; i++) this.xmmI16[dst8 + 4 + i] = clampI16(this.xmmTmpI16[i * 2] - this.xmmTmpI16[i * 2 + 1]);
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					for (let i = 0; i < 4; i++) this.xmmTmp2I16[i] = this.mmI16[dst4 + i];
					this.mmI16[dst4] = clampI16(this.xmmTmp2I16[0] - this.xmmTmp2I16[1]);
					this.mmI16[dst4 + 1] = clampI16(this.xmmTmp2I16[2] - this.xmmTmp2I16[3]);
					this.mmI16[dst4 + 2] = clampI16(this.xmmTmpI16[0] - this.xmmTmpI16[1]);
					this.mmI16[dst4 + 3] = clampI16(this.xmmTmpI16[2] - this.xmmTmpI16[3]);
				}
				return STEP_OK;
			}

			case 0x08: { // PSIGNB
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst16 = m.reg * 16;
					for (let i = 0; i < 16; i++) {
						const s = this.xmmTmpI8[i];
						this.xmmI8[dst16 + i] = s < 0 ? (-this.xmmI8[dst16 + i]) : s === 0 ? 0 : this.xmmI8[dst16 + i];
					}
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) {
						const s = this.xmmTmpI8[i];
						this.mmI8[dst8 + i] = s < 0 ? (-this.mmI8[dst8 + i]) : s === 0 ? 0 : this.mmI8[dst8 + i];
					}
				}
				return STEP_OK;
			}

			case 0x09: { // PSIGNW
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) {
						const s = this.xmmTmpI16[i];
						this.xmmI16[dst8 + i] = s < 0 ? (-this.xmmI16[dst8 + i]) : s === 0 ? 0 : this.xmmI16[dst8 + i];
					}
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					for (let i = 0; i < 4; i++) {
						const s = this.xmmTmpI16[i];
						this.mmI16[dst4 + i] = s < 0 ? (-this.mmI16[dst4 + i]) : s === 0 ? 0 : this.mmI16[dst4 + i];
					}
				}
				return STEP_OK;
			}

			case 0x0a: { // PSIGND
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					for (let i = 0; i < 4; i++) {
						const s = this.xmmTmpI32[i];
						this.xmmI32[dst4 + i] = s < 0 ? ((-this.xmmI32[dst4 + i]) | 0) : s === 0 ? 0 : this.xmmI32[dst4 + i];
					}
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst2 = m.reg * 2;
					for (let i = 0; i < 2; i++) {
						const s = this.xmmTmpI32[i];
						this.mmI32[dst2 + i] = s < 0 ? ((-this.mmI32[dst2 + i]) | 0) : s === 0 ? 0 : this.mmI32[dst2 + i];
					}
				}
				return STEP_OK;
			}

			case 0x0b: { // PMULHRSW
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) {
						this.xmmU16[dst8 + i] = (((this.xmmI16[dst8 + i] * this.xmmTmpI16[i]) >> 14) + 1) >> 1;
					}
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					for (let i = 0; i < 4; i++) {
						this.mmU16[dst4 + i] = (((this.mmI16[dst4 + i] * this.xmmTmpI16[i]) >> 14) + 1) >> 1;
					}
				}
				return STEP_OK;
			}

			case 0x10: { // PBLENDVB xmm1, xmm2/m128, <XMM0>
				this.readXmm128(m, this.xmmTmpU32);
				const dst16 = m.reg * 16;
				for (let i = 0; i < 16; i++) {
					if ((this.xmmU8[i] & 0x80) !== 0) this.xmmU8[dst16 + i] = this.xmmTmpU8[i];
				}
				return STEP_OK;
			}

			case 0x14: { // BLENDVPS xmm1, xmm2/m128, <XMM0>
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) {
					if ((this.xmmU32[i] & 0x8000_0000) !== 0) this.xmmU32[dst4 + i] = this.xmmTmpU32[i];
				}
				return STEP_OK;
			}

			case 0x15: { // BLENDVPD xmm1, xmm2/m128, <XMM0>
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				if ((this.xmmU32[1] & 0x8000_0000) !== 0) {
					this.xmmU32[dst4] = this.xmmTmpU32[0];
					this.xmmU32[dst4 + 1] = this.xmmTmpU32[1];
				}
				if ((this.xmmU32[3] & 0x8000_0000) !== 0) {
					this.xmmU32[dst4 + 2] = this.xmmTmpU32[2];
					this.xmmU32[dst4 + 3] = this.xmmTmpU32[3];
				}
				return STEP_OK;
			}

			case 0x17: { // PTEST xmm1, xmm2/m128
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				let andZero = 0;
				let andNotZero = 0;
				for (let i = 0; i < 4; i++) {
					const d = this.xmmU32[dst4 + i];
					const s = this.xmmTmpU32[i];
					andZero |= d & s;
					andNotZero |= (~d) & s;
				}
				this.eflags = (
					(this.eflags & ~ARITH_FLAGS_MASK) |
					(andZero === 0 ? EFLAGS.ZF : 0) |
					(andNotZero === 0 ? EFLAGS.CF : 0)
				) | 0;
				return STEP_OK;
			}

			case 0x1c: { // PABSB
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst16 = m.reg * 16;
					for (let i = 0; i < 16; i++) this.xmmU8[dst16 + i] = Math.abs(this.xmmTmpI8[i]) & 0xff;
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) this.mmU8[dst8 + i] = Math.abs(this.xmmTmpI8[i]) & 0xff;
				}
				return STEP_OK;
			}

			case 0x1d: { // PABSW
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = Math.abs(this.xmmTmpI16[i]) & 0xffff;
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					for (let i = 0; i < 4; i++) this.mmU16[dst4 + i] = Math.abs(this.xmmTmpI16[i]) & 0xffff;
				}
				return STEP_OK;
			}

			case 0x1e: { // PABSD
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst4 = m.reg * 4;
					for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = Math.abs(this.xmmTmpI32[i]) >>> 0;
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst2 = m.reg * 2;
					for (let i = 0; i < 2; i++) this.mmU32[dst2 + i] = Math.abs(this.xmmTmpI32[i]) >>> 0;
				}
				return STEP_OK;
			}

			case 0x20: { // PMOVSXBW xmm1, xmm2/m64
				this.readXmmLowBytes(m, 8);
				const dst8 = m.reg * 8;
				for (let i = 0; i < 8; i++) this.xmmI16[dst8 + i] = this.xmmTmpI8[i];
				return STEP_OK;
			}
			case 0x21: { // PMOVSXBD xmm1, xmm2/m32
				this.readXmmLowBytes(m, 4);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) this.xmmI32[dst4 + i] = this.xmmTmpI8[i];
				return STEP_OK;
			}
			case 0x22: { // PMOVSXBQ xmm1, xmm2/m16
				this.readXmmLowBytes(m, 2);
				const dst4 = m.reg * 4;
				const v0 = this.xmmTmpI8[0];
				const v1 = this.xmmTmpI8[1];
				this.xmmI32[dst4] = v0;
				this.xmmI32[dst4 + 1] = v0 >> 31;
				this.xmmI32[dst4 + 2] = v1;
				this.xmmI32[dst4 + 3] = v1 >> 31;
				return STEP_OK;
			}
			case 0x23: { // PMOVSXWD xmm1, xmm2/m64
				this.readXmmLowBytes(m, 8);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) this.xmmI32[dst4 + i] = this.xmmTmpI16[i];
				return STEP_OK;
			}
			case 0x24: { // PMOVSXWQ xmm1, xmm2/m32
				this.readXmmLowBytes(m, 4);
				const dst4 = m.reg * 4;
				const v0 = this.xmmTmpI16[0];
				const v1 = this.xmmTmpI16[1];
				this.xmmI32[dst4] = v0;
				this.xmmI32[dst4 + 1] = v0 >> 31;
				this.xmmI32[dst4 + 2] = v1;
				this.xmmI32[dst4 + 3] = v1 >> 31;
				return STEP_OK;
			}
			case 0x25: { // PMOVSXDQ xmm1, xmm2/m64
				this.readXmmLowBytes(m, 8);
				const dst4 = m.reg * 4;
				const v0 = this.xmmTmpI32[0];
				const v1 = this.xmmTmpI32[1];
				this.xmmI32[dst4] = v0;
				this.xmmI32[dst4 + 1] = v0 >> 31;
				this.xmmI32[dst4 + 2] = v1;
				this.xmmI32[dst4 + 3] = v1 >> 31;
				return STEP_OK;
			}

			case 0x28: { // PMULDQ xmm1, xmm2/m128 (signed 32x32->64 even lanes)
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let q = 0; q < 2; q++) {
					const prod = BigInt(this.xmmI32[dst4 + q * 2]) * BigInt(this.xmmTmpI32[q * 2]);
					this.xmmU32[dst4 + q * 2] = Number(prod & 0xffff_ffffn);
					this.xmmU32[dst4 + q * 2 + 1] = Number((prod >> 32n) & 0xffff_ffffn);
				}
				return STEP_OK;
			}

			case 0x29: { // PCMPEQQ xmm1, xmm2/m128
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				const eq0 = (this.xmmU32[dst4] === this.xmmTmpU32[0] && this.xmmU32[dst4 + 1] === this.xmmTmpU32[1]) ? 0xffff_ffff : 0;
				const eq1 = (this.xmmU32[dst4 + 2] === this.xmmTmpU32[2] && this.xmmU32[dst4 + 3] === this.xmmTmpU32[3]) ? 0xffff_ffff : 0;
				this.xmmU32[dst4] = eq0;
				this.xmmU32[dst4 + 1] = eq0;
				this.xmmU32[dst4 + 2] = eq1;
				this.xmmU32[dst4 + 3] = eq1;
				return STEP_OK;
			}

			case 0x2a: { // MOVNTDQA xmm1, m128
				this.readXmm128(m, this.xmmTmpU32);
				this.xmmU32.set(this.xmmTmpU32, m.reg * 4);
				return STEP_OK;
			}

			case 0x2b: { // PACKUSDW xmm1, xmm2/m128
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				const dst8 = m.reg * 8;
				const w0 = clampU16(this.xmmI32[dst4]);
				const w1 = clampU16(this.xmmI32[dst4 + 1]);
				const w2 = clampU16(this.xmmI32[dst4 + 2]);
				const w3 = clampU16(this.xmmI32[dst4 + 3]);
				this.xmmU16[dst8] = w0; this.xmmU16[dst8 + 1] = w1;
				this.xmmU16[dst8 + 2] = w2; this.xmmU16[dst8 + 3] = w3;
				for (let i = 0; i < 4; i++) this.xmmU16[dst8 + 4 + i] = clampU16(this.xmmTmpI32[i]);
				return STEP_OK;
			}

			case 0x30: { // PMOVZXBW xmm1, xmm2/m64
				this.readXmmLowBytes(m, 8);
				const dst8 = m.reg * 8;
				for (let i = 0; i < 8; i++) this.xmmU16[dst8 + i] = this.xmmTmpU8[i];
				return STEP_OK;
			}
			case 0x31: { // PMOVZXBD xmm1, xmm2/m32
				this.readXmmLowBytes(m, 4);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = this.xmmTmpU8[i];
				return STEP_OK;
			}
			case 0x32: { // PMOVZXBQ xmm1, xmm2/m16
				this.readXmmLowBytes(m, 2);
				const dst4 = m.reg * 4;
				this.xmmU32[dst4] = this.xmmTmpU8[0];
				this.xmmU32[dst4 + 1] = 0;
				this.xmmU32[dst4 + 2] = this.xmmTmpU8[1];
				this.xmmU32[dst4 + 3] = 0;
				return STEP_OK;
			}
			case 0x33: { // PMOVZXWD xmm1, xmm2/m64
				this.readXmmLowBytes(m, 8);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) this.xmmU32[dst4 + i] = this.xmmTmpU16[i];
				return STEP_OK;
			}
			case 0x34: { // PMOVZXWQ xmm1, xmm2/m32
				this.readXmmLowBytes(m, 4);
				const dst4 = m.reg * 4;
				this.xmmU32[dst4] = this.xmmTmpU16[0];
				this.xmmU32[dst4 + 1] = 0;
				this.xmmU32[dst4 + 2] = this.xmmTmpU16[1];
				this.xmmU32[dst4 + 3] = 0;
				return STEP_OK;
			}
			case 0x35: { // PMOVZXDQ xmm1, xmm2/m64
				this.readXmmLowBytes(m, 8);
				const dst4 = m.reg * 4;
				this.xmmU32[dst4] = this.xmmTmpU32[0];
				this.xmmU32[dst4 + 1] = 0;
				this.xmmU32[dst4 + 2] = this.xmmTmpU32[1];
				this.xmmU32[dst4 + 3] = 0;
				return STEP_OK;
			}

			case 0x37: { // PCMPGTQ xmm1, xmm2/m128
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let q = 0; q < 2; q++) {
					const a = (BigInt(this.xmmI32[dst4 + q * 2 + 1]) << 32n) | BigInt(this.xmmU32[dst4 + q * 2]);
					const b = (BigInt(this.xmmTmpI32[q * 2 + 1]) << 32n) | BigInt(this.xmmTmpU32[q * 2]);
					const mask = a > b ? 0xffff_ffff : 0;
					this.xmmU32[dst4 + q * 2] = mask;
					this.xmmU32[dst4 + q * 2 + 1] = mask;
				}
				return STEP_OK;
			}

			case 0x38: { // PMINSB
				this.readXmm128(m, this.xmmTmpU32);
				const dst16 = m.reg * 16;
				for (let i = 0; i < 16; i++) {
					if (this.xmmTmpI8[i] < this.xmmI8[dst16 + i]) this.xmmI8[dst16 + i] = this.xmmTmpI8[i];
				}
				return STEP_OK;
			}
			case 0x39: { // PMINSD
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) {
					if (this.xmmTmpI32[i] < this.xmmI32[dst4 + i]) this.xmmI32[dst4 + i] = this.xmmTmpI32[i];
				}
				return STEP_OK;
			}
			case 0x3a: { // PMINUW
				this.readXmm128(m, this.xmmTmpU32);
				const dst8 = m.reg * 8;
				for (let i = 0; i < 8; i++) {
					if (this.xmmTmpU16[i] < this.xmmU16[dst8 + i]) this.xmmU16[dst8 + i] = this.xmmTmpU16[i];
				}
				return STEP_OK;
			}
			case 0x3b: { // PMINUD
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) {
					if (this.xmmTmpU32[i] < this.xmmU32[dst4 + i]) this.xmmU32[dst4 + i] = this.xmmTmpU32[i];
				}
				return STEP_OK;
			}
			case 0x3c: { // PMAXSB
				this.readXmm128(m, this.xmmTmpU32);
				const dst16 = m.reg * 16;
				for (let i = 0; i < 16; i++) {
					if (this.xmmTmpI8[i] > this.xmmI8[dst16 + i]) this.xmmI8[dst16 + i] = this.xmmTmpI8[i];
				}
				return STEP_OK;
			}
			case 0x3d: { // PMAXSD
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) {
					if (this.xmmTmpI32[i] > this.xmmI32[dst4 + i]) this.xmmI32[dst4 + i] = this.xmmTmpI32[i];
				}
				return STEP_OK;
			}
			case 0x3e: { // PMAXUW
				this.readXmm128(m, this.xmmTmpU32);
				const dst8 = m.reg * 8;
				for (let i = 0; i < 8; i++) {
					if (this.xmmTmpU16[i] > this.xmmU16[dst8 + i]) this.xmmU16[dst8 + i] = this.xmmTmpU16[i];
				}
				return STEP_OK;
			}
			case 0x3f: { // PMAXUD
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) {
					if (this.xmmTmpU32[i] > this.xmmU32[dst4 + i]) this.xmmU32[dst4 + i] = this.xmmTmpU32[i];
				}
				return STEP_OK;
			}

			case 0x40: { // PMULLD xmm1, xmm2/m128
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) {
					this.xmmU32[dst4 + i] = Math.imul(this.xmmI32[dst4 + i], this.xmmTmpI32[i]) >>> 0;
				}
				return STEP_OK;
			}

			case 0x41: { // PHMINPOSUW xmm1, xmm2/m128
				this.readXmm128(m, this.xmmTmpU32);
				let minVal = this.xmmTmpU16[0];
				let minIdx = 0;
				for (let i = 1; i < 8; i++) {
					if (this.xmmTmpU16[i] < minVal) {
						minVal = this.xmmTmpU16[i];
						minIdx = i;
					}
				}
				const dst8 = m.reg * 8;
				this.xmmU16[dst8] = minVal;
				this.xmmU16[dst8 + 1] = minIdx;
				for (let i = 2; i < 8; i++) this.xmmU16[dst8 + i] = 0;
				return STEP_OK;
			}

			case 0xf0: { // CRC32 r32, r/m8 (F2) OR MOVBE r, m
				if (rep === 0xf2) {
					this.regs[m.reg] = this.crc32Byte(this.regs[m.reg], this.readRm8(m));
					return STEP_OK;
				}
				if (m.isMem) {
					if (op16) {
						const v = this.mem.readU16(m.addr);
						this.setReg16(m.reg, ((v & 0xff) << 8) | ((v >>> 8) & 0xff));
					} else {
						const v = this.mem.readU32(m.addr);
						this.regs[m.reg] = (
							((v & 0xff) << 24) |
							((v & 0xff00) << 8) |
							((v >>> 8) & 0xff00) |
							((v >>> 24) & 0xff)
						) >>> 0;
					}
					return STEP_OK;
				}
				break;
			}

			case 0xf1: { // CRC32 r32, r/m16|32 (F2) OR MOVBE m, r
				if (rep === 0xf2) {
					let c = this.regs[m.reg];
					if (op16) {
						const v = this.readRm16(m);
						c = this.crc32Byte(c, v & 0xff);
						c = this.crc32Byte(c, (v >>> 8) & 0xff);
					} else {
						const v = this.readRm32(m);
						c = this.crc32Byte(c, v & 0xff);
						c = this.crc32Byte(c, (v >>> 8) & 0xff);
						c = this.crc32Byte(c, (v >>> 16) & 0xff);
						c = this.crc32Byte(c, (v >>> 24) & 0xff);
					}
					this.regs[m.reg] = c;
					return STEP_OK;
				}
				if (m.isMem) {
					if (op16) {
						const v = this.getReg16(m.reg);
						this.mem.writeU16(m.addr, ((v & 0xff) << 8) | ((v >>> 8) & 0xff));
					} else {
						const v = this.regs[m.reg];
						this.mem.writeU32(m.addr, (
							((v & 0xff) << 24) |
							((v & 0xff00) << 8) |
							((v >>> 8) & 0xff00) |
							((v >>> 24) & 0xff)
						) >>> 0);
					}
					return STEP_OK;
				}
				break;
			}
			case 0xf6: { // ADCX (66) / ADOX (F3) r32, r/m32
				const a = this.regs[m.reg];
				const b = this.readRm32(m);
				if (rep === 0xf3) { // ADOX
					const carry = (this.eflags & EFLAGS.OF) !== 0 ? 1 : 0;
					const sum = a + b + carry;
					this.regs[m.reg] = sum >>> 0;
					this.setFlag(EFLAGS.OF, sum > 0xffff_ffff);
					return STEP_OK;
				}
				if (op16) { // ADCX
					const carry = (this.eflags & EFLAGS.CF) !== 0 ? 1 : 0;
					const sum = a + b + carry;
					this.regs[m.reg] = sum >>> 0;
					this.setFlag(EFLAGS.CF, sum > 0xffff_ffff);
					return STEP_OK;
				}
				break;
			}
		}

		throw new X86DecodeError(`Unsupported three-byte x86 opcode 0x0F 0x38 0x${op3.toString(16).padStart(2, '0')}`, startEip, op3);
	}

	private execThreeByte3A(segBase: number, op16: boolean, _rep: 0 | 0xf2 | 0xf3, startEip: number): CpuStepResult {
		const op3 = this.fetchU8();
		const m = this.decodeModRm(segBase);
		const imm = this.fetchU8();

		switch (op3) {
			case 0x08: { // ROUNDPS xmm1, xmm2/m128, imm8
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) this.xmmF32[dst4 + i] = this.sseRound(this.xmmTmpF32[i], imm);
				return STEP_OK;
			}
			case 0x09: { // ROUNDPD xmm1, xmm2/m128, imm8
				this.readXmm128(m, this.xmmTmpU32);
				const dst2 = m.reg * 2;
				this.xmmF64[dst2] = this.sseRound(this.xmmTmpF64[0], imm);
				this.xmmF64[dst2 + 1] = this.sseRound(this.xmmTmpF64[1], imm);
				return STEP_OK;
			}
			case 0x0a: { // ROUNDSS xmm1, xmm2/m32, imm8
				const b = m.isMem ? this.mem.readF32(m.addr) : this.xmmF32[m.rm * 4];
				this.xmmF32[m.reg * 4] = this.sseRound(b, imm);
				return STEP_OK;
			}
			case 0x0b: { // ROUNDSD xmm1, xmm2/m64, imm8
				const b = m.isMem ? this.mem.readF64(m.addr) : this.xmmF64[m.rm * 2];
				this.xmmF64[m.reg * 2] = this.sseRound(b, imm);
				return STEP_OK;
			}
			case 0x0c: { // BLENDPS xmm1, xmm2/m128, imm8
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				for (let i = 0; i < 4; i++) {
					if ((imm & (1 << i)) !== 0) this.xmmU32[dst4 + i] = this.xmmTmpU32[i];
				}
				return STEP_OK;
			}
			case 0x0d: { // BLENDPD xmm1, xmm2/m128, imm8
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				if ((imm & 1) !== 0) {
					this.xmmU32[dst4] = this.xmmTmpU32[0];
					this.xmmU32[dst4 + 1] = this.xmmTmpU32[1];
				}
				if ((imm & 2) !== 0) {
					this.xmmU32[dst4 + 2] = this.xmmTmpU32[2];
					this.xmmU32[dst4 + 3] = this.xmmTmpU32[3];
				}
				return STEP_OK;
			}
			case 0x0e: { // PBLENDW xmm1, xmm2/m128, imm8
				this.readXmm128(m, this.xmmTmpU32);
				const dst8 = m.reg * 8;
				for (let i = 0; i < 8; i++) {
					if ((imm & (1 << i)) !== 0) this.xmmU16[dst8 + i] = this.xmmTmpU16[i];
				}
				return STEP_OK;
			}
			case 0x0f: { // PALIGNR xmm1/mm1, xmm2/mm2/m, imm8
				if (op16) {
					this.readXmm128(m, this.xmmTmpU32);
					const dst16 = m.reg * 16;
					for (let i = 0; i < 16; i++) this.xmmTmp2U8[i] = this.xmmU8[dst16 + i];
					for (let i = 0; i < 16; i++) {
						const idx = i + imm;
						if (idx < 16) this.xmmU8[dst16 + i] = this.xmmTmpU8[idx];
						else if (idx < 32) this.xmmU8[dst16 + i] = this.xmmTmp2U8[idx - 16];
						else this.xmmU8[dst16 + i] = 0;
					}
				} else {
					this.readMm64(m, this.xmmTmpU32);
					const dst8 = m.reg * 8;
					for (let i = 0; i < 8; i++) this.xmmTmp2U8[i] = this.mmU8[dst8 + i];
					for (let i = 0; i < 8; i++) {
						const idx = i + imm;
						if (idx < 8) this.mmU8[dst8 + i] = this.xmmTmpU8[idx];
						else if (idx < 16) this.mmU8[dst8 + i] = this.xmmTmp2U8[idx - 8];
						else this.mmU8[dst8 + i] = 0;
					}
				}
				return STEP_OK;
			}
			case 0x14: { // PEXTRB r32/m8, xmm, imm8
				const v = this.xmmU8[m.reg * 16 + (imm & 15)];
				if (m.isMem) this.mem.writeU8(m.addr, v);
				else this.regs[m.rm] = v;
				return STEP_OK;
			}
			case 0x15: { // PEXTRW r32/m16, xmm, imm8
				const v = this.xmmU16[m.reg * 8 + (imm & 7)];
				if (m.isMem) this.mem.writeU16(m.addr, v);
				else this.regs[m.rm] = v;
				return STEP_OK;
			}
			case 0x16: // PEXTRD r/m32, xmm, imm8
			case 0x17: { // EXTRACTPS r/m32, xmm, imm8
				const v = this.xmmU32[m.reg * 4 + (imm & 3)];
				this.writeRm32(m, v);
				return STEP_OK;
			}
			case 0x20: { // PINSRB xmm, r32/m8, imm8
				const v = m.isMem ? this.mem.readU8(m.addr) : (this.regs[m.rm] & 0xff);
				this.xmmU8[m.reg * 16 + (imm & 15)] = v;
				return STEP_OK;
			}
			case 0x21: { // INSERTPS xmm1, xmm2/m32, imm8
				const srcVal = m.isMem
					? this.mem.readU32(m.addr)
					: this.xmmU32[m.rm * 4 + ((imm >>> 6) & 3)];
				const dst4 = m.reg * 4;
				this.xmmU32[dst4 + ((imm >>> 4) & 3)] = srcVal;
				for (let i = 0; i < 4; i++) {
					if ((imm & (1 << i)) !== 0) this.xmmU32[dst4 + i] = 0;
				}
				return STEP_OK;
			}
			case 0x22: { // PINSRD xmm, r/m32, imm8
				const v = this.readRm32(m);
				this.xmmU32[m.reg * 4 + (imm & 3)] = v;
				return STEP_OK;
			}
			case 0x40: { // DPPS xmm1, xmm2/m128, imm8
				this.readXmm128(m, this.xmmTmpU32);
				const dst4 = m.reg * 4;
				let sum = 0;
				for (let i = 0; i < 4; i++) {
					if ((imm & (1 << (4 + i))) !== 0) sum += this.xmmF32[dst4 + i] * this.xmmTmpF32[i];
				}
				for (let i = 0; i < 4; i++) {
					this.xmmF32[dst4 + i] = (imm & (1 << i)) !== 0 ? sum : 0.0;
				}
				return STEP_OK;
			}
			case 0x41: { // DPPD xmm1, xmm2/m128, imm8
				this.readXmm128(m, this.xmmTmpU32);
				const dst2 = m.reg * 2;
				let sum = 0;
				if ((imm & 0x10) !== 0) sum += this.xmmF64[dst2] * this.xmmTmpF64[0];
				if ((imm & 0x20) !== 0) sum += this.xmmF64[dst2 + 1] * this.xmmTmpF64[1];
				this.xmmF64[dst2] = (imm & 1) !== 0 ? sum : 0.0;
				this.xmmF64[dst2 + 1] = (imm & 2) !== 0 ? sum : 0.0;
				return STEP_OK;
			}
			case 0x42: { // MPSADBW xmm1, xmm2/m128, imm8
				this.readXmm128(m, this.xmmTmpU32);
				const dst16 = m.reg * 16;
				const dst8 = m.reg * 8;
				for (let i = 0; i < 16; i++) this.xmmTmp2U8[i] = this.xmmU8[dst16 + i];
				const srcOff = (imm & 3) * 4;
				const dstOff = ((imm >>> 2) & 1) * 4;
				for (let j = 0; j < 8; j++) {
					let sad = 0;
					for (let k = 0; k < 4; k++) {
						sad += Math.abs(this.xmmTmp2U8[dstOff + j + k] - this.xmmTmpU8[srcOff + k]);
					}
					this.xmmU16[dst8 + j] = sad & 0xffff;
				}
				return STEP_OK;
			}
			case 0x60: // PCMPESTRM
			case 0x61: // PCMPESTRI
			case 0x62: // PCMPISTRM
			case 0x63: { // PCMPISTRI
				this.execPcmpStr(op3, m, imm);
				return STEP_OK;
			}
		}

		throw new X86DecodeError(`Unsupported three-byte x86 opcode 0x0F 0x3A 0x${op3.toString(16).padStart(2, '0')}`, startEip, op3);
	}

	private execPcmpStr(op3: number, m: ModRmDecoded, imm: number): void {
		this.readXmm128(m, this.xmmTmpU32);
		const isExplicit = op3 === 0x60 || op3 === 0x61;
		const isMask = op3 === 0x60 || op3 === 0x62;
		const isWord = (imm & 1) !== 0;
		const isSigned = (imm & 2) !== 0;
		const aggMode = (imm >>> 2) & 3;
		const polarity = (imm >>> 4) & 3;
		const outSel = (imm >>> 6) & 1;
		const lanes = isWord ? 8 : 16;

		const readA = (i: number): number => {
			if (isWord) return isSigned ? this.xmmI16[m.reg * 8 + i] : this.xmmU16[m.reg * 8 + i];
			return isSigned ? this.xmmI8[m.reg * 16 + i] : this.xmmU8[m.reg * 16 + i];
		};
		const readB = (i: number): number => {
			if (isWord) return isSigned ? this.xmmTmpI16[i] : this.xmmTmpU16[i];
			return isSigned ? this.xmmTmpI8[i] : this.xmmTmpU8[i];
		};

		let lenA = lanes;
		let lenB = lanes;
		if (isExplicit) {
			const ea = Math.abs(this.regs[REG.EAX] | 0);
			const ed = Math.abs(this.regs[REG.EDX] | 0);
			lenA = ea > lanes ? lanes : ea;
			lenB = ed > lanes ? lanes : ed;
		} else {
			for (let i = 0; i < lanes; i++) {
				if (readA(i) === 0) { lenA = i; break; }
			}
			for (let i = 0; i < lanes; i++) {
				if (readB(i) === 0) { lenB = i; break; }
			}
		}

		let intRes1 = 0;
		if (aggMode === 0) { // Equal any
			for (let j = 0; j < lenB; j++) {
				const bj = readB(j);
				for (let i = 0; i < lenA; i++) {
					if (readA(i) === bj) { intRes1 |= 1 << j; break; }
				}
			}
		} else if (aggMode === 1) { // Ranges
			for (let j = 0; j < lenB; j++) {
				const bj = readB(j);
				for (let i = 0; i + 1 < lenA; i += 2) {
					if (bj >= readA(i) && bj <= readA(i + 1)) { intRes1 |= 1 << j; break; }
				}
			}
		} else if (aggMode === 2) { // Equal each
			for (let j = 0; j < lanes; j++) {
				if (j < lenA && j < lenB) {
					if (readA(j) === readB(j)) intRes1 |= 1 << j;
				} else if (j >= lenA && j >= lenB) {
					intRes1 |= 1 << j;
				}
			}
		} else { // Equal ordered (substring search)
			for (let j = 0; j < lanes; j++) {
				let match = true;
				for (let i = 0; i < lenA; i++) {
					const k = j + i;
					if (k >= lanes) break;
					if (k >= lenB || readA(i) !== readB(k)) { match = false; break; }
				}
				if (match) intRes1 |= 1 << j;
			}
		}

		const fullMask = (1 << lanes) - 1;
		let intRes2 = intRes1 & fullMask;
		if (polarity === 1) {
			intRes2 = (~intRes1) & fullMask;
		} else if (polarity === 3) {
			const validB = lenB === lanes ? fullMask : ((1 << lenB) - 1);
			intRes2 = (intRes1 ^ validB) & fullMask;
		}

		if (isMask) {
			this.xmmU32[0] = 0;
			this.xmmU32[1] = 0;
			this.xmmU32[2] = 0;
			this.xmmU32[3] = 0;
			if (outSel === 0) {
				this.xmmU32[0] = intRes2 >>> 0;
			} else if (isWord) {
				for (let i = 0; i < 8; i++) this.xmmU16[i] = (intRes2 & (1 << i)) !== 0 ? 0xffff : 0;
			} else {
				for (let i = 0; i < 16; i++) this.xmmU8[i] = (intRes2 & (1 << i)) !== 0 ? 0xff : 0;
			}
		} else {
			if (intRes2 === 0) {
				this.regs[REG.ECX] = lanes;
			} else if (outSel === 0) {
				this.regs[REG.ECX] = 31 - Math.clz32(intRes2 & -intRes2);
			} else {
				this.regs[REG.ECX] = 31 - Math.clz32(intRes2);
			}
		}

		const cf = intRes2 !== 0 ? EFLAGS.CF : 0;
		const zf = lenB < lanes ? EFLAGS.ZF : 0;
		const sf = lenA < lanes ? EFLAGS.SF : 0;
		const of = (intRes2 & 1) !== 0 ? EFLAGS.OF : 0;
		this.eflags = ((this.eflags & ~ARITH_FLAGS_MASK) | cf | zf | sf | of) | 0;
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
				if (m.reg === 3) { // FSTP1 ST(i) (undocumented alias D9 D8..DF)
					this.fpuSet(m.rm, this.fpuGet(0));
					this.fpuPop();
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
					case 0xf5: { // FPREM1 (IEEE remainder, sets C0/C3/C1 to Q[2:0])
						const a = this.fpuGet(0);
						const b = this.fpuGet(1);
						let q = Math.round(a / b);
						// IEEE round-to-even on exact half
						if (Math.abs(a / b - q) === 0.5 && (q & 1) !== 0) {
							q += a / b > q ? 1 : -1;
						}
						this.fpuSet(0, a - q * b);
						const qi = Math.trunc(Math.abs(q)) >>> 0;
						this.fpuStatusWord &= ~(FPU_SW.C0 | FPU_SW.C1 | FPU_SW.C2 | FPU_SW.C3);
						if ((qi & 4) !== 0) this.fpuStatusWord |= FPU_SW.C0;
						if ((qi & 2) !== 0) this.fpuStatusWord |= FPU_SW.C3;
						if ((qi & 1) !== 0) this.fpuStatusWord |= FPU_SW.C1;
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
					case 0xf8: { // FPREM (truncating remainder, sets C0/C3/C1 to Q[2:0])
						const a = this.fpuGet(0);
						const b = this.fpuGet(1);
						const q = Math.trunc(a / b);
						this.fpuSet(0, a - q * b);
						const qi = Math.trunc(Math.abs(q)) >>> 0;
						this.fpuStatusWord &= ~(FPU_SW.C0 | FPU_SW.C1 | FPU_SW.C2 | FPU_SW.C3);
						if ((qi & 4) !== 0) this.fpuStatusWord |= FPU_SW.C0;
						if ((qi & 2) !== 0) this.fpuStatusWord |= FPU_SW.C3;
						if ((qi & 1) !== 0) this.fpuStatusWord |= FPU_SW.C1;
						return STEP_OK;
					}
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
				if (modrmByte === 0xe0 || modrmByte === 0xe1 || modrmByte === 0xe4) { // FENI / FDISI / FSETPM (legacy no-ops)
					return STEP_OK;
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
						case 4: { // FRSTOR m108byte (32-bit protected mode: 28-byte env + 8x10-byte ST(0)..ST(7))
							this.fpuControlWord = this.mem.readU16(m.addr);
							this.fpuStatusWord = this.mem.readU16((m.addr + 4) >>> 0);
							this.fpuTop = (this.fpuStatusWord >>> FPU_SW.TOP_SHIFT) & 7;
							this.fpuTagWord = this.mem.readU16((m.addr + 8) >>> 0);
							for (let i = 0; i < 8; i++) {
								this.st[(this.fpuTop + i) & 7] = this.readF80((m.addr + 28 + i * 10) >>> 0);
							}
							return STEP_OK;
						}
						case 6: { // FNSAVE m108byte
							this.mem.writeU16(m.addr, this.fpuControlWord);
							this.mem.writeU16((m.addr + 4) >>> 0, this.getFpuStatusWord());
							this.mem.writeU16((m.addr + 8) >>> 0, this.fpuTagWord);
							for (let i = 0; i < 8; i++) {
								this.writeF80((m.addr + 28 + i * 10) >>> 0, this.st[(this.fpuTop + i) & 7]);
							}
							this.fpuInit();
							return STEP_OK;
						}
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
					case 1: { // FXCH4 ST(i) (undocumented alias DD C8..CF)
						const a = this.fpuGet(0);
						const b = this.fpuGet(m.rm);
						this.fpuSet(0, b);
						this.fpuSet(m.rm, a);
						return STEP_OK;
					}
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
					case 2: this.fpuCompare(b, a); this.fpuPop(); return STEP_OK; // FCOMP5 ST(i) (alias DE D0..D7)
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
						case 4: { // FBLD m80bcd (18 packed BCD digits + sign byte)
							let val = 0;
							for (let i = 8; i >= 0; i--) {
								const byte = this.mem.readU8((m.addr + i) >>> 0);
								val = val * 100 + ((byte >>> 4) & 0xf) * 10 + (byte & 0xf);
							}
							const signByte = this.mem.readU8((m.addr + 9) >>> 0);
							if ((signByte & 0x80) !== 0) val = -val;
							this.fpuPush(val);
							return STEP_OK;
						}
						case 5: // FILD m64int
							this.fpuPush(Number(this.mem.readI64(m.addr)));
							return STEP_OK;
						case 6: { // FBSTP m80bcd
							const v = this.fpuRound(this.fpuPop());
							const neg = v < 0 || Object.is(v, -0);
							let n = BigInt(Math.min(999_999_999_999_999_999, Math.floor(Math.abs(Number.isFinite(v) ? v : 0))));
							for (let i = 0; i < 9; i++) {
								const lo = Number(n % 10n);
								n /= 10n;
								const hi = Number(n % 10n);
								n /= 10n;
								this.mem.writeU8((m.addr + i) >>> 0, (hi << 4) | lo);
							}
							this.mem.writeU8((m.addr + 9) >>> 0, neg ? 0x80 : 0x00);
							return STEP_OK;
						}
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
				if (m.reg === 0) { // FFREEP ST(i) (DF C0..C7)
					this.fpuSetTag((this.fpuTop + m.rm) & 7, 3);
					this.fpuPop();
					return STEP_OK;
				}
				if (m.reg === 1) { // FXCH7 ST(i) (DF C8..CF)
					const a = this.fpuGet(0);
					const b = this.fpuGet(m.rm);
					this.fpuSet(0, b);
					this.fpuSet(m.rm, a);
					return STEP_OK;
				}
				if (m.reg === 2 || m.reg === 3) { // FSTP8 / FSTP9 ST(i) (DF D0..DF)
					this.fpuSet(m.rm, this.fpuGet(0));
					this.fpuPop();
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
