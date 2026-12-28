// Hot-block x86-32 to JavaScript V8 TurboFan JIT compiler for X86Cpu.
// Compiles frequently executed x86-32 basic blocks (and self-looping blocks)
// via new Function(...) into native V8-optimizable JS operating directly on
// X86Cpu.regs (Uint32Array) and GuestMemory typed array views.

import {
	GuestMemory,
	HLE_THUNK_BASE,
	HLE_THUNK_LIMIT,
} from './memory';
import type { X86Cpu } from './cpu';
import type { LoadedAotModule } from './aotWasmLoader';

const CALLBACK_RETURN_SENTINEL = 0xf0ff_fffc;
const MAX_BLOCK_INSNS = 64;
const MAX_BLOCK_BYTES = 512;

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

// Precomputed 256-entry Castagnoli CRC32C lookup table (polynomial 0x82f63b78).
const CRC32C_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let b = 0; b < 8; b++) {
		c = (c & 1) !== 0 ? ((c >>> 1) ^ 0x82f6_3b78) >>> 0 : (c >>> 1);
	}
	CRC32C_TABLE[i] = c >>> 0;
}

// Reusable 16-byte scratch buffer for SSSE3 PSHUFB (avoids per-block heap allocation).
const PSHUFB_SCRATCH = new Uint8Array(16);

// Reusable 16-byte scratch views for aligned packed f32/f64 memory loads.
const FLOAT_SCRATCH_U32 = new Uint32Array(4);
const FLOAT_SCRATCH_F32 = new Float32Array(FLOAT_SCRATCH_U32.buffer);
const FLOAT_SCRATCH_F64 = new Float64Array(FLOAT_SCRATCH_U32.buffer);

// Round-to-int matching X86Cpu.sseRound(val, 4) (uses MXCSR RC bits 13..14).
function sseRoundMxcsr(val: number, mxcsr: number): number {
	if (!Number.isFinite(val)) return val;
	const mode = (mxcsr >>> 13) & 3;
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

export interface X86JitStats {
	blocksCompiled: number;
	jitInsns: number;
	interpInsns: number;
	aotInsns?: number;
	aotModulesLoaded?: number;
}

type CompiledBlockFn = (
	regs: Uint32Array,
	mem: GuestMemory,
	cpu: X86Cpu,
	P: Uint8Array,
	maxIters: number,
	S: Uint8Array,
	sseRound: (val: number, mxcsr: number) => number,
	C: Uint32Array,
	FU: Uint32Array,
	FF: Float32Array,
	FD: Float64Array,
) => number;

interface CompiledBlock {
	startEip: number;
	endEip: number;
	insnCount: number;
	isSelfLoop: boolean;
	valid: boolean;
	staticTarget: number;
	staticFallthrough: number;
	nextTarget: CompiledBlock | null;
	nextFallthrough: CompiledBlock | null;
	codeSnapshot?: Uint8Array;
	fn: CompiledBlockFn;
}

interface EmittedInsn {
	body: string;
	flagCode: string;
	readsFlags: boolean;
	writesAllArith: boolean;
}

interface DecodedModRm {
	mod: number;
	reg: number;
	rm: number;
	isMem: boolean;
	addrExpr: string;
	// Populated when the address is strictly `[baseReg + disp]` (no index reg, no FS override).
	simpleBase?: number;
	simpleDisp?: number;
}

interface XmmFillStore {
	baseReg: number;
	disp: number;
	srcReg: number;
	idx: number;
}

interface XmmFillAdvance {
	dstReg: number;
	baseReg: number;
	stride: number;
	idx: number;
}

interface XmmFillCmp {
	lhsReg: number;
	rhsReg: number;
	idx: number;
}

class BlockCompiler {
	private readonly mem: GuestMemory;
	private readonly startEip: number;
	private eip: number;
	private readonly u8: Uint8Array;
	private readonly memLen: number;

	// Track which GPRs (0..7) are read/written so we only load/store touched ones.
	private readMask = 0;
	private writeMask = 0;
	private usesMem = false;
	private usesFs = false;
	private usesFlags = false;
	private writesFlags = false;
	private usesMm = false;
	private usesMmU8 = false;
	private usesMmU16 = false;
	private usesXmm = false;
	private usesXmmF = false;
	private usesXmmU8 = false;
	private usesXmmI8 = false;
	private usesXmmU16 = false;
	private usesXmmI16 = false;
	private usesXmmI32 = false;
	private usesFloatTemps = false;

	// Lightweight tracker for contiguous invariant-XMM fill self-loops (e.g. qt_memfill32_sse2).
	private fillLoopBroken = false;
	private readonly fillStores: XmmFillStore[] = [];
	private fillAdvance: XmmFillAdvance | null = null;
	private fillCopyReg: { dstReg: number; srcReg: number; idx: number } | null = null;
	private fillCmp: XmmFillCmp | null = null;
	private fillBranchCc = -1;
	private fillStepOk = false;

	private readonly insns: EmittedInsn[] = [];
	private isSelfLoop = false;
	private staticTarget = -1;
	private staticFallthrough = -1;
	private terminated = false;

	constructor(mem: GuestMemory, startEip: number) {
		this.mem = mem;
		this.startEip = startEip >>> 0;
		this.eip = this.startEip;
		this.u8 = mem.u8;
		this.memLen = this.u8.byteLength;
	}

	private readReg(r: number): string {
		this.readMask |= 1 << r;
		return `r${r}`;
	}

	private writeReg(r: number): string {
		this.writeMask |= 1 << r;
		return `r${r}`;
	}

	private touchReg(r: number): string {
		this.readMask |= 1 << r;
		this.writeMask |= 1 << r;
		return `r${r}`;
	}

	private getReg8Expr(idx: number): string {
		if (idx < 4) return `(${this.readReg(idx)} & 255)`;
		return `((${this.readReg(idx - 4)} >>> 8) & 255)`;
	}

	private setReg8Stmt(idx: number, valExpr: string): string {
		if (idx < 4) {
			const r = this.touchReg(idx);
			return `${r} = (${r} & -256) | ((${valExpr}) & 255);`;
		}
		const r = this.touchReg(idx - 4);
		return `${r} = (${r} & -65281) | (((${valExpr}) & 255) << 8);`;
	}

	private getReg16Expr(idx: number): string {
		return `(${this.readReg(idx)} & 65535)`;
	}

	private setReg16Stmt(idx: number, valExpr: string): string {
		const r = this.touchReg(idx);
		return `${r} = (${r} & -65536) | ((${valExpr}) & 65535);`;
	}

	private canFetch(bytes: number): boolean {
		const p = this.eip;
		if (p + bytes <= this.memLen) return true;
		return this.mem.isMapped(p, bytes);
	}

	private fetchU8(): number {
		const p = this.eip;
		this.eip = (p + 1) >>> 0;
		return p < this.memLen ? this.u8[p] : this.mem.readU8(p);
	}

	private fetchI8(): number {
		return (this.fetchU8() << 24) >> 24;
	}

	private fetchU16(): number {
		const b0 = this.fetchU8();
		const b1 = this.fetchU8();
		return b0 | (b1 << 8);
	}

	private fetchU32(): number {
		const b0 = this.fetchU8();
		const b1 = this.fetchU8();
		const b2 = this.fetchU8();
		const b3 = this.fetchU8();
		return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
	}

	private fetchI32(): number {
		return this.fetchU32() | 0;
	}

	private decodeModRm(useFs: boolean): DecodedModRm | null {
		if (!this.canFetch(1)) return null;
		const byte = this.fetchU8();
		const mod = (byte >>> 6) & 3;
		const reg = (byte >>> 3) & 7;
		const rm = byte & 7;

		if (mod === 3) {
			return { mod, reg, rm, isMem: false, addrExpr: '' };
		}

		const parts: string[] = [];
		let simpleBase: number | undefined;
		let simpleDisp = 0;
		let isSimple = !useFs;
		if (rm === 4) {
			if (!this.canFetch(1)) return null;
			const sib = this.fetchU8();
			const scale = (sib >>> 6) & 3;
			const index = (sib >>> 3) & 7;
			const base = sib & 7;
			if (base === 5 && mod === 0) {
				if (!this.canFetch(4)) return null;
				const disp = this.fetchI32();
				if (disp !== 0) parts.push(`${disp}`);
				isSimple = false;
			} else {
				parts.push(this.readReg(base));
				simpleBase = base;
			}
			if (index !== 4) {
				const idxReg = this.readReg(index);
				parts.push(scale === 0 ? idxReg : `(${idxReg} << ${scale})`);
				isSimple = false;
			}
		} else if (mod === 0 && rm === 5) {
			if (!this.canFetch(4)) return null;
			const disp = this.fetchI32();
			if (disp !== 0) parts.push(`${disp}`);
			isSimple = false;
		} else {
			parts.push(this.readReg(rm));
			simpleBase = rm;
		}

		if (mod === 1) {
			if (!this.canFetch(1)) return null;
			const disp = this.fetchI8();
			if (disp !== 0) parts.push(`${disp}`);
			simpleDisp = disp;
		} else if (mod === 2) {
			if (!this.canFetch(4)) return null;
			const disp = this.fetchI32();
			if (disp !== 0) parts.push(`${disp}`);
			simpleDisp = disp;
		}

		if (useFs) {
			this.usesFs = true;
			parts.push('fsBase');
		}

		const addrExpr = parts.length === 0 ? '0' : `((${parts.join(' + ')}) >>> 0)`;
		return isSimple && simpleBase !== undefined
			? { mod, reg, rm, isMem: true, addrExpr, simpleBase, simpleDisp }
			: { mod, reg, rm, isMem: true, addrExpr };
	}

	private readMem8(addrVar: string): string {
		this.usesMem = true;
		return `(${addrVar} < memLen ? u8[${addrVar}] : mem.readU8(${addrVar}))`;
	}

	private readMem16(addrVar: string): string {
		this.usesMem = true;
		return `(${addrVar} + 2 <= memLen ? ((${addrVar} & 1) === 0 ? u16[${addrVar} >>> 1] : view.getUint16(${addrVar}, true)) : mem.readU16(${addrVar}))`;
	}

	private readMem32(addrVar: string): string {
		this.usesMem = true;
		return `(${addrVar} + 4 <= memLen ? ((${addrVar} & 3) === 0 ? (u32[${addrVar} >>> 2] | 0) : view.getInt32(${addrVar}, true)) : (mem.readU32(${addrVar}) | 0))`;
	}

	private writeMem8(addrVar: string, valExpr: string): string {
		this.usesMem = true;
		return `if (${addrVar} < memLen) u8[${addrVar}] = (${valExpr}) & 255; else mem.writeU8(${addrVar}, ${valExpr});`;
	}

	private writeMem16(addrVar: string, valExpr: string): string {
		this.usesMem = true;
		return `if (${addrVar} + 2 <= memLen) { if ((${addrVar} & 1) === 0) u16[${addrVar} >>> 1] = (${valExpr}) & 65535; else view.setUint16(${addrVar}, (${valExpr}) & 65535, true); } else mem.writeU16(${addrVar}, ${valExpr});`;
	}

	private writeMem32(addrVar: string, valExpr: string): string {
		this.usesMem = true;
		return `if (${addrVar} + 4 <= memLen) { if ((${addrVar} & 3) === 0) u32[${addrVar} >>> 2] = (${valExpr}) >>> 0; else view.setUint32(${addrVar}, (${valExpr}) >>> 0, true); } else mem.writeU32(${addrVar}, (${valExpr}) >>> 0);`;
	}

	private readMemF32(addrVar: string): string {
		this.usesMem = true;
		return `(${addrVar} + 4 <= memLen ? view.getFloat32(${addrVar}, true) : mem.readF32(${addrVar}))`;
	}

	private writeMemF32(addrVar: string, valExpr: string): string {
		this.usesMem = true;
		return `if (${addrVar} + 4 <= memLen) view.setFloat32(${addrVar}, ${valExpr}, true); else mem.writeF32(${addrVar}, ${valExpr});`;
	}

	private readMemF64(addrVar: string): string {
		this.usesMem = true;
		return `(${addrVar} + 8 <= memLen ? view.getFloat64(${addrVar}, true) : mem.readF64(${addrVar}))`;
	}

	private writeMemF64(addrVar: string, valExpr: string): string {
		this.usesMem = true;
		return `if (${addrVar} + 8 <= memLen) view.setFloat64(${addrVar}, ${valExpr}, true); else mem.writeF64(${addrVar}, ${valExpr});`;
	}

	private readMm64ToTemps(m: DecodedModRm, loVar: string, hiVar: string): string {
		if (m.isMem) {
			this.usesMem = true;
			return `a = ${m.addrExpr}; if (a + 8 <= memLen) { if ((a & 3) === 0) { ${loVar} = u32[a >>> 2]; ${hiVar} = u32[(a >>> 2) + 1]; } else { ${loVar} = view.getUint32(a, true); ${hiVar} = view.getUint32(a + 4, true); } } else { ${loVar} = mem.readU32(a); ${hiVar} = mem.readU32((a + 4) >>> 0); }`;
		}
		const src = m.rm * 2;
		return `${loVar} = mm[${src}]; ${hiVar} = mm[${src + 1}];`;
	}

	private writeMm64FromExprs(m: DecodedModRm, loExpr: string, hiExpr: string): string {
		if (m.isMem) {
			this.usesMem = true;
			return `a = ${m.addrExpr}; if (a + 8 <= memLen) { if ((a & 3) === 0) { u32[a >>> 2] = (${loExpr}) >>> 0; u32[(a >>> 2) + 1] = (${hiExpr}) >>> 0; } else { view.setUint32(a, (${loExpr}) >>> 0, true); view.setUint32(a + 4, (${hiExpr}) >>> 0, true); } } else { mem.writeU32(a, (${loExpr}) >>> 0); mem.writeU32((a + 4) >>> 0, (${hiExpr}) >>> 0); }`;
		}
		const dst = m.rm * 2;
		return `mm[${dst}] = (${loExpr}) >>> 0; mm[${dst + 1}] = (${hiExpr}) >>> 0;`;
	}

	private readXmm128ToTemps(m: DecodedModRm): string {
		this.usesXmm = true;
		if (m.isMem) {
			this.usesMem = true;
			return `a = ${m.addrExpr}; if (a + 16 <= memLen) { if ((a & 3) === 0) { const qi = a >>> 2; x0 = u32[qi]; x1 = u32[qi + 1]; x2 = u32[qi + 2]; x3 = u32[qi + 3]; } else { x0 = view.getUint32(a, true); x1 = view.getUint32(a + 4, true); x2 = view.getUint32(a + 8, true); x3 = view.getUint32(a + 12, true); } } else { x0 = mem.readU32(a); x1 = mem.readU32((a + 4) >>> 0); x2 = mem.readU32((a + 8) >>> 0); x3 = mem.readU32((a + 12) >>> 0); }`;
		}
		const src = m.rm * 4;
		return `x0 = xmm[${src}]; x1 = xmm[${src + 1}]; x2 = xmm[${src + 2}]; x3 = xmm[${src + 3}];`;
	}

	private readXmmF32ToVars(m: DecodedModRm): string {
		this.usesXmmF = true;
		if (m.isMem) {
			this.usesMem = true;
			return `let b0 = 0, b1 = 0, b2 = 0, b3 = 0; a = ${m.addrExpr}; if (a + 16 <= memLen) { if ((a & 3) === 0) { const qi = a >>> 2; FU[0] = u32[qi]; FU[1] = u32[qi + 1]; FU[2] = u32[qi + 2]; FU[3] = u32[qi + 3]; b0 = FF[0]; b1 = FF[1]; b2 = FF[2]; b3 = FF[3]; } else { b0 = view.getFloat32(a, true); b1 = view.getFloat32(a + 4, true); b2 = view.getFloat32(a + 8, true); b3 = view.getFloat32(a + 12, true); } } else { b0 = mem.readF32(a); b1 = mem.readF32((a + 4) >>> 0); b2 = mem.readF32((a + 8) >>> 0); b3 = mem.readF32((a + 12) >>> 0); }`;
		}
		const src = m.rm * 4;
		return `const b0 = xf32[${src}], b1 = xf32[${src + 1}], b2 = xf32[${src + 2}], b3 = xf32[${src + 3}];`;
	}

	private readXmmF64ToTemps(m: DecodedModRm): string {
		this.usesXmmF = true;
		this.usesFloatTemps = true;
		if (m.isMem) {
			this.usesMem = true;
			return `a = ${m.addrExpr}; if (a + 16 <= memLen) { if ((a & 3) === 0) { const qi = a >>> 2; FU[0] = u32[qi]; FU[1] = u32[qi + 1]; FU[2] = u32[qi + 2]; FU[3] = u32[qi + 3]; fa = FD[0]; fb = FD[1]; } else { fa = view.getFloat64(a, true); fb = view.getFloat64(a + 8, true); } } else { fa = mem.readF64(a); fb = mem.readF64((a + 8) >>> 0); }`;
		}
		const src = m.rm * 2;
		return `fa = xf64[${src}]; fb = xf64[${src + 1}];`;
	}

	private writeXmm128FromReg(m: DecodedModRm, srcReg: number): string {
		this.usesXmm = true;
		const src = srcReg * 4;
		if (m.isMem) {
			this.usesMem = true;
			return `a = ${m.addrExpr}; if (a + 16 <= memLen) { if ((a & 3) === 0) { const qi = a >>> 2; u32[qi] = xmm[${src}]; u32[qi + 1] = xmm[${src + 1}]; u32[qi + 2] = xmm[${src + 2}]; u32[qi + 3] = xmm[${src + 3}]; } else { view.setUint32(a, xmm[${src}], true); view.setUint32(a + 4, xmm[${src + 1}], true); view.setUint32(a + 8, xmm[${src + 2}], true); view.setUint32(a + 12, xmm[${src + 3}], true); } } else { mem.writeU32(a, xmm[${src}]); mem.writeU32((a + 4) >>> 0, xmm[${src + 1}]); mem.writeU32((a + 8) >>> 0, xmm[${src + 2}]); mem.writeU32((a + 12) >>> 0, xmm[${src + 3}]); }`;
		}
		const dst = m.rm * 4;
		if (dst === src) return '';
		return `xmm[${dst}] = xmm[${src}]; xmm[${dst + 1}] = xmm[${src + 1}]; xmm[${dst + 2}] = xmm[${src + 2}]; xmm[${dst + 3}] = xmm[${src + 3}];`;
	}

	private emitMul32x32ToU32Pair(aExpr: string, bExpr: string, dstLo: string, dstHi: string): string {
		return `ua = ${aExpr}; ub = ${bExpr}; { const aL = ua & 65535, aH = ua >>> 16, bL = ub & 65535, bH = ub >>> 16, p0 = aL * bL, p1 = aL * bH, p2 = aH * bL, p3 = aH * bH, md = (p0 >>> 16) + (p1 & 65535) + (p2 & 65535); ${dstLo} = ((p0 & 65535) | ((md & 65535) << 16)) >>> 0; ${dstHi} = (p3 + (p1 >>> 16) + (p2 >>> 16) + (md >>> 16)) >>> 0; }`;
	}

	private emitShiftQ64(arr: string, base: number, dir: 'r' | 'l', imm: number): string {
		if (imm >= 64) {
			return `${arr}[${base}] = 0; ${arr}[${base + 1}] = 0;`;
		}
		if (imm >= 32) {
			if (dir === 'r') return `${arr}[${base}] = ${arr}[${base + 1}] >>> ${imm - 32}; ${arr}[${base + 1}] = 0;`;
			return `${arr}[${base + 1}] = (${arr}[${base}] << ${imm - 32}) >>> 0; ${arr}[${base}] = 0;`;
		}
		if (imm > 0) {
			if (dir === 'r') {
				return `ua = ${arr}[${base}]; ub = ${arr}[${base + 1}]; ${arr}[${base}] = ((ua >>> ${imm}) | (ub << ${32 - imm})) >>> 0; ${arr}[${base + 1}] = ub >>> ${imm};`;
			}
			return `ua = ${arr}[${base}]; ub = ${arr}[${base + 1}]; ${arr}[${base}] = (ua << ${imm}) >>> 0; ${arr}[${base + 1}] = ((ub << ${imm}) | (ua >>> ${32 - imm})) >>> 0;`;
		}
		return '';
	}

	private readRm(m: DecodedModRm, bits: 8 | 16 | 32, addrVar = 'a'): string {
		if (m.isMem) {
			if (bits === 8) return this.readMem8(addrVar);
			if (bits === 16) return this.readMem16(addrVar);
			return this.readMem32(addrVar);
		}
		if (bits === 8) return this.getReg8Expr(m.rm);
		if (bits === 16) return this.getReg16Expr(m.rm);
		return this.readReg(m.rm);
	}

	private writeRm(m: DecodedModRm, bits: 8 | 16 | 32, valExpr: string, addrVar = 'a'): string {
		if (m.isMem) {
			if (bits === 8) return this.writeMem8(addrVar, valExpr);
			if (bits === 16) return this.writeMem16(addrVar, valExpr);
			return this.writeMem32(addrVar, valExpr);
		}
		if (bits === 8) return this.setReg8Stmt(m.rm, valExpr);
		if (bits === 16) return this.setReg16Stmt(m.rm, valExpr);
		return `${this.writeReg(m.rm)} = (${valExpr}) | 0;`;
	}

	private emitCondExpr(cc: number): string {
		this.usesFlags = true;
		switch (cc & 0xf) {
			case 0x0: return '((ef & 2048) !== 0)'; // O
			case 0x1: return '((ef & 2048) === 0)'; // NO
			case 0x2: return '((ef & 1) !== 0)'; // B/C
			case 0x3: return '((ef & 1) === 0)'; // AE/NC
			case 0x4: return '((ef & 64) !== 0)'; // E/Z
			case 0x5: return '((ef & 64) === 0)'; // NE/NZ
			case 0x6: return '((ef & 65) !== 0)'; // BE
			case 0x7: return '((ef & 65) === 0)'; // A
			case 0x8: return '((ef & 128) !== 0)'; // S
			case 0x9: return '((ef & 128) === 0)'; // NS
			case 0xa: return '((ef & 4) !== 0)'; // P
			case 0xb: return '((ef & 4) === 0)'; // NP
			case 0xc: return '(((ef & 128) !== 0) !== ((ef & 2048) !== 0))'; // L
			case 0xd: return '(((ef & 128) !== 0) === ((ef & 2048) !== 0))'; // GE
			case 0xe: return '((ef & 64) !== 0 || (((ef & 128) !== 0) !== ((ef & 2048) !== 0)))'; // LE
			case 0xf: return '((ef & 64) === 0 && (((ef & 128) !== 0) === ((ef & 2048) !== 0)))'; // G
			default: return 'false';
		}
	}

	private emitAluInsn(
		aluIdx: number,
		lhsExpr: string,
		rhsExpr: string,
		bits: 8 | 16 | 32,
		prefixCode: string,
		writeResult: (resVar: string) => string,
	): EmittedInsn {
		this.usesFlags = true;
		this.writesFlags = true;
		const op = aluIdx & 7;
		const readsCf = op === 2 || op === 3;
		const isCmp = op === 7;

		if (bits === 32) {
			if (op === 0 || op === 2) { // ADD / ADC
				const carry = op === 2 ? ' + (ef & 1)' : '';
				const body = `${prefixCode}ua = (${lhsExpr}) >>> 0; ub = (${rhsExpr}) >>> 0; f = ua + ub${carry}; t = f | 0;${isCmp ? '' : ' ' + writeResult('t')}`;
				const flagCode = `ef = (ef & -2262) | (f > 4294967295 ? 1 : 0) | (((~(ua ^ ub) & (ua ^ t)) >>> 31) << 11) | ((ua ^ ub ^ t) & 16) | (t === 0 ? 64 : 0) | ((t >>> 31) << 7) | (P[t & 255] << 2);`;
				return { body, flagCode, readsFlags: readsCf, writesAllArith: true };
			}
			if (op === 5 || op === 3 || op === 7) { // SUB / SBB / CMP
				const borrow = op === 3 ? ' - (ef & 1)' : '';
				const body = `${prefixCode}ua = (${lhsExpr}) >>> 0; ub = (${rhsExpr}) >>> 0; f = ua - ub${borrow}; t = f | 0;${isCmp ? '' : ' ' + writeResult('t')}`;
				const flagCode = `ef = (ef & -2262) | (f < 0 ? 1 : 0) | ((((ua ^ ub) & (ua ^ t)) >>> 31) << 11) | ((ua ^ ub ^ t) & 16) | (t === 0 ? 64 : 0) | ((t >>> 31) << 7) | (P[t & 255] << 2);`;
				return { body, flagCode, readsFlags: readsCf, writesAllArith: true };
			}
			// OR (1), AND (4), XOR (6)
			const sym = op === 1 ? '|' : op === 4 ? '&' : '^';
			const body = `${prefixCode}t = ((${lhsExpr}) ${sym} (${rhsExpr})) | 0; ${writeResult('t')}`;
			const flagCode = `ef = (ef & -2262) | (t === 0 ? 64 : 0) | ((t >>> 31) << 7) | (P[t & 255] << 2);`;
			return { body, flagCode, readsFlags: false, writesAllArith: true };
		}

		const mask = bits === 8 ? 255 : 65535;
		const signShift = bits === 8 ? 7 : 15;
		const sfExpr = bits === 8 ? '(t & 128)' : '((t >>> 8) & 128)';

		if (op === 0 || op === 2) { // ADD / ADC
			const carry = op === 2 ? ' + (ef & 1)' : '';
			const body = `${prefixCode}ua = (${lhsExpr}) & ${mask}; ub = (${rhsExpr}) & ${mask}; f = ua + ub${carry}; t = f & ${mask};${isCmp ? '' : ' ' + writeResult('t')}`;
			const flagCode = `ef = (ef & -2262) | (f > ${mask} ? 1 : 0) | ((((~(ua ^ ub) & (ua ^ t)) >>> ${signShift}) & 1) << 11) | ((ua ^ ub ^ t) & 16) | (t === 0 ? 64 : 0) | ${sfExpr} | (P[t & 255] << 2);`;
			return { body, flagCode, readsFlags: readsCf, writesAllArith: true };
		}
		if (op === 5 || op === 3 || op === 7) { // SUB / SBB / CMP
			const borrow = op === 3 ? ' - (ef & 1)' : '';
			const body = `${prefixCode}ua = (${lhsExpr}) & ${mask}; ub = (${rhsExpr}) & ${mask}; f = ua - ub${borrow}; t = f & ${mask};${isCmp ? '' : ' ' + writeResult('t')}`;
			const flagCode = `ef = (ef & -2262) | (f < 0 ? 1 : 0) | (((((ua ^ ub) & (ua ^ t)) >>> ${signShift}) & 1) << 11) | ((ua ^ ub ^ t) & 16) | (t === 0 ? 64 : 0) | ${sfExpr} | (P[t & 255] << 2);`;
			return { body, flagCode, readsFlags: readsCf, writesAllArith: true };
		}
		const sym = op === 1 ? '|' : op === 4 ? '&' : '^';
		const body = `${prefixCode}t = ((${lhsExpr}) ${sym} (${rhsExpr})) & ${mask}; ${writeResult('t')}`;
		const flagCode = `ef = (ef & -2262) | (t === 0 ? 64 : 0) | ${sfExpr} | (P[t & 255] << 2);`;
		return { body, flagCode, readsFlags: false, writesAllArith: true };
	}

	private emitTestInsn(lhsExpr: string, rhsExpr: string, bits: 8 | 16 | 32, prefixCode: string): EmittedInsn {
		this.usesFlags = true;
		this.writesFlags = true;
		if (bits === 32) {
			return {
				body: `${prefixCode}t = ((${lhsExpr}) & (${rhsExpr})) | 0;`,
				flagCode: `ef = (ef & -2262) | (t === 0 ? 64 : 0) | ((t >>> 31) << 7) | (P[t & 255] << 2);`,
				readsFlags: false,
				writesAllArith: true,
			};
		}
		const mask = bits === 8 ? 255 : 65535;
		const sfExpr = bits === 8 ? '(t & 128)' : '((t >>> 8) & 128)';
		return {
			body: `${prefixCode}t = ((${lhsExpr}) & (${rhsExpr})) & ${mask};`,
			flagCode: `ef = (ef & -2262) | (t === 0 ? 64 : 0) | ${sfExpr} | (P[t & 255] << 2);`,
			readsFlags: false,
			writesAllArith: true,
		};
	}

	private emitIncDecInsn(
		isDec: boolean,
		valExpr: string,
		bits: 8 | 16 | 32,
		prefixCode: string,
		writeResult: (resVar: string) => string,
	): EmittedInsn {
		this.usesFlags = true;
		this.writesFlags = true;
		if (bits === 32) {
			const body = isDec
				? `${prefixCode}ua = (${valExpr}) >>> 0; t = (ua - 1) | 0; ${writeResult('t')}`
				: `${prefixCode}ua = (${valExpr}) >>> 0; t = (ua + 1) | 0; ${writeResult('t')}`;
			const ofExpr = isDec
				? '((((ua ^ 1) & (ua ^ t)) >>> 31) << 11)'
				: '(((~(ua ^ 1) & (ua ^ t)) >>> 31) << 11)';
			// -2261 preserves CF (bit 0) and clears PF, AF, ZF, SF, OF
			const flagCode = `ef = (ef & -2261) | ${ofExpr} | ((ua ^ 1 ^ t) & 16) | (t === 0 ? 64 : 0) | ((t >>> 31) << 7) | (P[t & 255] << 2);`;
			return { body, flagCode, readsFlags: true, writesAllArith: false };
		}
		const mask = bits === 8 ? 255 : 65535;
		const signShift = bits === 8 ? 7 : 15;
		const sfExpr = bits === 8 ? '(t & 128)' : '((t >>> 8) & 128)';
		const body = isDec
			? `${prefixCode}ua = (${valExpr}) & ${mask}; t = (ua - 1) & ${mask}; ${writeResult('t')}`
			: `${prefixCode}ua = (${valExpr}) & ${mask}; t = (ua + 1) & ${mask}; ${writeResult('t')}`;
		const ofExpr = isDec
			? `(((((ua ^ 1) & (ua ^ t)) >>> ${signShift}) & 1) << 11)`
			: `((((~(ua ^ 1) & (ua ^ t)) >>> ${signShift}) & 1) << 11)`;
		const flagCode = `ef = (ef & -2261) | ${ofExpr} | ((ua ^ 1 ^ t) & 16) | (t === 0 ? 64 : 0) | ${sfExpr} | (P[t & 255] << 2);`;
		return { body, flagCode, readsFlags: true, writesAllArith: false };
	}

	private emitShiftInsn(
		shiftOp: number,
		m: DecodedModRm,
		countExpr: string,
		bits: 8 | 16 | 32,
	): EmittedInsn | null {
		// Support ROL (0), ROR (1), SHL/SAL (4,6), SHR (5), SAR (7)
		if (shiftOp === 2 || shiftOp === 3) return null; // RCL/RCR rare: fall back
		this.usesFlags = true;
		this.writesFlags = true;
		const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
		const mask = bits === 8 ? 255 : bits === 16 ? 65535 : -1;
		const sign = bits === 8 ? 128 : bits === 16 ? 32768 : -2147483648;
		const signU = bits === 8 ? 128 : bits === 16 ? 32768 : 2147483648;
		const readVal = this.readRm(m, bits);
		const uInit = bits === 32 ? `ua = (${readVal}) >>> 0;` : `ua = (${readVal}) & ${mask};`;
		const writeVal = this.writeRm(m, bits, 't');
		const zspCode = bits === 32
			? `ef = (ef & -197) | (t === 0 ? 64 : 0) | ((t >>> 31) << 7) | (P[t & 255] << 2);`
			: bits === 16
				? `ef = (ef & -197) | (t === 0 ? 64 : 0) | ((t >>> 8) & 128) | (P[t & 255] << 2);`
				: `ef = (ef & -197) | (t === 0 ? 64 : 0) | (t & 128) | (P[t & 255] << 2);`;

		let core = '';
		switch (shiftOp) {
			case 0: { // ROL
				const cMod = bits === 32 ? 'ub' : `(ub % ${bits})`;
				const rot = bits === 32
					? `t = ((ua << ub) | (ua >>> (32 - ub))) | 0;`
					: `f = ${cMod}; t = f === 0 ? ua : (((ua << f) | (ua >>> (${bits} - f))) & ${mask});`;
				core = `${rot} ef = (ef & -2) | (t & 1); if (ub === 1) ef = (ef & -2049) | ((((t & ${sign}) !== 0) !== ((t & 1) !== 0)) ? 2048 : 0); ${writeVal}`;
				break;
			}
			case 1: { // ROR
				const cMod = bits === 32 ? 'ub' : `(ub % ${bits})`;
				const rot = bits === 32
					? `t = ((ua >>> ub) | (ua << (32 - ub))) | 0;`
					: `f = ${cMod}; t = f === 0 ? ua : (((ua >>> f) | (ua << (${bits} - f))) & ${mask});`;
				core = `${rot} ef = (ef & -2) | ((t & ${sign}) !== 0 ? 1 : 0); if (ub === 1) ef = (ef & -2049) | ((((t & ${sign}) !== 0) !== ((t & ${signU >>> 1}) !== 0)) ? 2048 : 0); ${writeVal}`;
				break;
			}
			case 4:
			case 6: { // SHL / SAL
				if (bits === 32) {
					core = `ef = (ef & -2) | ((ua >>> (32 - ub)) & 1); t = (ua << ub) | 0; if (ub === 1) ef = (ef & -2049) | ((((t & -2147483648) !== 0) !== ((ef & 1) !== 0)) ? 2048 : 0); ${zspCode} ${writeVal}`;
				} else {
					core = `if (ub > ${bits}) { t = 0; ef &= -2; } else { ef = (ef & -2) | ((ua >>> (${bits} - ub)) & 1); t = (ua << ub) & ${mask}; } if (ub === 1) ef = (ef & -2049) | ((((t & ${sign}) !== 0) !== ((ef & 1) !== 0)) ? 2048 : 0); ${zspCode} ${writeVal}`;
				}
				break;
			}
			case 5: { // SHR
				if (bits === 32) {
					core = `ef = (ef & -2) | ((ua >>> (ub - 1)) & 1); t = (ua >>> ub) | 0; if (ub === 1) ef = (ef & -2049) | ((ua & -2147483648) !== 0 ? 2048 : 0); ${zspCode} ${writeVal}`;
				} else {
					core = `if (ub > ${bits}) { t = 0; ef &= -2; } else { ef = (ef & -2) | ((ua >>> (ub - 1)) & 1); t = ua >>> ub; } if (ub === 1) ef = (ef & -2049) | ((ua & ${sign}) !== 0 ? 2048 : 0); ${zspCode} ${writeVal}`;
				}
				break;
			}
			case 7: { // SAR
				const sExpr = bits === 8 ? '((ua << 24) >> 24)' : bits === 16 ? '((ua << 16) >> 16)' : '(ua | 0)';
				if (bits === 32) {
					core = `f = ${sExpr}; ef = (ef & -2) | ((f >> (ub - 1)) & 1); t = f >> ub; if (ub === 1) ef &= -2049; ${zspCode} ${writeVal}`;
				} else {
					core = `f = ${sExpr}; if (ub >= ${bits}) { t = f < 0 ? ${mask} : 0; ef = (ef & -2) | (f < 0 ? 1 : 0); } else { ef = (ef & -2) | ((f >> (ub - 1)) & 1); t = (f >> ub) & ${mask}; } if (ub === 1) ef &= -2049; ${zspCode} ${writeVal}`;
				}
				break;
			}
			default:
				return null;
		}

		const body = `${prefix}ub = (${countExpr}) & 31; if (ub !== 0) { ${uInit} ${core} }`;
		return { body, flagCode: '', readsFlags: true, writesAllArith: false };
	}

	private emitPush32(valExpr: string): string {
		const sp = this.touchReg(4);
		return `t = (${valExpr}) | 0; ${sp} = (${sp} - 4) | 0; a = ${sp} >>> 0; ${this.writeMem32('a', 't')}`;
	}

	private emitPush16(valExpr: string): string {
		const sp = this.touchReg(4);
		return `t = (${valExpr}) & 65535; ${sp} = (${sp} - 2) | 0; a = ${sp} >>> 0; ${this.writeMem16('a', 't')}`;
	}

	private emitPop32(dstStmt: (valVar: string) => string): string {
		const sp = this.touchReg(4);
		return `a = ${sp} >>> 0; t = ${this.readMem32('a')}; ${sp} = (${sp} + 4) | 0; ${dstStmt('t')}`;
	}

	private emitPop16(dstStmt: (valVar: string) => string): string {
		const sp = this.touchReg(4);
		return `a = ${sp} >>> 0; t = ${this.readMem16('a')}; ${sp} = (${sp} + 2) | 0; ${dstStmt('t')}`;
	}

	private emitExitWithEip(nextEipExpr: string): string {
		return `nextEip = (${nextEipExpr}) >>> 0;`;
	}

	private decodeOne(): boolean {
		const insnEip = this.eip;
		if (insnEip >= HLE_THUNK_BASE && insnEip < HLE_THUNK_LIMIT) return false;
		if (insnEip === CALLBACK_RETURN_SENTINEL) return false;
		if (!this.canFetch(1)) return false;

		let useFs = false;
		let op16 = false;
		let rep: 0 | 0xf2 | 0xf3 = 0;
		let op = this.fetchU8();
		let prefixCount = 0;

		while (prefixCount < 8) {
			if (op === 0x64) {
				useFs = true;
			} else if (op === 0x66) {
				op16 = true;
			} else if (op === 0xf2 || op === 0xf3) {
				rep = op;
			} else if (op === 0xf0 || op === 0x26 || op === 0x2e || op === 0x36 || op === 0x3e || op === 0x65) {
				// Ignored legacy prefixes
			} else {
				break;
			}
			prefixCount++;
			if (!this.canFetch(1)) {
				this.eip = insnEip;
				return false;
			}
			op = this.fetchU8();
		}

		// Standard ALU block 0x00..0x3D (ADD, OR, ADC, SBB, AND, SUB, XOR, CMP)
		if ((op & 0xc0) === 0x00 && (op & 7) <= 5) {
			const aluIdx = (op >>> 3) & 7;
			const form = op & 7;
			if (form === 0) {
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push(this.emitAluInsn(aluIdx, this.readRm(m, 8), this.getReg8Expr(m.reg), 8, prefix, (v) => this.writeRm(m, 8, v)));
				return true;
			}
			if (form === 1) {
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const bits: 16 | 32 = op16 ? 16 : 32;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const rhs = op16 ? this.getReg16Expr(m.reg) : this.readReg(m.reg);
				this.insns.push(this.emitAluInsn(aluIdx, this.readRm(m, bits), rhs, bits, prefix, (v) => this.writeRm(m, bits, v)));
				if (!op16 && aluIdx === 7 && !m.isMem && !this.fillCmp) {
					this.fillCmp = { lhsReg: m.rm, rhsReg: m.reg, idx: this.insns.length - 1 };
					this.fillStepOk = true;
				}
				return true;
			}
			if (form === 2) {
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push(this.emitAluInsn(aluIdx, this.getReg8Expr(m.reg), this.readRm(m, 8), 8, prefix, (v) => this.setReg8Stmt(m.reg, v)));
				return true;
			}
			if (form === 3) {
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const bits: 16 | 32 = op16 ? 16 : 32;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const lhs = op16 ? this.getReg16Expr(m.reg) : this.readReg(m.reg);
				const writeDst = op16 ? (v: string) => this.setReg16Stmt(m.reg, v) : (v: string) => `${this.writeReg(m.reg)} = ${v};`;
				this.insns.push(this.emitAluInsn(aluIdx, lhs, this.readRm(m, bits), bits, prefix, writeDst));
				if (!op16 && aluIdx === 7 && !m.isMem && !this.fillCmp) {
					this.fillCmp = { lhsReg: m.reg, rhsReg: m.rm, idx: this.insns.length - 1 };
					this.fillStepOk = true;
				}
				return true;
			}
			if (form === 4) {
				if (!this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				this.insns.push(this.emitAluInsn(aluIdx, this.getReg8Expr(0), `${imm}`, 8, '', (v) => this.setReg8Stmt(0, v)));
				return true;
			}
			if (form === 5) {
				if (op16) {
					if (!this.canFetch(2)) { this.eip = insnEip; return false; }
					const imm = this.fetchU16();
					this.insns.push(this.emitAluInsn(aluIdx, this.getReg16Expr(0), `${imm}`, 16, '', (v) => this.setReg16Stmt(0, v)));
				} else {
					if (!this.canFetch(4)) { this.eip = insnEip; return false; }
					const imm = this.fetchU32();
					this.insns.push(this.emitAluInsn(aluIdx, this.readReg(0), `${imm}`, 32, '', (v) => `${this.writeReg(0)} = ${v};`));
				}
				return true;
			}
		}

		// INC r32/r16 (0x40..0x47)
		if (op >= 0x40 && op <= 0x47) {
			const r = op & 7;
			if (op16) {
				this.insns.push(this.emitIncDecInsn(false, this.getReg16Expr(r), 16, '', (v) => this.setReg16Stmt(r, v)));
			} else {
				this.insns.push(this.emitIncDecInsn(false, this.readReg(r), 32, '', (v) => `${this.writeReg(r)} = ${v};`));
			}
			return true;
		}

		// DEC r32/r16 (0x48..0x4F)
		if (op >= 0x48 && op <= 0x4f) {
			const r = op & 7;
			if (op16) {
				this.insns.push(this.emitIncDecInsn(true, this.getReg16Expr(r), 16, '', (v) => this.setReg16Stmt(r, v)));
			} else {
				this.insns.push(this.emitIncDecInsn(true, this.readReg(r), 32, '', (v) => `${this.writeReg(r)} = ${v};`));
			}
			return true;
		}

		// PUSH r32/r16 (0x50..0x57)
		if (op >= 0x50 && op <= 0x57) {
			const r = op & 7;
			const body = op16 ? this.emitPush16(this.getReg16Expr(r)) : this.emitPush32(this.readReg(r));
			this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
			return true;
		}

		// POP r32/r16 (0x58..0x5F)
		if (op >= 0x58 && op <= 0x5f) {
			const r = op & 7;
			const body = op16
				? this.emitPop16((v) => this.setReg16Stmt(r, v))
				: this.emitPop32((v) => `${this.writeReg(r)} = ${v};`);
			this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
			return true;
		}

		// Jcc rel8 (0x70..0x7F)
		if (op >= 0x70 && op <= 0x7f) {
			if (!this.canFetch(1)) { this.eip = insnEip; return false; }
			const disp = this.fetchI8();
			const fallthrough = this.eip;
			const target = (fallthrough + disp) >>> 0;
			const cond = this.emitCondExpr(op & 0xf);
			this.staticTarget = target;
			this.staticFallthrough = fallthrough;
			if (target === this.startEip) {
				this.isSelfLoop = true;
				this.fillBranchCc = op & 0xf;
				this.fillStepOk = true;
			}
			this.insns.push({
				body: `nextEip = ${cond} ? ${target} : ${fallthrough};`,
				flagCode: '',
				readsFlags: true,
				writesAllArith: false,
			});
			this.terminated = true;
			return true;
		}

		// MOV r8, imm8 (0xB0..0xB7)
		if (op >= 0xb0 && op <= 0xb7) {
			if (!this.canFetch(1)) { this.eip = insnEip; return false; }
			const imm = this.fetchU8();
			this.insns.push({ body: this.setReg8Stmt(op & 7, `${imm}`), flagCode: '', readsFlags: false, writesAllArith: false });
			return true;
		}

		// MOV r32/16, imm32/16 (0xB8..0xBF)
		if (op >= 0xb8 && op <= 0xbf) {
			const r = op & 7;
			if (op16) {
				if (!this.canFetch(2)) { this.eip = insnEip; return false; }
				const imm = this.fetchU16();
				this.insns.push({ body: this.setReg16Stmt(r, `${imm}`), flagCode: '', readsFlags: false, writesAllArith: false });
			} else {
				if (!this.canFetch(4)) { this.eip = insnEip; return false; }
				const imm = this.fetchI32();
				this.insns.push({ body: `${this.writeReg(r)} = ${imm};`, flagCode: '', readsFlags: false, writesAllArith: false });
			}
			return true;
		}

		switch (op) {
			case 0x0f:
				return this.decodeTwoByte(insnEip, useFs, op16, rep);

			case 0xd9: { // x87 FPU: FLD/FST/FSTP m32fp, FLD1, FLDZ
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (m.isMem) {
					this.usesMem = true;
					this.usesFloatTemps = true;
					if (m.reg === 0) {
						this.insns.push({
							body: `a = ${m.addrExpr}; cpu.fpuPush(${this.readMemF32('a')});`,
							flagCode: '',
							readsFlags: false,
							writesAllArith: false,
						});
						return true;
					}
					if (m.reg === 2) {
						this.insns.push({
							body: `a = ${m.addrExpr}; ${this.writeMemF32('a', 'cpu.fpuGet(0)')}`,
							flagCode: '',
							readsFlags: false,
							writesAllArith: false,
						});
						return true;
					}
					if (m.reg === 3) {
						this.insns.push({
							body: `a = ${m.addrExpr}; fa = cpu.fpuPop(); ${this.writeMemF32('a', 'fa')}`,
							flagCode: '',
							readsFlags: false,
							writesAllArith: false,
						});
						return true;
					}
					this.eip = insnEip;
					return false;
				}
				const modrmByte = (m.mod << 6) | (m.reg << 3) | m.rm;
				if (modrmByte === 0xe8) { // FLD1
					this.insns.push({ body: 'cpu.fpuPush(1.0);', flagCode: '', readsFlags: false, writesAllArith: false });
					return true;
				}
				if (modrmByte === 0xee) { // FLDZ
					this.insns.push({ body: 'cpu.fpuPush(0.0);', flagCode: '', readsFlags: false, writesAllArith: false });
					return true;
				}
				this.eip = insnEip;
				return false;
			}

			case 0xdc: { // x87 FPU: FADD/FMUL/FSUB/FSUBR/FDIV/FDIVR m64fp
				const m = this.decodeModRm(useFs);
				if (!m || !m.isMem) { this.eip = insnEip; return false; }
				let expr: string | null = null;
				if (m.reg === 0) expr = 'fa + fb';
				else if (m.reg === 1) expr = 'fa * fb';
				else if (m.reg === 4) expr = 'fa - fb';
				else if (m.reg === 5) expr = 'fb - fa';
				else if (m.reg === 6) expr = 'fa / fb';
				else if (m.reg === 7) expr = 'fb / fa';
				if (!expr) { this.eip = insnEip; return false; }
				this.usesMem = true;
				this.usesFloatTemps = true;
				this.insns.push({
					body: `a = ${m.addrExpr}; fb = ${this.readMemF64('a')}; fa = cpu.fpuGet(0); cpu.fpuSet(0, ${expr});`,
					flagCode: '',
					readsFlags: false,
					writesAllArith: false,
				});
				return true;
			}

			case 0xdd: { // x87 FPU: FLD/FST/FSTP m64fp
				const m = this.decodeModRm(useFs);
				if (!m || !m.isMem) { this.eip = insnEip; return false; }
				this.usesMem = true;
				this.usesFloatTemps = true;
				if (m.reg === 0) {
					this.insns.push({
						body: `a = ${m.addrExpr}; cpu.fpuPush(${this.readMemF64('a')});`,
						flagCode: '',
						readsFlags: false,
						writesAllArith: false,
					});
					return true;
				}
				if (m.reg === 2) {
					this.insns.push({
						body: `a = ${m.addrExpr}; ${this.writeMemF64('a', 'cpu.fpuGet(0)')}`,
						flagCode: '',
						readsFlags: false,
						writesAllArith: false,
					});
					return true;
				}
				if (m.reg === 3) {
					this.insns.push({
						body: `a = ${m.addrExpr}; fa = cpu.fpuPop(); ${this.writeMemF64('a', 'fa')}`,
						flagCode: '',
						readsFlags: false,
						writesAllArith: false,
					});
					return true;
				}
				this.eip = insnEip;
				return false;
			}

			case 0x68: { // PUSH imm32/16
				if (op16) {
					if (!this.canFetch(2)) { this.eip = insnEip; return false; }
					const imm = this.fetchU16();
					this.insns.push({ body: this.emitPush16(`${imm}`), flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					if (!this.canFetch(4)) { this.eip = insnEip; return false; }
					const imm = this.fetchI32();
					this.insns.push({ body: this.emitPush32(`${imm}`), flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x69: { // IMUL r, r/m, imm32/16
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesFlags = true;
				this.writesFlags = true;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					if (!this.canFetch(2)) { this.eip = insnEip; return false; }
					const imm = (this.fetchU16() << 16) >> 16;
					const src = `(((${this.readRm(m, 16)}) << 16) >> 16)`;
					const body = `${prefix}f = ${src} * ${imm}; ${this.setReg16Stmt(m.reg, 'f')}`;
					const flagCode = `ef = (ef & -2050) | ((f < -32768 || f > 32767) ? 2049 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				} else {
					if (!this.canFetch(4)) { this.eip = insnEip; return false; }
					const imm = this.fetchI32();
					const body = `${prefix}ua = (${this.readRm(m, 32)}) | 0; t = Math.imul(ua, ${imm}); ${this.writeReg(m.reg)} = t;`;
					const flagCode = `ef = (ef & -2050) | ((ua * ${imm} !== t) ? 2049 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				}
				return true;
			}

			case 0x6a: { // PUSH imm8 (sign-extended)
				if (!this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchI8();
				const body = op16 ? this.emitPush16(`${imm & 0xffff}`) : this.emitPush32(`${imm}`);
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x6b: { // IMUL r, r/m, imm8
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchI8();
				this.usesFlags = true;
				this.writesFlags = true;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					const src = `(((${this.readRm(m, 16)}) << 16) >> 16)`;
					const body = `${prefix}f = ${src} * ${imm}; ${this.setReg16Stmt(m.reg, 'f')}`;
					const flagCode = `ef = (ef & -2050) | ((f < -32768 || f > 32767) ? 2049 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				} else {
					const body = `${prefix}ua = (${this.readRm(m, 32)}) | 0; t = Math.imul(ua, ${imm}); ${this.writeReg(m.reg)} = t;`;
					const flagCode = `ef = (ef & -2050) | ((ua * ${imm} !== t) ? 2049 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				}
				return true;
			}

			case 0x80:
			case 0x82: { // ALU r/m8, imm8
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push(this.emitAluInsn(m.reg, this.readRm(m, 8), `${imm}`, 8, prefix, (v) => this.writeRm(m, 8, v)));
				return true;
			}

			case 0x81: { // ALU r/m32/16, imm32/16
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					if (!this.canFetch(2)) { this.eip = insnEip; return false; }
					const imm = this.fetchU16();
					this.insns.push(this.emitAluInsn(m.reg, this.readRm(m, 16), `${imm}`, 16, prefix, (v) => this.writeRm(m, 16, v)));
				} else {
					if (!this.canFetch(4)) { this.eip = insnEip; return false; }
					const imm = this.fetchU32();
					this.insns.push(this.emitAluInsn(m.reg, this.readRm(m, 32), `${imm}`, 32, prefix, (v) => this.writeRm(m, 32, v)));
				}
				return true;
			}

			case 0x83: { // ALU r/m32/16, sign-ext imm8
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const signedImm = this.fetchI8();
				const imm = signedImm >>> 0;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					this.insns.push(this.emitAluInsn(m.reg, this.readRm(m, 16), `${imm & 0xffff}`, 16, prefix, (v) => this.writeRm(m, 16, v)));
				} else {
					this.insns.push(this.emitAluInsn(m.reg, this.readRm(m, 32), `${imm}`, 32, prefix, (v) => this.writeRm(m, 32, v)));
					if (m.reg === 0 && !m.isMem && signedImm > 0 && !this.fillAdvance) {
						this.fillAdvance = { dstReg: m.rm, baseReg: m.rm, stride: signedImm, idx: this.insns.length - 1 };
						this.fillStepOk = true;
					}
				}
				return true;
			}

			case 0x84: { // TEST r/m8, r8
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push(this.emitTestInsn(this.readRm(m, 8), this.getReg8Expr(m.reg), 8, prefix));
				return true;
			}

			case 0x85: { // TEST r/m32/16, r32/16
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					this.insns.push(this.emitTestInsn(this.readRm(m, 16), this.getReg16Expr(m.reg), 16, prefix));
				} else {
					this.insns.push(this.emitTestInsn(this.readRm(m, 32), this.readReg(m.reg), 32, prefix));
				}
				return true;
			}

			case 0x86: { // XCHG r/m8, r8
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const body = `${prefix}ua = ${this.readRm(m, 8)}; ub = ${this.getReg8Expr(m.reg)}; ${this.writeRm(m, 8, 'ub')} ${this.setReg8Stmt(m.reg, 'ua')}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x87: { // XCHG r/m32/16, r32/16
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					const body = `${prefix}ua = ${this.readRm(m, 16)}; ub = ${this.getReg16Expr(m.reg)}; ${this.writeRm(m, 16, 'ub')} ${this.setReg16Stmt(m.reg, 'ua')}`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					const body = `${prefix}ua = ${this.readRm(m, 32)}; ub = ${this.readReg(m.reg)}; ${this.writeRm(m, 32, 'ub')} ${this.writeReg(m.reg)} = ua | 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x88: { // MOV r/m8, r8
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push({ body: `${prefix}${this.writeRm(m, 8, this.getReg8Expr(m.reg))}`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x89: { // MOV r/m32/16, r32/16
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const body = op16
					? `${prefix}${this.writeRm(m, 16, this.getReg16Expr(m.reg))}`
					: `${prefix}${this.writeRm(m, 32, this.readReg(m.reg))}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				if (!op16 && !m.isMem && !this.fillCopyReg) {
					this.fillCopyReg = { dstReg: m.rm, srcReg: m.reg, idx: this.insns.length - 1 };
					this.fillStepOk = true;
				}
				return true;
			}

			case 0x8a: { // MOV r8, r/m8
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push({ body: `${prefix}${this.setReg8Stmt(m.reg, this.readRm(m, 8))}`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x8b: { // MOV r32/16, r/m32/16
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const body = op16
					? `${prefix}${this.setReg16Stmt(m.reg, this.readRm(m, 16))}`
					: `${prefix}${this.writeReg(m.reg)} = (${this.readRm(m, 32)}) | 0;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				if (!op16 && !m.isMem && !this.fillCopyReg) {
					this.fillCopyReg = { dstReg: m.reg, srcReg: m.rm, idx: this.insns.length - 1 };
					this.fillStepOk = true;
				}
				return true;
			}

			case 0x8d: { // LEA r32, m (ignores segBase & op16 matching cpu.ts)
				const m = this.decodeModRm(false);
				if (!m) { this.eip = insnEip; return false; }
				const expr = m.isMem ? `(${m.addrExpr}) | 0` : '0';
				this.insns.push({ body: `${this.writeReg(m.reg)} = ${expr};`, flagCode: '', readsFlags: false, writesAllArith: false });
				if (m.simpleBase !== undefined && m.simpleDisp !== undefined && m.simpleDisp > 0 && !this.fillAdvance) {
					this.fillAdvance = { dstReg: m.reg, baseReg: m.simpleBase, stride: m.simpleDisp, idx: this.insns.length - 1 };
					this.fillStepOk = true;
				}
				return true;
			}

			case 0x8f: { // POP r/m32/16 (decodeModRm before pop matching cpu.ts)
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const addrSave = m.isMem ? `ua = ${m.addrExpr}; ` : '';
				const body = op16
					? `${addrSave}${this.emitPop16((v) => this.writeRm(m, 16, v, 'ua'))}`
					: `${addrSave}${this.emitPop32((v) => this.writeRm(m, 32, v, 'ua'))}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x90: // NOP
			case 0x9b: // WAIT/FWAIT
			case 0xfa: // CLI
			case 0xfb: // STI
				this.insns.push({ body: '', flagCode: '', readsFlags: false, writesAllArith: false });
				return true;

			case 0x91: case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0x97: { // XCHG EAX, r
				const r = op & 7;
				if (op16) {
					const body = `t = ${this.getReg16Expr(0)}; ${this.setReg16Stmt(0, this.getReg16Expr(r))} ${this.setReg16Stmt(r, 't')}`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					const aReg = this.touchReg(0);
					const bReg = this.touchReg(r);
					this.insns.push({ body: `t = ${aReg}; ${aReg} = ${bReg}; ${bReg} = t;`, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x98: { // CWDE / CBW
				if (op16) {
					const body = `${this.setReg16Stmt(0, `((${this.readReg(0)} << 24) >> 24)`)}`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					const eax = this.touchReg(0);
					this.insns.push({ body: `${eax} = (${eax} << 16) >> 16;`, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x99: { // CDQ / CWD
				if (op16) {
					const body = this.setReg16Stmt(2, `((${this.readReg(0)} & 32768) !== 0 ? 65535 : 0)`);
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.insns.push({ body: `${this.writeReg(2)} = ${this.readReg(0)} >> 31;`, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x9c: { // PUSHFD / PUSHF
				this.usesFlags = true;
				const body = op16 ? this.emitPush16('ef') : this.emitPush32('ef');
				this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
				return true;
			}

			case 0x9d: { // POPFD / POPF
				this.usesFlags = true;
				this.writesFlags = true;
				const body = op16
					? this.emitPop16((v) => `ef = (ef & -65536) | (${v} & 3541) | 514;`)
					: this.emitPop32((v) => `ef = ((${v} & 2428373) | 514) | 0;`);
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: true });
				return true;
			}

			case 0x9e: { // SAHF
				this.usesFlags = true;
				this.writesFlags = true;
				const body = `ef = (ef & -214) | (${this.getReg8Expr(4)} & 213) | 2;`;
				this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
				return true;
			}

			case 0x9f: { // LAHF
				this.usesFlags = true;
				this.insns.push({ body: this.setReg8Stmt(4, '(ef & 213) | 2'), flagCode: '', readsFlags: true, writesAllArith: false });
				return true;
			}

			case 0xa0: { // MOV AL, [moffs32]
				if (!this.canFetch(4)) { this.eip = insnEip; return false; }
				const off = this.fetchU32();
				if (useFs) this.usesFs = true;
				const addr = useFs ? `((${off} + fsBase) >>> 0)` : `${off}`;
				this.insns.push({ body: `a = ${addr}; ${this.setReg8Stmt(0, this.readMem8('a'))}`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xa1: { // MOV EAX/AX, [moffs32]
				if (!this.canFetch(4)) { this.eip = insnEip; return false; }
				const off = this.fetchU32();
				if (useFs) this.usesFs = true;
				const addr = useFs ? `((${off} + fsBase) >>> 0)` : `${off}`;
				const body = op16
					? `a = ${addr}; ${this.setReg16Stmt(0, this.readMem16('a'))}`
					: `a = ${addr}; ${this.writeReg(0)} = ${this.readMem32('a')};`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xa2: { // MOV [moffs32], AL
				if (!this.canFetch(4)) { this.eip = insnEip; return false; }
				const off = this.fetchU32();
				if (useFs) this.usesFs = true;
				const addr = useFs ? `((${off} + fsBase) >>> 0)` : `${off}`;
				this.insns.push({ body: `a = ${addr}; ${this.writeMem8('a', this.getReg8Expr(0))}`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xa3: { // MOV [moffs32], EAX/AX
				if (!this.canFetch(4)) { this.eip = insnEip; return false; }
				const off = this.fetchU32();
				if (useFs) this.usesFs = true;
				const addr = useFs ? `((${off} + fsBase) >>> 0)` : `${off}`;
				const body = op16
					? `a = ${addr}; ${this.writeMem16('a', this.getReg16Expr(0))}`
					: `a = ${addr}; ${this.writeMem32('a', this.readReg(0))}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xa4: // MOVSB
			case 0xa5: // MOVSD / MOVSW
			case 0xaa: // STOSB
			case 0xab: { // STOSD / STOSW
				return this.emitStringMoveOrStore(op, op16, rep);
			}

			case 0xa8: { // TEST AL, imm8
				if (!this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				this.insns.push(this.emitTestInsn(this.getReg8Expr(0), `${imm}`, 8, ''));
				return true;
			}

			case 0xa9: { // TEST EAX/AX, imm32/16
				if (op16) {
					if (!this.canFetch(2)) { this.eip = insnEip; return false; }
					const imm = this.fetchU16();
					this.insns.push(this.emitTestInsn(this.getReg16Expr(0), `${imm}`, 16, ''));
				} else {
					if (!this.canFetch(4)) { this.eip = insnEip; return false; }
					const imm = this.fetchU32();
					this.insns.push(this.emitTestInsn(this.readReg(0), `${imm}`, 32, ''));
				}
				return true;
			}

			case 0xc0: { // Shift r/m8, imm8
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				const insn = this.emitShiftInsn(m.reg, m, `${imm}`, 8);
				if (!insn) { this.eip = insnEip; return false; }
				this.insns.push(insn);
				return true;
			}

			case 0xc1: { // Shift r/m32/16, imm8
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				const insn = this.emitShiftInsn(m.reg, m, `${imm}`, op16 ? 16 : 32);
				if (!insn) { this.eip = insnEip; return false; }
				this.insns.push(insn);
				return true;
			}

			case 0xc2: { // RET imm16
				if (!this.canFetch(2)) { this.eip = insnEip; return false; }
				const imm = this.fetchU16();
				const sp = this.touchReg(4);
				const body = `${this.emitPop32((v) => `nextEip = ${v} >>> 0;`)} ${sp} = (${sp} + ${imm}) | 0;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				this.terminated = true;
				return true;
			}

			case 0xc3: { // RET
				const body = this.emitPop32((v) => `nextEip = ${v} >>> 0;`);
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				this.terminated = true;
				return true;
			}

			case 0xc6: { // MOV r/m8, imm8
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push({ body: `${prefix}${this.writeRm(m, 8, `${imm}`)}`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xc7: { // MOV r/m32/16, imm32/16
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					if (!this.canFetch(2)) { this.eip = insnEip; return false; }
					const imm = this.fetchU16();
					this.insns.push({ body: `${prefix}${this.writeRm(m, 16, `${imm}`)}`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					if (!this.canFetch(4)) { this.eip = insnEip; return false; }
					const imm = this.fetchI32();
					this.insns.push({ body: `${prefix}${this.writeRm(m, 32, `${imm}`)}`, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xc9: { // LEAVE
				const sp = this.touchReg(4);
				const bp = this.touchReg(5);
				const body = `${sp} = ${bp}; ${this.emitPop32((v) => `${bp} = ${v};`)}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xd0: { // Shift r/m8, 1
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const insn = this.emitShiftInsn(m.reg, m, '1', 8);
				if (!insn) { this.eip = insnEip; return false; }
				this.insns.push(insn);
				return true;
			}

			case 0xd1: { // Shift r/m32/16, 1
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const insn = this.emitShiftInsn(m.reg, m, '1', op16 ? 16 : 32);
				if (!insn) { this.eip = insnEip; return false; }
				this.insns.push(insn);
				return true;
			}

			case 0xd2: { // Shift r/m8, CL
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const insn = this.emitShiftInsn(m.reg, m, this.readReg(1), 8);
				if (!insn) { this.eip = insnEip; return false; }
				this.insns.push(insn);
				return true;
			}

			case 0xd3: { // Shift r/m32/16, CL
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const insn = this.emitShiftInsn(m.reg, m, this.readReg(1), op16 ? 16 : 32);
				if (!insn) { this.eip = insnEip; return false; }
				this.insns.push(insn);
				return true;
			}

			case 0xe0: // LOOPNE rel8
			case 0xe1: // LOOPE rel8
			case 0xe2: { // LOOP rel8
				if (!this.canFetch(1)) { this.eip = insnEip; return false; }
				const disp = this.fetchI8();
				const fallthrough = this.eip;
				const target = (fallthrough + disp) >>> 0;
				const ecx = this.touchReg(1);
				let cond = `(${ecx} !== 0)`;
				if (op === 0xe0) {
					this.usesFlags = true;
					cond = `(${ecx} !== 0 && (ef & 64) === 0)`;
				} else if (op === 0xe1) {
					this.usesFlags = true;
					cond = `(${ecx} !== 0 && (ef & 64) !== 0)`;
				}
				this.staticTarget = target;
				this.staticFallthrough = fallthrough;
				if (target === this.startEip) {
					this.isSelfLoop = true;
				}
				this.insns.push({
					body: `${ecx} = (${ecx} - 1) | 0; nextEip = ${cond} ? ${target} : ${fallthrough};`,
					flagCode: '',
					readsFlags: op !== 0xe2,
					writesAllArith: false,
				});
				this.terminated = true;
				return true;
			}

			case 0xe3: { // JECXZ / JCXZ rel8
				if (!this.canFetch(1)) { this.eip = insnEip; return false; }
				const disp = this.fetchI8();
				const fallthrough = this.eip;
				const target = (fallthrough + disp) >>> 0;
				const cond = op16 ? `((${this.readReg(1)} & 65535) === 0)` : `(${this.readReg(1)} === 0)`;
				this.staticTarget = target;
				this.staticFallthrough = fallthrough;
				this.insns.push({
					body: `nextEip = ${cond} ? ${target} : ${fallthrough};`,
					flagCode: '',
					readsFlags: false,
					writesAllArith: false,
				});
				this.terminated = true;
				return true;
			}

			case 0xe8: { // CALL rel32
				if (!this.canFetch(4)) { this.eip = insnEip; return false; }
				const disp = this.fetchI32();
				const retEip = this.eip;
				const target = (retEip + disp) >>> 0;
				this.staticTarget = target;
				const body = `${this.emitPush32(`${retEip}`)} nextEip = ${target};`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				this.terminated = true;
				return true;
			}

			case 0xe9: { // JMP rel32
				if (!this.canFetch(4)) { this.eip = insnEip; return false; }
				const disp = this.fetchI32();
				const target = (this.eip + disp) >>> 0;
				this.staticTarget = target;
				this.insns.push({ body: `nextEip = ${target};`, flagCode: '', readsFlags: false, writesAllArith: false });
				this.terminated = true;
				return true;
			}

			case 0xeb: { // JMP rel8
				if (!this.canFetch(1)) { this.eip = insnEip; return false; }
				const disp = this.fetchI8();
				const target = (this.eip + disp) >>> 0;
				this.staticTarget = target;
				this.insns.push({ body: `nextEip = ${target};`, flagCode: '', readsFlags: false, writesAllArith: false });
				this.terminated = true;
				return true;
			}

			case 0xf5: // CMC
				this.usesFlags = true;
				this.writesFlags = true;
				this.insns.push({ body: 'ef ^= 1;', flagCode: '', readsFlags: true, writesAllArith: false });
				return true;

			case 0xf6:
				return this.decodeGroup3_8(insnEip, useFs);

			case 0xf7:
				return this.decodeGroup3_32(insnEip, useFs, op16);

			case 0xf8: // CLC
				this.usesFlags = true;
				this.writesFlags = true;
				this.insns.push({ body: 'ef &= -2;', flagCode: '', readsFlags: true, writesAllArith: false });
				return true;

			case 0xf9: // STC
				this.usesFlags = true;
				this.writesFlags = true;
				this.insns.push({ body: 'ef |= 1;', flagCode: '', readsFlags: true, writesAllArith: false });
				return true;

			case 0xfc: // CLD
				this.usesFlags = true;
				this.writesFlags = true;
				this.insns.push({ body: 'ef &= -1025;', flagCode: '', readsFlags: true, writesAllArith: false });
				return true;

			case 0xfd: // STD
				this.usesFlags = true;
				this.writesFlags = true;
				this.insns.push({ body: 'ef |= 1024;', flagCode: '', readsFlags: true, writesAllArith: false });
				return true;

			case 0xfe: { // Group 4: 8-bit INC/DEC
				const m = this.decodeModRm(useFs);
				if (!m || (m.reg !== 0 && m.reg !== 1)) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push(this.emitIncDecInsn(m.reg === 1, this.readRm(m, 8), 8, prefix, (v) => this.writeRm(m, 8, v)));
				return true;
			}

			case 0xff: { // Group 5: INC, DEC, CALL r/m32, JMP r/m32, PUSH r/m
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				switch (m.reg) {
					case 0:
					case 1: {
						const bits: 16 | 32 = op16 ? 16 : 32;
						this.insns.push(this.emitIncDecInsn(m.reg === 1, this.readRm(m, bits), bits, prefix, (v) => this.writeRm(m, bits, v)));
						return true;
					}
					case 2: { // CALL r/m32
						const retEip = this.eip;
						const body = `${prefix}ub = (${this.readRm(m, 32)}) >>> 0; ${this.emitPush32(`${retEip}`)} ${this.emitExitWithEip('ub')}`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
						this.terminated = true;
						return true;
					}
					case 4: { // JMP r/m32
						const body = `${prefix}${this.emitExitWithEip(this.readRm(m, 32))}`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
						this.terminated = true;
						return true;
					}
					case 6: { // PUSH r/m
						const body = op16
							? `${prefix}${this.emitPush16(this.readRm(m, 16))}`
							: `${prefix}${this.emitPush32(this.readRm(m, 32))}`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
						return true;
					}
					default:
						this.eip = insnEip;
						return false;
				}
			}
		}

		this.eip = insnEip;
		return false;
	}

	private decodeTwoByte(insnEip: number, useFs: boolean, op16: boolean, rep: 0 | 0xf2 | 0xf3): boolean {
		if (!this.canFetch(1)) { this.eip = insnEip; return false; }
		const op2 = this.fetchU8();

		// When F2/F3 prefix is present, only lower the explicit SSE/SSE2/SSE3 opcodes below.
		if (
			rep !== 0 &&
			op2 !== 0x10 &&
			op2 !== 0x11 &&
			op2 !== 0x12 &&
			op2 !== 0x16 &&
			op2 !== 0x2a &&
			op2 !== 0x2c &&
			op2 !== 0x2d &&
			op2 !== 0x38 &&
			op2 !== 0x51 &&
			op2 !== 0x52 &&
			op2 !== 0x53 &&
			op2 !== 0x58 &&
			op2 !== 0x59 &&
			op2 !== 0x5a &&
			op2 !== 0x5b &&
			op2 !== 0x5c &&
			op2 !== 0x5d &&
			op2 !== 0x5e &&
			op2 !== 0x5f &&
			op2 !== 0x6f &&
			op2 !== 0x70 &&
			op2 !== 0x7c &&
			op2 !== 0x7d &&
			op2 !== 0x7e &&
			op2 !== 0x7f &&
			op2 !== 0xbc &&
			op2 !== 0xbd &&
			op2 !== 0xc2 &&
			op2 !== 0xe6
		) {
			this.eip = insnEip;
			return false;
		}

		// CMOVcc r32/16, r/m (0x0F 0x40..0x4F)
		if (op2 >= 0x40 && op2 <= 0x4f) {
			const m = this.decodeModRm(useFs);
			if (!m) { this.eip = insnEip; return false; }
			const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
			const cond = this.emitCondExpr(op2 & 0xf);
			const body = op16
				? `${prefix}t = ${this.readRm(m, 16)}; if (${cond}) { ${this.setReg16Stmt(m.reg, 't')} }`
				: `${prefix}t = (${this.readRm(m, 32)}) | 0; if (${cond}) ${this.touchReg(m.reg)} = t;`;
			this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
			return true;
		}

		// Jcc rel32 (0x0F 0x80..0x8F)
		if (op2 >= 0x80 && op2 <= 0x8f) {
			if (!this.canFetch(4)) { this.eip = insnEip; return false; }
			const disp = this.fetchI32();
			const fallthrough = this.eip;
			const target = (fallthrough + disp) >>> 0;
			const cond = this.emitCondExpr(op2 & 0xf);
			this.staticTarget = target;
			this.staticFallthrough = fallthrough;
			if (target === this.startEip) {
				this.isSelfLoop = true;
				this.fillBranchCc = op2 & 0xf;
				this.fillStepOk = true;
			}
			this.insns.push({
				body: `nextEip = ${cond} ? ${target} : ${fallthrough};`,
				flagCode: '',
				readsFlags: true,
				writesAllArith: false,
			});
			this.terminated = true;
			return true;
		}

		// SETcc r/m8 (0x0F 0x90..0x9F)
		if (op2 >= 0x90 && op2 <= 0x9f) {
			const m = this.decodeModRm(useFs);
			if (!m) { this.eip = insnEip; return false; }
			const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
			const cond = this.emitCondExpr(op2 & 0xf);
			this.insns.push({
				body: `${prefix}${this.writeRm(m, 8, `${cond} ? 1 : 0`)}`,
				flagCode: '',
				readsFlags: true,
				writesAllArith: false,
			});
			return true;
		}

		// BSWAP r32 (0x0F 0xC8..0xCF)
		if (op2 >= 0xc8 && op2 <= 0xcf) {
			const r = this.touchReg(op2 & 7);
			const body = `t = ${r}; ${r} = (((t & 255) << 24) | ((t & 65280) << 8) | ((t >>> 8) & 65280) | ((t >>> 24) & 255)) | 0;`;
			this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
			return true;
		}

		switch (op2) {
			case 0x10: { // MOVSS (F3) / MOVSD (F2) / MOVUPS (NP) / MOVUPD (66) xmm, xmm/m
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (rep === 0xf3) { // MOVSS
					if (m.isMem) {
						this.usesXmm = true;
						this.usesXmmF = true;
						const dst4 = m.reg * 4;
						const body = `a = ${m.addrExpr}; xf32[${dst4}] = ${this.readMemF32('a')}; xmm[${dst4 + 1}] = 0; xmm[${dst4 + 2}] = 0; xmm[${dst4 + 3}] = 0;`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else {
						this.usesXmmF = true;
						const body = `xf32[${m.reg * 4}] = xf32[${m.rm * 4}];`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					}
				} else if (rep === 0xf2) { // MOVSD
					if (m.isMem) {
						this.usesXmmF = true;
						const dst2 = m.reg * 2;
						const body = `a = ${m.addrExpr}; xf64[${dst2}] = ${this.readMemF64('a')}; xf64[${dst2 + 1}] = 0;`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else {
						this.usesXmmF = true;
						const body = `xf64[${m.reg * 2}] = xf64[${m.rm * 2}];`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					}
				} else { // MOVUPS / MOVUPD
					const dst = m.reg * 4;
					const body = `${this.readXmm128ToTemps(m)} xmm[${dst}] = x0; xmm[${dst + 1}] = x1; xmm[${dst + 2}] = x2; xmm[${dst + 3}] = x3;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x11: { // MOVSS (F3) / MOVSD (F2) / MOVUPS (NP) / MOVUPD (66) xmm/m, xmm
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (rep === 0xf3) { // MOVSS
					this.usesXmmF = true;
					const val = `xf32[${m.reg * 4}]`;
					const body = m.isMem
						? `a = ${m.addrExpr}; ${this.writeMemF32('a', val)}`
						: `xf32[${m.rm * 4}] = ${val};`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (rep === 0xf2) { // MOVSD
					this.usesXmmF = true;
					const val = `xf64[${m.reg * 2}]`;
					const body = m.isMem
						? `a = ${m.addrExpr}; ${this.writeMemF64('a', val)}`
						: `xf64[${m.rm * 2}] = ${val};`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else { // MOVUPS / MOVUPD
					this.insns.push({ body: this.writeXmm128FromReg(m, m.reg), flagCode: '', readsFlags: false, writesAllArith: false });
					if (m.simpleBase !== undefined && m.simpleDisp !== undefined) {
						this.fillStores.push({ baseReg: m.simpleBase, disp: m.simpleDisp, srcReg: m.reg, idx: this.insns.length - 1 });
						this.fillStepOk = true;
					}
				}
				return true;
			}

			case 0x12: { // MOVLPS / MOVLPD / MOVHLPS / MOVDDUP (F2) / MOVSLDUP (F3)
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmm = true;
				const dst = m.reg * 4;
				if (rep === 0xf2) { // MOVDDUP xmm1, xmm2/m64
					const load64 = m.isMem
						? `a = ${m.addrExpr}; ua = (${this.readMem32('a')}) >>> 0; ub = (${this.readMem32('((a + 4) >>> 0)')}) >>> 0;`
						: `ua = xmm[${m.rm * 4}]; ub = xmm[${m.rm * 4 + 1}];`;
					const body = `${load64} xmm[${dst}] = ua; xmm[${dst + 1}] = ub; xmm[${dst + 2}] = ua; xmm[${dst + 3}] = ub;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (rep === 0xf3) { // MOVSLDUP xmm1, xmm2/m128
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} xmm[${dst}] = x0; xmm[${dst + 1}] = x0; xmm[${dst + 2}] = x2; xmm[${dst + 3}] = x2;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (op16 || m.isMem) { // MOVLPD / MOVLPS xmm1, m64
					const load64 = m.isMem
						? `a = ${m.addrExpr}; ua = (${this.readMem32('a')}) >>> 0; ub = (${this.readMem32('((a + 4) >>> 0)')}) >>> 0;`
						: `ua = xmm[${m.rm * 4}]; ub = xmm[${m.rm * 4 + 1}];`;
					const body = `${load64} xmm[${dst}] = ua; xmm[${dst + 1}] = ub;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else { // MOVHLPS xmm1, xmm2
					const src = m.rm * 4;
					const body = `ua = xmm[${src + 2}]; ub = xmm[${src + 3}]; xmm[${dst}] = ua; xmm[${dst + 1}] = ub;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x13: { // MOVLPS / MOVLPD m64, xmm
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmm = true;
				const src = m.reg * 4;
				const body = m.isMem
					? `a = ${m.addrExpr}; ${this.writeMem32('a', `xmm[${src}]`)} ub = (a + 4) >>> 0; ${this.writeMem32('ub', `xmm[${src + 1}]`)}`
					: `xmm[${m.rm * 4}] = xmm[${src}]; xmm[${m.rm * 4 + 1}] = xmm[${src + 1}];`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x14: { // UNPCKLPS (NP) / UNPCKLPD (66) xmm1, xmm2/m128
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const body = op16
					? `${loadSrc} xmm[${dst + 2}] = x0; xmm[${dst + 3}] = x1;`
					: `${loadSrc} ua = xmm[${dst}]; ub = xmm[${dst + 1}]; xmm[${dst}] = ua; xmm[${dst + 1}] = x0; xmm[${dst + 2}] = ub; xmm[${dst + 3}] = x1;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x15: { // UNPCKHPS (NP) / UNPCKHPD (66) xmm1, xmm2/m128
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const body = op16
					? `${loadSrc} xmm[${dst}] = xmm[${dst + 2}]; xmm[${dst + 1}] = xmm[${dst + 3}]; xmm[${dst + 2}] = x2; xmm[${dst + 3}] = x3;`
					: `${loadSrc} ua = xmm[${dst + 2}]; ub = xmm[${dst + 3}]; xmm[${dst}] = ua; xmm[${dst + 1}] = x2; xmm[${dst + 2}] = ub; xmm[${dst + 3}] = x3;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x16: { // MOVHPS / MOVHPD / MOVLHPS / MOVSHDUP (F3)
				if (rep === 0xf2) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmm = true;
				const dst = m.reg * 4;
				if (rep === 0xf3) { // MOVSHDUP xmm1, xmm2/m128
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} xmm[${dst}] = x1; xmm[${dst + 1}] = x1; xmm[${dst + 2}] = x3; xmm[${dst + 3}] = x3;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (m.isMem) { // MOVHPS / MOVHPD xmm1, m64
					const body = `a = ${m.addrExpr}; ua = (${this.readMem32('a')}) >>> 0; ub = (${this.readMem32('((a + 4) >>> 0)')}) >>> 0; xmm[${dst + 2}] = ua; xmm[${dst + 3}] = ub;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else { // MOVLHPS xmm1, xmm2
					const src = m.rm * 4;
					const body = `ua = xmm[${src}]; ub = xmm[${src + 1}]; xmm[${dst + 2}] = ua; xmm[${dst + 3}] = ub;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x17: { // MOVHPS / MOVHPD m64, xmm
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmm = true;
				const src = m.reg * 4;
				const body = m.isMem
					? `a = ${m.addrExpr}; ${this.writeMem32('a', `xmm[${src + 2}]`)} ub = (a + 4) >>> 0; ${this.writeMem32('ub', `xmm[${src + 3}]`)}`
					: `xmm[${m.rm * 4 + 2}] = xmm[${src + 2}]; xmm[${m.rm * 4 + 3}] = xmm[${src + 3}];`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x1f: { // Multi-byte NOP
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.insns.push({ body: '', flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x28: { // MOVAPS / MOVAPD xmm, xmm/m128
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const dst = m.reg * 4;
				const body = `${this.readXmm128ToTemps(m)} xmm[${dst}] = x0; xmm[${dst + 1}] = x1; xmm[${dst + 2}] = x2; xmm[${dst + 3}] = x3;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x29: { // MOVAPS / MOVAPD xmm/m128, xmm
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.insns.push({ body: this.writeXmm128FromReg(m, m.reg), flagCode: '', readsFlags: false, writesAllArith: false });
				if (m.simpleBase !== undefined && m.simpleDisp !== undefined) {
					this.fillStores.push({ baseReg: m.simpleBase, disp: m.simpleDisp, srcReg: m.reg, idx: this.insns.length - 1 });
					this.fillStepOk = true;
				}
				return true;
			}

			case 0x2b: { // MOVNTPS / MOVNTPD m128, xmm
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.insns.push({ body: this.writeXmm128FromReg(m, m.reg), flagCode: '', readsFlags: false, writesAllArith: false });
				if (m.simpleBase !== undefined && m.simpleDisp !== undefined) {
					this.fillStores.push({ baseReg: m.simpleBase, disp: m.simpleDisp, srcReg: m.reg, idx: this.insns.length - 1 });
					this.fillStepOk = true;
				}
				return true;
			}

			case 0x2a: { // CVTSI2SS (F3) / CVTSI2SD (F2)
				if (rep !== 0xf3 && rep !== 0xf2) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmF = true;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const body = rep === 0xf3
					? `${prefix}xf32[${m.reg * 4}] = (${this.readRm(m, 32)}) | 0;`
					: `${prefix}xf64[${m.reg * 2}] = (${this.readRm(m, 32)}) | 0;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x2c: { // CVTTSS2SI (F3) / CVTTSD2SI (F2)
				if (rep !== 0xf3 && rep !== 0xf2) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmF = true;
				const srcExpr = rep === 0xf3
					? (m.isMem ? this.readMemF32('a') : `xf32[${m.rm * 4}]`)
					: (m.isMem ? this.readMemF64('a') : `xf64[${m.rm * 2}]`);
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const dst = this.writeReg(m.reg);
				const body = `${prefix}f = Math.trunc(${srcExpr}); ${dst} = (!Number.isFinite(f) || f < -2147483648 || f > 2147483647) ? -2147483648 : (f | 0);`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x2d: { // CVTSS2SI (F3) / CVTSD2SI (F2)
				if (rep !== 0xf3 && rep !== 0xf2) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmF = true;
				const srcExpr = rep === 0xf3
					? (m.isMem ? this.readMemF32('a') : `xf32[${m.rm * 4}]`)
					: (m.isMem ? this.readMemF64('a') : `xf64[${m.rm * 2}]`);
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const dst = this.writeReg(m.reg);
				const body = `${prefix}f = sseRound(${srcExpr}, cpu.mxcsr); ${dst} = (!Number.isFinite(f) || f < -2147483648 || f > 2147483647) ? -2147483648 : (f | 0);`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x2e: // UCOMISS / UCOMISD
			case 0x2f: { // COMISS / COMISD
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmF = true;
				this.usesFloatTemps = true;
				this.usesFlags = true;
				this.writesFlags = true;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const body = op16
					? `${prefix}fa = xf64[${m.reg * 2}]; fb = ${m.isMem ? this.readMemF64('a') : `xf64[${m.rm * 2}]`};`
					: `${prefix}fa = xf32[${m.reg * 4}]; fb = ${m.isMem ? this.readMemF32('a') : `xf32[${m.rm * 4}]`};`;
				const flagCode = `ef = (ef & -2262) | (Number.isNaN(fa) || Number.isNaN(fb) ? 69 : fa < fb ? 1 : fa === fb ? 64 : 0);`;
				this.insns.push({ body, flagCode, readsFlags: false, writesAllArith: true });
				return true;
			}

			case 0x38: { // Three-byte 0x0F 0x38 (SSSE3 / SSE4.1 / SSE4.2)
				if (rep === 0xf2) {
					if (!this.canFetch(1)) break;
					const op3 = this.fetchU8();
					if (op3 === 0xf0) { // CRC32 r32, r/m8 (F2 0F 38 F0)
						const m = this.decodeModRm(useFs);
						if (!m) { this.eip = insnEip; return false; }
						const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
						const src = this.readRm(m, 8);
						const dst = this.writeReg(m.reg);
						const body = `${prefix}ua = ${this.readReg(m.reg)}; ub = ${src}; ${dst} = ((ua >>> 8) ^ C[(ua ^ ub) & 255]) >>> 0;`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
						return true;
					}
					if (op3 === 0xf1) { // CRC32 r32, r/m16|32 (F2 [66] 0F 38 F1)
						const m = this.decodeModRm(useFs);
						if (!m) { this.eip = insnEip; return false; }
						const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
						const dst = this.writeReg(m.reg);
						if (op16) {
							const src = this.readRm(m, 16);
							const body = `${prefix}ua = ${this.readReg(m.reg)}; ub = ${src}; ua = ((ua >>> 8) ^ C[(ua ^ ub) & 255]) >>> 0; ua = ((ua >>> 8) ^ C[(ua ^ (ub >>> 8)) & 255]) >>> 0; ${dst} = ua;`;
							this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
						} else {
							const src = this.readRm(m, 32);
							const body = `${prefix}ua = ${this.readReg(m.reg)}; ub = ${src}; ua = ((ua >>> 8) ^ C[(ua ^ ub) & 255]) >>> 0; ua = ((ua >>> 8) ^ C[(ua ^ (ub >>> 8)) & 255]) >>> 0; ua = ((ua >>> 8) ^ C[(ua ^ (ub >>> 16)) & 255]) >>> 0; ua = ((ua >>> 8) ^ C[(ua ^ (ub >>> 24)) & 255]) >>> 0; ${dst} = ua;`;
							this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
						}
						return true;
					}
					break;
				}
				if (rep !== 0 || !this.canFetch(1)) break;
				const op3 = this.fetchU8();
				if (op3 === 0x00) { // PSHUFB xmm1/mm1, xmm2/mm2/m128/m64
					const m = this.decodeModRm(useFs);
					if (!m) { this.eip = insnEip; return false; }
					if (op16) {
						this.usesXmmU8 = true;
						const dst16 = m.reg * 16;
						const loadSrc = this.readXmm128ToTemps(m);
						const body = `${loadSrc} for (let i = 0; i < 16; i++) S[i] = xu8[${dst16} + i]; for (let i = 0; i < 16; i++) { const c = ((i < 4 ? x0 : i < 8 ? x1 : i < 12 ? x2 : x3) >>> ((i & 3) << 3)) & 255; xu8[${dst16} + i] = (c & 128) !== 0 ? 0 : S[c & 15]; }`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
						return true;
					} else {
						this.usesMmU8 = true;
						const dst8 = m.reg * 8;
						const loadSrc = this.readMm64ToTemps(m, 'ua', 'ub');
						const body = `${loadSrc} for (let i = 0; i < 8; i++) S[i] = mu8[${dst8} + i]; for (let i = 0; i < 8; i++) { const c = ((i < 4 ? ua : ub) >>> ((i & 3) << 3)) & 255; mu8[${dst8} + i] = (c & 128) !== 0 ? 0 : S[c & 7]; }`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
						return true;
					}
				}
				if (op3 === 0x17 && op16) { // PTEST xmm1, xmm2/m128
					const m = this.decodeModRm(useFs);
					if (!m) { this.eip = insnEip; return false; }
					this.usesFlags = true;
					this.writesFlags = true;
					const dst = m.reg * 4;
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} ua = (xmm[${dst}] & x0) | (xmm[${dst + 1}] & x1) | (xmm[${dst + 2}] & x2) | (xmm[${dst + 3}] & x3); ub = ((~xmm[${dst}]) & x0) | ((~xmm[${dst + 1}]) & x1) | ((~xmm[${dst + 2}]) & x2) | ((~xmm[${dst + 3}]) & x3);`;
					const flagCode = `ef = (ef & -2262) | (ua === 0 ? 64 : 0) | (ub === 0 ? 1 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: false, writesAllArith: true });
					return true;
				}
				break;
			}

			case 0x50: { // MOVMSKPS / MOVMSKPD r32, xmm
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || m.isMem) { this.eip = insnEip; return false; }
				this.usesXmm = true;
				const src4 = m.rm * 4;
				const dst = this.writeReg(m.reg);
				const body = op16
					? `${dst} = (((xmm[${src4 + 1}] >>> 31) & 1) | (((xmm[${src4 + 3}] >>> 31) & 1) << 1)) | 0;`
					: `${dst} = (((xmm[${src4}] >>> 31) & 1) | (((xmm[${src4 + 1}] >>> 31) & 1) << 1) | (((xmm[${src4 + 2}] >>> 31) & 1) << 2) | (((xmm[${src4 + 3}] >>> 31) & 1) << 3)) | 0;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x51: { // SQRTSS (F3) / SQRTSD (F2) / SQRTPS (NP) / SQRTPD (66)
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmF = true;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (rep === 0xf3) {
					const dst4 = m.reg * 4;
					const src = m.isMem ? this.readMemF32('a') : `xf32[${m.rm * 4}]`;
					this.insns.push({ body: `${prefix}xf32[${dst4}] = Math.sqrt(${src});`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (rep === 0xf2) {
					const dst2 = m.reg * 2;
					const src = m.isMem ? this.readMemF64('a') : `xf64[${m.rm * 2}]`;
					this.insns.push({ body: `${prefix}xf64[${dst2}] = Math.sqrt(${src});`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (op16) {
					const dst2 = m.reg * 2;
					const loadSrc = this.readXmmF64ToTemps(m);
					this.insns.push({ body: `${loadSrc} xf64[${dst2}] = Math.sqrt(fa); xf64[${dst2 + 1}] = Math.sqrt(fb);`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					const dst4 = m.reg * 4;
					const loadSrc = this.readXmmF32ToVars(m);
					const body = `{ ${loadSrc} xf32[${dst4}] = Math.sqrt(b0); xf32[${dst4 + 1}] = Math.sqrt(b1); xf32[${dst4 + 2}] = Math.sqrt(b2); xf32[${dst4 + 3}] = Math.sqrt(b3); }`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x52: { // RSQRTSS (F3) / RSQRTPS (NP)
				if (rep !== 0 && rep !== 0xf3) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmF = true;
				if (rep === 0xf3) {
					const dst4 = m.reg * 4;
					const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
					const src = m.isMem ? this.readMemF32('a') : `xf32[${m.rm * 4}]`;
					this.insns.push({ body: `${prefix}xf32[${dst4}] = 1 / Math.sqrt(${src});`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					const dst4 = m.reg * 4;
					const loadSrc = this.readXmmF32ToVars(m);
					const body = `{ ${loadSrc} xf32[${dst4}] = 1 / Math.sqrt(b0); xf32[${dst4 + 1}] = 1 / Math.sqrt(b1); xf32[${dst4 + 2}] = 1 / Math.sqrt(b2); xf32[${dst4 + 3}] = 1 / Math.sqrt(b3); }`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x53: { // RCPSS (F3) / RCPPS (NP)
				if (rep !== 0 && rep !== 0xf3) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmF = true;
				if (rep === 0xf3) {
					const dst4 = m.reg * 4;
					const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
					const src = m.isMem ? this.readMemF32('a') : `xf32[${m.rm * 4}]`;
					this.insns.push({ body: `${prefix}xf32[${dst4}] = 1 / (${src});`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					const dst4 = m.reg * 4;
					const loadSrc = this.readXmmF32ToVars(m);
					const body = `{ ${loadSrc} xf32[${dst4}] = 1 / b0; xf32[${dst4 + 1}] = 1 / b1; xf32[${dst4 + 2}] = 1 / b2; xf32[${dst4 + 3}] = 1 / b3; }`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x54: // ANDPS / ANDPD
			case 0x55: // ANDNPS / ANDNPD
			case 0x56: // ORPS / ORPD
			case 0x57: { // XORPS / XORPD
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const expr = (lane: number) =>
					op2 === 0x54 ? `(xmm[${dst + lane}] & x${lane}) >>> 0`
						: op2 === 0x55 ? `((~xmm[${dst + lane}]) & x${lane}) >>> 0`
							: op2 === 0x56 ? `(xmm[${dst + lane}] | x${lane}) >>> 0`
								: `(xmm[${dst + lane}] ^ x${lane}) >>> 0`;
				const body = `${loadSrc} xmm[${dst}] = ${expr(0)}; xmm[${dst + 1}] = ${expr(1)}; xmm[${dst + 2}] = ${expr(2)}; xmm[${dst + 3}] = ${expr(3)};`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x58: // ADDSS / ADDSD / ADDPS / ADDPD
			case 0x59: // MULSS / MULSD / MULPS / MULPD
			case 0x5c: // SUBSS / SUBSD / SUBPS / SUBPD
			case 0x5d: // MINSS / MINSD / MINPS / MINPD
			case 0x5e: // DIVSS / DIVSD / DIVPS / DIVPD
			case 0x5f: { // MAXSS / MAXSD / MAXPS / MAXPD
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmF = true;
				const binOp = (a: string, b: string) => {
					if (op2 === 0x58) return `(${a} + ${b})`;
					if (op2 === 0x59) return `(${a} * ${b})`;
					if (op2 === 0x5c) return `(${a} - ${b})`;
					if (op2 === 0x5d) return `(${a} < ${b} ? ${a} : ${b})`;
					if (op2 === 0x5f) return `(${a} > ${b} ? ${a} : ${b})`;
					return `(${a} / ${b})`;
				};
				if (rep === 0xf3) { // scalar f32
					const dst4 = m.reg * 4;
					if (m.isMem) {
						this.usesFloatTemps = true;
						const body = `a = ${m.addrExpr}; fb = ${this.readMemF32('a')}; fa = xf32[${dst4}]; xf32[${dst4}] = ${binOp('fa', 'fb')};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else {
						const body = `xf32[${dst4}] = ${binOp(`xf32[${dst4}]`, `xf32[${m.rm * 4}]`)};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					}
				} else if (rep === 0xf2) { // scalar f64
					const dst2 = m.reg * 2;
					if (m.isMem) {
						this.usesFloatTemps = true;
						const body = `a = ${m.addrExpr}; fb = ${this.readMemF64('a')}; fa = xf64[${dst2}]; xf64[${dst2}] = ${binOp('fa', 'fb')};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else {
						const body = `xf64[${dst2}] = ${binOp(`xf64[${dst2}]`, `xf64[${m.rm * 2}]`)};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					}
				} else if (op16) { // packed f64 (2 lanes)
					const dst2 = m.reg * 2;
					const loadSrc = this.readXmmF64ToTemps(m);
					const body = `${loadSrc} xf64[${dst2}] = ${binOp(`xf64[${dst2}]`, 'fa')}; xf64[${dst2 + 1}] = ${binOp(`xf64[${dst2 + 1}]`, 'fb')};`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else { // packed f32 (4 lanes)
					const dst4 = m.reg * 4;
					const loadSrc = this.readXmmF32ToVars(m);
					const body = `{ ${loadSrc} xf32[${dst4}] = ${binOp(`xf32[${dst4}]`, 'b0')}; xf32[${dst4 + 1}] = ${binOp(`xf32[${dst4 + 1}]`, 'b1')}; xf32[${dst4 + 2}] = ${binOp(`xf32[${dst4 + 2}]`, 'b2')}; xf32[${dst4 + 3}] = ${binOp(`xf32[${dst4 + 3}]`, 'b3')}; }`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x5a: { // CVTSS2SD (F3) / CVTSD2SS (F2) / CVTPD2PS (66) / CVTPS2PD (NP)
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmF = true;
				if (rep === 0xf3) { // CVTSS2SD
					const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
					const src = m.isMem ? this.readMemF32('a') : `xf32[${m.rm * 4}]`;
					this.insns.push({ body: `${prefix}xf64[${m.reg * 2}] = ${src};`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (rep === 0xf2) { // CVTSD2SS
					const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
					const src = m.isMem ? this.readMemF64('a') : `xf64[${m.rm * 2}]`;
					this.insns.push({ body: `${prefix}xf32[${m.reg * 4}] = ${src};`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (op16) { // CVTPD2PS
					this.usesXmm = true;
					this.usesFloatTemps = true;
					const dst4 = m.reg * 4;
					const loadSrc = m.isMem
						? `a = ${m.addrExpr}; fa = ${this.readMemF64('a')}; fb = ${this.readMemF64('((a + 8) >>> 0)')};`
						: `fa = xf64[${m.rm * 2}]; fb = xf64[${m.rm * 2 + 1}];`;
					const body = `${loadSrc} xf32[${dst4}] = fa; xf32[${dst4 + 1}] = fb; xmm[${dst4 + 2}] = 0; xmm[${dst4 + 3}] = 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else { // CVTPS2PD
					this.usesFloatTemps = true;
					const dst2 = m.reg * 2;
					const loadSrc = m.isMem
						? `a = ${m.addrExpr}; fa = ${this.readMemF32('a')}; fb = ${this.readMemF32('((a + 4) >>> 0)')};`
						: `fa = xf32[${m.rm * 4}]; fb = xf32[${m.rm * 4 + 1}];`;
					const body = `${loadSrc} xf64[${dst2}] = fa; xf64[${dst2 + 1}] = fb;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x5b: { // CVTDQ2PS (NP) / CVTPS2DQ (66) / CVTTPS2DQ (F3)
				if (rep === 0xf2) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const dst4 = m.reg * 4;
				if (rep === 0xf3) { // CVTTPS2DQ
					this.usesXmm = true;
					const loadSrc = this.readXmmF32ToVars(m);
					const c = (v: string, i: number) => `f = Math.trunc(${v}); xmm[${dst4 + i}] = (!Number.isFinite(f) || f < -2147483648 || f > 2147483647) ? 2147483648 : (f | 0) >>> 0;`;
					this.insns.push({ body: `{ ${loadSrc} ${c('b0', 0)} ${c('b1', 1)} ${c('b2', 2)} ${c('b3', 3)} }`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (op16) { // CVTPS2DQ
					this.usesXmm = true;
					const loadSrc = this.readXmmF32ToVars(m);
					const c = (v: string, i: number) => `f = sseRound(${v}, mx); xmm[${dst4 + i}] = (!Number.isFinite(f) || f < -2147483648 || f > 2147483647) ? 2147483648 : (f | 0) >>> 0;`;
					this.insns.push({ body: `{ ${loadSrc} const mx = cpu.mxcsr; ${c('b0', 0)} ${c('b1', 1)} ${c('b2', 2)} ${c('b3', 3)} }`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else { // CVTDQ2PS
					this.usesXmmF = true;
					const loadSrc = this.readXmm128ToTemps(m);
					this.insns.push({
						body: `${loadSrc} xf32[${dst4}] = x0 | 0; xf32[${dst4 + 1}] = x1 | 0; xf32[${dst4 + 2}] = x2 | 0; xf32[${dst4 + 3}] = x3 | 0;`,
						flagCode: '',
						readsFlags: false,
						writesAllArith: false,
					});
				}
				return true;
			}

			case 0x60: // PUNPCKLBW xmm, xmm/m128 (66)
			case 0x68: { // PUNPCKHBW xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU8 = true;
				const dst16 = m.reg * 16;
				const loadSrc = this.readXmm128ToTemps(m);
				const hi = op2 === 0x68;
				const srcOff = hi ? 8 : 0;
				const body = `${loadSrc} for (let i = 0; i < 8; i++) S[i] = xu8[${dst16 + srcOff} + i]; { const w0 = ${hi ? 'x2' : 'x0'}, w1 = ${hi ? 'x3' : 'x1'}; for (let i = 0; i < 4; i++) { xu8[${dst16} + i * 2] = S[i]; xu8[${dst16} + i * 2 + 1] = (w0 >>> (i << 3)) & 255; xu8[${dst16 + 8} + i * 2] = S[i + 4]; xu8[${dst16 + 8} + i * 2 + 1] = (w1 >>> (i << 3)) & 255; } }`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x61: // PUNPCKLWD xmm, xmm/m128 (66)
			case 0x69: { // PUNPCKHWD xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU16 = true;
				const dst8 = m.reg * 8;
				const loadSrc = this.readXmm128ToTemps(m);
				const hi = op2 === 0x69;
				const off = hi ? 4 : 0;
				const w0 = hi ? 'x2' : 'x0';
				const w1 = hi ? 'x3' : 'x1';
				const body = `${loadSrc} { const d0 = xu16[${dst8 + off}], d1 = xu16[${dst8 + off + 1}], d2 = xu16[${dst8 + off + 2}], d3 = xu16[${dst8 + off + 3}]; xu16[${dst8}] = d0; xu16[${dst8 + 1}] = ${w0} & 65535; xu16[${dst8 + 2}] = d1; xu16[${dst8 + 3}] = ${w0} >>> 16; xu16[${dst8 + 4}] = d2; xu16[${dst8 + 5}] = ${w1} & 65535; xu16[${dst8 + 6}] = d3; xu16[${dst8 + 7}] = ${w1} >>> 16; }`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x62: // PUNPCKLDQ xmm, xmm/m128 (66)
			case 0x6a: { // PUNPCKHDQ xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const body = op2 === 0x62
					? `${loadSrc} ua = xmm[${dst}]; ub = xmm[${dst + 1}]; xmm[${dst}] = ua; xmm[${dst + 1}] = x0; xmm[${dst + 2}] = ub; xmm[${dst + 3}] = x1;`
					: `${loadSrc} ua = xmm[${dst + 2}]; ub = xmm[${dst + 3}]; xmm[${dst}] = ua; xmm[${dst + 1}] = x2; xmm[${dst + 2}] = ub; xmm[${dst + 3}] = x3;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x6c: // PUNPCKLQDQ xmm, xmm/m128 (66)
			case 0x6d: { // PUNPCKHQDQ xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const body = op2 === 0x6c
					? `${loadSrc} xmm[${dst + 2}] = x0; xmm[${dst + 3}] = x1;`
					: `${loadSrc} xmm[${dst}] = xmm[${dst + 2}]; xmm[${dst + 1}] = xmm[${dst + 3}]; xmm[${dst + 2}] = x2; xmm[${dst + 3}] = x3;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x63: // PACKSSWB xmm, xmm/m128 (66)
			case 0x67: { // PACKUSWB xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU8 = true;
				this.usesXmmI16 = true;
				const dst16 = m.reg * 16;
				const dst8 = m.reg * 8;
				const loadSrc = this.readXmm128ToTemps(m);
				const clamp = op2 === 0x67
					? '(v < 0 ? 0 : v > 255 ? 255 : v)'
					: '((v < -128 ? -128 : v > 127 ? 127 : v) & 255)';
				const body = `${loadSrc} for (let i = 0; i < 8; i++) { const v = xi16[${dst8} + i]; S[i] = ${clamp}; } { const sw = [x0, x1, x2, x3]; for (let i = 0; i < 4; i++) { let v = (sw[i] << 16) >> 16; S[8 + i * 2] = ${clamp}; v = sw[i] >> 16; S[9 + i * 2] = ${clamp}; } } for (let i = 0; i < 16; i++) xu8[${dst16} + i] = S[i];`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x6b: { // PACKSSDW xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmI16 = true;
				this.usesXmmI32 = true;
				const dst8 = m.reg * 8;
				const dst4 = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const c = (expr: string) => `{ const v = ${expr}; t = v < -32768 ? -32768 : v > 32767 ? 32767 : v; }`;
				const body = `${loadSrc} { const d0 = xi32[${dst4}], d1 = xi32[${dst4 + 1}], d2 = xi32[${dst4 + 2}], d3 = xi32[${dst4 + 3}]; ${c('d0')} xi16[${dst8}] = t; ${c('d1')} xi16[${dst8 + 1}] = t; ${c('d2')} xi16[${dst8 + 2}] = t; ${c('d3')} xi16[${dst8 + 3}] = t; ${c('x0 | 0')} xi16[${dst8 + 4}] = t; ${c('x1 | 0')} xi16[${dst8 + 5}] = t; ${c('x2 | 0')} xi16[${dst8 + 6}] = t; ${c('x3 | 0')} xi16[${dst8 + 7}] = t; }`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x64: { // PCMPGTB xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU8 = true;
				this.usesXmmI8 = true;
				const dst16 = m.reg * 16;
				const loadSrc = this.readXmm128ToTemps(m);
				const body = `${loadSrc} for (let i = 0; i < 16; i++) { const sb = (((i < 4 ? x0 : i < 8 ? x1 : i < 12 ? x2 : x3) >>> ((i & 3) << 3)) << 24) >> 24; xu8[${dst16} + i] = xi8[${dst16} + i] > sb ? 255 : 0; }`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x65: { // PCMPGTW xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU16 = true;
				this.usesXmmI16 = true;
				const dst8 = m.reg * 8;
				const loadSrc = this.readXmm128ToTemps(m);
				const cmp = (lane: number, expr: string) => `xu16[${dst8 + lane}] = xi16[${dst8 + lane}] > (${expr}) ? 65535 : 0;`;
				const body = `${loadSrc} ${cmp(0, '(x0 << 16) >> 16')} ${cmp(1, 'x0 >> 16')} ${cmp(2, '(x1 << 16) >> 16')} ${cmp(3, 'x1 >> 16')} ${cmp(4, '(x2 << 16) >> 16')} ${cmp(5, 'x2 >> 16')} ${cmp(6, '(x3 << 16) >> 16')} ${cmp(7, 'x3 >> 16')}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x66: { // PCMPGTD xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmI32 = true;
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const body = `${loadSrc} xmm[${dst}] = xi32[${dst}] > (x0 | 0) ? 4294967295 : 0; xmm[${dst + 1}] = xi32[${dst + 1}] > (x1 | 0) ? 4294967295 : 0; xmm[${dst + 2}] = xi32[${dst + 2}] > (x2 | 0) ? 4294967295 : 0; xmm[${dst + 3}] = xi32[${dst + 3}] > (x3 | 0) ? 4294967295 : 0;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x6e: { // MOVD xmm (66) / mm (NP), r/m32
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					this.usesXmm = true;
					const dst = m.reg * 4;
					const body = `${prefix}xmm[${dst}] = (${this.readRm(m, 32)}) >>> 0; xmm[${dst + 1}] = 0; xmm[${dst + 2}] = 0; xmm[${dst + 3}] = 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.reg * 2;
					const body = `${prefix}mm[${dst}] = (${this.readRm(m, 32)}) >>> 0; mm[${dst + 1}] = 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x6f: { // MOVDQA (66) / MOVDQU (F3) xmm, xmm/m128 / MOVQ (NP) mm, mm/m64
				if (rep === 0xf2) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16 || rep === 0xf3) {
					const dst = m.reg * 4;
					const body = `${this.readXmm128ToTemps(m)} xmm[${dst}] = x0; xmm[${dst + 1}] = x1; xmm[${dst + 2}] = x2; xmm[${dst + 3}] = x3;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.reg * 2;
					const loadSrc = this.readMm64ToTemps(m, 'ua', 'ub');
					const body = `${loadSrc} mm[${dst}] = ua; mm[${dst + 1}] = ub;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xc6: { // SHUFPS (NP) / SHUFPD (66) xmm, xmm/m128, imm8
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				if (op16) {
					const s0 = (imm & 1) === 0 ? `xmm[${dst}]` : `xmm[${dst + 2}]`;
					const s1 = (imm & 1) === 0 ? `xmm[${dst + 1}]` : `xmm[${dst + 3}]`;
					const s2 = (imm & 2) === 0 ? 'x0' : 'x2';
					const s3 = (imm & 2) === 0 ? 'x1' : 'x3';
					this.insns.push({
						body: `${loadSrc} { const d0 = ${s0}, d1 = ${s1}, d2 = ${s2}, d3 = ${s3}; xmm[${dst}] = d0; xmm[${dst + 1}] = d1; xmm[${dst + 2}] = d2; xmm[${dst + 3}] = d3; }`,
						flagCode: '',
						readsFlags: false,
						writesAllArith: false,
					});
				} else {
					const a0 = `xmm[${dst + (imm & 3)}]`;
					const a1 = `xmm[${dst + ((imm >>> 2) & 3)}]`;
					const b0 = `x${(imm >>> 4) & 3}`;
					const b1 = `x${(imm >>> 6) & 3}`;
					this.insns.push({
						body: `${loadSrc} { const d0 = ${a0}, d1 = ${a1}, d2 = ${b0}, d3 = ${b1}; xmm[${dst}] = d0; xmm[${dst + 1}] = d1; xmm[${dst + 2}] = d2; xmm[${dst + 3}] = d3; }`,
						flagCode: '',
						readsFlags: false,
						writesAllArith: false,
					});
				}
				return true;
			}

			case 0x70: { // PSHUFD (66) / PSHUFHW (F3) / PSHUFLW (F2)
				if (!op16 && rep === 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const i0 = imm & 3;
				const i1 = (imm >>> 2) & 3;
				const i2 = (imm >>> 4) & 3;
				const i3 = (imm >>> 6) & 3;
				if (rep === 0xf3) { // PSHUFHW xmm, xmm/m128, imm8
					const pick16 = (k: number) => k === 0 ? '(x2 & 65535)' : k === 1 ? '(x2 >>> 16)' : k === 2 ? '(x3 & 65535)' : '(x3 >>> 16)';
					const picks = [i0, i1, i2, i3].map((k) => pick16(k));
					const body = `${loadSrc} xmm[${dst}] = x0; xmm[${dst + 1}] = x1; xmm[${dst + 2}] = (${picks[0]} | (${picks[1]} << 16)) >>> 0; xmm[${dst + 3}] = (${picks[2]} | (${picks[3]} << 16)) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					return true;
				}
				if (rep === 0xf2) { // PSHUFLW xmm, xmm/m128, imm8
					const lane = (k: number) => k === 0 ? `(x0 & 65535)` : k === 1 ? `(x0 >>> 16)` : k === 2 ? `(x1 & 65535)` : `(x1 >>> 16)`;
					const body = `${loadSrc} xmm[${dst}] = (${lane(i0)} | (${lane(i1)} << 16)) >>> 0; xmm[${dst + 1}] = (${lane(i2)} | (${lane(i3)} << 16)) >>> 0; xmm[${dst + 2}] = x2; xmm[${dst + 3}] = x3;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					return true;
				}
				// PSHUFD (66)
				const body = `${loadSrc} xmm[${dst}] = x${i0}; xmm[${dst + 1}] = x${i1}; xmm[${dst + 2}] = x${i2}; xmm[${dst + 3}] = x${i3};`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x71: { // PSRLW /2, PSRAW /4, PSLLW /6 imm8 (66 xmm / NP mm)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || m.isMem || !this.canFetch(1)) { this.eip = insnEip; return false; }
				if (m.reg !== 2 && m.reg !== 4 && m.reg !== 6) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				if (op16) {
					const r8 = m.rm * 8;
					if (m.reg === 2) { // PSRLW
						this.usesXmmU16 = true;
						const body = imm >= 16
							? `xu16[${r8}] = 0; xu16[${r8 + 1}] = 0; xu16[${r8 + 2}] = 0; xu16[${r8 + 3}] = 0; xu16[${r8 + 4}] = 0; xu16[${r8 + 5}] = 0; xu16[${r8 + 6}] = 0; xu16[${r8 + 7}] = 0;`
							: imm === 0 ? '' : `xu16[${r8}] >>>= ${imm}; xu16[${r8 + 1}] >>>= ${imm}; xu16[${r8 + 2}] >>>= ${imm}; xu16[${r8 + 3}] >>>= ${imm}; xu16[${r8 + 4}] >>>= ${imm}; xu16[${r8 + 5}] >>>= ${imm}; xu16[${r8 + 6}] >>>= ${imm}; xu16[${r8 + 7}] >>>= ${imm};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else if (m.reg === 4) { // PSRAW
						this.usesXmmI16 = true;
						const sh = imm >= 16 ? 15 : imm;
						const body = sh === 0 ? '' : `xi16[${r8}] >>= ${sh}; xi16[${r8 + 1}] >>= ${sh}; xi16[${r8 + 2}] >>= ${sh}; xi16[${r8 + 3}] >>= ${sh}; xi16[${r8 + 4}] >>= ${sh}; xi16[${r8 + 5}] >>= ${sh}; xi16[${r8 + 6}] >>= ${sh}; xi16[${r8 + 7}] >>= ${sh};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else { // PSLLW
						this.usesXmmU16 = true;
						const body = imm >= 16
							? `xu16[${r8}] = 0; xu16[${r8 + 1}] = 0; xu16[${r8 + 2}] = 0; xu16[${r8 + 3}] = 0; xu16[${r8 + 4}] = 0; xu16[${r8 + 5}] = 0; xu16[${r8 + 6}] = 0; xu16[${r8 + 7}] = 0;`
							: imm === 0 ? '' : `xu16[${r8}] <<= ${imm}; xu16[${r8 + 1}] <<= ${imm}; xu16[${r8 + 2}] <<= ${imm}; xu16[${r8 + 3}] <<= ${imm}; xu16[${r8 + 4}] <<= ${imm}; xu16[${r8 + 5}] <<= ${imm}; xu16[${r8 + 6}] <<= ${imm}; xu16[${r8 + 7}] <<= ${imm};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					}
				} else {
					this.usesMmU16 = true;
					const r4 = m.rm * 4;
					if (m.reg === 2) {
						const body = imm >= 16
							? `mu16[${r4}] = 0; mu16[${r4 + 1}] = 0; mu16[${r4 + 2}] = 0; mu16[${r4 + 3}] = 0;`
							: imm === 0 ? '' : `mu16[${r4}] >>>= ${imm}; mu16[${r4 + 1}] >>>= ${imm}; mu16[${r4 + 2}] >>>= ${imm}; mu16[${r4 + 3}] >>>= ${imm};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else if (m.reg === 4) {
						const sh = imm >= 16 ? 15 : imm;
						const body = sh === 0 ? '' : `mu16[${r4}] = ((mu16[${r4}] << 16) >> ${16 + sh}) & 65535; mu16[${r4 + 1}] = ((mu16[${r4 + 1}] << 16) >> ${16 + sh}) & 65535; mu16[${r4 + 2}] = ((mu16[${r4 + 2}] << 16) >> ${16 + sh}) & 65535; mu16[${r4 + 3}] = ((mu16[${r4 + 3}] << 16) >> ${16 + sh}) & 65535;`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else {
						const body = imm >= 16
							? `mu16[${r4}] = 0; mu16[${r4 + 1}] = 0; mu16[${r4 + 2}] = 0; mu16[${r4 + 3}] = 0;`
							: imm === 0 ? '' : `mu16[${r4}] <<= ${imm}; mu16[${r4 + 1}] <<= ${imm}; mu16[${r4 + 2}] <<= ${imm}; mu16[${r4 + 3}] <<= ${imm};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					}
				}
				return true;
			}

			case 0x72: { // PSRLD /2, PSRAD /4, PSLLD /6 imm8 (66 xmm / NP mm)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || m.isMem || !this.canFetch(1)) { this.eip = insnEip; return false; }
				if (m.reg !== 2 && m.reg !== 4 && m.reg !== 6) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				if (op16) {
					this.usesXmm = true;
					const r4 = m.rm * 4;
					if (m.reg === 2) { // PSRLD
						const body = imm >= 32
							? `xmm[${r4}] = 0; xmm[${r4 + 1}] = 0; xmm[${r4 + 2}] = 0; xmm[${r4 + 3}] = 0;`
							: imm === 0 ? '' : `xmm[${r4}] >>>= ${imm}; xmm[${r4 + 1}] >>>= ${imm}; xmm[${r4 + 2}] >>>= ${imm}; xmm[${r4 + 3}] >>>= ${imm};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else if (m.reg === 4) { // PSRAD
						const sh = imm >= 32 ? 31 : imm;
						const body = sh === 0 ? '' : `xmm[${r4}] = ((xmm[${r4}] | 0) >> ${sh}) >>> 0; xmm[${r4 + 1}] = ((xmm[${r4 + 1}] | 0) >> ${sh}) >>> 0; xmm[${r4 + 2}] = ((xmm[${r4 + 2}] | 0) >> ${sh}) >>> 0; xmm[${r4 + 3}] = ((xmm[${r4 + 3}] | 0) >> ${sh}) >>> 0;`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else { // PSLLD
						const body = imm >= 32
							? `xmm[${r4}] = 0; xmm[${r4 + 1}] = 0; xmm[${r4 + 2}] = 0; xmm[${r4 + 3}] = 0;`
							: imm === 0 ? '' : `xmm[${r4}] = (xmm[${r4}] << ${imm}) >>> 0; xmm[${r4 + 1}] = (xmm[${r4 + 1}] << ${imm}) >>> 0; xmm[${r4 + 2}] = (xmm[${r4 + 2}] << ${imm}) >>> 0; xmm[${r4 + 3}] = (xmm[${r4 + 3}] << ${imm}) >>> 0;`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					}
				} else {
					this.usesMm = true;
					const r2 = m.rm * 2;
					if (m.reg === 2) {
						const body = imm >= 32
							? `mm[${r2}] = 0; mm[${r2 + 1}] = 0;`
							: imm === 0 ? '' : `mm[${r2}] >>>= ${imm}; mm[${r2 + 1}] >>>= ${imm};`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else if (m.reg === 4) {
						const sh = imm >= 32 ? 31 : imm;
						const body = sh === 0 ? '' : `mm[${r2}] = ((mm[${r2}] | 0) >> ${sh}) >>> 0; mm[${r2 + 1}] = ((mm[${r2 + 1}] | 0) >> ${sh}) >>> 0;`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					} else {
						const body = imm >= 32
							? `mm[${r2}] = 0; mm[${r2 + 1}] = 0;`
							: imm === 0 ? '' : `mm[${r2}] = (mm[${r2}] << ${imm}) >>> 0; mm[${r2 + 1}] = (mm[${r2 + 1}] << ${imm}) >>> 0;`;
						this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					}
				}
				return true;
			}

			case 0x73: { // PSRLQ / PSLLQ imm8 (/2, /6) for mm/xmm; PSRLDQ / PSLLDQ imm8 (/3, /7) for xmm (66)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || m.isMem || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				if (op16 && (m.reg === 3 || m.reg === 7)) {
					this.usesXmm = true;
					const dst = m.rm * 4;
					const n = imm > 16 ? 16 : imm;
					if (n === 0) {
						this.insns.push({ body: '', flagCode: '', readsFlags: false, writesAllArith: false });
						return true;
					}
					if (n === 16) {
						this.insns.push({ body: `xmm[${dst}] = 0; xmm[${dst + 1}] = 0; xmm[${dst + 2}] = 0; xmm[${dst + 3}] = 0;`, flagCode: '', readsFlags: false, writesAllArith: false });
						return true;
					}
					const wholeWords = n >>> 2;
					const bitShift = (n & 3) * 8;
					const getSrc = (idx: number) => idx >= 0 && idx < 4 ? `x${idx}` : '0';
					const outExprs: string[] = [];
					for (let w = 0; w < 4; w++) {
						if (m.reg === 3) { // PSRLDQ
							const lo = getSrc(w + wholeWords);
							if (bitShift === 0) {
								outExprs.push(`xmm[${dst + w}] = ${lo};`);
							} else {
								const hi = getSrc(w + wholeWords + 1);
								outExprs.push(`xmm[${dst + w}] = ((${lo} >>> ${bitShift}) | (${hi} << ${32 - bitShift})) >>> 0;`);
							}
						} else { // PSLLDQ
							const hi = getSrc(w - wholeWords);
							if (bitShift === 0) {
								outExprs.push(`xmm[${dst + w}] = ${hi};`);
							} else {
								const lo = getSrc(w - wholeWords - 1);
								outExprs.push(`xmm[${dst + w}] = ((${hi} << ${bitShift}) | (${lo} >>> ${32 - bitShift})) >>> 0;`);
							}
						}
					}
					const body = `x0 = xmm[${dst}]; x1 = xmm[${dst + 1}]; x2 = xmm[${dst + 2}]; x3 = xmm[${dst + 3}]; ${outExprs.join(' ')}`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					return true;
				}
				if (m.reg !== 2 && m.reg !== 6) { this.eip = insnEip; return false; }
				const dir = m.reg === 2 ? 'r' : 'l';
				if (op16) {
					this.usesXmm = true;
					const dst = m.rm * 4;
					const body = `${this.emitShiftQ64('xmm', dst, dir, imm)} ${this.emitShiftQ64('xmm', dst + 2, dir, imm)}`.trim();
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.rm * 2;
					const body = this.emitShiftQ64('mm', dst, dir, imm);
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x74: { // PCMPEQB xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU8 = true;
				const dst16 = m.reg * 16;
				const loadSrc = this.readXmm128ToTemps(m);
				const body = `${loadSrc} for (let i = 0; i < 16; i++) { const sb = ((i < 4 ? x0 : i < 8 ? x1 : i < 12 ? x2 : x3) >>> ((i & 3) << 3)) & 255; xu8[${dst16} + i] = xu8[${dst16} + i] === sb ? 255 : 0; }`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x75: { // PCMPEQW xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU16 = true;
				const dst8 = m.reg * 8;
				const loadSrc = this.readXmm128ToTemps(m);
				const cmp = (lane: number, expr: string) => `xu16[${dst8 + lane}] = xu16[${dst8 + lane}] === (${expr}) ? 65535 : 0;`;
				const body = `${loadSrc} ${cmp(0, 'x0 & 65535')} ${cmp(1, 'x0 >>> 16')} ${cmp(2, 'x1 & 65535')} ${cmp(3, 'x1 >>> 16')} ${cmp(4, 'x2 & 65535')} ${cmp(5, 'x2 >>> 16')} ${cmp(6, 'x3 & 65535')} ${cmp(7, 'x3 >>> 16')}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x76: { // PCMPEQD xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const body = `${loadSrc} xmm[${dst}] = xmm[${dst}] === x0 ? 4294967295 : 0; xmm[${dst + 1}] = xmm[${dst + 1}] === x1 ? 4294967295 : 0; xmm[${dst + 2}] = xmm[${dst + 2}] === x2 ? 4294967295 : 0; xmm[${dst + 3}] = xmm[${dst + 3}] === x3 ? 4294967295 : 0;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x77: { // EMMS
				if (op16 || rep !== 0) break;
				this.insns.push({ body: 'cpu.fpuTagWord = 65535; cpu.fpuTop = 0;', flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0x7c: // HADDPS (F2) / HADDPD (66)
			case 0x7d: { // HSUBPS (F2) / HSUBPD (66)
				if (rep !== 0xf2 && !op16) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const opCh = op2 === 0x7c ? '+' : '-';
				if (rep === 0xf2) { // HADDPS / HSUBPS
					const dst4 = m.reg * 4;
					const loadSrc = this.readXmmF32ToVars(m);
					const body = `{ ${loadSrc} const a0 = xf32[${dst4}], a1 = xf32[${dst4 + 1}], a2 = xf32[${dst4 + 2}], a3 = xf32[${dst4 + 3}]; xf32[${dst4}] = a0 ${opCh} a1; xf32[${dst4 + 1}] = a2 ${opCh} a3; xf32[${dst4 + 2}] = b0 ${opCh} b1; xf32[${dst4 + 3}] = b2 ${opCh} b3; }`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else { // HADDPD / HSUBPD
					const dst2 = m.reg * 2;
					const loadSrc = this.readXmmF64ToTemps(m);
					const body = `${loadSrc} { const a0 = xf64[${dst2}], a1 = xf64[${dst2 + 1}]; xf64[${dst2}] = a0 ${opCh} a1; xf64[${dst2 + 1}] = fa ${opCh} fb; }`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x7e: { // MOVD r/m32, xmm (66) / MOVQ xmm, xmm/m64 (F3) / MOVD r/m32, mm (NP)
				if (rep === 0xf2) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (rep === 0xf3) { // MOVQ xmm, xmm/m64
					this.usesXmm = true;
					const dst = m.reg * 4;
					let loadSrc: string;
					if (m.isMem) {
						this.usesMem = true;
						loadSrc = `a = ${m.addrExpr}; if (a + 8 <= memLen) { if ((a & 3) === 0) { x0 = u32[a >>> 2]; x1 = u32[(a >>> 2) + 1]; } else { x0 = view.getUint32(a, true); x1 = view.getUint32(a + 4, true); } } else { x0 = mem.readU32(a); x1 = mem.readU32((a + 4) >>> 0); }`;
					} else {
						const src = m.rm * 4;
						loadSrc = `x0 = xmm[${src}]; x1 = xmm[${src + 1}];`;
					}
					const body = `${loadSrc} xmm[${dst}] = x0; xmm[${dst + 1}] = x1; xmm[${dst + 2}] = 0; xmm[${dst + 3}] = 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (op16) { // MOVD r/m32, xmm
					this.usesXmm = true;
					const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
					const body = `${prefix}${this.writeRm(m, 32, `xmm[${m.reg * 4}]`)}`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else { // MOVD r/m32, mm
					this.usesMm = true;
					const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
					const body = `${prefix}${this.writeRm(m, 32, `mm[${m.reg * 2}]`)}`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0x7f: { // MOVDQA (66) / MOVDQU (F3) xmm/m128, xmm / MOVQ (NP) mm/m64, mm
				if (rep === 0xf2) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16 || rep === 0xf3) {
					const body = this.writeXmm128FromReg(m, m.reg);
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
					if (m.simpleBase !== undefined && m.simpleDisp !== undefined) {
						this.fillStores.push({ baseReg: m.simpleBase, disp: m.simpleDisp, srcReg: m.reg, idx: this.insns.length - 1 });
						this.fillStepOk = true;
					}
				} else {
					this.usesMm = true;
					const src = m.reg * 2;
					const body = this.writeMm64FromExprs(m, `mm[${src}]`, `mm[${src + 1}]`);
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xa4: // SHLD r/m, r, imm8
			case 0xac: { // SHRD r/m, r, imm8
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				const count = imm & 31;
				if (count === 0) {
					this.insns.push({ body: '', flagCode: '', readsFlags: false, writesAllArith: false });
					return true;
				}
				const isRight = op2 === 0xac;
				const bits: 16 | 32 = op16 ? 16 : 32;
				const mask = op16 ? 65535 : -1;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const srcExpr = op16 ? this.getReg16Expr(m.reg) : `(${this.readReg(m.reg)} >>> 0)`;
				this.usesFlags = true;
				this.writesFlags = true;
				if (op16 && count >= 16) {
					const rem = count - 16;
					const cfExpr = isRight
						? (rem === 0 ? '((ua >>> 15) & 1)' : `((ub >>> ${rem - 1}) & 1)`)
						: (rem === 0 ? '(ua & 1)' : `((ub >>> ${16 - rem}) & 1)`);
					const resExpr = isRight ? `((ub >>> ${rem}) & 65535)` : `((ub << ${rem}) & 65535)`;
					const body = `${prefix}ua = ${this.readRm(m, 16)}; ub = ${srcExpr}; t = ${resExpr}; ${this.writeRm(m, 16, 't')}`;
					const flagCode = `ef = (ef & -214) | ${cfExpr} | (t === 0 ? 64 : 0) | ((t >>> 8) & 128) | (P[t & 255] << 2);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
					return true;
				}
				if (bits === 32) {
					const cfExpr = isRight ? `((ua >>> ${count - 1}) & 1)` : `((ua >>> ${32 - count}) & 1)`;
					const resExpr = isRight
						? `((ua >>> ${count}) | (ub << ${32 - count})) | 0`
						: `((ua << ${count}) | (ub >>> ${32 - count})) | 0`;
					const body = `${prefix}ua = (${this.readRm(m, 32)}) >>> 0; ub = ${srcExpr}; t = ${resExpr}; ${this.writeRm(m, 32, 't')}`;
					const ofBit = count === 1
						? (isRight ? ` | ((((t ^ ua) >>> 31) & 1) << 11)` : ` | (((((t >>> 31) ^ ${cfExpr}) & 1)) << 11)`)
						: '';
					const clearMask = count === 1 ? -2262 : -214;
					const flagCode = `ef = (ef & ${clearMask}) | ${cfExpr} | (t === 0 ? 64 : 0) | ((t >>> 31) << 7) | (P[t & 255] << 2)${ofBit};`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				} else {
					const cfExpr = isRight ? `((ua >>> ${count - 1}) & 1)` : `((ua >>> ${16 - count}) & 1)`;
					const resExpr = isRight
						? `(((ua >>> ${count}) | (ub << ${16 - count})) & ${mask})`
						: `(((ua << ${count}) | (ub >>> ${16 - count})) & ${mask})`;
					const body = `${prefix}ua = ${this.readRm(m, 16)}; ub = ${srcExpr}; t = ${resExpr}; ${this.writeRm(m, 16, 't')}`;
					const ofBit = count === 1
						? (isRight ? ` | ((((t ^ ua) >>> 15) & 1) << 11)` : ` | (((((t >>> 15) ^ ${cfExpr}) & 1)) << 11)`)
						: '';
					const clearMask = count === 1 ? -2262 : -214;
					const flagCode = `ef = (ef & ${clearMask}) | ${cfExpr} | (t === 0 ? 64 : 0) | ((t >>> 8) & 128) | (P[t & 255] << 2)${ofBit};`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				}
				return true;
			}

			case 0xaf: { // IMUL r32/16, r/m
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesFlags = true;
				this.writesFlags = true;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					const lhs = `(((${this.getReg16Expr(m.reg)}) << 16) >> 16)`;
					const rhs = `(((${this.readRm(m, 16)}) << 16) >> 16)`;
					const body = `${prefix}f = ${lhs} * ${rhs}; ${this.setReg16Stmt(m.reg, 'f')}`;
					const flagCode = `ef = (ef & -2050) | ((f < -32768 || f > 32767) ? 2049 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				} else {
					const lhs = this.touchReg(m.reg);
					const body = `${prefix}ua = ${lhs}; ub = (${this.readRm(m, 32)}) | 0; t = Math.imul(ua, ub); ${lhs} = t;`;
					const flagCode = `ef = (ef & -2050) | ((ua * ub !== t) ? 2049 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				}
				return true;
			}

			case 0xb1: { // CMPXCHG r/m32/16, r (also handles LOCK prefix 0xF0)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesFlags = true;
				this.writesFlags = true;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					const ax = this.touchReg(0);
					const src = this.getReg16Expr(m.reg);
					const body = `${prefix}ub = ${this.readRm(m, 16)}; ua = ${ax} & 65535; f = ua - ub; t = f & 65535; if (ua === ub) { ${this.writeRm(m, 16, src)} } else { ${ax} = (${ax} & -65536) | ub; }`;
					const flagCode = `ef = (ef & -2262) | (f < 0 ? 1 : 0) | (((((ua ^ ub) & (ua ^ t)) >>> 15) & 1) << 11) | ((ua ^ ub ^ t) & 16) | (t === 0 ? 64 : 0) | ((t >>> 8) & 128) | (P[t & 255] << 2);`;
					this.insns.push({ body, flagCode, readsFlags: false, writesAllArith: true });
				} else {
					const eax = this.touchReg(0);
					const src = this.readReg(m.reg);
					const body = `${prefix}ub = (${this.readRm(m, 32)}) >>> 0; ua = ${eax} >>> 0; f = ua - ub; t = f | 0; if (ua === ub) { ${this.writeRm(m, 32, src)} } else { ${eax} = ub | 0; }`;
					const flagCode = `ef = (ef & -2262) | (f < 0 ? 1 : 0) | ((((ua ^ ub) & (ua ^ t)) >>> 31) << 11) | ((ua ^ ub ^ t) & 16) | (t === 0 ? 64 : 0) | ((t >>> 31) << 7) | (P[t & 255] << 2);`;
					this.insns.push({ body, flagCode, readsFlags: false, writesAllArith: true });
				}
				return true;
			}

			case 0xb6: { // MOVZX r32/16, r/m8
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const body = op16
					? `${prefix}${this.setReg16Stmt(m.reg, this.readRm(m, 8))}`
					: `${prefix}${this.writeReg(m.reg)} = ${this.readRm(m, 8)};`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xb7: { // MOVZX r32, r/m16
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push({ body: `${prefix}${this.writeReg(m.reg)} = ${this.readRm(m, 16)};`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xa3: // BT r/m, r
			case 0xab: // BTS r/m, r
			case 0xb3: // BTR r/m, r
			case 0xbb: { // BTC r/m, r
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesFlags = true;
				this.writesFlags = true;
				const opKind = op2 === 0xa3 ? 0 : op2 === 0xab ? 1 : op2 === 0xb3 ? 2 : 3;
				const bitMask = op16 ? 15 : 31;
				const bitReg = op16 ? this.getReg16Expr(m.reg) : this.readReg(m.reg);
				if (!m.isMem) {
					const val = op16 ? this.getReg16Expr(m.rm) : this.readReg(m.rm);
					let write = '';
					if (opKind === 1) {
						write = op16 ? this.setReg16Stmt(m.rm, 't | (1 << ub)') : `${this.touchReg(m.rm)} = (t | (1 << ub)) | 0;`;
					} else if (opKind === 2) {
						write = op16 ? this.setReg16Stmt(m.rm, 't & ~(1 << ub)') : `${this.touchReg(m.rm)} = (t & ~(1 << ub)) | 0;`;
					} else if (opKind === 3) {
						write = op16 ? this.setReg16Stmt(m.rm, 't ^ (1 << ub)') : `${this.touchReg(m.rm)} = (t ^ (1 << ub)) | 0;`;
					}
					const body = `ub = (${bitReg}) & ${bitMask}; t = ${val}; ${write}`;
					const flagCode = 'ef = (ef & -2) | ((t >>> ub) & 1);';
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				} else {
					const byteOffShift = op16 ? '((f << 16) >> 19)' : '(f >> 3)';
					let write = '';
					if (opKind === 1) write = this.writeMem8('a', 't | (1 << ub)');
					else if (opKind === 2) write = this.writeMem8('a', 't & ~(1 << ub)');
					else if (opKind === 3) write = this.writeMem8('a', 't ^ (1 << ub)');
					const body = `f = (${bitReg}) | 0; ub = f & 7; a = (${m.addrExpr} + ${byteOffShift}) >>> 0; t = ${this.readMem8('a')}; ${write}`;
					const flagCode = 'ef = (ef & -2) | ((t >>> ub) & 1);';
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				}
				return true;
			}

			case 0xba: { // Group 8: BT/BTS/BTR/BTC r/m, imm8
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1) || m.reg < 4 || m.reg > 7) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				const bitMask = op16 ? 15 : 31;
				const pos = imm & bitMask;
				this.usesFlags = true;
				this.writesFlags = true;
				const opKind = m.reg - 4; // 0=BT, 1=BTS, 2=BTR, 3=BTC
				if (!m.isMem) {
					const val = op16 ? this.getReg16Expr(m.rm) : this.readReg(m.rm);
					let write = '';
					if (opKind === 1) {
						write = op16 ? this.setReg16Stmt(m.rm, `t | ${1 << pos}`) : `${this.touchReg(m.rm)} = (t | ${1 << pos}) | 0;`;
					} else if (opKind === 2) {
						write = op16 ? this.setReg16Stmt(m.rm, `t & ${~(1 << pos)}`) : `${this.touchReg(m.rm)} = (t & ${~(1 << pos)}) | 0;`;
					} else if (opKind === 3) {
						write = op16 ? this.setReg16Stmt(m.rm, `t ^ ${1 << pos}`) : `${this.touchReg(m.rm)} = (t ^ ${1 << pos}) | 0;`;
					}
					const body = `t = ${val}; ${write}`;
					const flagCode = `ef = (ef & -2) | ((t >>> ${pos}) & 1);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				} else {
					const byteOff = pos >>> 3;
					const bitInByte = pos & 7;
					const mask = 1 << bitInByte;
					const addrCalc = byteOff === 0 ? `a = ${m.addrExpr};` : `a = (${m.addrExpr} + ${byteOff}) >>> 0;`;
					let write = '';
					if (opKind === 1) write = this.writeMem8('a', `t | ${mask}`);
					else if (opKind === 2) write = this.writeMem8('a', `t & ${~mask & 255}`);
					else if (opKind === 3) write = this.writeMem8('a', `t ^ ${mask}`);
					const body = `${addrCalc} t = ${this.readMem8('a')}; ${write}`;
					const flagCode = `ef = (ef & -2) | ((t >>> ${bitInByte}) & 1);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				}
				return true;
			}

			case 0xbc: // BSF r, r/m (F3: TZCNT)
			case 0xbd: { // BSR r, r/m (F3: LZCNT)
				if (rep === 0xf2) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesFlags = true;
				this.writesFlags = true;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const bits: 16 | 32 = op16 ? 16 : 32;
				const srcExpr = op16 ? this.readRm(m, 16) : `(${this.readRm(m, 32)}) >>> 0`;
				const writeDst = op16 ? (v: string) => this.setReg16Stmt(m.reg, v) : (v: string) => `${this.writeReg(m.reg)} = (${v}) | 0;`;
				if (rep === 0xf3) {
					const calc = op2 === 0xbc
						? `(ua === 0 ? ${bits} : (31 - Math.clz32(ua & -ua)))`
						: `(ua === 0 ? ${bits} : (Math.clz32(ua) - ${op16 ? 16 : 0}))`;
					const body = `${prefix}ua = ${srcExpr}; t = ${calc}; ${writeDst('t')}`;
					const flagCode = `ef = (ef & -66) | (ua === 0 ? 1 : 0) | (t === 0 ? 64 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				} else {
					const calc = op2 === 0xbc
						? `(31 - Math.clz32(ua & -ua))`
						: `(31 - Math.clz32(ua))`;
					const body = `${prefix}ua = ${srcExpr}; if (ua !== 0) { t = ${calc}; ${writeDst('t')} }`;
					const flagCode = `ef = (ef & -65) | (ua === 0 ? 64 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				}
				return true;
			}

			case 0xbe: { // MOVSX r32/16, r/m8
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const val = `(((${this.readRm(m, 8)}) << 24) >> 24)`;
				const body = op16
					? `${prefix}${this.setReg16Stmt(m.reg, val)}`
					: `${prefix}${this.writeReg(m.reg)} = ${val};`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xbf: { // MOVSX r32, r/m16
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const val = `(((${this.readRm(m, 16)}) << 16) >> 16)`;
				this.insns.push({ body: `${prefix}${this.writeReg(m.reg)} = ${val};`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xc1: { // XADD r/m32/16, r (also handles LOCK prefix 0xF0)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesFlags = true;
				this.writesFlags = true;
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				if (op16) {
					const reg = this.touchReg(m.reg);
					const body = `${prefix}ua = ${this.readRm(m, 16)}; ub = ${reg} & 65535; f = ua + ub; t = f & 65535; ${reg} = (${reg} & -65536) | ua; ${this.writeRm(m, 16, 't')}`;
					const flagCode = `ef = (ef & -2262) | (f > 65535 ? 1 : 0) | ((((~(ua ^ ub) & (ua ^ t)) >>> 15) & 1) << 11) | ((ua ^ ub ^ t) & 16) | (t === 0 ? 64 : 0) | ((t >>> 8) & 128) | (P[t & 255] << 2);`;
					this.insns.push({ body, flagCode, readsFlags: false, writesAllArith: true });
				} else {
					const reg = this.touchReg(m.reg);
					const body = `${prefix}ua = (${this.readRm(m, 32)}) >>> 0; ub = ${reg} >>> 0; f = ua + ub; t = f | 0; ${reg} = ua | 0; ${this.writeRm(m, 32, 't')}`;
					const flagCode = `ef = (ef & -2262) | (f > 4294967295 ? 1 : 0) | (((~(ua ^ ub) & (ua ^ t)) >>> 31) << 11) | ((ua ^ ub ^ t) & 16) | (t === 0 ? 64 : 0) | ((t >>> 31) << 7) | (P[t & 255] << 2);`;
					this.insns.push({ body, flagCode, readsFlags: false, writesAllArith: true });
				}
				return true;
			}

			case 0xc2: { // CMPPS / CMPPD / CMPSS / CMPSD
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const pred = this.fetchU8() & 7;
				const cmpExpr = (a: string, b: string) => {
					switch (pred) {
						case 0: return `(${a} === ${b})`;
						case 1: return `(${a} < ${b})`;
						case 2: return `(${a} <= ${b})`;
						case 3: return `(Number.isNaN(${a}) || Number.isNaN(${b}))`;
						case 4: return `!(${a} === ${b})`;
						case 5: return `!(${a} < ${b})`;
						case 6: return `!(${a} <= ${b})`;
						default: return `(!Number.isNaN(${a}) && !Number.isNaN(${b}))`;
					}
				};
				this.usesXmm = true;
				this.usesXmmF = true;
				const dst4 = m.reg * 4;
				const dst2 = m.reg * 2;
				if (rep === 0xf3) { // CMPSS
					const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
					const src = m.isMem ? this.readMemF32('a') : `xf32[${m.rm * 4}]`;
					this.usesFloatTemps = true;
					this.insns.push({ body: `${prefix}fa = xf32[${dst4}]; fb = ${src}; xmm[${dst4}] = ${cmpExpr('fa', 'fb')} ? 4294967295 : 0;`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (rep === 0xf2) { // CMPSD
					const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
					const src = m.isMem ? this.readMemF64('a') : `xf64[${m.rm * 2}]`;
					this.usesFloatTemps = true;
					this.insns.push({ body: `${prefix}fa = xf64[${dst2}]; fb = ${src}; t = ${cmpExpr('fa', 'fb')} ? 4294967295 : 0; xmm[${dst4}] = t; xmm[${dst4 + 1}] = t;`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (op16) { // CMPPD
					const loadSrc = this.readXmmF64ToTemps(m);
					this.insns.push({
						body: `${loadSrc} { const m0 = ${cmpExpr(`xf64[${dst2}]`, 'fa')} ? 4294967295 : 0, m1 = ${cmpExpr(`xf64[${dst2 + 1}]`, 'fb')} ? 4294967295 : 0; xmm[${dst4}] = m0; xmm[${dst4 + 1}] = m0; xmm[${dst4 + 2}] = m1; xmm[${dst4 + 3}] = m1; }`,
						flagCode: '',
						readsFlags: false,
						writesAllArith: false,
					});
				} else { // CMPPS
					const loadSrc = this.readXmmF32ToVars(m);
					this.insns.push({
						body: `{ ${loadSrc} const m0 = ${cmpExpr(`xf32[${dst4}]`, 'b0')} ? 4294967295 : 0, m1 = ${cmpExpr(`xf32[${dst4 + 1}]`, 'b1')} ? 4294967295 : 0, m2 = ${cmpExpr(`xf32[${dst4 + 2}]`, 'b2')} ? 4294967295 : 0, m3 = ${cmpExpr(`xf32[${dst4 + 3}]`, 'b3')} ? 4294967295 : 0; xmm[${dst4}] = m0; xmm[${dst4 + 1}] = m1; xmm[${dst4 + 2}] = m2; xmm[${dst4 + 3}] = m3; }`,
						flagCode: '',
						readsFlags: false,
						writesAllArith: false,
					});
				}
				return true;
			}

			case 0xc3: { // MOVNTI m32, r32
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				this.insns.push({ body: `${prefix}${this.writeRm(m, 32, this.readReg(m.reg))}`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xc4: { // PINSRW xmm/mm, r32/m16, imm8
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
				const val = m.isMem ? this.readMem16('a') : `(${this.readReg(m.rm)} & 65535)`;
				if (op16) {
					this.usesXmmU16 = true;
					this.insns.push({ body: `${prefix}xu16[${m.reg * 8 + (imm & 7)}] = ${val};`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMmU16 = true;
					this.insns.push({ body: `${prefix}mu16[${m.reg * 4 + (imm & 3)}] = ${val};`, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xc5: { // PEXTRW r32, xmm/mm, imm8
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || m.isMem || !this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				if (op16) {
					this.usesXmmU16 = true;
					this.insns.push({ body: `${this.writeReg(m.reg)} = xu16[${m.rm * 8 + (imm & 7)}];`, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMmU16 = true;
					this.insns.push({ body: `${this.writeReg(m.reg)} = mu16[${m.rm * 4 + (imm & 3)}];`, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xd4: { // PADDQ mm, mm/m64 (NP) / xmm, xmm/m128 (66)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16) {
					const dst = m.reg * 4;
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} f = xmm[${dst}] + x0; xmm[${dst}] = f >>> 0; xmm[${dst + 1}] = (xmm[${dst + 1}] + x1 + (f > 4294967295 ? 1 : 0)) >>> 0; f = xmm[${dst + 2}] + x2; xmm[${dst + 2}] = f >>> 0; xmm[${dst + 3}] = (xmm[${dst + 3}] + x3 + (f > 4294967295 ? 1 : 0)) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.reg * 2;
					const loadSrc = this.readMm64ToTemps(m, 'ua', 'ub');
					const body = `${loadSrc} f = mm[${dst}] + ua; mm[${dst}] = f >>> 0; mm[${dst + 1}] = (mm[${dst + 1}] + ub + (f > 4294967295 ? 1 : 0)) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xd5: { // PMULLW xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU16 = true;
				this.usesXmmI16 = true;
				const dst8 = m.reg * 8;
				const loadSrc = this.readXmm128ToTemps(m);
				const mul = (lane: number, expr: string) => `xu16[${dst8 + lane}] = (xi16[${dst8 + lane}] * (${expr})) & 65535;`;
				const body = `${loadSrc} ${mul(0, '(x0 << 16) >> 16')} ${mul(1, 'x0 >> 16')} ${mul(2, '(x1 << 16) >> 16')} ${mul(3, 'x1 >> 16')} ${mul(4, '(x2 << 16) >> 16')} ${mul(5, 'x2 >> 16')} ${mul(6, '(x3 << 16) >> 16')} ${mul(7, 'x3 >> 16')}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xe4: // PMULHUW xmm, xmm/m128 (66)
			case 0xe5: { // PMULHW xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU16 = true;
				if (op2 === 0xe5) this.usesXmmI16 = true;
				const dst8 = m.reg * 8;
				const loadSrc = this.readXmm128ToTemps(m);
				const mul = op2 === 0xe4
					? (lane: number, expr: string) => `xu16[${dst8 + lane}] = ((xu16[${dst8 + lane}] * (${expr})) >>> 16) & 65535;`
					: (lane: number, expr: string) => `xu16[${dst8 + lane}] = ((xi16[${dst8 + lane}] * (${expr})) >> 16) & 65535;`;
				const s = op2 === 0xe4
					? ['x0 & 65535', 'x0 >>> 16', 'x1 & 65535', 'x1 >>> 16', 'x2 & 65535', 'x2 >>> 16', 'x3 & 65535', 'x3 >>> 16']
					: ['(x0 << 16) >> 16', 'x0 >> 16', '(x1 << 16) >> 16', 'x1 >> 16', '(x2 << 16) >> 16', 'x2 >> 16', '(x3 << 16) >> 16', 'x3 >> 16'];
				const body = `${loadSrc} ${s.map((e, i) => mul(i, e)).join(' ')}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xd6: { // MOVQ xmm/m64, xmm (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmm = true;
				const src = m.reg * 4;
				let body: string;
				if (m.isMem) {
					this.usesMem = true;
					body = `a = ${m.addrExpr}; if (a + 8 <= memLen) { if ((a & 3) === 0) { u32[a >>> 2] = xmm[${src}]; u32[(a >>> 2) + 1] = xmm[${src + 1}]; } else { view.setUint32(a, xmm[${src}], true); view.setUint32(a + 4, xmm[${src + 1}], true); } } else { mem.writeU32(a, xmm[${src}]); mem.writeU32((a + 4) >>> 0, xmm[${src + 1}]); }`;
				} else {
					const dst = m.rm * 4;
					body = `xmm[${dst}] = xmm[${src}]; xmm[${dst + 1}] = xmm[${src + 1}]; xmm[${dst + 2}] = 0; xmm[${dst + 3}] = 0;`;
				}
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xd7: { // PMOVMSKB r32, xmm (66) / mm (NP)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m || m.isMem) { this.eip = insnEip; return false; }
				const dst = this.writeReg(m.reg);
				if (op16) {
					this.usesXmmU8 = true;
					const base = m.rm * 16;
					const body = `t = 0; for (let i = 0; i < 16; i++) { if ((xu8[${base} + i] & 128) !== 0) t |= 1 << i; } ${dst} = t;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMmU8 = true;
					const base = m.rm * 8;
					const body = `t = 0; for (let i = 0; i < 8; i++) { if ((mu8[${base} + i] & 128) !== 0) t |= 1 << i; } ${dst} = t;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xdb: { // PAND mm, mm/m64 (NP) / xmm, xmm/m128 (66)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16) {
					const dst = m.reg * 4;
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} xmm[${dst}] = (xmm[${dst}] & x0) >>> 0; xmm[${dst + 1}] = (xmm[${dst + 1}] & x1) >>> 0; xmm[${dst + 2}] = (xmm[${dst + 2}] & x2) >>> 0; xmm[${dst + 3}] = (xmm[${dst + 3}] & x3) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.reg * 2;
					const loadSrc = this.readMm64ToTemps(m, 'ua', 'ub');
					const body = `${loadSrc} mm[${dst}] = (mm[${dst}] & ua) >>> 0; mm[${dst + 1}] = (mm[${dst + 1}] & ub) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xdf: { // PANDN mm, mm/m64 (NP) / xmm, xmm/m128 (66)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16) {
					const dst = m.reg * 4;
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} xmm[${dst}] = ((~xmm[${dst}]) & x0) >>> 0; xmm[${dst + 1}] = ((~xmm[${dst + 1}]) & x1) >>> 0; xmm[${dst + 2}] = ((~xmm[${dst + 2}]) & x2) >>> 0; xmm[${dst + 3}] = ((~xmm[${dst + 3}]) & x3) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.reg * 2;
					const loadSrc = this.readMm64ToTemps(m, 'ua', 'ub');
					const body = `${loadSrc} mm[${dst}] = ((~mm[${dst}]) & ua) >>> 0; mm[${dst + 1}] = ((~mm[${dst + 1}]) & ub) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xe6: { // CVTDQ2PD (F3) / CVTPD2DQ (F2) / CVTTPD2DQ (66)
				if (!op16 && rep === 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (rep === 0xf3) { // CVTDQ2PD
					this.usesXmmF = true;
					const dst2 = m.reg * 2;
					let loadSrc: string;
					if (m.isMem) {
						this.usesMem = true;
						loadSrc = `a = ${m.addrExpr}; ua = (${this.readMem32('a')}) | 0; ub = (${this.readMem32('((a + 4) >>> 0)')}) | 0;`;
					} else {
						this.usesXmmI32 = true;
						loadSrc = `ua = xi32[${m.rm * 4}]; ub = xi32[${m.rm * 4 + 1}];`;
					}
					const body = `${loadSrc} xf64[${dst2}] = ua; xf64[${dst2 + 1}] = ub;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else if (rep === 0xf2) { // CVTPD2DQ
					this.usesXmm = true;
					this.usesXmmF = true;
					this.usesFloatTemps = true;
					const dst4 = m.reg * 4;
					const loadSrc = m.isMem
						? `a = ${m.addrExpr}; fa = ${this.readMemF64('a')}; fb = ${this.readMemF64('((a + 8) >>> 0)')};`
						: `fa = xf64[${m.rm * 2}]; fb = xf64[${m.rm * 2 + 1}];`;
					const body = `${loadSrc} { const mx = cpu.mxcsr; f = sseRound(fa, mx); xmm[${dst4}] = (!Number.isFinite(f) || f < -2147483648 || f > 2147483647) ? 2147483648 : (f | 0) >>> 0; f = sseRound(fb, mx); xmm[${dst4 + 1}] = (!Number.isFinite(f) || f < -2147483648 || f > 2147483647) ? 2147483648 : (f | 0) >>> 0; xmm[${dst4 + 2}] = 0; xmm[${dst4 + 3}] = 0; }`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else { // 66: CVTTPD2DQ
					this.usesXmm = true;
					this.usesXmmF = true;
					this.usesFloatTemps = true;
					const dst4 = m.reg * 4;
					const loadSrc = m.isMem
						? `a = ${m.addrExpr}; fa = ${this.readMemF64('a')}; fb = ${this.readMemF64('((a + 8) >>> 0)')};`
						: `fa = xf64[${m.rm * 2}]; fb = xf64[${m.rm * 2 + 1}];`;
					const body = `${loadSrc} f = Math.trunc(fa); xmm[${dst4}] = (!Number.isFinite(f) || f < -2147483648 || f > 2147483647) ? 2147483648 : (f | 0) >>> 0; f = Math.trunc(fb); xmm[${dst4 + 1}] = (!Number.isFinite(f) || f < -2147483648 || f > 2147483647) ? 2147483648 : (f | 0) >>> 0; xmm[${dst4 + 2}] = 0; xmm[${dst4 + 3}] = 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xe7: { // MOVNTDQ m128, xmm (66) / MOVNTQ m64, mm (NP)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16) {
					this.insns.push({ body: this.writeXmm128FromReg(m, m.reg), flagCode: '', readsFlags: false, writesAllArith: false });
					if (m.simpleBase !== undefined && m.simpleDisp !== undefined) {
						this.fillStores.push({ baseReg: m.simpleBase, disp: m.simpleDisp, srcReg: m.reg, idx: this.insns.length - 1 });
						this.fillStepOk = true;
					}
				} else {
					this.usesMm = true;
					const src = m.reg * 2;
					this.insns.push({ body: this.writeMm64FromExprs(m, `mm[${src}]`, `mm[${src + 1}]`), flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xeb: { // POR mm, mm/m64 (NP) / xmm, xmm/m128 (66)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16) {
					const dst = m.reg * 4;
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} xmm[${dst}] = (xmm[${dst}] | x0) >>> 0; xmm[${dst + 1}] = (xmm[${dst + 1}] | x1) >>> 0; xmm[${dst + 2}] = (xmm[${dst + 2}] | x2) >>> 0; xmm[${dst + 3}] = (xmm[${dst + 3}] | x3) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.reg * 2;
					const loadSrc = this.readMm64ToTemps(m, 'ua', 'ub');
					const body = `${loadSrc} mm[${dst}] = (mm[${dst}] | ua) >>> 0; mm[${dst + 1}] = (mm[${dst + 1}] | ub) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xef: { // PXOR mm, mm/m64 (NP) / xmm, xmm/m128 (66)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16) {
					const dst = m.reg * 4;
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} xmm[${dst}] = (xmm[${dst}] ^ x0) >>> 0; xmm[${dst + 1}] = (xmm[${dst + 1}] ^ x1) >>> 0; xmm[${dst + 2}] = (xmm[${dst + 2}] ^ x2) >>> 0; xmm[${dst + 3}] = (xmm[${dst + 3}] ^ x3) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.reg * 2;
					const loadSrc = this.readMm64ToTemps(m, 'ua', 'ub');
					const body = `${loadSrc} mm[${dst}] = (mm[${dst}] ^ ua) >>> 0; mm[${dst + 1}] = (mm[${dst + 1}] ^ ub) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xf4: { // PMULUDQ mm, mm/m64 (NP) / xmm, xmm/m128 (66)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16) {
					const dst = m.reg * 4;
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} ${this.emitMul32x32ToU32Pair(`xmm[${dst}]`, 'x0', `xmm[${dst}]`, `xmm[${dst + 1}]`)} ${this.emitMul32x32ToU32Pair(`xmm[${dst + 2}]`, 'x2', `xmm[${dst + 2}]`, `xmm[${dst + 3}]`)}`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.reg * 2;
					const loadSrc = m.isMem
						? `a = ${m.addrExpr}; ub = (${this.readMem32('a')}) >>> 0;`
						: `ub = mm[${m.rm * 2}];`;
					const body = `${loadSrc} ${this.emitMul32x32ToU32Pair(`mm[${dst}]`, 'ub', `mm[${dst}]`, `mm[${dst + 1}]`)}`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}

			case 0xf5: { // PMADDWD xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmI16 = true;
				this.usesXmmI32 = true;
				const dst8 = m.reg * 8;
				const dst4 = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const lane = (i: number) => `xi32[${dst4 + i}] = (xi16[${dst8 + i * 2}] * ((x${i} << 16) >> 16) + xi16[${dst8 + i * 2 + 1}] * (x${i} >> 16)) | 0;`;
				const body = `${loadSrc} ${lane(0)} ${lane(1)} ${lane(2)} ${lane(3)}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xf8: // PSUBB xmm, xmm/m128 (66)
			case 0xfc: { // PADDB xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU8 = true;
				const dst16 = m.reg * 16;
				const loadSrc = this.readXmm128ToTemps(m);
				const sign = op2 === 0xfc ? '+' : '-';
				const body = `${loadSrc} for (let i = 0; i < 16; i++) { xu8[${dst16} + i] = (xu8[${dst16} + i] ${sign} (((i < 4 ? x0 : i < 8 ? x1 : i < 12 ? x2 : x3) >>> ((i & 3) << 3)) & 255)) & 255; }`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xf9: // PSUBW xmm, xmm/m128 (66)
			case 0xfd: { // PADDW xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				this.usesXmmU16 = true;
				const dst8 = m.reg * 8;
				const loadSrc = this.readXmm128ToTemps(m);
				const sign = op2 === 0xfd ? '+' : '-';
				const opW = (lane: number, expr: string) => `xu16[${dst8 + lane}] = (xu16[${dst8 + lane}] ${sign} (${expr})) & 65535;`;
				const body = `${loadSrc} ${opW(0, 'x0 & 65535')} ${opW(1, 'x0 >>> 16')} ${opW(2, 'x1 & 65535')} ${opW(3, 'x1 >>> 16')} ${opW(4, 'x2 & 65535')} ${opW(5, 'x2 >>> 16')} ${opW(6, 'x3 & 65535')} ${opW(7, 'x3 >>> 16')}`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xfa: // PSUBD xmm, xmm/m128 (66)
			case 0xfe: { // PADDD xmm, xmm/m128 (66)
				if (!op16 || rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				const dst = m.reg * 4;
				const loadSrc = this.readXmm128ToTemps(m);
				const sign = op2 === 0xfe ? '+' : '-';
				const body = `${loadSrc} xmm[${dst}] = (xmm[${dst}] ${sign} x0) >>> 0; xmm[${dst + 1}] = (xmm[${dst + 1}] ${sign} x1) >>> 0; xmm[${dst + 2}] = (xmm[${dst + 2}] ${sign} x2) >>> 0; xmm[${dst + 3}] = (xmm[${dst + 3}] ${sign} x3) >>> 0;`;
				this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			}

			case 0xfb: { // PSUBQ mm, mm/m64 (NP) / xmm, xmm/m128 (66)
				if (rep !== 0) break;
				const m = this.decodeModRm(useFs);
				if (!m) { this.eip = insnEip; return false; }
				if (op16) {
					const dst = m.reg * 4;
					const loadSrc = this.readXmm128ToTemps(m);
					const body = `${loadSrc} f = xmm[${dst}] - x0; xmm[${dst}] = f >>> 0; xmm[${dst + 1}] = (xmm[${dst + 1}] - x1 - (f < 0 ? 1 : 0)) >>> 0; f = xmm[${dst + 2}] - x2; xmm[${dst + 2}] = f >>> 0; xmm[${dst + 3}] = (xmm[${dst + 3}] - x3 - (f < 0 ? 1 : 0)) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				} else {
					this.usesMm = true;
					const dst = m.reg * 2;
					const loadSrc = this.readMm64ToTemps(m, 'ua', 'ub');
					const body = `${loadSrc} f = mm[${dst}] - ua; mm[${dst}] = f >>> 0; mm[${dst + 1}] = (mm[${dst + 1}] - ub - (f < 0 ? 1 : 0)) >>> 0;`;
					this.insns.push({ body, flagCode: '', readsFlags: false, writesAllArith: false });
				}
				return true;
			}
		}

		this.eip = insnEip;
		return false;
	}

	private decodeGroup3_8(insnEip: number, useFs: boolean): boolean {
		const m = this.decodeModRm(useFs);
		if (!m) { this.eip = insnEip; return false; }
		const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
		switch (m.reg) {
			case 0:
			case 1: { // TEST r/m8, imm8
				if (!this.canFetch(1)) { this.eip = insnEip; return false; }
				const imm = this.fetchU8();
				this.insns.push(this.emitTestInsn(this.readRm(m, 8), `${imm}`, 8, prefix));
				return true;
			}
			case 2: // NOT r/m8
				this.insns.push({ body: `${prefix}${this.writeRm(m, 8, `(~(${this.readRm(m, 8)})) & 255`)}`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			case 3: // NEG r/m8
				this.insns.push(this.emitAluInsn(5, '0', this.readRm(m, 8), 8, prefix, (v) => this.writeRm(m, 8, v)));
				return true;
			case 4: { // MUL r/m8 -> AX = AL * r/m8
				this.usesFlags = true;
				this.writesFlags = true;
				const body = `${prefix}t = (${this.getReg8Expr(0)} * (${this.readRm(m, 8)})) & 65535; ${this.setReg16Stmt(0, 't')}`;
				const flagCode = `ef = (ef & -2050) | ((t & 65280) !== 0 ? 2049 : 0);`;
				this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				return true;
			}
			case 5: { // IMUL r/m8 -> AX
				this.usesFlags = true;
				this.writesFlags = true;
				const body = `${prefix}f = (((${this.getReg8Expr(0)}) << 24) >> 24) * (((${this.readRm(m, 8)}) << 24) >> 24); ${this.setReg16Stmt(0, 'f')}`;
				const flagCode = `ef = (ef & -2050) | ((f < -128 || f > 127) ? 2049 : 0);`;
				this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				return true;
			}
			case 6: { // DIV r/m8
				const insnIdx = this.insns.length;
				const body = `${prefix}ub = ${this.readRm(m, 8)}; if (ub === 0) { nextEip = ${insnEip}; bailInsns = ${insnIdx}; break; } ua = ${this.getReg16Expr(0)}; t = (ua / ub) | 0; f = ua % ub; ${this.setReg8Stmt(0, 't')} ${this.setReg8Stmt(4, 'f')}`;
				this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
				return true;
			}
			case 7: { // IDIV r/m8
				const insnIdx = this.insns.length;
				const body = `${prefix}ub = ((${this.readRm(m, 8)}) << 24) >> 24; if (ub === 0) { nextEip = ${insnEip}; bailInsns = ${insnIdx}; break; } ua = ((${this.getReg16Expr(0)}) << 16) >> 16; t = Math.trunc(ua / ub); f = ua % ub; ${this.setReg8Stmt(0, 't')} ${this.setReg8Stmt(4, 'f')}`;
				this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
				return true;
			}
		}
		this.eip = insnEip;
		return false;
	}

	private decodeGroup3_32(insnEip: number, useFs: boolean, op16: boolean): boolean {
		const m = this.decodeModRm(useFs);
		if (!m) { this.eip = insnEip; return false; }
		const prefix = m.isMem ? `a = ${m.addrExpr}; ` : '';
		if (op16) {
			switch (m.reg) {
				case 0:
				case 1: { // TEST r/m16, imm16
					if (!this.canFetch(2)) { this.eip = insnEip; return false; }
					const imm = this.fetchU16();
					this.insns.push(this.emitTestInsn(this.readRm(m, 16), `${imm}`, 16, prefix));
					return true;
				}
				case 2: // NOT r/m16
					this.insns.push({ body: `${prefix}${this.writeRm(m, 16, `(~(${this.readRm(m, 16)})) & 65535`)}`, flagCode: '', readsFlags: false, writesAllArith: false });
					return true;
				case 3: // NEG r/m16
					this.insns.push(this.emitAluInsn(5, '0', this.readRm(m, 16), 16, prefix, (v) => this.writeRm(m, 16, v)));
					return true;
				case 4: { // MUL r/m16 -> DX:AX
					this.usesFlags = true;
					this.writesFlags = true;
					const body = `${prefix}f = (${this.getReg16Expr(0)} * (${this.readRm(m, 16)})) >>> 0; ${this.setReg16Stmt(0, 'f')} ${this.setReg16Stmt(2, 'f >>> 16')}`;
					const flagCode = `ef = (ef & -2050) | ((f >>> 16) !== 0 ? 2049 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
					return true;
				}
				case 5: { // IMUL r/m16 -> DX:AX
					this.usesFlags = true;
					this.writesFlags = true;
					const body = `${prefix}f = (((${this.getReg16Expr(0)}) << 16) >> 16) * (((${this.readRm(m, 16)}) << 16) >> 16); ${this.setReg16Stmt(0, 'f')} ${this.setReg16Stmt(2, 'f >> 16')}`;
					const flagCode = `ef = (ef & -2050) | ((f < -32768 || f > 32767) ? 2049 : 0);`;
					this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
					return true;
				}
				case 6: { // DIV r/m16
					const insnIdx = this.insns.length;
					const body = `${prefix}ub = ${this.readRm(m, 16)}; if (ub === 0) { nextEip = ${insnEip}; bailInsns = ${insnIdx}; break; } f = ((${this.getReg16Expr(2)} << 16) | ${this.getReg16Expr(0)}) >>> 0; t = Math.trunc(f / ub); ua = f % ub; ${this.setReg16Stmt(0, 't')} ${this.setReg16Stmt(2, 'ua')}`;
					this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
					return true;
				}
				case 7: { // IDIV r/m16
					const insnIdx = this.insns.length;
					const body = `${prefix}ub = ((${this.readRm(m, 16)}) << 16) >> 16; if (ub === 0) { nextEip = ${insnEip}; bailInsns = ${insnIdx}; break; } f = ((${this.getReg16Expr(2)} << 16) | ${this.getReg16Expr(0)}) | 0; t = Math.trunc(f / ub); ua = f % ub; ${this.setReg16Stmt(0, 't')} ${this.setReg16Stmt(2, 'ua')}`;
					this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
					return true;
				}
			}
			this.eip = insnEip;
			return false;
		}

		switch (m.reg) {
			case 0:
			case 1: { // TEST r/m32, imm32
				if (!this.canFetch(4)) { this.eip = insnEip; return false; }
				const imm = this.fetchU32();
				this.insns.push(this.emitTestInsn(this.readRm(m, 32), `${imm}`, 32, prefix));
				return true;
			}
			case 2: // NOT r/m32
				this.insns.push({ body: `${prefix}${this.writeRm(m, 32, `~(${this.readRm(m, 32)})`)}`, flagCode: '', readsFlags: false, writesAllArith: false });
				return true;
			case 3: // NEG r/m32
				this.insns.push(this.emitAluInsn(5, '0', this.readRm(m, 32), 32, prefix, (v) => this.writeRm(m, 32, v)));
				return true;
			case 4: { // MUL r/m32 -> EDX:EAX
				this.usesFlags = true;
				this.writesFlags = true;
				const eax = this.touchReg(0);
				const edx = this.writeReg(2);
				const body = `${prefix}ua = ${eax} >>> 0; ub = (${this.readRm(m, 32)}) >>> 0; { const aL = ua & 65535, aH = ua >>> 16, bL = ub & 65535, bH = ub >>> 16, p0 = aL * bL, p1 = aL * bH, p2 = aH * bL, p3 = aH * bH, md = (p0 >>> 16) + (p1 & 65535) + (p2 & 65535); ${eax} = ((p0 & 65535) | ((md & 65535) << 16)) | 0; ${edx} = (p3 + (p1 >>> 16) + (p2 >>> 16) + (md >>> 16)) | 0; }`;
				const flagCode = `ef = (ef & -2050) | (${edx} !== 0 ? 2049 : 0);`;
				this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				return true;
			}
			case 5: { // IMUL r/m32 -> EDX:EAX
				this.usesFlags = true;
				this.writesFlags = true;
				const eax = this.touchReg(0);
				const edx = this.writeReg(2);
				const body = `${prefix}ua = ${eax} >>> 0; ub = (${this.readRm(m, 32)}) >>> 0; { const aL = ua & 65535, aH = ua >>> 16, bL = ub & 65535, bH = ub >>> 16, p0 = aL * bL, p1 = aL * bH, p2 = aH * bL, p3 = aH * bH, md = (p0 >>> 16) + (p1 & 65535) + (p2 & 65535); ${eax} = ((p0 & 65535) | ((md & 65535) << 16)) | 0; let hi = (p3 + (p1 >>> 16) + (p2 >>> 16) + (md >>> 16)) | 0; if ((ua & 2147483648) !== 0) hi = (hi - ub) | 0; if ((ub & 2147483648) !== 0) hi = (hi - ua) | 0; ${edx} = hi; }`;
				const flagCode = `ef = (ef & -2050) | (${edx} !== (${eax} >> 31) ? 2049 : 0);`;
				this.insns.push({ body, flagCode, readsFlags: true, writesAllArith: false });
				return true;
			}
			case 6: { // DIV r/m32
				const insnIdx = this.insns.length;
				const eax = this.touchReg(0);
				const edx = this.touchReg(2);
				const body = `${prefix}ub = (${this.readRm(m, 32)}) >>> 0; if (ub === 0) { nextEip = ${insnEip}; bailInsns = ${insnIdx}; break; } ua = ${eax} >>> 0; t = ${edx} >>> 0; if (t === 0) { ${eax} = (ua / ub) | 0; ${edx} = (ua % ub) | 0; } else if (t < 2097152) { f = t * 4294967296 + ua; ${eax} = Math.trunc(f / ub) | 0; ${edx} = (f % ub) | 0; } else { const num = (BigInt(t) << 32n) | BigInt(ua), den = BigInt(ub); ${eax} = Number((num / den) & 0xffffffffn) | 0; ${edx} = Number((num % den) & 0xffffffffn) | 0; }`;
				this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
				return true;
			}
			case 7: { // IDIV r/m32
				const insnIdx = this.insns.length;
				const eax = this.touchReg(0);
				const edx = this.touchReg(2);
				const body = `${prefix}ub = (${this.readRm(m, 32)}) | 0; if (ub === 0) { nextEip = ${insnEip}; bailInsns = ${insnIdx}; break; } ua = ${eax} >>> 0; t = ${edx}; if (t === (${eax} >> 31)) { ${eax} = Math.trunc(${eax} / ub) | 0; ${edx} = ((ua | 0) % ub) | 0; } else if (t >= -2097151 && t < 2097152) { f = t * 4294967296 + ua; ${eax} = Math.trunc(f / ub) | 0; ${edx} = (f % ub) | 0; } else { const den = BigInt(ub), num = (BigInt(t) << 32n) | BigInt(ua); ${eax} = Number(BigInt.asUintN(32, num / den)) | 0; ${edx} = Number(BigInt.asUintN(32, num % den)) | 0; }`;
				this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
				return true;
			}
		}
		this.eip = insnEip;
		return false;
	}

	private emitStringMoveOrStore(op: number, op16: boolean, rep: 0 | 0xf2 | 0xf3): boolean {
		this.usesFlags = true;
		this.usesMem = true;
		const isByte = (op & 1) === 0;
		const size = isByte ? 1 : op16 ? 2 : 4;
		const isStos = op === 0xaa || op === 0xab;
		const edi = this.touchReg(7);

		if (isStos) {
			const eax = this.readReg(0);
			if (rep === 0) {
				const writeStmt = isByte
					? this.writeMem8('a', `${eax} & 255`)
					: op16
						? this.writeMem16('a', `${eax} & 65535`)
						: this.writeMem32('a', eax);
				const body = `a = ${edi} >>> 0; ${writeStmt} ${edi} = (${edi} + ((ef & 1024) !== 0 ? -${size} : ${size})) | 0;`;
				this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
				return true;
			}
			const ecx = this.touchReg(1);
			let fastPath = '';
			if (isByte) {
				fastPath = `if ((ef & 1024) === 0 && a + ua <= memLen) { u8.fill(${eax} & 255, a, a + ua); ${edi} = (a + ua) | 0; ${ecx} = 0; } else`;
			} else if (!op16) {
				fastPath = `if ((ef & 1024) === 0 && (a & 3) === 0 && a + ua * 4 <= memLen) { u32.fill(${eax} >>> 0, a >>> 2, (a >>> 2) + ua); ${edi} = (a + ua * 4) | 0; ${ecx} = 0; } else`;
			}
			const writeStmt = isByte
				? this.writeMem8('a', `${eax} & 255`)
				: op16
					? this.writeMem16('a', `${eax} & 65535`)
					: this.writeMem32('a', eax);
			const body = `ua = ${ecx} >>> 0; if (ua !== 0) { a = ${edi} >>> 0; ${fastPath} { const st = (ef & 1024) !== 0 ? -${size} : ${size}; for (; ua > 0; ua--) { ${writeStmt} a = (a + st) >>> 0; } ${edi} = a | 0; ${ecx} = 0; } }`;
			this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
			return true;
		}

		// MOVSB / MOVSW / MOVSD
		const esi = this.touchReg(6);
		if (rep === 0) {
			const copyStmt = isByte
				? `t = ${this.readMem8('ua')}; ${this.writeMem8('a', 't')}`
				: op16
					? `t = ${this.readMem16('ua')}; ${this.writeMem16('a', 't')}`
					: `t = ${this.readMem32('ua')}; ${this.writeMem32('a', 't')}`;
			const body = `ua = ${esi} >>> 0; a = ${edi} >>> 0; ${copyStmt} f = (ef & 1024) !== 0 ? -${size} : ${size}; ${esi} = (${esi} + f) | 0; ${edi} = (${edi} + f) | 0;`;
			this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
			return true;
		}
		const ecx = this.touchReg(1);
		const copyStmt = isByte
			? `t = ${this.readMem8('ub')}; ${this.writeMem8('a', 't')}`
			: op16
				? `t = ${this.readMem16('ub')}; ${this.writeMem16('a', 't')}`
				: `t = ${this.readMem32('ub')}; ${this.writeMem32('a', 't')}`;
		// Only use u8.copyWithin when non-overlapping or edi <= esi so forward overlap matches x86 byte-by-byte semantics.
		const fastBytes = size === 1 ? 'ua' : `(ua * ${size})`;
		const body = `ua = ${ecx} >>> 0; if (ua !== 0) { ub = ${esi} >>> 0; a = ${edi} >>> 0; f = ${fastBytes}; if ((ef & 1024) === 0 && ub + f <= memLen && a + f <= memLen && (a <= ub || a >= ub + f)) { u8.copyWithin(a, ub, ub + f); ${esi} = (ub + f) | 0; ${edi} = (a + f) | 0; ${ecx} = 0; } else { const st = (ef & 1024) !== 0 ? -${size} : ${size}; for (; ua > 0; ua--) { ${copyStmt} ub = (ub + st) >>> 0; a = (a + st) >>> 0; } ${esi} = ub | 0; ${edi} = a | 0; ${ecx} = 0; } }`;
		this.insns.push({ body, flagCode: '', readsFlags: true, writesAllArith: false });
		return true;
	}

	private emitXmmFillFastPath(): string | null {
		if (!this.isSelfLoop || this.fillLoopBroken || this.fillStores.length === 0) return null;
		if (!this.fillAdvance || !this.fillCmp || this.fillBranchCc < 0) return null;
		const k = this.fillStores.length;
		const stride = k * 16;
		const baseReg = this.fillStores[0].baseReg;
		const srcReg = this.fillStores[0].srcReg;
		// Verify all stores use the same baseReg and srcReg and cover 0, 16, ..., (k-1)*16 with no duplicates.
		const seen = new Set<number>();
		let maxStoreIdx = -1;
		for (let i = 0; i < k; i++) {
			const s = this.fillStores[i];
			if (s.baseReg !== baseReg || s.srcReg !== srcReg) return null;
			if ((s.disp & 15) !== 0 || s.disp < 0 || s.disp >= stride || seen.has(s.disp)) return null;
			seen.add(s.disp);
			if (s.idx > maxStoreIdx) maxStoreIdx = s.idx;
		}
		if (seen.size !== k) return null;
		// Stores must precede pointer advance/copy, and CMP must follow pointer advance/copy.
		if (this.fillAdvance.idx <= maxStoreIdx || this.fillCmp.idx <= this.fillAdvance.idx) return null;
		if (this.fillCopyReg && (this.fillCopyReg.idx <= maxStoreIdx || this.fillCmp.idx <= this.fillCopyReg.idx)) {
			return null;
		}
		// Verify pointer advance:
		//   Form 1: `baseReg = baseReg + stride` directly
		//   Form 2: `tmpReg = baseReg + stride; baseReg = tmpReg` (advance before copy)
		//   Form 3: `baseReg = tmpReg; tmpReg = baseReg + stride` (copy before advance, e.g. MSVC qt_memfill32_sse2
		//           where tmpReg leads baseReg by +stride on entry and holds p + 2*stride at CMP)
		if (this.fillAdvance.baseReg !== baseReg || this.fillAdvance.stride !== stride) return null;
		const advDst = this.fillAdvance.dstReg;
		let extraSyncReg = -1;
		let copyBeforeAdvance = false;
		if (advDst !== baseReg) {
			if (!this.fillCopyReg || this.fillCopyReg.dstReg !== baseReg || this.fillCopyReg.srcReg !== advDst) {
				return null;
			}
			extraSyncReg = advDst;
			copyBeforeAdvance = this.fillCopyReg.idx < this.fillAdvance.idx;
		} else if (this.fillCopyReg !== null) {
			return null;
		}
		// Identify limit register, which pointer register CMP compares, and normalized loop continuation condition.
		let limitReg = -1;
		let cmpPtrReg = -1;
		let mode: 'lt' | 'le' | 'ne' | null = null;
		const cmpLhs = this.fillCmp.lhsReg;
		const cmpRhs = this.fillCmp.rhsReg;
		const cc = this.fillBranchCc;
		const isPtrReg = (r: number) => r === baseReg || (extraSyncReg >= 0 && r === extraSyncReg);
		if (isPtrReg(cmpLhs) && !isPtrReg(cmpRhs)) {
			cmpPtrReg = cmpLhs;
			limitReg = cmpRhs;
			if (cc === 2) mode = 'lt'; // JB: ptr < lim
			else if (cc === 6) mode = 'le'; // JBE: ptr <= lim
			else if (cc === 5) mode = 'ne'; // JNE: ptr !== lim
		} else if (isPtrReg(cmpRhs) && !isPtrReg(cmpLhs)) {
			cmpPtrReg = cmpRhs;
			limitReg = cmpLhs;
			if (cc === 7) mode = 'lt'; // JA: lim > ptr
			else if (cc === 3) mode = 'le'; // JAE: lim >= ptr
			else if (cc === 5) mode = 'ne'; // JNE: lim !== ptr
		}
		if (limitReg < 0 || cmpPtrReg < 0 || mode === null) return null;
		const src4 = srcReg * 4;
		// In Form 3 (copyBeforeAdvance), extraSyncReg enters at p0 + stride and advances to p + 2*stride before CMP.
		// Without checking this invariant and offsetting cmpBase by +stride, nBulk overruns by 1 full stride (64B).
		const leadByStride = copyBeforeAdvance && cmpPtrReg === extraSyncReg;
		const cmpBaseExpr = leadByStride ? `(p0 + ${stride})` : 'p0';
		const entryGuard = copyBeforeAdvance ? ` && ((r${extraSyncReg} >>> 0) === ((p0 + ${stride}) >>> 0))` : '';
		const syncExtra = extraSyncReg >= 0
			? (copyBeforeAdvance ? ` r${extraSyncReg} = (endByte + ${stride}) | 0;` : ` r${extraSyncReg} = endByte | 0;`)
			: '';
		let nBulkExpr: string;
		if (mode === 'lt') {
			nBulkExpr = `Math.min(maxIters - 1, Math.floor((lim - 1 - cmpBase) / ${stride}))`;
		} else if (mode === 'le') {
			nBulkExpr = `Math.min(maxIters - 1, Math.floor((lim - cmpBase) / ${stride}))`;
		} else {
			nBulkExpr = `((lim - cmpBase) % ${stride} === 0 ? Math.min(maxIters - 1, ((lim - cmpBase) / ${stride}) - 1) : 0)`;
		}
		// Bulk-fill nBulk = nIters - 1 iterations with native TypedArray.fill when the 128-bit XMM
		// register is a 32-bit splat (e.g. pshufd $0 in qt_memfill32_sse2) and aligned, then let
		// the normal final iteration execute to produce bit-exact EFLAGS and register state.
		return `{ const xs0 = xmm[${src4}]; if (xs0 === xmm[${src4 + 1}] && xs0 === xmm[${src4 + 2}] && xs0 === xmm[${src4 + 3}]) { const p0 = r${baseReg} >>> 0; const lim = r${limitReg} >>> 0; const cmpBase = ${cmpBaseExpr}; if ((p0 & 3) === 0 && cmpBase < lim && maxIters > 1${entryGuard}) { const nBulk = ${nBulkExpr}; if (nBulk >= 1) { const endByte = p0 + nBulk * ${stride}; if (endByte <= memLen) { u32.fill(xs0, p0 >>> 2, endByte >>> 2); r${baseReg} = endByte | 0;${syncExtra} iters = nBulk; } } } } }`;
	}

	compile(): CompiledBlock | null {
		while (!this.terminated && this.insns.length < MAX_BLOCK_INSNS && (this.eip - this.startEip) >>> 0 < MAX_BLOCK_BYTES) {
			this.fillStepOk = false;
			if (!this.decodeOne()) break;
			if (!this.fillStepOk) this.fillLoopBroken = true;
		}

		if (this.insns.length === 0) return null;

		const endEip = this.eip;
		const insnCount = this.insns.length;

		// Dead-flag elimination within the basic block.
		// All flags are assumed live at block exit.
		let arithLive = true;
		for (let i = insnCount - 1; i >= 0; i--) {
			const insn = this.insns[i];
			if (insn.writesAllArith && !insn.readsFlags && !arithLive) {
				insn.flagCode = '';
			}
			if (insn.readsFlags) {
				arithLive = true;
			} else if (insn.writesAllArith) {
				arithLive = false;
			}
		}

		// Track whether any instruction body can break/bail early so straight-line
		// blocks skip `bailInsns` and `do { ... } while (false)`.
		let needsLoopWrap = this.isSelfLoop;
		let needsBail = false;
		for (let i = 0; i < insnCount; i++) {
			const b = this.insns[i].body;
			if (!b) continue;
			if (!needsLoopWrap && b.indexOf('break') !== -1) needsLoopWrap = true;
			if (!needsBail && b.indexOf('bailInsns') !== -1) needsBail = true;
		}

		const lines: string[] = ['"use strict";'];
		// Load all registers touched by this block so mid-block bailouts preserve unmodified values.
		const allRegsMask = this.readMask | this.writeMask;
		for (let r = 0; r < 8; r++) {
			if ((allRegsMask & (1 << r)) !== 0) {
				lines.push(`let r${r}=regs[${r}]|0;`);
			}
		}
		if (this.usesFlags) {
			lines.push('let ef=cpu.eflags|0;');
		}
		if (this.usesFs) {
			lines.push('const fsBase=cpu.fsBase>>>0;');
		}
		if (this.usesMem) {
			lines.push('const u8=mem.u8,u16=mem.u16,u32=mem.u32,view=mem.view,memLen=u8.byteLength;');
		}
		if (this.usesMm) {
			lines.push('const mm=cpu.mmU32;');
		}
		if (this.usesMmU8) {
			lines.push('const mu8=cpu.mmU8;');
		}
		if (this.usesMmU16) {
			lines.push('const mu16=cpu.mmU16;');
		}
		if (this.usesXmm) {
			lines.push('const xmm=cpu.xmmU32;let x0=0,x1=0,x2=0,x3=0;');
		}
		if (this.usesXmmF) {
			lines.push('const xf32=cpu.xmmF32,xf64=cpu.xmmF64;');
		}
		if (this.usesXmmU8) {
			lines.push('const xu8=cpu.xmmU8;');
		}
		if (this.usesXmmI8) {
			lines.push('const xi8=cpu.xmmI8;');
		}
		if (this.usesXmmU16) {
			lines.push('const xu16=cpu.xmmU16;');
		}
		if (this.usesXmmI16) {
			lines.push('const xi16=cpu.xmmI16;');
		}
		if (this.usesXmmI32) {
			lines.push('const xi32=cpu.xmmI32;');
		}
		if (this.usesFloatTemps) {
			lines.push('let fa=0,fb=0;');
		}
		lines.push(`let a=0,t=0,ua=0,ub=0,f=0,nextEip=${endEip};`);
		if (needsBail) {
			lines.push('let bailInsns=-1;');
		}

		// Disable self-loop unrolling if the loop writes memory that could modify itself?
		// Normal Win32 code never modifies its own loop body; we keep self-loop for blocks
		// with no memory writes OR small safe loops. Actually, even loops that write to stack/heap
		// are huge wins (e.g. array fills, pixel blits, checksums, sorting)!
		if (this.isSelfLoop) {
			lines.push('let iters=0;');
			const fillFast = this.emitXmmFillFastPath();
			if (fillFast) lines.push(fillFast);
			lines.push('while(iters<maxIters){');
			for (let i = 0; i < insnCount; i++) {
				const insn = this.insns[i];
				if (insn.body) lines.push(insn.body);
				if (insn.flagCode) lines.push(insn.flagCode);
			}
			lines.push(`iters++;if(nextEip!==${this.startEip})break;}`);
		} else if (needsLoopWrap) {
			lines.push('do{');
			for (let i = 0; i < insnCount; i++) {
				const insn = this.insns[i];
				if (insn.body) lines.push(insn.body);
				if (insn.flagCode) lines.push(insn.flagCode);
			}
			lines.push('}while(false);');
		} else {
			for (let i = 0; i < insnCount; i++) {
				const insn = this.insns[i];
				if (insn.body) lines.push(insn.body);
				if (insn.flagCode) lines.push(insn.flagCode);
			}
		}

		// Write back modified registers and CPU state.
		for (let r = 0; r < 8; r++) {
			if ((this.writeMask & (1 << r)) !== 0) {
				lines.push(`regs[${r}]=r${r}>>>0;`);
			}
		}
		if (this.writesFlags) {
			lines.push('cpu.eflags=ef|0;');
		}
		lines.push('cpu.eip=nextEip>>>0;');
		if (this.isSelfLoop) {
			lines.push(needsBail
				? `return bailInsns>=0?(iters*${insnCount}+bailInsns):(iters*${insnCount});`
				: `return iters*${insnCount};`);
		} else {
			lines.push(needsBail
				? `return bailInsns>=0?bailInsns:${insnCount};`
				: `return ${insnCount};`);
		}

		const fn = new Function('regs', 'mem', 'cpu', 'P', 'maxIters', 'S', 'sseRound', 'C', 'FU', 'FF', 'FD', lines.join('')) as CompiledBlockFn;

		return {
			startEip: this.startEip,
			endEip,
			insnCount,
			isSelfLoop: this.isSelfLoop,
			valid: true,
			staticTarget: this.staticTarget,
			staticFallthrough: this.staticFallthrough >= 0 ? this.staticFallthrough : (this.terminated ? -1 : endEip),
			nextTarget: null,
			nextFallthrough: null,
			fn,
		};
	}
}

const JS_FAST_TABLE_SIZE = 16384;
const JS_FAST_TABLE_MASK = JS_FAST_TABLE_SIZE - 1;
const AOT_FAST_TABLE_SIZE = 16384;
const AOT_FAST_TABLE_MASK = AOT_FAST_TABLE_SIZE - 1;
const EMPTY_EIP_TAG = 0xffff_ffff;
const AOT_MISS_MOD_IDX = -2;
const AOT_MAX_BLOCK_BYTES = 512;

export class X86HleJit {
	hotThreshold: number;
	private readonly blocks = new Map<number, CompiledBlock>();
	private readonly fastBlocks: (CompiledBlock | null)[] = new Array<CompiledBlock | null>(JS_FAST_TABLE_SIZE).fill(null);
	private readonly fastBlockTags = new Uint32Array(JS_FAST_TABLE_SIZE).fill(EMPTY_EIP_TAG);
	private readonly execCounts = new Map<number, number>();
	private readonly failedAddrs = new Set<number>();
	private readonly compiledPages = new Map<number, Set<number>>();
	private readonly aotModules: LoadedAotModule[] = [];
	private readonly aotFastEips = new Uint32Array(AOT_FAST_TABLE_SIZE).fill(EMPTY_EIP_TAG);
	private readonly aotFastModIdx = new Int32Array(AOT_FAST_TABLE_SIZE).fill(-1);
	private readonly aotFastBlockIdx = new Int32Array(AOT_FAST_TABLE_SIZE).fill(-1);
	private aotMinVa = EMPTY_EIP_TAG;
	private aotMaxVa = 0;

	private blocksCompiledCount = 0;
	private jitInsnsCount = 0;
	private aotInsnsCount = 0;
	// background mode: a block that reaches hotThreshold is queued instead of compiled on the
	// spot, the interpreter keeps running it, and the runner drains the queue between frames
	// under a time budget (drainCompileQueue), so the guest never stalls on code generation
	deferCompile = false;
	private readonly compileQueue = new Set<number>();
	private queuedTotal = 0;
	private drainedTotal = 0;

	constructor(hotThreshold = 8) {
		this.hotThreshold = Math.max(1, hotThreshold | 0);
	}

	private resetAotFastCache(): void {
		this.aotFastEips.fill(EMPTY_EIP_TAG);
		this.aotFastModIdx.fill(-1);
		this.aotFastBlockIdx.fill(-1);
		let minVa = EMPTY_EIP_TAG;
		let maxVa = 0;
		const mods = this.aotModules;
		for (let i = 0; i < mods.length; i++) {
			const m = mods[i];
			if (m.codeStartVa < minVa) minVa = m.codeStartVa;
			if (m.codeEndVa > maxVa) maxVa = m.codeEndVa;
		}
		this.aotMinVa = minVa;
		this.aotMaxVa = maxVa;
	}

	private lookupAotFast(eip: number): { modIdx: number; blockIdx: number } | null {
		if (eip < this.aotMinVa || eip >= this.aotMaxVa) return null;
		const slot = (eip ^ (eip >>> 12)) & AOT_FAST_TABLE_MASK;
		if (this.aotFastEips[slot] === eip) {
			const modIdx = this.aotFastModIdx[slot];
			return modIdx >= 0 ? { modIdx, blockIdx: this.aotFastBlockIdx[slot] } : null;
		}
		const mods = this.aotModules;
		let foundMod = AOT_MISS_MOD_IDX;
		let foundBlock = -1;
		for (let i = 0; i < mods.length; i++) {
			const m = mods[i];
			if (eip >= m.codeStartVa && eip < m.codeEndVa) {
				const idx = m.lookupBlock(eip);
				if (idx >= 0) {
					foundMod = i;
					foundBlock = idx;
					break;
				}
			}
		}
		this.aotFastEips[slot] = eip;
		this.aotFastModIdx[slot] = foundMod;
		this.aotFastBlockIdx[slot] = foundBlock;
		return foundMod >= 0 ? { modIdx: foundMod, blockIdx: foundBlock } : null;
	}

	get blocksCompiled(): number {
		return this.blocksCompiledCount;
	}

	get jitInsns(): number {
		return this.jitInsnsCount;
	}

	getStats(interpInsns = 0): X86JitStats {
		return {
			blocksCompiled: this.blocksCompiledCount,
			jitInsns: this.jitInsnsCount,
			interpInsns,
			aotInsns: this.aotInsnsCount,
			aotModulesLoaded: this.aotModules.length,
		};
	}

	attachAotModule(mod: LoadedAotModule): void {
		// a split binary attaches one module per part at the same load base
		const idx = this.aotModules.findIndex((m) => m.loadBase === mod.loadBase && m.part === mod.part);
		if (idx >= 0) {
			this.aotModules[idx] = mod;
		} else {
			this.aotModules.push(mod);
		}
		this.resetAotFastCache();
	}

	detachAotModule(loadBase: number): void {
		const base = loadBase >>> 0;
		let changed = false;
		for (let i = this.aotModules.length - 1; i >= 0; i--) {
			if (this.aotModules[i].loadBase === base) {
				this.aotModules.splice(i, 1);
				changed = true;
			}
		}
		if (changed) this.resetAotFastCache();
	}

	// true when an attached AOT module has a block starting at eip; the runner then skips the
	// wasm JIT, which would otherwise compile (and run) its own copy of code AOT already has
	aotCovers(eip: number): boolean {
		if (this.aotModules.length === 0) return false;
		const addr = eip >>> 0;
		if (addr < this.aotMinVa || addr >= this.aotMaxVa) return false;
		return this.lookupAotFast(addr) !== null;
	}

	getAotModules(): readonly LoadedAotModule[] {
		return this.aotModules;
	}

	get aotInsns(): number {
		return this.aotInsnsCount;
	}

	hasBlock(eip: number): boolean {
		const addr = eip >>> 0;
		const slot = (addr ^ (addr >>> 12)) & JS_FAST_TABLE_MASK;
		if (this.fastBlockTags[slot] === addr) return true;
		return this.blocks.has(addr);
	}

	clear(): void {
		for (const blk of this.blocks.values()) {
			blk.valid = false;
			blk.nextTarget = null;
			blk.nextFallthrough = null;
		}
		this.blocks.clear();
		this.fastBlocks.fill(null);
		this.fastBlockTags.fill(EMPTY_EIP_TAG);
		this.execCounts.clear();
		this.failedAddrs.clear();
		this.compiledPages.clear();
		this.aotModules.length = 0;
		this.resetAotFastCache();
	}

	get pendingCompiles(): number {
		return this.compileQueue.size;
	}

	get queueStats(): { queued: number; drained: number; pending: number } {
		return { queued: this.queuedTotal, drained: this.drainedTotal, pending: this.compileQueue.size };
	}

	// true when eip lies inside (not at the start of) a valid compiled block: the interpreter
	// counts every instruction it steps, and compiling those mid-block addresses would only
	// duplicate code the containing block already runs
	private insideCompiledBlock(eip: number): boolean {
		const set = this.compiledPages.get(eip >>> 12);
		if (!set) return false;
		for (const start of set) {
			const b = this.blocks.get(start);
			if (b && b.valid && start < eip && eip < b.endEip) return true;
		}
		return false;
	}

	// Compiles queued blocks, oldest first, until the queue is empty or budgetMs has passed.
	// Returns the number of blocks compiled.
	drainCompileQueue(mem: GuestMemory, budgetMs: number): number {
		if (this.compileQueue.size === 0) return 0;
		const deadline = performance.now() + budgetMs;
		let n = 0;
		for (const eip of this.compileQueue) {
			this.compileQueue.delete(eip);
			if (this.blocks.has(eip) || this.failedAddrs.has(eip) || this.insideCompiledBlock(eip)) continue;
			if (this.compileBlock(mem, eip)) n++;
			if ((n & 7) === 0 && performance.now() >= deadline) break;
		}
		this.drainedTotal += n;
		return n;
	}

	invalidateRange(addr: number, len: number): void {
		if (len <= 0) return;
		const start = addr >>> 0;
		const end = (start + (len >>> 0)) >>> 0;
		if (this.aotModules.length > 0 && end > this.aotMinVa && start < this.aotMaxVa) {
			for (let i = 0; i < this.aotModules.length; i++) {
				this.aotModules[i].invalidateRange(start, len);
			}
			// Surgically clear only AOT fast-cache slots whose cached EIP could overlap
			// [start, end) (including up to AOT_MAX_BLOCK_BYTES preceding start).
			const invStart = start > AOT_MAX_BLOCK_BYTES ? ((start - AOT_MAX_BLOCK_BYTES) >>> 0) : 0;
			const invEnd = end;
			const invLen = (invEnd - invStart) >>> 0;
			const aotFastEips = this.aotFastEips;
			const aotFastModIdx = this.aotFastModIdx;
			const aotFastBlockIdx = this.aotFastBlockIdx;
			if (invLen > 0 && invLen <= 1024) {
				for (let a = invStart; a !== invEnd; a = (a + 1) >>> 0) {
					const s = (a ^ (a >>> 12)) & AOT_FAST_TABLE_MASK;
					const ce = aotFastEips[s];
					if (ce !== EMPTY_EIP_TAG && ce >= invStart && ce < invEnd) {
						aotFastEips[s] = EMPTY_EIP_TAG;
						aotFastModIdx[s] = -1;
						aotFastBlockIdx[s] = -1;
					}
				}
			} else {
				for (let s = 0; s < AOT_FAST_TABLE_SIZE; s++) {
					const ce = aotFastEips[s];
					if (ce !== EMPTY_EIP_TAG && ce >= invStart && ce < invEnd) {
						aotFastEips[s] = EMPTY_EIP_TAG;
						aotFastModIdx[s] = -1;
						aotFastBlockIdx[s] = -1;
					}
				}
			}
		}
		if (this.blocks.size === 0) {
			if (this.failedAddrs.size > 0) {
				for (const fa of this.failedAddrs) {
					if (fa >= start && fa < end) this.failedAddrs.delete(fa);
				}
			}
			return;
		}
		const firstPage = start >>> 12;
		const lastPage = ((end > 0 ? end - 1 : 0) >>> 12);

		let evictedAny = false;
		for (let p = firstPage; p <= lastPage; p++) {
			const pageBlocks = this.compiledPages.get(p);
			if (!pageBlocks) continue;
			for (const blockStart of pageBlocks) {
				const blk = this.blocks.get(blockStart);
				if (!blk) {
					pageBlocks.delete(blockStart);
					continue;
				}
				if (blk.startEip < end && blk.endEip > start) {
					blk.valid = false;
					blk.nextTarget = null;
					blk.nextFallthrough = null;
					this.blocks.delete(blockStart);
					const slot = (blockStart ^ (blockStart >>> 12)) & JS_FAST_TABLE_MASK;
					if (this.fastBlocks[slot] === blk) {
						this.fastBlocks[slot] = null;
						this.fastBlockTags[slot] = EMPTY_EIP_TAG;
					}
					this.execCounts.delete(blockStart);
					this.failedAddrs.delete(blockStart);
					const bFirst = blk.startEip >>> 12;
					const bLast = ((blk.endEip > 0 ? blk.endEip - 1 : 0) >>> 12);
					for (let bp = bFirst; bp <= bLast; bp++) {
						const set = this.compiledPages.get(bp);
						if (set) {
							set.delete(blockStart);
							if (set.size === 0) this.compiledPages.delete(bp);
						}
					}
					evictedAny = true;
				}
			}
		}

		// Clear any failedAddrs inside the modified range as well.
		if (this.failedAddrs.size > 0) {
			for (const fa of this.failedAddrs) {
				if (fa >= start && fa < end) this.failedAddrs.delete(fa);
			}
		}

		// Unlink stale chain pointers if anything was evicted.
		if (evictedAny) {
			for (const blk of this.blocks.values()) {
				if (blk.nextTarget && !blk.nextTarget.valid) blk.nextTarget = null;
				if (blk.nextFallthrough && !blk.nextFallthrough.valid) blk.nextFallthrough = null;
			}
		}
	}

	compileBlock(mem: GuestMemory, startEip: number): CompiledBlock | null {
		const addr = startEip >>> 0;
		const existing = this.blocks.get(addr);
		if (existing) return existing;
		if (this.failedAddrs.has(addr)) return null;

		const compiler = new BlockCompiler(mem, addr);
		const block = compiler.compile();
		if (!block) {
			this.failedAddrs.add(addr);
			return null;
		}

		// Snapshot bytes for blocks in writable-executable (RWX/WCX) memory such as
		// PCRE2/SLJIT pools that recycle code pages in place without VirtualFree or
		// FlushInstructionCache. Normal read-execute PE .text pages pay zero overhead.
		{
			const firstProtPage = block.startEip >>> 12;
			const lastProtPage = ((block.endEip > 0 ? block.endEip - 1 : 0) >>> 12);
			let isRwx = false;
			for (let p = firstProtPage; p <= lastProtPage; p++) {
				const prot = mem.getPageProtect(p << 12);
				if (prot !== undefined) {
					const baseProt = prot & 0xff;
					if (baseProt === 0x40 /* PAGE_EXECUTE_READWRITE */ || baseProt === 0x80 /* PAGE_EXECUTE_WRITECOPY */) {
						isRwx = true;
						break;
					}
				}
			}
			if (isRwx && block.endEip > block.startEip && block.endEip <= mem.u8.length) {
				block.codeSnapshot = mem.u8.slice(block.startEip, block.endEip);
			}
		}

		this.blocks.set(addr, block);
		const fastSlot = (addr ^ (addr >>> 12)) & JS_FAST_TABLE_MASK;
		this.fastBlocks[fastSlot] = block;
		this.fastBlockTags[fastSlot] = addr;
		this.execCounts.delete(addr);
		this.blocksCompiledCount++;

		const firstPage = block.startEip >>> 12;
		const lastPage = ((block.endEip > 0 ? block.endEip - 1 : 0) >>> 12);
		for (let p = firstPage; p <= lastPage; p++) {
			let set = this.compiledPages.get(p);
			if (!set) {
				set = new Set<number>();
				this.compiledPages.set(p, set);
			}
			set.add(addr);
		}

		// Eagerly link to already-compiled targets and bump backward branch targets.
		if (block.staticTarget >= 0) {
			const tgt = this.blocks.get(block.staticTarget);
			if (tgt && tgt.valid) {
				block.nextTarget = tgt;
			} else if (block.staticTarget < addr && !this.failedAddrs.has(block.staticTarget)) {
				// Backward branch (loop target): compile eagerly on next entry.
				this.execCounts.set(block.staticTarget, this.hotThreshold);
			}
		}
		if (block.staticFallthrough >= 0) {
			const ft = this.blocks.get(block.staticFallthrough);
			if (ft && ft.valid) {
				block.nextFallthrough = ft;
			}
		}

		return block;
	}

	// Execute consecutive compiled basic blocks in a tight loop until maxSteps
	// is reached, an HLE thunk or callback sentinel is hit, cpu.halted is set,
	// or an uncompiled/unsupported instruction is reached.
	runJitBurst(
		cpu: X86Cpu,
		maxSteps: number,
		onSyncHle?: (cpu: X86Cpu, thunkAddr: number) => boolean,
	): number {
		if (maxSteps <= 0 || cpu.halted) return 0;

		const regs = cpu.regs;
		const mem = cpu.mem;
		const aotMods = this.aotModules;
		const aotLen = aotMods.length;
		const hasAot = aotLen > 0;
		const aotMinVa = this.aotMinVa;
		const aotMaxVa = this.aotMaxVa;
		const aotFastEips = this.aotFastEips;
		const aotFastModIdx = this.aotFastModIdx;
		const aotFastBlockIdx = this.aotFastBlockIdx;
		const fastBlocks = this.fastBlocks;
		const fastBlockTags = this.fastBlockTags;
		const blocks = this.blocks;
		const failedAddrs = this.failedAddrs;
		const execCounts = this.execCounts;
		let executed = 0;
		let curBlock: CompiledBlock | null = null;
		let eip = cpu.eip >>> 0;

		while (executed < maxSteps && !cpu.halted) {
			if (eip >= HLE_THUNK_BASE && eip < HLE_THUNK_LIMIT) {
				if (onSyncHle && onSyncHle(cpu, eip)) {
					executed++;
					curBlock = null;
					eip = cpu.eip >>> 0;
					continue;
				}
				break;
			}
			if (eip === CALLBACK_RETURN_SENTINEL) break;

			// Tier-0 AOT WebAssembly fast path: direct-mapped O(1) cache avoids linear
			// module scans and Map.get() on every block transition.
			if (hasAot && eip >= aotMinVa && eip < aotMaxVa) {
				const aotSlot = (eip ^ (eip >>> 12)) & AOT_FAST_TABLE_MASK;
				let aotModIdx = -1;
				let aotBlockIdx = -1;
				if (aotFastEips[aotSlot] === eip) {
					aotModIdx = aotFastModIdx[aotSlot];
					if (aotModIdx >= 0) aotBlockIdx = aotFastBlockIdx[aotSlot];
				} else {
					aotModIdx = AOT_MISS_MOD_IDX;
					for (let i = 0; i < aotLen; i++) {
						const m = aotMods[i];
						if (eip >= m.codeStartVa && eip < m.codeEndVa) {
							const idx = m.lookupBlock(eip);
							if (idx >= 0) {
								aotModIdx = i;
								aotBlockIdx = idx;
								break;
							}
						}
					}
					aotFastEips[aotSlot] = eip;
					aotFastModIdx[aotSlot] = aotModIdx;
					aotFastBlockIdx[aotSlot] = aotBlockIdx;
				}
				if (aotModIdx >= 0 && aotBlockIdx >= 0) {
					const ran = aotMods[aotModIdx].executeBurst(cpu, aotBlockIdx, maxSteps - executed);
					if (ran > 0) {
						executed += ran;
						cpu.instructionCount += ran;
						this.jitInsnsCount += ran;
						this.aotInsnsCount += ran;
						curBlock = null;
						eip = cpu.eip >>> 0;
						continue;
					}
				}
			}

			let block: CompiledBlock | null = curBlock as CompiledBlock | null;
			if (block === null || !block.valid || block.startEip !== eip) {
				const fastSlot = (eip ^ (eip >>> 12)) & JS_FAST_TABLE_MASK;
				if (fastBlockTags[fastSlot] === eip) {
					const fast = fastBlocks[fastSlot];
					block = (fast !== null && fast.valid) ? fast : null;
				} else {
					block = blocks.get(eip) ?? null;
					if (block !== null && block.valid) {
						fastBlocks[fastSlot] = block;
						fastBlockTags[fastSlot] = eip;
					}
				}
				if (!block) {
					if (failedAddrs.has(eip)) break;
					const count = (execCounts.get(eip) ?? 0) + 1;
					execCounts.set(eip, count);
					if (count < this.hotThreshold) {
						break;
					}
					if (this.deferCompile && count < this.hotThreshold * 4) {
						if (!this.compileQueue.has(eip)) {
							// keep the queue to the blocks that are still warm
							if (this.compileQueue.size >= 16384) {
								const oldest = this.compileQueue.values().next();
								if (!oldest.done) this.compileQueue.delete(oldest.value);
							}
							this.compileQueue.add(eip);
							this.queuedTotal++;
						}
						break;
					}
					this.compileQueue.delete(eip);
					block = this.compileBlock(mem, eip);
					if (!block) break;
				}
			}

			if (block.codeSnapshot !== undefined) {
				const snap = block.codeSnapshot;
				const u8 = mem.u8;
				const base = block.startEip;
				let stale = base + snap.length > u8.length;
				if (!stale) {
					for (let i = 0; i < snap.length; i++) {
						if (u8[base + i] !== snap[i]) {
							stale = true;
							break;
						}
					}
				}
				if (stale) {
					this.invalidateRange(base, snap.length);
					curBlock = null;
					block = this.compileBlock(mem, eip);
					if (!block) break;
				}
			}

			const remaining = maxSteps - executed;
			const maxIters = block.isSelfLoop
				? Math.max(1, (remaining / block.insnCount) | 0)
				: 1;
			const ran = block.fn(regs, mem, cpu, PARITY_TABLE, maxIters, PSHUFB_SCRATCH, sseRoundMxcsr, CRC32C_TABLE, FLOAT_SCRATCH_U32, FLOAT_SCRATCH_F32, FLOAT_SCRATCH_F64);
			if (ran === 0) {
				// Mid-block bailout on first instruction (e.g. DIV by 0): let interpreter throw.
				break;
			}
			executed += ran;
			cpu.instructionCount += ran;
			this.jitInsnsCount += ran;

			// Direct block chaining to avoid Map lookups on hot edges.
			const nextEip = cpu.eip >>> 0;
			eip = nextEip;
			if (nextEip === block.staticFallthrough) {
				if (block.nextFallthrough && block.nextFallthrough.valid) {
					curBlock = block.nextFallthrough;
				} else {
					const fastSlot = (nextEip ^ (nextEip >>> 12)) & JS_FAST_TABLE_MASK;
					let ft: CompiledBlock | null = null;
					if (fastBlockTags[fastSlot] === nextEip) {
						const fast = fastBlocks[fastSlot];
						if (fast !== null && fast.valid) ft = fast;
					} else {
						const mapped = blocks.get(nextEip) ?? null;
						if (mapped !== null && mapped.valid) {
							ft = mapped;
							fastBlocks[fastSlot] = mapped;
							fastBlockTags[fastSlot] = nextEip;
						}
					}
					if (ft !== null) {
						block.nextFallthrough = ft;
						curBlock = ft;
					} else {
						curBlock = null;
					}
				}
			} else if (nextEip === block.staticTarget) {
				if (block.nextTarget && block.nextTarget.valid) {
					curBlock = block.nextTarget;
				} else {
					const fastSlot = (nextEip ^ (nextEip >>> 12)) & JS_FAST_TABLE_MASK;
					let tgt: CompiledBlock | null = null;
					if (fastBlockTags[fastSlot] === nextEip) {
						const fast = fastBlocks[fastSlot];
						if (fast !== null && fast.valid) tgt = fast;
					} else {
						const mapped = blocks.get(nextEip) ?? null;
						if (mapped !== null && mapped.valid) {
							tgt = mapped;
							fastBlocks[fastSlot] = mapped;
							fastBlockTags[fastSlot] = nextEip;
						}
					}
					if (tgt !== null) {
						block.nextTarget = tgt;
						curBlock = tgt;
					} else {
						curBlock = null;
					}
				}
			} else {
				curBlock = null;
			}
		}

		return executed;
	}
}
