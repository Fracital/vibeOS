// vibeDOS 16-bit x86 (8086/80186/80286) real-mode CPU with DOSBox callback traps.

import { DosMemory } from './memory';

export const REG_AX = 0;
export const REG_CX = 1;
export const REG_DX = 2;
export const REG_BX = 3;
export const REG_SP = 4;
export const REG_BP = 5;
export const REG_SI = 6;
export const REG_DI = 7;

export const SREG_ES = 0;
export const SREG_CS = 1;
export const SREG_SS = 2;
export const SREG_DS = 3;

export const FLAG_CF = 0x0001;
export const FLAG_PF = 0x0004;
export const FLAG_AF = 0x0010;
export const FLAG_ZF = 0x0040;
export const FLAG_SF = 0x0080;
export const FLAG_TF = 0x0100;
export const FLAG_IF = 0x0200;
export const FLAG_DF = 0x0400;
export const FLAG_OF = 0x0800;
const FLAGS_FIXED_ON = 0x0002;
const FLAGS_MASK = 0x0FD5;

const PARITY_TABLE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
	let bits = 0;
	let v = i;
	while (v) {
		bits += v & 1;
		v >>= 1;
	}
	PARITY_TABLE[i] = (bits & 1) === 0 ? FLAG_PF : 0;
}

function sign8(v: number): number {
	return (v << 24) >> 24;
}

function sign16(v: number): number {
	return (v << 16) >> 16;
}

interface ModRmResult {
	mod: number;
	reg: number;
	rm: number;
	seg: number;
	off: number;
}

export class Cpu16 {
	readonly memory: DosMemory;
	readonly regs = new Uint16Array(8);
	readonly sregs = new Uint16Array(4);
	ip = 0;
	flags = FLAGS_FIXED_ON | FLAG_IF;

	halted = false;
	terminated = false;
	exitCode = 0;
	cycles = 0;

	private irqInhibit = false;
	private segOverride = -1;
	private repPrefix = 0; // 0 = none, 0xF2 = REPNE, 0xF3 = REP/REPE

	constructor(memory: DosMemory) {
		this.memory = memory;
		this.reset();
	}

	reset(): void {
		this.regs.fill(0);
		this.sregs.fill(0);
		this.ip = 0;
		this.flags = FLAGS_FIXED_ON | FLAG_IF;
		this.halted = false;
		this.terminated = false;
		this.exitCode = 0;
		this.cycles = 0;
		this.irqInhibit = false;
	}

	// 16-bit register accessors
	get ax(): number { return this.regs[REG_AX]; }
	set ax(v: number) { this.regs[REG_AX] = v & 0xFFFF; }
	get cx(): number { return this.regs[REG_CX]; }
	set cx(v: number) { this.regs[REG_CX] = v & 0xFFFF; }
	get dx(): number { return this.regs[REG_DX]; }
	set dx(v: number) { this.regs[REG_DX] = v & 0xFFFF; }
	get bx(): number { return this.regs[REG_BX]; }
	set bx(v: number) { this.regs[REG_BX] = v & 0xFFFF; }
	get sp(): number { return this.regs[REG_SP]; }
	set sp(v: number) { this.regs[REG_SP] = v & 0xFFFF; }
	get bp(): number { return this.regs[REG_BP]; }
	set bp(v: number) { this.regs[REG_BP] = v & 0xFFFF; }
	get si(): number { return this.regs[REG_SI]; }
	set si(v: number) { this.regs[REG_SI] = v & 0xFFFF; }
	get di(): number { return this.regs[REG_DI]; }
	set di(v: number) { this.regs[REG_DI] = v & 0xFFFF; }

	// 8-bit register accessors
	get al(): number { return this.regs[REG_AX] & 0xFF; }
	set al(v: number) { this.regs[REG_AX] = (this.regs[REG_AX] & 0xFF00) | (v & 0xFF); }
	get ah(): number { return (this.regs[REG_AX] >> 8) & 0xFF; }
	set ah(v: number) { this.regs[REG_AX] = (this.regs[REG_AX] & 0x00FF) | ((v & 0xFF) << 8); }
	get cl(): number { return this.regs[REG_CX] & 0xFF; }
	set cl(v: number) { this.regs[REG_CX] = (this.regs[REG_CX] & 0xFF00) | (v & 0xFF); }
	get ch(): number { return (this.regs[REG_CX] >> 8) & 0xFF; }
	set ch(v: number) { this.regs[REG_CX] = (this.regs[REG_CX] & 0x00FF) | ((v & 0xFF) << 8); }
	get dl(): number { return this.regs[REG_DX] & 0xFF; }
	set dl(v: number) { this.regs[REG_DX] = (this.regs[REG_DX] & 0xFF00) | (v & 0xFF); }
	get dh(): number { return (this.regs[REG_DX] >> 8) & 0xFF; }
	set dh(v: number) { this.regs[REG_DX] = (this.regs[REG_DX] & 0x00FF) | ((v & 0xFF) << 8); }
	get bl(): number { return this.regs[REG_BX] & 0xFF; }
	set bl(v: number) { this.regs[REG_BX] = (this.regs[REG_BX] & 0xFF00) | (v & 0xFF); }
	get bh(): number { return (this.regs[REG_BX] >> 8) & 0xFF; }
	set bh(v: number) { this.regs[REG_BX] = (this.regs[REG_BX] & 0x00FF) | ((v & 0xFF) << 8); }

	// Segment register accessors
	get es(): number { return this.sregs[SREG_ES]; }
	set es(v: number) { this.sregs[SREG_ES] = v & 0xFFFF; }
	get cs(): number { return this.sregs[SREG_CS]; }
	set cs(v: number) { this.sregs[SREG_CS] = v & 0xFFFF; }
	get ss(): number { return this.sregs[SREG_SS]; }
	set ss(v: number) { this.sregs[SREG_SS] = v & 0xFFFF; }
	get ds(): number { return this.sregs[SREG_DS]; }
	set ds(v: number) { this.sregs[SREG_DS] = v & 0xFFFF; }

	getReg8(idx: number): number {
		const r = this.regs[idx & 3];
		return (idx & 4) ? (r >> 8) & 0xFF : r & 0xFF;
	}

	setReg8(idx: number, val: number): void {
		const rIdx = idx & 3;
		if (idx & 4) {
			this.regs[rIdx] = (this.regs[rIdx] & 0x00FF) | ((val & 0xFF) << 8);
		} else {
			this.regs[rIdx] = (this.regs[rIdx] & 0xFF00) | (val & 0xFF);
		}
	}

	getFlag(mask: number): boolean {
		return (this.flags & mask) !== 0;
	}

	setFlag(mask: number, on: boolean): void {
		if (on) this.flags |= mask;
		else this.flags &= ~mask;
		this.flags = (this.flags & FLAGS_MASK) | FLAGS_FIXED_ON;
	}

	// Modify CF/ZF on the interrupt stack frame (SS:SP+4) so it survives IRET (DOSBox CALLBACK_SCF/SZF).
	setInterruptCarry(cf: boolean): void {
		this.setFlag(FLAG_CF, cf);
		const flagsOff = (this.regs[REG_SP] + 4) & 0xFFFF;
		let stacked = this.memory.readSeg16(this.sregs[SREG_SS], flagsOff);
		if (cf) stacked |= FLAG_CF;
		else stacked &= ~FLAG_CF;
		this.memory.writeSeg16(this.sregs[SREG_SS], flagsOff, stacked);
	}

	setInterruptZero(zf: boolean): void {
		this.setFlag(FLAG_ZF, zf);
		const flagsOff = (this.regs[REG_SP] + 4) & 0xFFFF;
		let stacked = this.memory.readSeg16(this.sregs[SREG_SS], flagsOff);
		if (zf) stacked |= FLAG_ZF;
		else stacked &= ~FLAG_ZF;
		this.memory.writeSeg16(this.sregs[SREG_SS], flagsOff, stacked);
	}

	push16(val: number): void {
		this.regs[REG_SP] = (this.regs[REG_SP] - 2) & 0xFFFF;
		this.memory.writeSeg16(this.sregs[SREG_SS], this.regs[REG_SP], val & 0xFFFF);
	}

	pop16(): number {
		const v = this.memory.readSeg16(this.sregs[SREG_SS], this.regs[REG_SP]);
		this.regs[REG_SP] = (this.regs[REG_SP] + 2) & 0xFFFF;
		return v;
	}

	private fetch8(): number {
		const v = this.memory.readSeg8(this.sregs[SREG_CS], this.ip);
		this.ip = (this.ip + 1) & 0xFFFF;
		return v;
	}

	private fetch16(): number {
		const lo = this.fetch8();
		const hi = this.fetch8();
		return lo | (hi << 8);
	}

	private dataSeg(defaultSeg = SREG_DS): number {
		return this.sregs[this.segOverride >= 0 ? this.segOverride : defaultSeg];
	}

	private decodeModRm(): ModRmResult {
		const byte = this.fetch8();
		const mod = (byte >> 6) & 3;
		const reg = (byte >> 3) & 7;
		const rm = byte & 7;
		if (mod === 3) {
			return { mod, reg, rm, seg: 0, off: 0 };
		}

		let off = 0;
		let defaultSeg = SREG_DS;
		if (mod === 0 && rm === 6) {
			off = this.fetch16();
		} else {
			switch (rm) {
				case 0: off = this.regs[REG_BX] + this.regs[REG_SI]; break;
				case 1: off = this.regs[REG_BX] + this.regs[REG_DI]; break;
				case 2: off = this.regs[REG_BP] + this.regs[REG_SI]; defaultSeg = SREG_SS; break;
				case 3: off = this.regs[REG_BP] + this.regs[REG_DI]; defaultSeg = SREG_SS; break;
				case 4: off = this.regs[REG_SI]; break;
				case 5: off = this.regs[REG_DI]; break;
				case 6: off = this.regs[REG_BP]; defaultSeg = SREG_SS; break;
				case 7: off = this.regs[REG_BX]; break;
			}
			if (mod === 1) {
				off += sign8(this.fetch8());
			} else if (mod === 2) {
				off += this.fetch16();
			}
		}

		return {
			mod,
			reg,
			rm,
			seg: this.dataSeg(defaultSeg),
			off: off & 0xFFFF,
		};
	}

	private readRm8(m: ModRmResult): number {
		if (m.mod === 3) return this.getReg8(m.rm);
		return this.memory.readSeg8(m.seg, m.off);
	}

	private writeRm8(m: ModRmResult, val: number): void {
		if (m.mod === 3) {
			this.setReg8(m.rm, val);
		} else {
			this.memory.writeSeg8(m.seg, m.off, val & 0xFF);
		}
	}

	private readRm16(m: ModRmResult): number {
		if (m.mod === 3) return this.regs[m.rm];
		return this.memory.readSeg16(m.seg, m.off);
	}

	private writeRm16(m: ModRmResult, val: number): void {
		if (m.mod === 3) {
			this.regs[m.rm] = val & 0xFFFF;
		} else {
			this.memory.writeSeg16(m.seg, m.off, val & 0xFFFF);
		}
	}

	// Flag computation helpers
	private setSzp8(v: number): void {
		const b = v & 0xFF;
		this.flags = (this.flags & ~(FLAG_SF | FLAG_ZF | FLAG_PF))
			| (b === 0 ? FLAG_ZF : 0)
			| ((b & 0x80) ? FLAG_SF : 0)
			| PARITY_TABLE[b];
	}

	private setSzp16(v: number): void {
		const w = v & 0xFFFF;
		this.flags = (this.flags & ~(FLAG_SF | FLAG_ZF | FLAG_PF))
			| (w === 0 ? FLAG_ZF : 0)
			| ((w & 0x8000) ? FLAG_SF : 0)
			| PARITY_TABLE[w & 0xFF];
	}

	private add8(a: number, b: number, carry = 0): number {
		const res = a + b + carry;
		const r8 = res & 0xFF;
		this.setSzp8(r8);
		this.setFlag(FLAG_CF, res > 0xFF);
		this.setFlag(FLAG_AF, ((a ^ b ^ r8) & 0x10) !== 0);
		this.setFlag(FLAG_OF, (((a ^ r8) & (b ^ r8) & 0x80) !== 0));
		return r8;
	}

	private add16(a: number, b: number, carry = 0): number {
		const res = a + b + carry;
		const r16 = res & 0xFFFF;
		this.setSzp16(r16);
		this.setFlag(FLAG_CF, res > 0xFFFF);
		this.setFlag(FLAG_AF, ((a ^ b ^ r16) & 0x10) !== 0);
		this.setFlag(FLAG_OF, (((a ^ r16) & (b ^ r16) & 0x8000) !== 0));
		return r16;
	}

	private sub8(a: number, b: number, borrow = 0): number {
		const res = a - b - borrow;
		const r8 = res & 0xFF;
		this.setSzp8(r8);
		this.setFlag(FLAG_CF, res < 0);
		this.setFlag(FLAG_AF, ((a ^ b ^ r8) & 0x10) !== 0);
		this.setFlag(FLAG_OF, (((a ^ b) & (a ^ r8) & 0x80) !== 0));
		return r8;
	}

	private sub16(a: number, b: number, borrow = 0): number {
		const res = a - b - borrow;
		const r16 = res & 0xFFFF;
		this.setSzp16(r16);
		this.setFlag(FLAG_CF, res < 0);
		this.setFlag(FLAG_AF, ((a ^ b ^ r16) & 0x10) !== 0);
		this.setFlag(FLAG_OF, (((a ^ b) & (a ^ r16) & 0x8000) !== 0));
		return r16;
	}

	private logic8(r: number): number {
		const r8 = r & 0xFF;
		this.setSzp8(r8);
		this.flags &= ~(FLAG_CF | FLAG_OF | FLAG_AF);
		return r8;
	}

	private logic16(r: number): number {
		const r16 = r & 0xFFFF;
		this.setSzp16(r16);
		this.flags &= ~(FLAG_CF | FLAG_OF | FLAG_AF);
		return r16;
	}

	private alu8(op: number, a: number, b: number): number {
		switch (op & 7) {
			case 0: return this.add8(a, b, 0);
			case 1: return this.logic8(a | b);
			case 2: return this.add8(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 3: return this.sub8(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 4: return this.logic8(a & b);
			case 5: return this.sub8(a, b, 0);
			case 6: return this.logic8(a ^ b);
			case 7: this.sub8(a, b, 0); return a; // CMP
			default: return a;
		}
	}

	private alu16(op: number, a: number, b: number): number {
		switch (op & 7) {
			case 0: return this.add16(a, b, 0);
			case 1: return this.logic16(a | b);
			case 2: return this.add16(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 3: return this.sub16(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 4: return this.logic16(a & b);
			case 5: return this.sub16(a, b, 0);
			case 6: return this.logic16(a ^ b);
			case 7: this.sub16(a, b, 0); return a; // CMP
			default: return a;
		}
	}

	private inc8(a: number): number {
		const r = (a + 1) & 0xFF;
		this.setSzp8(r);
		this.setFlag(FLAG_AF, (r & 0x0F) === 0);
		this.setFlag(FLAG_OF, a === 0x7F);
		return r;
	}

	private inc16(a: number): number {
		const r = (a + 1) & 0xFFFF;
		this.setSzp16(r);
		this.setFlag(FLAG_AF, (r & 0x0F) === 0);
		this.setFlag(FLAG_OF, a === 0x7FFF);
		return r;
	}

	private dec8(a: number): number {
		const r = (a - 1) & 0xFF;
		this.setSzp8(r);
		this.setFlag(FLAG_AF, (a & 0x0F) === 0);
		this.setFlag(FLAG_OF, a === 0x80);
		return r;
	}

	private dec16(a: number): number {
		const r = (a - 1) & 0xFFFF;
		this.setSzp16(r);
		this.setFlag(FLAG_AF, (a & 0x0F) === 0);
		this.setFlag(FLAG_OF, a === 0x8000);
		return r;
	}

	private shift8(op: number, val: number, rawCount: number): number {
		const count = rawCount & 0x1F;
		if (count === 0) return val & 0xFF;
		let v = val & 0xFF;
		let cf = this.getFlag(FLAG_CF) ? 1 : 0;
		switch (op & 7) {
			case 0: { // ROL
				const c = count & 7;
				if (c > 0) {
					v = ((v << c) | (v >>> (8 - c))) & 0xFF;
				}
				cf = v & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 7) ^ cf) !== 0);
				return v;
			}
			case 1: { // ROR
				const c = count & 7;
				if (c > 0) {
					v = ((v >>> c) | (v << (8 - c))) & 0xFF;
				}
				cf = (v >> 7) & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >> 7) ^ (v >> 6)) & 1) !== 0);
				return v;
			}
			case 2: { // RCL
				const c = count % 9;
				for (let i = 0; i < c; i++) {
					const msb = (v >> 7) & 1;
					v = ((v << 1) | cf) & 0xFF;
					cf = msb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 7) ^ cf) !== 0);
				return v;
			}
			case 3: { // RCR
				const c = count % 9;
				for (let i = 0; i < c; i++) {
					const lsb = v & 1;
					v = ((v >>> 1) | (cf << 7)) & 0xFF;
					cf = lsb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >> 7) ^ (v >> 6)) & 1) !== 0);
				return v;
			}
			case 4:
			case 6: { // SHL / SAL
				if (count > 8) {
					cf = 0;
					v = 0;
				} else {
					cf = (v >> (8 - count)) & 1;
					v = (v << count) & 0xFF;
				}
				this.setSzp8(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 7) ^ cf) !== 0);
				return v;
			}
			case 5: { // SHR
				const origMsb = (v >> 7) & 1;
				if (count > 8) {
					cf = 0;
					v = 0;
				} else {
					cf = (v >>> (count - 1)) & 1;
					v = (v >>> count) & 0xFF;
				}
				this.setSzp8(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, origMsb !== 0);
				return v;
			}
			case 7: { // SAR
				const sv = sign8(v);
				if (count >= 8) {
					cf = sv < 0 ? 1 : 0;
					v = sv < 0 ? 0xFF : 0x00;
				} else {
					cf = (sv >> (count - 1)) & 1;
					v = (sv >> count) & 0xFF;
				}
				this.setSzp8(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, false);
				return v;
			}
			default: return v;
		}
	}

	private shift16(op: number, val: number, rawCount: number): number {
		const count = rawCount & 0x1F;
		if (count === 0) return val & 0xFFFF;
		let v = val & 0xFFFF;
		let cf = this.getFlag(FLAG_CF) ? 1 : 0;
		switch (op & 7) {
			case 0: { // ROL
				const c = count & 15;
				if (c > 0) {
					v = ((v << c) | (v >>> (16 - c))) & 0xFFFF;
				}
				cf = v & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 15) ^ cf) !== 0);
				return v;
			}
			case 1: { // ROR
				const c = count & 15;
				if (c > 0) {
					v = ((v >>> c) | (v << (16 - c))) & 0xFFFF;
				}
				cf = (v >> 15) & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >> 15) ^ (v >> 14)) & 1) !== 0);
				return v;
			}
			case 2: { // RCL
				const c = count % 17;
				for (let i = 0; i < c; i++) {
					const msb = (v >> 15) & 1;
					v = ((v << 1) | cf) & 0xFFFF;
					cf = msb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 15) ^ cf) !== 0);
				return v;
			}
			case 3: { // RCR
				const c = count % 17;
				for (let i = 0; i < c; i++) {
					const lsb = v & 1;
					v = ((v >>> 1) | (cf << 15)) & 0xFFFF;
					cf = lsb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >> 15) ^ (v >> 14)) & 1) !== 0);
				return v;
			}
			case 4:
			case 6: { // SHL / SAL
				if (count > 16) {
					cf = 0;
					v = 0;
				} else {
					cf = (v >> (16 - count)) & 1;
					v = (v << count) & 0xFFFF;
				}
				this.setSzp16(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 15) ^ cf) !== 0);
				return v;
			}
			case 5: { // SHR
				const origMsb = (v >> 15) & 1;
				if (count > 16) {
					cf = 0;
					v = 0;
				} else {
					cf = (v >>> (count - 1)) & 1;
					v = (v >>> count) & 0xFFFF;
				}
				this.setSzp16(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, origMsb !== 0);
				return v;
			}
			case 7: { // SAR
				const sv = sign16(v);
				if (count >= 16) {
					cf = sv < 0 ? 1 : 0;
					v = sv < 0 ? 0xFFFF : 0x0000;
				} else {
					cf = (sv >> (count - 1)) & 1;
					v = (sv >> count) & 0xFFFF;
				}
				this.setSzp16(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, false);
				return v;
			}
			default: return v;
		}
	}

	private testCond(cc: number): boolean {
		const cf = this.getFlag(FLAG_CF);
		const zf = this.getFlag(FLAG_ZF);
		const sf = this.getFlag(FLAG_SF);
		const of = this.getFlag(FLAG_OF);
		const pf = this.getFlag(FLAG_PF);
		switch (cc & 0x0F) {
			case 0x0: return of;
			case 0x1: return !of;
			case 0x2: return cf;
			case 0x3: return !cf;
			case 0x4: return zf;
			case 0x5: return !zf;
			case 0x6: return cf || zf;
			case 0x7: return !cf && !zf;
			case 0x8: return sf;
			case 0x9: return !sf;
			case 0xA: return pf;
			case 0xB: return !pf;
			case 0xC: return sf !== of;
			case 0xD: return sf === of;
			case 0xE: return zf || (sf !== of);
			case 0xF: return !zf && (sf === of);
			default: return false;
		}
	}

	softwareInterrupt(vec: number): void {
		this.halted = false;
		this.push16(this.flags);
		this.push16(this.sregs[SREG_CS]);
		this.push16(this.ip);
		this.flags &= ~(FLAG_IF | FLAG_TF);
		const ivt = this.memory.getInterruptVector(vec);
		this.sregs[SREG_CS] = ivt.seg;
		this.ip = ivt.off;
	}

	deliverPendingIrq(): boolean {
		if (!this.getFlag(FLAG_IF) || this.irqInhibit) return false;
		const vec = this.memory.picMaster.getPendingVector();
		if (vec < 0) return false;
		this.softwareInterrupt(vec);
		return true;
	}

	// Execute a single instruction (returns false if halted or terminated).
	step(): boolean {
		if (this.terminated) return false;

		if (this.irqInhibit) {
			this.irqInhibit = false;
		} else if (this.getFlag(FLAG_IF)) {
			this.deliverPendingIrq();
		}

		if (this.halted) {
			return false;
		}

		this.segOverride = -1;
		this.repPrefix = 0;

		let op = this.fetch8();
		for (let p = 0; p < 8; p++) {
			if (op === 0x26) { this.segOverride = SREG_ES; op = this.fetch8(); }
			else if (op === 0x2E) { this.segOverride = SREG_CS; op = this.fetch8(); }
			else if (op === 0x36) { this.segOverride = SREG_SS; op = this.fetch8(); }
			else if (op === 0x3E) { this.segOverride = SREG_DS; op = this.fetch8(); }
			else if (op === 0xF0) { op = this.fetch8(); } // LOCK
			else if (op === 0xF2 || op === 0xF3) { this.repPrefix = op; op = this.fetch8(); }
			else break;
		}

		this.cycles++;
		this.execOpcode(op);
		return !this.terminated;
	}

	run(maxInstructions: number): number {
		let count = 0;
		while (count < maxInstructions && !this.terminated) {
			if (!this.step()) break;
			count++;
		}
		return count;
	}

	private execOpcode(op: number): void {
		// Standard ALU block: 0x00..0x3D (ADD, OR, ADC, SBB, AND, SUB, XOR, CMP)
		if ((op & 0xC0) === 0x00 && (op & 0x07) < 6) {
			const aluOp = (op >> 3) & 7;
			const sub = op & 7;
			if (sub === 0) { // rm8, r8
				const m = this.decodeModRm();
				const res = this.alu8(aluOp, this.readRm8(m), this.getReg8(m.reg));
				if (aluOp !== 7) this.writeRm8(m, res);
				return;
			}
			if (sub === 1) { // rm16, r16
				const m = this.decodeModRm();
				const res = this.alu16(aluOp, this.readRm16(m), this.regs[m.reg]);
				if (aluOp !== 7) this.writeRm16(m, res);
				return;
			}
			if (sub === 2) { // r8, rm8
				const m = this.decodeModRm();
				const res = this.alu8(aluOp, this.getReg8(m.reg), this.readRm8(m));
				if (aluOp !== 7) this.setReg8(m.reg, res);
				return;
			}
			if (sub === 3) { // r16, rm16
				const m = this.decodeModRm();
				const res = this.alu16(aluOp, this.regs[m.reg], this.readRm16(m));
				if (aluOp !== 7) this.regs[m.reg] = res;
				return;
			}
			if (sub === 4) { // AL, imm8
				const imm = this.fetch8();
				const res = this.alu8(aluOp, this.al, imm);
				if (aluOp !== 7) this.al = res;
				return;
			}
			if (sub === 5) { // AX, imm16
				const imm = this.fetch16();
				const res = this.alu16(aluOp, this.ax, imm);
				if (aluOp !== 7) this.ax = res;
				return;
			}
		}

		// INC/DEC r16 (0x40..0x4F)
		if (op >= 0x40 && op <= 0x47) {
			const r = op & 7;
			this.regs[r] = this.inc16(this.regs[r]);
			return;
		}
		if (op >= 0x48 && op <= 0x4F) {
			const r = op & 7;
			this.regs[r] = this.dec16(this.regs[r]);
			return;
		}

		// PUSH/POP r16 (0x50..0x5F)
		if (op >= 0x50 && op <= 0x57) {
			this.push16(this.regs[op & 7]);
			return;
		}
		if (op >= 0x58 && op <= 0x5F) {
			this.regs[op & 7] = this.pop16();
			return;
		}

		// Jcc rel8 (0x70..0x7F)
		if (op >= 0x70 && op <= 0x7F) {
			const disp = sign8(this.fetch8());
			if (this.testCond(op & 0x0F)) {
				this.ip = (this.ip + disp) & 0xFFFF;
			}
			return;
		}

		// XCHG AX, r16 (0x90..0x97)
		if (op >= 0x90 && op <= 0x97) {
			const r = op & 7;
			if (r !== 0) {
				const tmp = this.regs[REG_AX];
				this.regs[REG_AX] = this.regs[r];
				this.regs[r] = tmp;
			}
			return;
		}

		// MOV r8, imm8 (0xB0..0xB7)
		if (op >= 0xB0 && op <= 0xB7) {
			this.setReg8(op & 7, this.fetch8());
			return;
		}

		// MOV r16, imm16 (0xB8..0xBF)
		if (op >= 0xB8 && op <= 0xBF) {
			this.regs[op & 7] = this.fetch16();
			return;
		}

		switch (op) {
			// Segment PUSH / POP
			case 0x06: this.push16(this.sregs[SREG_ES]); return;
			case 0x07: this.sregs[SREG_ES] = this.pop16(); return;
			case 0x0E: this.push16(this.sregs[SREG_CS]); return;
			case 0x16: this.push16(this.sregs[SREG_SS]); return;
			case 0x17: this.sregs[SREG_SS] = this.pop16(); this.irqInhibit = true; return;
			case 0x1E: this.push16(this.sregs[SREG_DS]); return;
			case 0x1F: this.sregs[SREG_DS] = this.pop16(); return;

			// 0x0F two-byte 286+ prefix
			case 0x0F: {
				const op2 = this.fetch8();
				if (op2 === 0x01) {
					// SMSW / LMSW / LGDT / LIDT / SGDT / SIDT
					const m = this.decodeModRm();
					if (m.reg === 4) {
						// SMSW rm16: real mode machine status word = 0xFFF0
						this.writeRm16(m, 0xFFF0);
					}
					return;
				}
				if (op2 >= 0x80 && op2 <= 0x8F) {
					// 386 Jcc rel16 (harmless fallback if encountered)
					const disp = sign16(this.fetch16());
					if (this.testCond(op2 & 0x0F)) {
						this.ip = (this.ip + disp) & 0xFFFF;
					}
					return;
				}
				return;
			}

			// BCD adjust instructions
			case 0x27: { // DAA
				const oldAl = this.al;
				const oldCf = this.getFlag(FLAG_CF);
				let cf = false;
				let af = false;
				if ((this.al & 0x0F) > 9 || this.getFlag(FLAG_AF)) {
					const r = this.al + 6;
					this.al = r & 0xFF;
					cf = oldCf || r > 0xFF;
					af = true;
				}
				if (oldAl > 0x99 || oldCf) {
					this.al = (this.al + 0x60) & 0xFF;
					cf = true;
				}
				this.setSzp8(this.al);
				this.setFlag(FLAG_CF, cf);
				this.setFlag(FLAG_AF, af);
				return;
			}
			case 0x2F: { // DAS
				const oldAl = this.al;
				const oldCf = this.getFlag(FLAG_CF);
				let cf = false;
				let af = false;
				if ((this.al & 0x0F) > 9 || this.getFlag(FLAG_AF)) {
					const r = this.al - 6;
					this.al = r & 0xFF;
					cf = oldCf || r < 0;
					af = true;
				}
				if (oldAl > 0x99 || oldCf) {
					this.al = (this.al - 0x60) & 0xFF;
					cf = true;
				}
				this.setSzp8(this.al);
				this.setFlag(FLAG_CF, cf);
				this.setFlag(FLAG_AF, af);
				return;
			}
			case 0x37: { // AAA
				if ((this.al & 0x0F) > 9 || this.getFlag(FLAG_AF)) {
					this.ax = (this.ax + 0x0106) & 0xFFFF;
					this.setFlag(FLAG_AF, true);
					this.setFlag(FLAG_CF, true);
				} else {
					this.setFlag(FLAG_AF, false);
					this.setFlag(FLAG_CF, false);
				}
				this.al &= 0x0F;
				return;
			}
			case 0x3F: { // AAS
				if ((this.al & 0x0F) > 9 || this.getFlag(FLAG_AF)) {
					this.al = (this.al - 6) & 0xFF;
					this.ah = (this.ah - 1) & 0xFF;
					this.setFlag(FLAG_AF, true);
					this.setFlag(FLAG_CF, true);
				} else {
					this.setFlag(FLAG_AF, false);
					this.setFlag(FLAG_CF, false);
				}
				this.al &= 0x0F;
				return;
			}

			// 80186+ PUSHA / POPA / BOUND / PUSH imm / IMUL imm / INS / OUTS
			case 0x60: { // PUSHA
				const origSp = this.regs[REG_SP];
				this.push16(this.regs[REG_AX]);
				this.push16(this.regs[REG_CX]);
				this.push16(this.regs[REG_DX]);
				this.push16(this.regs[REG_BX]);
				this.push16(origSp);
				this.push16(this.regs[REG_BP]);
				this.push16(this.regs[REG_SI]);
				this.push16(this.regs[REG_DI]);
				return;
			}
			case 0x61: { // POPA
				this.regs[REG_DI] = this.pop16();
				this.regs[REG_SI] = this.pop16();
				this.regs[REG_BP] = this.pop16();
				this.pop16(); // discard SP
				this.regs[REG_BX] = this.pop16();
				this.regs[REG_DX] = this.pop16();
				this.regs[REG_CX] = this.pop16();
				this.regs[REG_AX] = this.pop16();
				return;
			}
			case 0x62: { // BOUND
				const m = this.decodeModRm();
				const idx = sign16(this.regs[m.reg]);
				const lo = sign16(this.memory.readSeg16(m.seg, m.off));
				const hi = sign16(this.memory.readSeg16(m.seg, (m.off + 2) & 0xFFFF));
				if (idx < lo || idx > hi) {
					this.softwareInterrupt(5);
				}
				return;
			}
			case 0x68: this.push16(this.fetch16()); return;
			case 0x69: { // IMUL r16, rm16, imm16
				const m = this.decodeModRm();
				const a = sign16(this.readRm16(m));
				const b = sign16(this.fetch16());
				const res = a * b;
				const r16 = res & 0xFFFF;
				this.regs[m.reg] = r16;
				const ov = sign16(r16) !== res;
				this.setFlag(FLAG_CF, ov);
				this.setFlag(FLAG_OF, ov);
				return;
			}
			case 0x6A: this.push16(sign8(this.fetch8()) & 0xFFFF); return;
			case 0x6B: { // IMUL r16, rm16, imm8
				const m = this.decodeModRm();
				const a = sign16(this.readRm16(m));
				const b = sign8(this.fetch8());
				const res = a * b;
				const r16 = res & 0xFFFF;
				this.regs[m.reg] = r16;
				const ov = sign16(r16) !== res;
				this.setFlag(FLAG_CF, ov);
				this.setFlag(FLAG_OF, ov);
				return;
			}
			case 0x6C: this.execStringOp(op); return; // INSB
			case 0x6D: this.execStringOp(op); return; // INSW
			case 0x6E: this.execStringOp(op); return; // OUTSB
			case 0x6F: this.execStringOp(op); return; // OUTSW

			// Immediate ALU group 0x80..0x83
			case 0x80:
			case 0x82: {
				const m = this.decodeModRm();
				const imm = this.fetch8();
				const res = this.alu8(m.reg, this.readRm8(m), imm);
				if (m.reg !== 7) this.writeRm8(m, res);
				return;
			}
			case 0x81: {
				const m = this.decodeModRm();
				const imm = this.fetch16();
				const res = this.alu16(m.reg, this.readRm16(m), imm);
				if (m.reg !== 7) this.writeRm16(m, res);
				return;
			}
			case 0x83: {
				const m = this.decodeModRm();
				const imm = sign8(this.fetch8()) & 0xFFFF;
				const res = this.alu16(m.reg, this.readRm16(m), imm);
				if (m.reg !== 7) this.writeRm16(m, res);
				return;
			}

			// TEST / XCHG / MOV / LEA
			case 0x84: {
				const m = this.decodeModRm();
				this.logic8(this.readRm8(m) & this.getReg8(m.reg));
				return;
			}
			case 0x85: {
				const m = this.decodeModRm();
				this.logic16(this.readRm16(m) & this.regs[m.reg]);
				return;
			}
			case 0x86: {
				const m = this.decodeModRm();
				const a = this.readRm8(m);
				const b = this.getReg8(m.reg);
				this.writeRm8(m, b);
				this.setReg8(m.reg, a);
				return;
			}
			case 0x87: {
				const m = this.decodeModRm();
				const a = this.readRm16(m);
				const b = this.regs[m.reg];
				this.writeRm16(m, b);
				this.regs[m.reg] = a;
				return;
			}
			case 0x88: {
				const m = this.decodeModRm();
				this.writeRm8(m, this.getReg8(m.reg));
				return;
			}
			case 0x89: {
				const m = this.decodeModRm();
				this.writeRm16(m, this.regs[m.reg]);
				return;
			}
			case 0x8A: {
				const m = this.decodeModRm();
				this.setReg8(m.reg, this.readRm8(m));
				return;
			}
			case 0x8B: {
				const m = this.decodeModRm();
				this.regs[m.reg] = this.readRm16(m);
				return;
			}
			case 0x8C: {
				const m = this.decodeModRm();
				this.writeRm16(m, this.sregs[m.reg & 3]);
				return;
			}
			case 0x8D: { // LEA
				const m = this.decodeModRm();
				this.regs[m.reg] = m.off;
				return;
			}
			case 0x8E: { // MOV Sreg, rm16
				const m = this.decodeModRm();
				const s = m.reg & 3;
				this.sregs[s] = this.readRm16(m);
				if (s === SREG_SS) this.irqInhibit = true;
				return;
			}
			case 0x8F: { // POP rm16
				const m = this.decodeModRm();
				this.writeRm16(m, this.pop16());
				return;
			}

			// CBW / CWD / CALL far / WAIT / PUSHF / POPF / SAHF / LAHF
			case 0x98: this.ax = sign8(this.al) & 0xFFFF; return;
			case 0x99: this.dx = (this.ax & 0x8000) ? 0xFFFF : 0x0000; return;
			case 0x9A: { // CALL ptr16:16
				const newIp = this.fetch16();
				const newCs = this.fetch16();
				this.push16(this.sregs[SREG_CS]);
				this.push16(this.ip);
				this.sregs[SREG_CS] = newCs;
				this.ip = newIp;
				return;
			}
			case 0x9B: return; // WAIT
			case 0x9C: this.push16(this.flags); return;
			case 0x9D: this.flags = (this.pop16() & FLAGS_MASK) | FLAGS_FIXED_ON; return;
			case 0x9E: { // SAHF
				const mask = FLAG_SF | FLAG_ZF | FLAG_AF | FLAG_PF | FLAG_CF;
				this.flags = (this.flags & ~mask) | (this.ah & mask) | FLAGS_FIXED_ON;
				return;
			}
			case 0x9F: this.ah = this.flags & 0xFF; return;

			// Direct moffs MOV
			case 0xA0: {
				const off = this.fetch16();
				this.al = this.memory.readSeg8(this.dataSeg(SREG_DS), off);
				return;
			}
			case 0xA1: {
				const off = this.fetch16();
				this.ax = this.memory.readSeg16(this.dataSeg(SREG_DS), off);
				return;
			}
			case 0xA2: {
				const off = this.fetch16();
				this.memory.writeSeg8(this.dataSeg(SREG_DS), off, this.al);
				return;
			}
			case 0xA3: {
				const off = this.fetch16();
				this.memory.writeSeg16(this.dataSeg(SREG_DS), off, this.ax);
				return;
			}

			// String ops
			case 0xA4: case 0xA5: case 0xA6: case 0xA7:
			case 0xAA: case 0xAB: case 0xAC: case 0xAD:
			case 0xAE: case 0xAF:
				this.execStringOp(op);
				return;

			// TEST AL/AX, imm
			case 0xA8: this.logic8(this.al & this.fetch8()); return;
			case 0xA9: this.logic16(this.ax & this.fetch16()); return;

			// Shift/rotate by imm8 (80186+)
			case 0xC0: {
				const m = this.decodeModRm();
				const cnt = this.fetch8();
				this.writeRm8(m, this.shift8(m.reg, this.readRm8(m), cnt));
				return;
			}
			case 0xC1: {
				const m = this.decodeModRm();
				const cnt = this.fetch8();
				this.writeRm16(m, this.shift16(m.reg, this.readRm16(m), cnt));
				return;
			}

			// RET / LES / LDS / MOV rm, imm / ENTER / LEAVE / RETF / INT / IRET
			case 0xC2: {
				const imm = this.fetch16();
				this.ip = this.pop16();
				this.regs[REG_SP] = (this.regs[REG_SP] + imm) & 0xFFFF;
				return;
			}
			case 0xC3: this.ip = this.pop16(); return;
			case 0xC4: { // LES
				const m = this.decodeModRm();
				this.regs[m.reg] = this.memory.readSeg16(m.seg, m.off);
				this.sregs[SREG_ES] = this.memory.readSeg16(m.seg, (m.off + 2) & 0xFFFF);
				return;
			}
			case 0xC5: { // LDS
				const m = this.decodeModRm();
				this.regs[m.reg] = this.memory.readSeg16(m.seg, m.off);
				this.sregs[SREG_DS] = this.memory.readSeg16(m.seg, (m.off + 2) & 0xFFFF);
				return;
			}
			case 0xC6: {
				const m = this.decodeModRm();
				this.writeRm8(m, this.fetch8());
				return;
			}
			case 0xC7: {
				const m = this.decodeModRm();
				this.writeRm16(m, this.fetch16());
				return;
			}
			case 0xC8: { // ENTER
				const alloc = this.fetch16();
				const level = this.fetch8() & 0x1F;
				this.push16(this.regs[REG_BP]);
				const frameTemp = this.regs[REG_SP];
				if (level > 0) {
					for (let i = 1; i < level; i++) {
						this.regs[REG_BP] = (this.regs[REG_BP] - 2) & 0xFFFF;
						this.push16(this.memory.readSeg16(this.sregs[SREG_SS], this.regs[REG_BP]));
					}
					this.push16(frameTemp);
				}
				this.regs[REG_BP] = frameTemp;
				this.regs[REG_SP] = (this.regs[REG_SP] - alloc) & 0xFFFF;
				return;
			}
			case 0xC9: { // LEAVE
				this.regs[REG_SP] = this.regs[REG_BP];
				this.regs[REG_BP] = this.pop16();
				return;
			}
			case 0xCA: { // RETF imm16
				const imm = this.fetch16();
				this.ip = this.pop16();
				this.sregs[SREG_CS] = this.pop16();
				this.regs[REG_SP] = (this.regs[REG_SP] + imm) & 0xFFFF;
				return;
			}
			case 0xCB: { // RETF
				this.ip = this.pop16();
				this.sregs[SREG_CS] = this.pop16();
				return;
			}
			case 0xCC: this.softwareInterrupt(3); return;
			case 0xCD: this.softwareInterrupt(this.fetch8()); return;
			case 0xCE: if (this.getFlag(FLAG_OF)) this.softwareInterrupt(4); return;
			case 0xCF: { // IRET
				this.ip = this.pop16();
				this.sregs[SREG_CS] = this.pop16();
				this.flags = (this.pop16() & FLAGS_MASK) | FLAGS_FIXED_ON;
				return;
			}

			// Shift/rotate by 1 or CL
			case 0xD0: {
				const m = this.decodeModRm();
				this.writeRm8(m, this.shift8(m.reg, this.readRm8(m), 1));
				return;
			}
			case 0xD1: {
				const m = this.decodeModRm();
				this.writeRm16(m, this.shift16(m.reg, this.readRm16(m), 1));
				return;
			}
			case 0xD2: {
				const m = this.decodeModRm();
				this.writeRm8(m, this.shift8(m.reg, this.readRm8(m), this.cl));
				return;
			}
			case 0xD3: {
				const m = this.decodeModRm();
				this.writeRm16(m, this.shift16(m.reg, this.readRm16(m), this.cl));
				return;
			}

			// AAM / AAD / SALC / XLAT
			case 0xD4: { // AAM
				const base = this.fetch8();
				if (base === 0) { this.softwareInterrupt(0); return; }
				const al = this.al;
				this.ah = Math.floor(al / base) & 0xFF;
				this.al = (al % base) & 0xFF;
				this.setSzp8(this.al);
				return;
			}
			case 0xD5: { // AAD
				const base = this.fetch8();
				this.al = (this.al + this.ah * base) & 0xFF;
				this.ah = 0;
				this.setSzp8(this.al);
				return;
			}
			case 0xD6: { // SALC
				this.al = this.getFlag(FLAG_CF) ? 0xFF : 0x00;
				return;
			}
			case 0xD7: { // XLAT
				const off = (this.regs[REG_BX] + this.al) & 0xFFFF;
				this.al = this.memory.readSeg8(this.dataSeg(SREG_DS), off);
				return;
			}

			// x87 FPU escape opcodes (0xD8..0xDF): consume ModRM cleanly
			case 0xD8: case 0xD9: case 0xDA: case 0xDB:
			case 0xDC: case 0xDD: case 0xDE: case 0xDF: {
				this.decodeModRm();
				return;
			}

			// LOOP / JCXZ
			case 0xE0: { // LOOPNE
				const disp = sign8(this.fetch8());
				this.regs[REG_CX] = (this.regs[REG_CX] - 1) & 0xFFFF;
				if (this.regs[REG_CX] !== 0 && !this.getFlag(FLAG_ZF)) {
					this.ip = (this.ip + disp) & 0xFFFF;
				}
				return;
			}
			case 0xE1: { // LOOPE
				const disp = sign8(this.fetch8());
				this.regs[REG_CX] = (this.regs[REG_CX] - 1) & 0xFFFF;
				if (this.regs[REG_CX] !== 0 && this.getFlag(FLAG_ZF)) {
					this.ip = (this.ip + disp) & 0xFFFF;
				}
				return;
			}
			case 0xE2: { // LOOP
				const disp = sign8(this.fetch8());
				this.regs[REG_CX] = (this.regs[REG_CX] - 1) & 0xFFFF;
				if (this.regs[REG_CX] !== 0) {
					this.ip = (this.ip + disp) & 0xFFFF;
				}
				return;
			}
			case 0xE3: { // JCXZ
				const disp = sign8(this.fetch8());
				if (this.regs[REG_CX] === 0) {
					this.ip = (this.ip + disp) & 0xFFFF;
				}
				return;
			}

			// IN / OUT
			case 0xE4: this.al = this.memory.in8(this.fetch8()); return;
			case 0xE5: this.ax = this.memory.in16(this.fetch8()); return;
			case 0xE6: this.memory.out8(this.fetch8(), this.al); return;
			case 0xE7: this.memory.out16(this.fetch8(), this.ax); return;
			case 0xEC: this.al = this.memory.in8(this.dx); return;
			case 0xED: this.ax = this.memory.in16(this.dx); return;
			case 0xEE: this.memory.out8(this.dx, this.al); return;
			case 0xEF: this.memory.out16(this.dx, this.ax); return;

			// CALL / JMP
			case 0xE8: { // CALL rel16
				const disp = sign16(this.fetch16());
				this.push16(this.ip);
				this.ip = (this.ip + disp) & 0xFFFF;
				return;
			}
			case 0xE9: { // JMP rel16
				const disp = sign16(this.fetch16());
				this.ip = (this.ip + disp) & 0xFFFF;
				return;
			}
			case 0xEA: { // JMP ptr16:16
				const newIp = this.fetch16();
				const newCs = this.fetch16();
				this.sregs[SREG_CS] = newCs;
				this.ip = newIp;
				return;
			}
			case 0xEB: { // JMP rel8
				const disp = sign8(this.fetch8());
				this.ip = (this.ip + disp) & 0xFFFF;
				return;
			}

			// HLT / CMC / Flag ops
			case 0xF4: this.halted = true; return;
			case 0xF5: this.setFlag(FLAG_CF, !this.getFlag(FLAG_CF)); return;
			case 0xF8: this.setFlag(FLAG_CF, false); return;
			case 0xF9: this.setFlag(FLAG_CF, true); return;
			case 0xFA: this.setFlag(FLAG_IF, false); return;
			case 0xFB: this.setFlag(FLAG_IF, true); this.irqInhibit = true; return;
			case 0xFC: this.setFlag(FLAG_DF, false); return;
			case 0xFD: this.setFlag(FLAG_DF, true); return;

			// Unary Group 3 (0xF6 / 0xF7)
			case 0xF6: {
				const m = this.decodeModRm();
				const v = this.readRm8(m);
				switch (m.reg) {
					case 0:
					case 1:
						this.logic8(v & this.fetch8());
						return;
					case 2:
						this.writeRm8(m, (~v) & 0xFF);
						return;
					case 3:
						this.writeRm8(m, this.sub8(0, v, 0));
						return;
					case 4: { // MUL r/m8
						const res = this.al * v;
						this.ax = res & 0xFFFF;
						const ov = (res >> 8) !== 0;
						this.setFlag(FLAG_CF, ov);
						this.setFlag(FLAG_OF, ov);
						return;
					}
					case 5: { // IMUL r/m8
						const res = sign8(this.al) * sign8(v);
						this.ax = res & 0xFFFF;
						const ov = sign8(this.al) !== res;
						this.setFlag(FLAG_CF, ov);
						this.setFlag(FLAG_OF, ov);
						return;
					}
					case 6: { // DIV r/m8
						if (v === 0) { this.softwareInterrupt(0); return; }
						const q = Math.floor(this.ax / v);
						if (q > 0xFF) { this.softwareInterrupt(0); return; }
						const r = this.ax % v;
						this.al = q;
						this.ah = r;
						return;
					}
					case 7: { // IDIV r/m8
						const sv = sign8(v);
						if (sv === 0) { this.softwareInterrupt(0); return; }
						const num = sign16(this.ax);
						const q = Math.trunc(num / sv);
						if (q < -128 || q > 127) { this.softwareInterrupt(0); return; }
						const r = num - q * sv;
						this.al = q & 0xFF;
						this.ah = r & 0xFF;
						return;
					}
				}
				return;
			}
			case 0xF7: {
				const m = this.decodeModRm();
				const v = this.readRm16(m);
				switch (m.reg) {
					case 0:
					case 1:
						this.logic16(v & this.fetch16());
						return;
					case 2:
						this.writeRm16(m, (~v) & 0xFFFF);
						return;
					case 3:
						this.writeRm16(m, this.sub16(0, v, 0));
						return;
					case 4: { // MUL r/m16
						const res = this.ax * v;
						this.ax = res & 0xFFFF;
						this.dx = (res >>> 16) & 0xFFFF;
						const ov = this.dx !== 0;
						this.setFlag(FLAG_CF, ov);
						this.setFlag(FLAG_OF, ov);
						return;
					}
					case 5: { // IMUL r/m16
						const res = sign16(this.ax) * sign16(v);
						this.ax = res & 0xFFFF;
						this.dx = (res >> 16) & 0xFFFF;
						const ov = sign16(this.ax) !== res;
						this.setFlag(FLAG_CF, ov);
						this.setFlag(FLAG_OF, ov);
						return;
					}
					case 6: { // DIV r/m16
						if (v === 0) { this.softwareInterrupt(0); return; }
						const num = ((this.dx << 16) >>> 0) + this.ax;
						const q = Math.floor(num / v);
						if (q > 0xFFFF) { this.softwareInterrupt(0); return; }
						const r = num % v;
						this.ax = q;
						this.dx = r;
						return;
					}
					case 7: { // IDIV r/m16
						const sv = sign16(v);
						if (sv === 0) { this.softwareInterrupt(0); return; }
						const num = (sign16(this.dx) * 65536) + this.ax;
						const q = Math.trunc(num / sv);
						if (q < -32768 || q > 32767) { this.softwareInterrupt(0); return; }
						const r = num - q * sv;
						this.ax = q & 0xFFFF;
						this.dx = r & 0xFFFF;
						return;
					}
				}
				return;
			}

			// Group 4 (0xFE) + DOSBox HLE Callback Trap (0xFE 0x38 <id>)
			case 0xFE: {
				const peek = this.memory.readSeg8(this.sregs[SREG_CS], this.ip);
				if (peek === 0x38) {
					this.fetch8(); // consume 0x38
					const cbId = this.fetch8();
					this.memory.invokeCallback(cbId, this);
					return;
				}
				const m = this.decodeModRm();
				if (m.reg === 0) {
					this.writeRm8(m, this.inc8(this.readRm8(m)));
				} else if (m.reg === 1) {
					this.writeRm8(m, this.dec8(this.readRm8(m)));
				}
				return;
			}

			// Group 5 (0xFF)
			case 0xFF: {
				const m = this.decodeModRm();
				switch (m.reg) {
					case 0: this.writeRm16(m, this.inc16(this.readRm16(m))); return;
					case 1: this.writeRm16(m, this.dec16(this.readRm16(m))); return;
					case 2: { // CALL r/m16
						const target = this.readRm16(m);
						this.push16(this.ip);
						this.ip = target;
						return;
					}
					case 3: { // CALL m16:16
						const newIp = this.memory.readSeg16(m.seg, m.off);
						const newCs = this.memory.readSeg16(m.seg, (m.off + 2) & 0xFFFF);
						this.push16(this.sregs[SREG_CS]);
						this.push16(this.ip);
						this.sregs[SREG_CS] = newCs;
						this.ip = newIp;
						return;
					}
					case 4: this.ip = this.readRm16(m); return; // JMP r/m16
					case 5: { // JMP m16:16
						const newIp = this.memory.readSeg16(m.seg, m.off);
						const newCs = this.memory.readSeg16(m.seg, (m.off + 2) & 0xFFFF);
						this.sregs[SREG_CS] = newCs;
						this.ip = newIp;
						return;
					}
					case 6: this.push16(this.readRm16(m)); return; // PUSH r/m16
				}
				return;
			}

			default:
				// Unrecognized opcode treated as invalid opcode exception (INT 06h) on 286.
				this.softwareInterrupt(6);
				return;
		}
	}

	private execStringOp(op: number): void {
		const isRep = this.repPrefix !== 0;
		const isCompare = op === 0xA6 || op === 0xA7 || op === 0xAE || op === 0xAF;
		const stepSize = (op === 0xA5 || op === 0xA7 || op === 0xAB || op === 0xAD || op === 0xAF || op === 0x6D || op === 0x6F) ? 2 : 1;
		const delta = this.getFlag(FLAG_DF) ? -stepSize : stepSize;
		const srcSeg = this.dataSeg(SREG_DS);
		const dstSeg = this.sregs[SREG_ES];

		if (isRep && this.regs[REG_CX] === 0) return;

		do {
			switch (op) {
				case 0x6C: // INSB
					this.memory.writeSeg8(dstSeg, this.regs[REG_DI], this.memory.in8(this.dx));
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				case 0x6D: // INSW
					this.memory.writeSeg16(dstSeg, this.regs[REG_DI], this.memory.in16(this.dx));
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				case 0x6E: // OUTSB
					this.memory.out8(this.dx, this.memory.readSeg8(srcSeg, this.regs[REG_SI]));
					this.regs[REG_SI] = (this.regs[REG_SI] + delta) & 0xFFFF;
					break;
				case 0x6F: // OUTSW
					this.memory.out16(this.dx, this.memory.readSeg16(srcSeg, this.regs[REG_SI]));
					this.regs[REG_SI] = (this.regs[REG_SI] + delta) & 0xFFFF;
					break;
				case 0xA4: // MOVSB
					this.memory.writeSeg8(dstSeg, this.regs[REG_DI], this.memory.readSeg8(srcSeg, this.regs[REG_SI]));
					this.regs[REG_SI] = (this.regs[REG_SI] + delta) & 0xFFFF;
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				case 0xA5: // MOVSW
					this.memory.writeSeg16(dstSeg, this.regs[REG_DI], this.memory.readSeg16(srcSeg, this.regs[REG_SI]));
					this.regs[REG_SI] = (this.regs[REG_SI] + delta) & 0xFFFF;
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				case 0xA6: { // CMPSB
					const a = this.memory.readSeg8(srcSeg, this.regs[REG_SI]);
					const b = this.memory.readSeg8(dstSeg, this.regs[REG_DI]);
					this.sub8(a, b, 0);
					this.regs[REG_SI] = (this.regs[REG_SI] + delta) & 0xFFFF;
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				}
				case 0xA7: { // CMPSW
					const a = this.memory.readSeg16(srcSeg, this.regs[REG_SI]);
					const b = this.memory.readSeg16(dstSeg, this.regs[REG_DI]);
					this.sub16(a, b, 0);
					this.regs[REG_SI] = (this.regs[REG_SI] + delta) & 0xFFFF;
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				}
				case 0xAA: // STOSB
					this.memory.writeSeg8(dstSeg, this.regs[REG_DI], this.al);
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				case 0xAB: // STOSW
					this.memory.writeSeg16(dstSeg, this.regs[REG_DI], this.ax);
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				case 0xAC: // LODSB
					this.al = this.memory.readSeg8(srcSeg, this.regs[REG_SI]);
					this.regs[REG_SI] = (this.regs[REG_SI] + delta) & 0xFFFF;
					break;
				case 0xAD: // LODSW
					this.ax = this.memory.readSeg16(srcSeg, this.regs[REG_SI]);
					this.regs[REG_SI] = (this.regs[REG_SI] + delta) & 0xFFFF;
					break;
				case 0xAE: { // SCASB
					const b = this.memory.readSeg8(dstSeg, this.regs[REG_DI]);
					this.sub8(this.al, b, 0);
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				}
				case 0xAF: { // SCASW
					const b = this.memory.readSeg16(dstSeg, this.regs[REG_DI]);
					this.sub16(this.ax, b, 0);
					this.regs[REG_DI] = (this.regs[REG_DI] + delta) & 0xFFFF;
					break;
				}
			}

			if (!isRep) break;
			this.regs[REG_CX] = (this.regs[REG_CX] - 1) & 0xFFFF;
			if (this.regs[REG_CX] === 0) break;
			if (isCompare) {
				const zf = this.getFlag(FLAG_ZF);
				if (this.repPrefix === 0xF3 && !zf) break; // REPE
				if (this.repPrefix === 0xF2 && zf) break;  // REPNE
			}
		} while (true);
	}
}
