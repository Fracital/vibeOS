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

export type CpuStepResult =
	| { kind: 'ok' }
	| { kind: 'hle'; thunkAddr: number }
	| { kind: 'int3'; eip: number }
	| { kind: 'halted' };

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
	halted = false;
	instructionCount = 0;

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

		if (mod === 3) {
			return { mod, reg, rm, isMem: false, addr: 0 };
		}

		let addr = 0;
		if (rm === 4) {
			// SIB byte
			const sib = this.fetchU8();
			const scale = (sib >>> 6) & 3;
			const index = (sib >>> 3) & 7;
			const base = sib & 7;
			if (base === 5 && mod === 0) {
				addr = this.fetchU32();
			} else {
				addr = this.regs[base];
			}
			if (index !== 4) {
				addr = (addr + ((this.regs[index] << scale) >>> 0)) >>> 0;
			}
		} else if (mod === 0 && rm === 5) {
			addr = this.fetchU32();
		} else {
			addr = this.regs[rm];
		}

		if (mod === 1) {
			addr = (addr + this.fetchI8()) >>> 0;
		} else if (mod === 2) {
			addr = (addr + this.fetchI32()) >>> 0;
		}

		return { mod, reg, rm, isMem: true, addr: (addr + segBase) >>> 0 };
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
		if (cond) this.eflags |= mask;
		else this.eflags &= ~mask;
	}

	private updateZsp(res: number, bits: 8 | 16 | 32): void {
		const mask = bits === 8 ? 0xff : bits === 16 ? 0xffff : 0xffff_ffff;
		const sign = bits === 8 ? 0x80 : bits === 16 ? 0x8000 : 0x8000_0000;
		const v = (res & mask) >>> 0;
		this.setFlag(EFLAGS.ZF, v === 0);
		this.setFlag(EFLAGS.SF, (v & sign) !== 0);
		this.setFlag(EFLAGS.PF, PARITY_TABLE[v & 0xff] === 1);
	}

	private aluAdd(a: number, b: number, carryIn: number, bits: 8 | 16 | 32): number {
		const mask = bits === 8 ? 0xff : bits === 16 ? 0xffff : 0xffff_ffff;
		const sign = bits === 8 ? 0x80 : bits === 16 ? 0x8000 : 0x8000_0000;
		const ua = (a & mask) >>> 0;
		const ub = (b & mask) >>> 0;
		const full = ua + ub + carryIn;
		const res = (full & mask) >>> 0;
		this.setFlag(EFLAGS.CF, full > mask);
		this.setFlag(EFLAGS.OF, ((~(ua ^ ub) & (ua ^ res)) & sign) !== 0);
		this.setFlag(EFLAGS.AF, (((ua ^ ub ^ res) & 0x10) !== 0));
		this.updateZsp(res, bits);
		return res;
	}

	private aluSub(a: number, b: number, borrowIn: number, bits: 8 | 16 | 32): number {
		const mask = bits === 8 ? 0xff : bits === 16 ? 0xffff : 0xffff_ffff;
		const sign = bits === 8 ? 0x80 : bits === 16 ? 0x8000 : 0x8000_0000;
		const ua = (a & mask) >>> 0;
		const ub = (b & mask) >>> 0;
		const full = ua - ub - borrowIn;
		const res = (full & mask) >>> 0;
		this.setFlag(EFLAGS.CF, full < 0);
		this.setFlag(EFLAGS.OF, (((ua ^ ub) & (ua ^ res)) & sign) !== 0);
		this.setFlag(EFLAGS.AF, (((ua ^ ub ^ res) & 0x10) !== 0));
		this.updateZsp(res, bits);
		return res;
	}

	private aluLogic(res: number, bits: 8 | 16 | 32): number {
		const mask = bits === 8 ? 0xff : bits === 16 ? 0xffff : 0xffff_ffff;
		const v = (res & mask) >>> 0;
		this.setFlag(EFLAGS.CF, false);
		this.setFlag(EFLAGS.OF, false);
		this.setFlag(EFLAGS.AF, false);
		this.updateZsp(v, bits);
		return v;
	}

	private aluInc(a: number, bits: 8 | 16 | 32): number {
		const savedCf = (this.eflags & EFLAGS.CF) !== 0;
		const res = this.aluAdd(a, 1, 0, bits);
		this.setFlag(EFLAGS.CF, savedCf);
		return res;
	}

	private aluDec(a: number, bits: 8 | 16 | 32): number {
		const savedCf = (this.eflags & EFLAGS.CF) !== 0;
		const res = this.aluSub(a, 1, 0, bits);
		this.setFlag(EFLAGS.CF, savedCf);
		return res;
	}

	private aluOp(op: number, a: number, b: number, bits: 8 | 16 | 32): { res: number; writeBack: boolean } {
		const cf = (this.eflags & EFLAGS.CF) !== 0 ? 1 : 0;
		switch (op & 7) {
			case 0: return { res: this.aluAdd(a, b, 0, bits), writeBack: true };
			case 1: return { res: this.aluLogic(a | b, bits), writeBack: true };
			case 2: return { res: this.aluAdd(a, b, cf, bits), writeBack: true };
			case 3: return { res: this.aluSub(a, b, cf, bits), writeBack: true };
			case 4: return { res: this.aluLogic(a & b, bits), writeBack: true };
			case 5: return { res: this.aluSub(a, b, 0, bits), writeBack: true };
			case 6: return { res: this.aluLogic(a ^ b, bits), writeBack: true };
			case 7: this.aluSub(a, b, 0, bits); return { res: a, writeBack: false };
			default: return { res: a, writeBack: false };
		}
	}

	private evalCond(cc: number): boolean {
		const cf = (this.eflags & EFLAGS.CF) !== 0;
		const pf = (this.eflags & EFLAGS.PF) !== 0;
		const zf = (this.eflags & EFLAGS.ZF) !== 0;
		const sf = (this.eflags & EFLAGS.SF) !== 0;
		const of = (this.eflags & EFLAGS.OF) !== 0;
		switch (cc & 0xf) {
			case 0x0: return of; // O
			case 0x1: return !of; // NO
			case 0x2: return cf; // B/NAE/C
			case 0x3: return !cf; // NB/AE/NC
			case 0x4: return zf; // E/Z
			case 0x5: return !zf; // NE/NZ
			case 0x6: return cf || zf; // BE/NA
			case 0x7: return !cf && !zf; // NBE/A
			case 0x8: return sf; // S
			case 0x9: return !sf; // NS
			case 0xa: return pf; // P/PE
			case 0xb: return !pf; // NP/PO
			case 0xc: return sf !== of; // L/NGE
			case 0xd: return sf === of; // NL/GE
			case 0xe: return zf || (sf !== of); // LE/NG
			case 0xf: return !zf && (sf === of); // NLE/G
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
		if (this.halted) return { kind: 'halted' };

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
				const { res, writeBack } = this.aluOp(aluIdx, this.readRm8(m), this.getReg8(m.reg), 8);
				if (writeBack) this.writeRm8(m, res);
				return { kind: 'ok' };
			}
			if (form === 1) {
				const m = this.decodeModRm(segBase);
				if (op16) {
					const { res, writeBack } = this.aluOp(aluIdx, this.readRm16(m), this.getReg16(m.reg), 16);
					if (writeBack) this.writeRm16(m, res);
				} else {
					const { res, writeBack } = this.aluOp(aluIdx, this.readRm32(m), this.regs[m.reg], 32);
					if (writeBack) this.writeRm32(m, res);
				}
				return { kind: 'ok' };
			}
			if (form === 2) {
				const m = this.decodeModRm(segBase);
				const { res, writeBack } = this.aluOp(aluIdx, this.getReg8(m.reg), this.readRm8(m), 8);
				if (writeBack) this.setReg8(m.reg, res);
				return { kind: 'ok' };
			}
			if (form === 3) {
				const m = this.decodeModRm(segBase);
				if (op16) {
					const { res, writeBack } = this.aluOp(aluIdx, this.getReg16(m.reg), this.readRm16(m), 16);
					if (writeBack) this.setReg16(m.reg, res);
				} else {
					const { res, writeBack } = this.aluOp(aluIdx, this.regs[m.reg], this.readRm32(m), 32);
					if (writeBack) this.regs[m.reg] = res;
				}
				return { kind: 'ok' };
			}
			if (form === 4) {
				const imm = this.fetchU8();
				const { res, writeBack } = this.aluOp(aluIdx, this.getReg8(0), imm, 8);
				if (writeBack) this.setReg8(0, res);
				return { kind: 'ok' };
			}
			if (form === 5) {
				if (op16) {
					const imm = this.fetchU16();
					const { res, writeBack } = this.aluOp(aluIdx, this.getReg16(0), imm, 16);
					if (writeBack) this.setReg16(0, res);
				} else {
					const imm = this.fetchU32();
					const { res, writeBack } = this.aluOp(aluIdx, this.regs[0], imm, 32);
					if (writeBack) this.regs[0] = res;
				}
				return { kind: 'ok' };
			}
		}

		// INC r32 (0x40..0x47)
		if (op >= 0x40 && op <= 0x47) {
			const r = op & 7;
			if (op16) this.setReg16(r, this.aluInc(this.getReg16(r), 16));
			else this.regs[r] = this.aluInc(this.regs[r], 32);
			return { kind: 'ok' };
		}

		// DEC r32 (0x48..0x4F)
		if (op >= 0x48 && op <= 0x4f) {
			const r = op & 7;
			if (op16) this.setReg16(r, this.aluDec(this.getReg16(r), 16));
			else this.regs[r] = this.aluDec(this.regs[r], 32);
			return { kind: 'ok' };
		}

		// PUSH r32 (0x50..0x57)
		if (op >= 0x50 && op <= 0x57) {
			this.push32(this.regs[op & 7]);
			return { kind: 'ok' };
		}

		// POP r32 (0x58..0x5F)
		if (op >= 0x58 && op <= 0x5f) {
			this.regs[op & 7] = this.pop32();
			return { kind: 'ok' };
		}

		// Jcc rel8 (0x70..0x7F)
		if (op >= 0x70 && op <= 0x7f) {
			const disp = this.fetchI8();
			if (this.evalCond(op & 0xf)) {
				this.eip = (this.eip + disp) >>> 0;
			}
			return { kind: 'ok' };
		}

		// MOV r8, imm8 (0xB0..0xB7)
		if (op >= 0xb0 && op <= 0xb7) {
			this.setReg8(op & 7, this.fetchU8());
			return { kind: 'ok' };
		}

		// MOV r32, imm32 (0xB8..0xBF)
		if (op >= 0xb8 && op <= 0xbf) {
			const r = op & 7;
			if (op16) this.setReg16(r, this.fetchU16());
			else this.regs[r] = this.fetchU32();
			return { kind: 'ok' };
		}

		switch (op) {
			case 0x0f:
				return this.execTwoByte(segBase, op16, startEip);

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
				return { kind: 'ok' };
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
				return { kind: 'ok' };
			}

			case 0x68: { // PUSH imm32
				this.push32(this.fetchU32());
				return { kind: 'ok' };
			}

			case 0x69: { // IMUL r32, r/m32, imm32
				const m = this.decodeModRm(segBase);
				const src = this.readRm32(m) | 0;
				const imm = this.fetchI32();
				const full = BigInt(src) * BigInt(imm);
				const res = Number(BigInt.asUintN(32, full));
				this.regs[m.reg] = res;
				const ovf = full !== BigInt(res | 0);
				this.setFlag(EFLAGS.CF, ovf);
				this.setFlag(EFLAGS.OF, ovf);
				return { kind: 'ok' };
			}

			case 0x6a: { // PUSH imm8 (sign-extended)
				this.push32(this.fetchI8() >>> 0);
				return { kind: 'ok' };
			}

			case 0x6b: { // IMUL r32, r/m32, imm8
				const m = this.decodeModRm(segBase);
				const src = this.readRm32(m) | 0;
				const imm = this.fetchI8();
				const full = BigInt(src) * BigInt(imm);
				const res = Number(BigInt.asUintN(32, full));
				this.regs[m.reg] = res;
				const ovf = full !== BigInt(res | 0);
				this.setFlag(EFLAGS.CF, ovf);
				this.setFlag(EFLAGS.OF, ovf);
				return { kind: 'ok' };
			}

			case 0x80:
			case 0x82: { // ALU r/m8, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				const { res, writeBack } = this.aluOp(m.reg, this.readRm8(m), imm, 8);
				if (writeBack) this.writeRm8(m, res);
				return { kind: 'ok' };
			}

			case 0x81: { // ALU r/m32, imm32
				const m = this.decodeModRm(segBase);
				if (op16) {
					const imm = this.fetchU16();
					const { res, writeBack } = this.aluOp(m.reg, this.readRm16(m), imm, 16);
					if (writeBack) this.writeRm16(m, res);
				} else {
					const imm = this.fetchU32();
					const { res, writeBack } = this.aluOp(m.reg, this.readRm32(m), imm, 32);
					if (writeBack) this.writeRm32(m, res);
				}
				return { kind: 'ok' };
			}

			case 0x83: { // ALU r/m32, sign-extended imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchI8() >>> 0;
				if (op16) {
					const { res, writeBack } = this.aluOp(m.reg, this.readRm16(m), imm & 0xffff, 16);
					if (writeBack) this.writeRm16(m, res);
				} else {
					const { res, writeBack } = this.aluOp(m.reg, this.readRm32(m), imm, 32);
					if (writeBack) this.writeRm32(m, res);
				}
				return { kind: 'ok' };
			}

			case 0x84: { // TEST r/m8, r8
				const m = this.decodeModRm(segBase);
				this.aluLogic(this.readRm8(m) & this.getReg8(m.reg), 8);
				return { kind: 'ok' };
			}

			case 0x85: { // TEST r/m32, r32
				const m = this.decodeModRm(segBase);
				if (op16) this.aluLogic(this.readRm16(m) & this.getReg16(m.reg), 16);
				else this.aluLogic(this.readRm32(m) & this.regs[m.reg], 32);
				return { kind: 'ok' };
			}

			case 0x86: { // XCHG r/m8, r8
				const m = this.decodeModRm(segBase);
				const a = this.readRm8(m);
				const b = this.getReg8(m.reg);
				this.writeRm8(m, b);
				this.setReg8(m.reg, a);
				return { kind: 'ok' };
			}

			case 0x87: { // XCHG r/m32, r32
				const m = this.decodeModRm(segBase);
				const a = this.readRm32(m);
				const b = this.regs[m.reg];
				this.writeRm32(m, b);
				this.regs[m.reg] = a;
				return { kind: 'ok' };
			}

			case 0x88: { // MOV r/m8, r8
				const m = this.decodeModRm(segBase);
				this.writeRm8(m, this.getReg8(m.reg));
				return { kind: 'ok' };
			}

			case 0x89: { // MOV r/m32, r32
				const m = this.decodeModRm(segBase);
				if (op16) this.writeRm16(m, this.getReg16(m.reg));
				else this.writeRm32(m, this.regs[m.reg]);
				return { kind: 'ok' };
			}

			case 0x8a: { // MOV r8, r/m8
				const m = this.decodeModRm(segBase);
				this.setReg8(m.reg, this.readRm8(m));
				return { kind: 'ok' };
			}

			case 0x8b: { // MOV r32, r/m32
				const m = this.decodeModRm(segBase);
				if (op16) this.setReg16(m.reg, this.readRm16(m));
				else this.regs[m.reg] = this.readRm32(m);
				return { kind: 'ok' };
			}

			case 0x8d: { // LEA r32, m
				const m = this.decodeModRm(0);
				this.regs[m.reg] = m.addr;
				return { kind: 'ok' };
			}

			case 0x8f: { // POP r/m32
				const m = this.decodeModRm(segBase);
				this.writeRm32(m, this.pop32());
				return { kind: 'ok' };
			}

			case 0x90: // NOP
				return { kind: 'ok' };

			case 0x91: case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0x97: { // XCHG EAX, r32
				const r = op & 7;
				const tmp = this.regs[REG.EAX];
				this.regs[REG.EAX] = this.regs[r];
				this.regs[r] = tmp;
				return { kind: 'ok' };
			}

			case 0x98: { // CWDE / CBW
				if (op16) {
					const al = (this.regs[REG.EAX] << 24) >> 24;
					this.setReg16(REG.EAX, al & 0xffff);
				} else {
					const ax = (this.regs[REG.EAX] << 16) >> 16;
					this.regs[REG.EAX] = ax >>> 0;
				}
				return { kind: 'ok' };
			}

			case 0x99: { // CDQ
				this.regs[REG.EDX] = (this.regs[REG.EAX] & 0x8000_0000) !== 0 ? 0xffff_ffff : 0;
				return { kind: 'ok' };
			}

			case 0x9c: // PUSHFD
				this.push32(this.eflags);
				return { kind: 'ok' };

			case 0x9d: // POPFD
				this.eflags = (this.pop32() & 0x0025_0dd5) | 0x0000_0202;
				return { kind: 'ok' };

			case 0xa0: { // MOV AL, [moffs32]
				const addr = (this.fetchU32() + segBase) >>> 0;
				this.setReg8(REG.EAX, this.mem.readU8(addr));
				return { kind: 'ok' };
			}

			case 0xa1: { // MOV EAX, [moffs32]
				const addr = (this.fetchU32() + segBase) >>> 0;
				if (op16) this.setReg16(REG.EAX, this.mem.readU16(addr));
				else this.regs[REG.EAX] = this.mem.readU32(addr);
				return { kind: 'ok' };
			}

			case 0xa2: { // MOV [moffs32], AL
				const addr = (this.fetchU32() + segBase) >>> 0;
				this.mem.writeU8(addr, this.getReg8(REG.EAX));
				return { kind: 'ok' };
			}

			case 0xa3: { // MOV [moffs32], EAX
				const addr = (this.fetchU32() + segBase) >>> 0;
				if (op16) this.mem.writeU16(addr, this.getReg16(REG.EAX));
				else this.mem.writeU32(addr, this.regs[REG.EAX]);
				return { kind: 'ok' };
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
				return { kind: 'ok' };
			}

			case 0xa9: { // TEST EAX, imm32
				if (op16) this.aluLogic(this.getReg16(REG.EAX) & this.fetchU16(), 16);
				else this.aluLogic(this.regs[REG.EAX] & this.fetchU32(), 32);
				return { kind: 'ok' };
			}

			case 0xc0: { // Shift r/m8, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				this.writeRm8(m, this.shiftOp(m.reg, this.readRm8(m), imm, 8));
				return { kind: 'ok' };
			}

			case 0xc1: { // Shift r/m32, imm8
				const m = this.decodeModRm(segBase);
				const imm = this.fetchU8();
				if (op16) this.writeRm16(m, this.shiftOp(m.reg, this.readRm16(m), imm, 16));
				else this.writeRm32(m, this.shiftOp(m.reg, this.readRm32(m), imm, 32));
				return { kind: 'ok' };
			}

			case 0xc2: { // RET imm16 (stdcall)
				const imm = this.fetchU16();
				const retAddr = this.pop32();
				this.regs[REG.ESP] = (this.regs[REG.ESP] + imm) >>> 0;
				this.eip = retAddr;
				return { kind: 'ok' };
			}

			case 0xc3: { // RET
				this.eip = this.pop32();
				return { kind: 'ok' };
			}

			case 0xc6: { // MOV r/m8, imm8
				const m = this.decodeModRm(segBase);
				this.writeRm8(m, this.fetchU8());
				return { kind: 'ok' };
			}

			case 0xc7: { // MOV r/m32, imm32
				const m = this.decodeModRm(segBase);
				if (op16) this.writeRm16(m, this.fetchU16());
				else this.writeRm32(m, this.fetchU32());
				return { kind: 'ok' };
			}

			case 0xc9: { // LEAVE
				this.regs[REG.ESP] = this.regs[REG.EBP];
				this.regs[REG.EBP] = this.pop32();
				return { kind: 'ok' };
			}

			case 0xcc: // INT3
				return { kind: 'int3', eip: startEip };

			case 0xd0: { // Shift r/m8, 1
				const m = this.decodeModRm(segBase);
				this.writeRm8(m, this.shiftOp(m.reg, this.readRm8(m), 1, 8));
				return { kind: 'ok' };
			}

			case 0xd1: { // Shift r/m32, 1
				const m = this.decodeModRm(segBase);
				if (op16) this.writeRm16(m, this.shiftOp(m.reg, this.readRm16(m), 1, 16));
				else this.writeRm32(m, this.shiftOp(m.reg, this.readRm32(m), 1, 32));
				return { kind: 'ok' };
			}

			case 0xd2: { // Shift r/m8, CL
				const m = this.decodeModRm(segBase);
				this.writeRm8(m, this.shiftOp(m.reg, this.readRm8(m), this.regs[REG.ECX] & 0xff, 8));
				return { kind: 'ok' };
			}

			case 0xd3: { // Shift r/m32, CL
				const m = this.decodeModRm(segBase);
				const cl = this.regs[REG.ECX] & 0xff;
				if (op16) this.writeRm16(m, this.shiftOp(m.reg, this.readRm16(m), cl, 16));
				else this.writeRm32(m, this.shiftOp(m.reg, this.readRm32(m), cl, 32));
				return { kind: 'ok' };
			}

			case 0xe8: { // CALL rel32
				const disp = this.fetchI32();
				this.push32(this.eip);
				this.eip = (this.eip + disp) >>> 0;
				return { kind: 'ok' };
			}

			case 0xe9: { // JMP rel32
				const disp = this.fetchI32();
				this.eip = (this.eip + disp) >>> 0;
				return { kind: 'ok' };
			}

			case 0xeb: { // JMP rel8
				const disp = this.fetchI8();
				this.eip = (this.eip + disp) >>> 0;
				return { kind: 'ok' };
			}

			case 0xf6: { // Group 3 (8-bit)
				const m = this.decodeModRm(segBase);
				const v = this.readRm8(m);
				switch (m.reg) {
					case 0:
					case 1:
						this.aluLogic(v & this.fetchU8(), 8);
						return { kind: 'ok' };
					case 2: // NOT
						this.writeRm8(m, (~v) & 0xff);
						return { kind: 'ok' };
					case 3: // NEG
						this.writeRm8(m, this.aluSub(0, v, 0, 8));
						this.setFlag(EFLAGS.CF, v !== 0);
						return { kind: 'ok' };
					case 4: { // MUL r/m8 -> AX = AL * r/m8
						const res = (this.getReg8(REG.EAX) * v) & 0xffff;
						this.setReg16(REG.EAX, res);
						const ovf = (res & 0xff00) !== 0;
						this.setFlag(EFLAGS.CF, ovf);
						this.setFlag(EFLAGS.OF, ovf);
						return { kind: 'ok' };
					}
					case 5: { // IMUL r/m8 -> AX = signed AL * signed r/m8
						const a = (this.getReg8(REG.EAX) << 24) >> 24;
						const b = (v << 24) >> 24;
						const res = a * b;
						this.setReg16(REG.EAX, res & 0xffff);
						const ovf = res < -128 || res > 127;
						this.setFlag(EFLAGS.CF, ovf);
						this.setFlag(EFLAGS.OF, ovf);
						return { kind: 'ok' };
					}
					case 6: { // DIV r/m8
						if (v === 0) throw new X86DecodeError('Division by zero', startEip, op);
						const ax = this.getReg16(REG.EAX);
						const q = Math.trunc(ax / v) & 0xff;
						const r = (ax % v) & 0xff;
						this.setReg8(REG.EAX, q);
						this.setReg8(4, r); // AH
						return { kind: 'ok' };
					}
					case 7: { // IDIV r/m8
						const d = (v << 24) >> 24;
						if (d === 0) throw new X86DecodeError('Signed division by zero', startEip, op);
						const ax = (this.getReg16(REG.EAX) << 16) >> 16;
						const q = Math.trunc(ax / d) & 0xff;
						const r = (ax % d) & 0xff;
						this.setReg8(REG.EAX, q);
						this.setReg8(4, r); // AH
						return { kind: 'ok' };
					}
				}
				break;
			}

			case 0xf7: { // Group 3 (32-bit)
				const m = this.decodeModRm(segBase);
				const v = this.readRm32(m);
				switch (m.reg) {
					case 0:
					case 1:
						this.aluLogic(v & this.fetchU32(), 32);
						return { kind: 'ok' };
					case 2: // NOT
						this.writeRm32(m, (~v) >>> 0);
						return { kind: 'ok' };
					case 3: // NEG
						this.writeRm32(m, this.aluSub(0, v, 0, 32));
						this.setFlag(EFLAGS.CF, v !== 0);
						return { kind: 'ok' };
					case 4: { // MUL r/m32 -> EDX:EAX
						const full = BigInt(this.regs[REG.EAX]) * BigInt(v);
						this.regs[REG.EAX] = Number(full & 0xffff_ffffn);
						this.regs[REG.EDX] = Number((full >> 32n) & 0xffff_ffffn);
						const ovf = this.regs[REG.EDX] !== 0;
						this.setFlag(EFLAGS.CF, ovf);
						this.setFlag(EFLAGS.OF, ovf);
						return { kind: 'ok' };
					}
					case 5: { // IMUL r/m32 -> EDX:EAX
						const full = BigInt(this.regs[REG.EAX] | 0) * BigInt(v | 0);
						this.regs[REG.EAX] = Number(BigInt.asUintN(32, full));
						this.regs[REG.EDX] = Number(BigInt.asUintN(32, full >> 32n));
						const ovf = full !== BigInt(this.regs[REG.EAX] | 0);
						this.setFlag(EFLAGS.CF, ovf);
						this.setFlag(EFLAGS.OF, ovf);
						return { kind: 'ok' };
					}
					case 6: { // DIV r/m32 -> EAX = q, EDX = r
						if (v === 0) throw new X86DecodeError('Division by zero', startEip, op);
						const num = (BigInt(this.regs[REG.EDX]) << 32n) | BigInt(this.regs[REG.EAX]);
						const den = BigInt(v);
						this.regs[REG.EAX] = Number((num / den) & 0xffff_ffffn);
						this.regs[REG.EDX] = Number((num % den) & 0xffff_ffffn);
						return { kind: 'ok' };
					}
					case 7: { // IDIV r/m32 -> EAX = q, EDX = r
						const den = BigInt(v | 0);
						if (den === 0n) throw new X86DecodeError('Signed division by zero', startEip, op);
						const num = (BigInt(this.regs[REG.EDX] | 0) << 32n) | BigInt(this.regs[REG.EAX]);
						this.regs[REG.EAX] = Number(BigInt.asUintN(32, num / den));
						this.regs[REG.EDX] = Number(BigInt.asUintN(32, num % den));
						return { kind: 'ok' };
					}
				}
				break;
			}

			case 0xfc: // CLD
				this.setFlag(EFLAGS.DF, false);
				return { kind: 'ok' };

			case 0xfd: // STD
				this.setFlag(EFLAGS.DF, true);
				return { kind: 'ok' };

			case 0xfe: { // Group 4 (8-bit INC/DEC)
				const m = this.decodeModRm(segBase);
				if (m.reg === 0) {
					this.writeRm8(m, this.aluInc(this.readRm8(m), 8));
					return { kind: 'ok' };
				}
				if (m.reg === 1) {
					this.writeRm8(m, this.aluDec(this.readRm8(m), 8));
					return { kind: 'ok' };
				}
				break;
			}

			case 0xff: { // Group 5 (32-bit INC, DEC, CALL r/m32, JMP r/m32, PUSH r/m32)
				const m = this.decodeModRm(segBase);
				switch (m.reg) {
					case 0: // INC r/m32
						this.writeRm32(m, this.aluInc(this.readRm32(m), 32));
						return { kind: 'ok' };
					case 1: // DEC r/m32
						this.writeRm32(m, this.aluDec(this.readRm32(m), 32));
						return { kind: 'ok' };
					case 2: { // CALL r/m32 (used for indirect IAT calls CALL [imm32])
						const target = this.readRm32(m);
						this.push32(this.eip);
						this.eip = target;
						return { kind: 'ok' };
					}
					case 4: { // JMP r/m32 (used for IAT thunks JMP [imm32])
						this.eip = this.readRm32(m);
						return { kind: 'ok' };
					}
					case 6: // PUSH r/m32
						this.push32(this.readRm32(m));
						return { kind: 'ok' };
				}
				break;
			}
		}

		throw new X86DecodeError('Unsupported x86 opcode', startEip, op);
	}

	private execTwoByte(segBase: number, op16: boolean, startEip: number): CpuStepResult {
		const op2 = this.fetchU8();

		// Jcc rel32 (0x0F 0x80..0x8F)
		if (op2 >= 0x80 && op2 <= 0x8f) {
			const disp = this.fetchI32();
			if (this.evalCond(op2 & 0xf)) {
				this.eip = (this.eip + disp) >>> 0;
			}
			return { kind: 'ok' };
		}

		// SETcc r/m8 (0x0F 0x90..0x9F)
		if (op2 >= 0x90 && op2 <= 0x9f) {
			const m = this.decodeModRm(segBase);
			this.writeRm8(m, this.evalCond(op2 & 0xf) ? 1 : 0);
			return { kind: 'ok' };
		}

		// CMOVcc r32, r/m32 (0x0F 0x40..0x4F)
		if (op2 >= 0x40 && op2 <= 0x4f) {
			const m = this.decodeModRm(segBase);
			const val = this.readRm32(m);
			if (this.evalCond(op2 & 0xf)) {
				this.regs[m.reg] = val;
			}
			return { kind: 'ok' };
		}

		switch (op2) {
			case 0x1f: { // Multi-byte NOP
				this.decodeModRm(segBase);
				return { kind: 'ok' };
			}

			case 0xaf: { // IMUL r32, r/m32
				const m = this.decodeModRm(segBase);
				const a = this.regs[m.reg] | 0;
				const b = this.readRm32(m) | 0;
				const full = BigInt(a) * BigInt(b);
				const res = Number(BigInt.asUintN(32, full));
				this.regs[m.reg] = res;
				const ovf = full !== BigInt(res | 0);
				this.setFlag(EFLAGS.CF, ovf);
				this.setFlag(EFLAGS.OF, ovf);
				return { kind: 'ok' };
			}

			case 0xb1: { // CMPXCHG r/m32, r32
				const m = this.decodeModRm(segBase);
				const dst = this.readRm32(m);
				this.aluSub(this.regs[REG.EAX], dst, 0, 32);
				if (this.regs[REG.EAX] === dst) {
					this.writeRm32(m, this.regs[m.reg]);
				} else {
					this.regs[REG.EAX] = dst;
				}
				return { kind: 'ok' };
			}

			case 0xb6: { // MOVZX r32, r/m8
				const m = this.decodeModRm(segBase);
				const val = this.readRm8(m);
				if (op16) this.setReg16(m.reg, val);
				else this.regs[m.reg] = val;
				return { kind: 'ok' };
			}

			case 0xb7: { // MOVZX r32, r/m16
				const m = this.decodeModRm(segBase);
				this.regs[m.reg] = this.readRm16(m);
				return { kind: 'ok' };
			}

			case 0xbe: { // MOVSX r32, r/m8
				const m = this.decodeModRm(segBase);
				const val = (this.readRm8(m) << 24) >> 24;
				if (op16) this.setReg16(m.reg, val & 0xffff);
				else this.regs[m.reg] = val >>> 0;
				return { kind: 'ok' };
			}

			case 0xbf: { // MOVSX r32, r/m16
				const m = this.decodeModRm(segBase);
				const val = (this.readRm16(m) << 16) >> 16;
				this.regs[m.reg] = val >>> 0;
				return { kind: 'ok' };
			}

			case 0xc1: { // XADD r/m32, r32
				const m = this.decodeModRm(segBase);
				const dst = this.readRm32(m);
				const src = this.regs[m.reg];
				const res = this.aluAdd(dst, src, 0, 32);
				this.regs[m.reg] = dst;
				this.writeRm32(m, res);
				return { kind: 'ok' };
			}
		}

		throw new X86DecodeError(`Unsupported two-byte x86 opcode 0x0F 0x${op2.toString(16).padStart(2, '0')}`, startEip, op2);
	}

	private execStringOp(op: number, op16: boolean, rep: 0 | 0xf2 | 0xf3): CpuStepResult {
		const isByte = (op & 1) === 0;
		const size = isByte ? 1 : op16 ? 2 : 4;
		const step = (this.eflags & EFLAGS.DF) !== 0 ? -size : size;
		const isCmpOrScas = op === 0xa6 || op === 0xa7 || op === 0xae || op === 0xaf;

		const runOnce = (): void => {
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
		};

		if (rep === 0) {
			runOnce();
			return { kind: 'ok' };
		}

		while (this.regs[REG.ECX] !== 0) {
			runOnce();
			this.regs[REG.ECX] = (this.regs[REG.ECX] - 1) >>> 0;
			if (isCmpOrScas) {
				const zf = (this.eflags & EFLAGS.ZF) !== 0;
				if (rep === 0xf3 && !zf) break;
				if (rep === 0xf2 && zf) break;
			}
		}
		return { kind: 'ok' };
	}
}
