// One VEX executor shared by the 32-bit engine (cpu16.ts) and the 64-bit engine (x64.ts):
// AVX, AVX2, FMA3, F16C, BMI1, BMI2, VAES-128 and VPCLMULQDQ-128 encodings. The engines detect
// the C4/C5 prefix and supply a VexHost; everything after the second VEX byte (third byte,
// opcode, ModRM, memory operand, immediate) is fetched through the host here.

import {
	fpBegin, fpEnd, fpFaultMxcsr, f32Op, f64Op, f32Fma, f64Fma, cmp32, cmp64,
	predTrue, predSignals, cvt32to64, cvt64to32, intToF32, i64ToFloat, fToI32, fToI64, f32ForInt, f64ForInt,
	nan32, nan64, round32, round64, halfToF32Bits, f32ToHalfBits, rcp32Bits, rsqrt32Bits,
	FP_ADD, FP_SUB, FP_MUL, FP_DIV, FP_MIN, FP_MAX, FP_SQRT, REL_LT, REL_EQ, REL_UN,
} from './simdFp.ts';
import {
	aesenc, aesenclast, aesdec, aesdeclast, aesimc, aeskeygenassist, pclmulqdq,
	sha1rnds4, sha1nexte, sha1msg1, sha1msg2, sha256rnds2, sha256msg1, sha256msg2,
} from './avxFmaCrypto.ts';

export interface VexHost {
	// xmm low halves, 16 bytes per register at r * 16
	readonly vlo: Uint8Array;
	// ymm upper halves at vhiBase + r * vhiStride
	readonly vhi: Uint8Array;
	readonly vhiBase: number;
	readonly vhiStride: number;
	readonly mode64: boolean;
	// CR4.OSXSAVE set and XCR0 enables SSE and AVX state
	avxUsable(): boolean;
	cr0Ts(): boolean;
	getMxcsr(): number;
	setMxcsr(v: number): void;
	gpr32(r: number): number;
	// zero-extends into the 64-bit register in 64-bit mode
	setGpr32(r: number, v: number): void;
	gpr64(r: number): bigint;
	setGpr64(r: number, v: bigint): void;
	// arithmetic flags in EFLAGS bit positions (CF PF AF ZF SF OF)
	getFlags(): number;
	setFlags(v: number): void;
	fetch8(): number;
	// decodes the SIB byte and displacement of a memory ModRM; x and b are VEX.X and VEX.B
	decodeMem(modrm: number, x: number, b: number): void;
	// VSIB form for gathers: decodes the SIB byte and displacement leaving the index out of the
	// address (it names a vector register) and returns the SIB byte
	decodeVsib(modrm: number, b: number): number;
	// makes DS:rDI (or the segment override) the memory operand, for vmaskmovdqu
	useRdi(): void;
	memRead(memOff: number, dst: Uint8Array, dstOff: number, len: number): void;
	memWrite(memOff: number, src: Uint8Array, srcOff: number, len: number): void;
	// low 32 bits of the memory operand's linear address, for alignment checks
	memLinear(): number;
	fault(vector: number): never;
	// #XM, or #UD when CR4.OSXMMEXCPT is clear
	simdFault(): never;
	// legacyExecute only: false (#UD) when CR0.EM is set or, for an SSE form, CR4.OSFXSR is clear
	legacyUsable?(mmx: boolean): boolean;
	// MMX registers, 8 bytes each, and the x87 to MMX switch (TOP = 0, every tag valid); an
	// engine without them gets #UD for the MMX forms
	readonly mm?: Uint8Array;
	mmxEnter?(): void;
}

const VEC_UD = 6;
const VEC_NM = 7;
const VEC_GP = 13;

const F_CF = 0x001;
const F_PF = 0x004;
const F_AF = 0x010;
const F_ZF = 0x040;
const F_SF = 0x080;
const F_OF = 0x800;
const F_ARITH = F_CF | F_PF | F_AF | F_ZF | F_SF | F_OF;

// operand slots in one scratch buffer, byte offsets: first source (VEX.vvvv), second source
// (ModRM.rm or memory), third source (ModRM.reg for FMA and stores), result, temporary
const BUF = new ArrayBuffer(192);
const U8 = new Uint8Array(BUF);
const I8 = new Int8Array(BUF);
const U16 = new Uint16Array(BUF);
const I16 = new Int16Array(BUF);
const U32 = new Uint32Array(BUF);
const I32 = new Int32Array(BUF);
const F32 = new Float32Array(BUF);
const F64 = new Float64Array(BUF);
const U64 = new BigUint64Array(BUF);
const I64 = new BigInt64Array(BUF);
const SA = 0;
const SB = 32;
const SC = 64;
const SD = 96;
const ST = 128;

// decoded instruction state
let H: VexHost;
let L = 0;
let W = 0;
let pp = 0;
let vv = 0;
let reg = 0;
let rm = 0;
let isMem = false;
let imm = 0;
let nb = 16;
// legacy (non-VEX) encodings: the destination is also the first source, a 128-bit write keeps
// bits 255:128, and a 16-byte memory operand must be 16-byte aligned (alignReq)
let legacy = false;
let alignReq = false;
// legacy MMX forms of the 0F integer ops: register operands name MM registers (8 bytes) and a
// memory operand is 8 bytes
let mmxLane = false;

function ud(): never {
	return H.fault(VEC_UD);
}

function ld(r: number, off: number): void {
	if (mmxLane) {
		mmLoad(r, off);
		clear(off + 8, 24);
		return;
	}
	const lo = H.vlo;
	const b = r * 16;
	for (let i = 0; i < 16; i++) U8[off + i] = lo[b + i];
	const hi = H.vhi;
	const hb = H.vhiBase + r * H.vhiStride;
	for (let i = 0; i < 16; i++) U8[off + 16 + i] = hi[hb + i];
}

// writes the 128-bit or 256-bit result; a 128-bit write zeroes bits 255:128
function st(r: number, off: number, wide: boolean): void {
	if (mmxLane) {
		mmStoreFrom(r, off);
		return;
	}
	const lo = H.vlo;
	const b = r * 16;
	for (let i = 0; i < 16; i++) lo[b + i] = U8[off + i];
	const hi = H.vhi;
	const hb = H.vhiBase + r * H.vhiStride;
	if (wide) for (let i = 0; i < 16; i++) hi[hb + i] = U8[off + 16 + i];
	else if (!legacy) hi.fill(0, hb, hb + 16);
}

function clear(off: number, len: number): void {
	U8.fill(0, off, off + len);
}

function copy(dst: number, src: number, len: number): void {
	U8.copyWithin(dst, src, src + len);
}

// second source: register rm (all 32 bytes) or len bytes of memory
function loadB(len: number): void {
	if (isMem) {
		if (mmxLane) {
			H.memRead(0, U8, SB, len > 8 ? 8 : len);
			return;
		}
		if (alignReq && len === 16 && (H.memLinear() & 15) !== 0) H.fault(VEC_GP);
		H.memRead(0, U8, SB, len);
	} else ld(rm, SB);
}

function loadAligned(len: number, slot: number): void {
	if (isMem) {
		if ((H.memLinear() & (len - 1)) !== 0) H.fault(VEC_GP);
		H.memRead(0, U8, slot, len);
	} else ld(rm, slot);
}

function storeAligned(len: number, slot: number): void {
	if ((H.memLinear() & (len - 1)) !== 0) H.fault(VEC_GP);
	H.memWrite(0, U8, slot, len);
}

function noV(): void {
	if (vv !== 0 && !legacy) ud();
}

function memOnly(): void {
	if (!isMem) ud();
}

function regOnly(): void {
	if (isMem) ud();
}

function l0(): void {
	if (L !== 0) ud();
}

function l1(): void {
	if (L !== 1) ud();
}

function fpStart(): void {
	fpBegin(H.getMxcsr());
}

function fpDone(): void {
	const m = fpEnd();
	if (m < 0) {
		H.setMxcsr(fpFaultMxcsr());
		H.simdFault();
	}
	H.setMxcsr(m);
}

function setArith(set: number): void {
	H.setFlags((H.getFlags() & ~F_ARITH) | set);
}

function hasImm(map: number, op: number): boolean {
	if (map === 3) return true;
	if (map !== 1) return false;
	return (op >= 0x70 && op <= 0x73) || op === 0xC2 || op === 0xC4 || op === 0xC5 || op === 0xC6;
}

// BMI1/BMI2 general purpose register forms do not use the AVX state
function isGprOp(map: number, op: number): boolean {
	if (map === 2) return op === 0xF2 || op === 0xF3 || op === 0xF5 || op === 0xF6 || op === 0xF7;
	return map === 3 && op === 0xF0;
}

// b0 is 0xC4 or 0xC5 and b1 the byte after it, already fetched; the caller has rejected a
// preceding 66, F2, F3, LOCK or REX prefix and, outside 64-bit mode, a b1 with ModRM.mod != 3
export function vexExecute(h: VexHost, b0: number, b1: number): void {
	H = h;
	legacy = false;
	alignReq = false;
	let map = 1;
	let R = 0;
	let X = 0;
	let Bx = 0;
	if (b0 === 0xC5) {
		R = (~b1 >>> 7) & 1;
		W = 0;
		vv = (~b1 >>> 3) & 15;
		L = (b1 >>> 2) & 1;
		pp = b1 & 3;
	} else {
		const b2 = h.fetch8();
		R = (~b1 >>> 7) & 1;
		X = (~b1 >>> 6) & 1;
		Bx = (~b1 >>> 5) & 1;
		map = b1 & 31;
		W = (b2 >>> 7) & 1;
		vv = (~b2 >>> 3) & 15;
		L = (b2 >>> 2) & 1;
		pp = b2 & 3;
	}
	if (!h.mode64) {
		R = 0;
		X = 0;
		Bx = 0;
		vv &= 7;
	}
	if (map < 1 || map > 3) ud();
	const op = h.fetch8();
	if (map === 1 && op === 0x77) {
		// vzeroupper / vzeroall have no ModRM byte
		if (!h.avxUsable()) ud();
		if (h.cr0Ts()) h.fault(VEC_NM);
		if (pp !== 0) ud();
		zeroUpper();
		return;
	}
	const modrm = h.fetch8();
	reg = ((modrm >>> 3) & 7) | (R << 3);
	rm = (modrm & 7) | (Bx << 3);
	isMem = (modrm >>> 6) !== 3;
	if (map === 2 && op >= 0x90 && op <= 0x93) {
		if (!h.avxUsable()) ud();
		if (h.cr0Ts()) h.fault(VEC_NM);
		if (!isMem || (modrm & 7) !== 4 || pp !== 1) ud();
		const sib = h.decodeVsib(modrm, Bx);
		gather(op, ((sib >>> 3) & 7) | (X << 3), 1 << (sib >>> 6));
		return;
	}
	if (isMem) h.decodeMem(modrm, X, Bx);
	imm = hasImm(map, op) ? h.fetch8() : 0;
	nb = L ? 32 : 16;
	if (isGprOp(map, op)) {
		execGpr(map, op);
		return;
	}
	if (!h.avxUsable()) ud();
	if (h.cr0Ts()) h.fault(VEC_NM);
	if (map === 1) exec0F(op);
	else if (map === 2) exec38(op);
	else exec3A(op);
}

// ---------------------------------------------------------------- map 0F

function exec0F(op: number): void {
	switch (op) {
		case 0x10:
		case 0x11:
			movUps(op === 0x11);
			return;
		case 0x12:
		case 0x13:
		case 0x16:
		case 0x17:
			movLoHi(op);
			return;
		case 0x14:
		case 0x15:
			if (pp > 1) ud();
			unpckF(pp === 1, op === 0x15);
			return;
		case 0x28:
		case 0x29:
			if (pp > 1) ud();
			noV();
			if (op === 0x28) {
				loadAligned(nb, SB);
				st(reg, SB, L === 1);
			} else if (isMem) {
				ld(reg, SC);
				storeAligned(nb, SC);
			} else {
				ld(reg, SC);
				st(rm, SC, L === 1);
			}
			return;
		case 0x2B:
		case 0xE7:
			if (op === 0x2B ? pp > 1 : pp !== 1) ud();
			noV();
			memOnly();
			ld(reg, SC);
			storeAligned(nb, SC);
			return;
		case 0x2A:
			cvtSi2F();
			return;
		case 0x2C:
		case 0x2D:
			cvtF2Si(op === 0x2C);
			return;
		case 0x2E:
		case 0x2F:
			comis(op === 0x2F);
			return;
		case 0x50:
			if (pp > 1) ud();
			noV();
			regOnly();
			movmskF(pp === 1);
			return;
		case 0x51:
		case 0x58:
		case 0x59:
		case 0x5C:
		case 0x5D:
		case 0x5E:
		case 0x5F:
			arithF(op);
			return;
		case 0x52:
		case 0x53:
			rcpRsqrt(op === 0x52);
			return;
		case 0x54:
		case 0x55:
		case 0x56:
		case 0x57:
			if (pp > 1) ud();
			logicF(op);
			return;
		case 0x5A:
			cvt5A();
			return;
		case 0x5B:
			cvt5B();
			return;
		case 0x6E:
			movdIn();
			return;
		case 0x7E:
			if (pp === 2) {
				// vmovq xmm, xmm/m64
				l0();
				noV();
				loadB(8);
				clear(SD, 32);
				copy(SD, SB, 8);
				st(reg, SD, false);
				return;
			}
			movdOut();
			return;
		case 0x70:
			if (pp === 0) ud();
			intOp0F(op);
			return;
		case 0x6F:
		case 0x7F:
			movDq(op === 0x7F);
			return;
		case 0x7C:
		case 0x7D:
		case 0xD0:
			hAddSub(op);
			return;
		case 0xAE:
			mxcsrOp();
			return;
		case 0xC2:
			cmpF();
			return;
		case 0xC6:
			if (pp > 1) ud();
			shufF(pp === 1);
			return;
		case 0xD6:
			if (pp !== 1) ud();
			l0();
			noV();
			ld(reg, SC);
			if (isMem) {
				H.memWrite(0, U8, SC, 8);
				return;
			}
			clear(SD, 32);
			copy(SD, SC, 8);
			st(rm, SD, false);
			return;
		case 0xE6:
			cvtE6();
			return;
		case 0xF0:
			if (pp !== 3) ud();
			noV();
			memOnly();
			loadB(nb);
			st(reg, SB, L === 1);
			return;
		default:
			if (pp === 1 && op === 0xF7) {
				maskMovDqu();
				return;
			}
			if (pp === 1 && intOp0F(op)) return;
			ud();
	}
}

function maskMovDqu(): void {
	l0();
	noV();
	regOnly();
	ld(reg, SC);
	ld(rm, SB);
	H.useRdi();
	// the host CPU checks the whole 16-byte destination even for bytes the mask leaves alone
	H.memRead(0, U8, ST, 1);
	H.memRead(15, U8, ST, 1);
	for (let i = 0; i < 16; i++) if ((U8[SB + i] & 0x80) !== 0) H.memWrite(i, U8, SC + i, 1);
}

function movUps(store: boolean): void {
	if (pp >= 2) {
		// vmovss / vmovsd
		const len = pp === 2 ? 4 : 8;
		if (isMem) {
			noV();
			if (store) {
				ld(reg, SC);
				H.memWrite(0, U8, SC, len);
				return;
			}
			loadB(len);
			clear(SD, 32);
			copy(SD, SB, len);
			st(reg, SD, false);
			return;
		}
		ld(vv, SA);
		ld(store ? reg : rm, SB);
		copy(SD, SA, 16);
		copy(SD, SB, len);
		st(store ? rm : reg, SD, false);
		return;
	}
	noV();
	if (!store) {
		loadB(nb);
		st(reg, SB, L === 1);
		return;
	}
	ld(reg, SC);
	if (isMem) H.memWrite(0, U8, SC, nb);
	else st(rm, SC, L === 1);
}

function movLoHi(op: number): void {
	if (op === 0x12 && pp >= 2) {
		// vmovsldup (F3) / vmovddup (F2)
		noV();
		if (pp === 2) {
			loadB(nb);
			for (let i = 0; i < nb / 4; i += 2) {
				U32[SD / 4 + i] = U32[SB / 4 + i];
				U32[SD / 4 + i + 1] = U32[SB / 4 + i];
			}
		} else {
			loadB(L ? 32 : 8);
			for (let i = 0; i < nb / 8; i += 2) {
				U64[SD / 8 + i] = U64[SB / 8 + i];
				U64[SD / 8 + i + 1] = U64[SB / 8 + i];
			}
		}
		st(reg, SD, L === 1);
		return;
	}
	if (op === 0x16 && pp === 2) {
		// vmovshdup
		noV();
		loadB(nb);
		for (let i = 0; i < nb / 4; i += 2) {
			U32[SD / 4 + i] = U32[SB / 4 + i + 1];
			U32[SD / 4 + i + 1] = U32[SB / 4 + i + 1];
		}
		st(reg, SD, L === 1);
		return;
	}
	if (pp > 1) ud();
	l0();
	const high = op === 0x16 || op === 0x17;
	if (op === 0x13 || op === 0x17) {
		// vmovlps/vmovlpd/vmovhps/vmovhpd m64, xmm
		noV();
		memOnly();
		ld(reg, SC);
		H.memWrite(0, U8, SC + (high ? 8 : 0), 8);
		return;
	}
	if (!isMem && pp === 1) ud();
	ld(vv, SA);
	if (isMem) H.memRead(0, U8, SB, 8);
	else ld(rm, SB);
	clear(SD, 32);
	if (high) {
		// vmovhps: [src1.lo, m64]; vmovlhps: [src1.lo, src2.lo]
		U64[SD / 8] = U64[SA / 8];
		U64[SD / 8 + 1] = U64[SB / 8];
	} else {
		// vmovlps: [m64, src1.hi]; vmovhlps: [src2.hi, src1.hi]
		U64[SD / 8] = isMem ? U64[SB / 8] : U64[SB / 8 + 1];
		U64[SD / 8 + 1] = U64[SA / 8 + 1];
	}
	st(reg, SD, false);
}

function movDq(store: boolean): void {
	if (pp !== 1 && pp !== 2) ud();
	noV();
	const aligned = pp === 1;
	if (!store) {
		if (aligned) loadAligned(nb, SB);
		else loadB(nb);
		st(reg, SB, L === 1);
		return;
	}
	ld(reg, SC);
	if (!isMem) st(rm, SC, L === 1);
	else if (aligned) storeAligned(nb, SC);
	else H.memWrite(0, U8, SC, nb);
}

function movdIn(): void {
	if (pp !== 1) ud();
	l0();
	noV();
	clear(SD, 32);
	if (W && H.mode64) {
		if (isMem) H.memRead(0, U8, SD, 8);
		else U64[SD / 8] = H.gpr64(rm);
	} else if (isMem) H.memRead(0, U8, SD, 4);
	else U32[SD / 4] = H.gpr32(rm);
	st(reg, SD, false);
}

function movdOut(): void {
	if (pp !== 1) ud();
	l0();
	noV();
	ld(reg, SC);
	if (W && H.mode64) {
		if (isMem) H.memWrite(0, U8, SC, 8);
		else H.setGpr64(rm, U64[SC / 8]);
	} else if (isMem) H.memWrite(0, U8, SC, 4);
	else H.setGpr32(rm, U32[SC / 4]);
}

function zeroUpper(): void {
	noV();
	const n = H.mode64 ? 16 : 8;
	for (let r = 0; r < n; r++) {
		const hb = H.vhiBase + r * H.vhiStride;
		H.vhi.fill(0, hb, hb + 16);
		if (L) H.vlo.fill(0, r * 16, r * 16 + 16);
	}
}

function mxcsrOp(): void {
	const sub = (reg & 7);
	if (pp !== 0 || L !== 0 || !isMem || (sub !== 2 && sub !== 3)) ud();
	noV();
	if (sub === 2) {
		H.memRead(0, U8, ST, 4);
		const v = U32[ST / 4];
		if ((v & 0xFFFF0000) !== 0) H.fault(VEC_GP);
		H.setMxcsr(v);
		return;
	}
	U32[ST / 4] = H.getMxcsr();
	H.memWrite(0, U8, ST, 4);
}

function movmskF(pd: boolean): void {
	ld(rm, SB);
	let m = 0;
	if (pd) {
		for (let i = 0; i < nb / 8; i++) m |= (U8[SB + i * 8 + 7] >>> 7) << i;
	} else {
		for (let i = 0; i < nb / 4; i++) m |= (U8[SB + i * 4 + 3] >>> 7) << i;
	}
	setGprResult(reg, m);
}

function setGprResult(r: number, v: number): void {
	if (H.mode64) H.setGpr64(r, BigInt(v >>> 0));
	else H.setGpr32(r, v >>> 0);
}

// ---------------------------------------------------------------- map 0F floating point

const ARITH_OP: Record<number, number> = { 0x51: FP_SQRT, 0x58: FP_ADD, 0x59: FP_MUL, 0x5C: FP_SUB, 0x5D: FP_MIN, 0x5E: FP_DIV, 0x5F: FP_MAX };

function arithF(op: number): void {
	const f = ARITH_OP[op];
	if (pp >= 2) {
		const sd = pp === 3;
		ld(vv, SA);
		loadB(sd ? 8 : 4);
		copy(SD, SA, 16);
		fpStart();
		if (sd) f64Op(f, U32, F64, SD / 8, SA / 8, SB / 8);
		else f32Op(f, U32, SD / 4, SA / 4, SB / 4);
		fpDone();
		st(reg, SD, false);
		return;
	}
	if (f === FP_SQRT) noV();
	else ld(vv, SA);
	loadB(nb);
	fpStart();
	if (pp === 1) for (let i = 0; i < nb / 8; i++) f64Op(f, U32, F64, SD / 8 + i, SA / 8 + i, SB / 8 + i);
	else for (let i = 0; i < nb / 4; i++) f32Op(f, U32, SD / 4 + i, SA / 4 + i, SB / 4 + i);
	fpDone();
	st(reg, SD, L === 1);
}

function approx(b: number, rsqrt: boolean): number {
	return rsqrt ? rsqrt32Bits(b) : rcp32Bits(b);
}

function rcpRsqrt(rsqrt: boolean): void {
	if (pp === 2) {
		ld(vv, SA);
		loadB(4);
		copy(SD, SA, 16);
		U32[SD / 4] = approx(U32[SB / 4], rsqrt);
		st(reg, SD, false);
		return;
	}
	if (pp !== 0) ud();
	noV();
	loadB(nb);
	for (let i = 0; i < nb / 4; i++) U32[SD / 4 + i] = approx(U32[SB / 4 + i], rsqrt);
	st(reg, SD, L === 1);
}

function logicF(op: number): void {
	ld(vv, SA);
	loadB(nb);
	for (let i = 0; i < nb / 4; i++) {
		const a = U32[SA / 4 + i];
		const b = U32[SB / 4 + i];
		U32[SD / 4 + i] = op === 0x54 ? a & b : op === 0x55 ? ~a & b : op === 0x56 ? a | b : a ^ b;
	}
	st(reg, SD, L === 1);
}

function unpckF(pd: boolean, high: boolean): void {
	ld(vv, SA);
	loadB(nb);
	for (let l = 0; l < nb; l += 16) {
		if (pd) {
			const k = (l + (high ? 8 : 0)) / 8;
			U64[(SD + l) / 8] = U64[SA / 8 + k];
			U64[(SD + l) / 8 + 1] = U64[SB / 8 + k];
		} else {
			const k = (l + (high ? 8 : 0)) / 4;
			const d = (SD + l) / 4;
			U32[d] = U32[SA / 4 + k];
			U32[d + 1] = U32[SB / 4 + k];
			U32[d + 2] = U32[SA / 4 + k + 1];
			U32[d + 3] = U32[SB / 4 + k + 1];
		}
	}
	st(reg, SD, L === 1);
}

function shufF(pd: boolean): void {
	ld(vv, SA);
	loadB(nb);
	for (let l = 0; l < nb; l += 16) {
		if (pd) {
			const sh = l === 0 ? 0 : 2;
			U64[(SD + l) / 8] = U64[(SA + l) / 8 + ((imm >>> sh) & 1)];
			U64[(SD + l) / 8 + 1] = U64[(SB + l) / 8 + ((imm >>> (sh + 1)) & 1)];
		} else {
			const d = (SD + l) / 4;
			U32[d] = U32[(SA + l) / 4 + (imm & 3)];
			U32[d + 1] = U32[(SA + l) / 4 + ((imm >>> 2) & 3)];
			U32[d + 2] = U32[(SB + l) / 4 + ((imm >>> 4) & 3)];
			U32[d + 3] = U32[(SB + l) / 4 + ((imm >>> 6) & 3)];
		}
	}
	st(reg, SD, L === 1);
}

function cvtSi2F(): void {
	if (pp < 2) ud();
	const q = W === 1 && H.mode64;
	ld(vv, SA);
	copy(SD, SA, 16);
	let v32 = 0;
	let v64 = 0n;
	if (isMem) {
		H.memRead(0, U8, ST, q ? 8 : 4);
		if (q) v64 = I64[ST / 8];
		else v32 = I32[ST / 4];
	} else if (q) v64 = BigInt.asIntN(64, H.gpr64(rm));
	else v32 = H.gpr32(rm) | 0;
	fpStart();
	if (pp === 2) F32[SD / 4] = q ? i64ToFloat(v64, true) : intToF32(v32);
	else F64[SD / 8] = q ? i64ToFloat(v64, false) : v32;
	fpDone();
	st(reg, SD, false);
}

function cvtF2Si(trunc: boolean): void {
	if (pp < 2) ud();
	noV();
	const sd = pp === 3;
	loadB(sd ? 8 : 4);
	fpStart();
	const x = sd ? f64ForInt(U32, F64, SB / 8) : f32ForInt(U32[SB / 4]);
	const n = sd ? nan64(U32, SB / 8) : nan32(U32[SB / 4]);
	if (W === 1 && H.mode64) {
		const v = fToI64(x, n, trunc);
		fpDone();
		H.setGpr64(reg, v);
		return;
	}
	const v = fToI32(x, n, trunc);
	fpDone();
	setGprResult(reg, v);
}

function comis(signaling: boolean): void {
	if (pp > 1) ud();
	noV();
	ld(reg, SA);
	loadB(pp === 1 ? 8 : 4);
	fpStart();
	const rel = pp === 1 ? cmp64(U32, F64, SA / 8, SB / 8, signaling) : cmp32(U32[SA / 4], U32[SB / 4], signaling);
	fpDone();
	setArith(rel === REL_UN ? F_ZF | F_PF | F_CF : rel === REL_LT ? F_CF : rel === REL_EQ ? F_ZF : 0);
}

function cmpF(): void {
	// legacy CMPPS/CMPSS take a 3-bit predicate; VEX forms have 32
	const p = legacy ? imm & 7 : imm & 31;
	const sig = predSignals(p);
	ld(vv, SA);
	if (pp >= 2) {
		const sd = pp === 3;
		loadB(sd ? 8 : 4);
		copy(SD, SA, 16);
		fpStart();
		const rel = sd ? cmp64(U32, F64, SA / 8, SB / 8, sig) : cmp32(U32[SA / 4], U32[SB / 4], sig);
		fpDone();
		const t = predTrue(p, rel);
		if (sd) U64[SD / 8] = t ? 0xFFFFFFFFFFFFFFFFn : 0n;
		else U32[SD / 4] = t ? 0xFFFFFFFF : 0;
		st(reg, SD, false);
		return;
	}
	loadB(nb);
	fpStart();
	if (pp === 1) {
		for (let i = 0; i < nb / 8; i++) {
			U64[SD / 8 + i] = predTrue(p, cmp64(U32, F64, SA / 8 + i, SB / 8 + i, sig)) ? 0xFFFFFFFFFFFFFFFFn : 0n;
		}
	} else {
		for (let i = 0; i < nb / 4; i++) {
			U32[SD / 4 + i] = predTrue(p, cmp32(U32[SA / 4 + i], U32[SB / 4 + i], sig)) ? 0xFFFFFFFF : 0;
		}
	}
	fpDone();
	st(reg, SD, L === 1);
}

function hAddSub(op: number): void {
	if (pp !== 1 && pp !== 3) ud();
	ld(vv, SA);
	loadB(nb);
	fpStart();
	const pd = pp === 1;
	if (op === 0xD0) {
		if (pd) for (let i = 0; i < nb / 8; i++) f64Op((i & 1) ? FP_ADD : FP_SUB, U32, F64, SD / 8 + i, SA / 8 + i, SB / 8 + i);
		else for (let i = 0; i < nb / 4; i++) f32Op((i & 1) ? FP_ADD : FP_SUB, U32, SD / 4 + i, SA / 4 + i, SB / 4 + i);
	} else {
		const f = op === 0x7C ? FP_ADD : FP_SUB;
		for (let l = 0; l < nb; l += 16) {
			if (pd) {
				f64Op(f, U32, F64, (SD + l) / 8, (SA + l) / 8, (SA + l) / 8 + 1);
				f64Op(f, U32, F64, (SD + l) / 8 + 1, (SB + l) / 8, (SB + l) / 8 + 1);
			} else {
				const d = (SD + l) / 4;
				f32Op(f, U32, d, (SA + l) / 4, (SA + l) / 4 + 1);
				f32Op(f, U32, d + 1, (SA + l) / 4 + 2, (SA + l) / 4 + 3);
				f32Op(f, U32, d + 2, (SB + l) / 4, (SB + l) / 4 + 1);
				f32Op(f, U32, d + 3, (SB + l) / 4 + 2, (SB + l) / 4 + 3);
			}
		}
	}
	fpDone();
	st(reg, SD, L === 1);
}

function cvt5A(): void {
	fpStart();
	if (pp === 0) {
		noV();
		loadB(L ? 16 : 8);
		for (let i = 0; i < nb / 8; i++) cvt32to64(U32, F64, SD / 8 + i, U32[SB / 4 + i]);
		fpDone();
		st(reg, SD, L === 1);
		return;
	}
	if (pp === 1) {
		noV();
		loadB(nb);
		clear(SD, 32);
		for (let i = 0; i < nb / 8; i++) U32[SD / 4 + i] = cvt64to32(U32, F64, SB / 8 + i);
		fpDone();
		st(reg, SD, false);
		return;
	}
	ld(vv, SA);
	copy(SD, SA, 16);
	if (pp === 2) {
		loadB(4);
		cvt32to64(U32, F64, SD / 8, U32[SB / 4]);
	} else {
		loadB(8);
		U32[SD / 4] = cvt64to32(U32, F64, SB / 8);
	}
	fpDone();
	st(reg, SD, false);
}

function cvt5B(): void {
	if (pp === 3) ud();
	noV();
	loadB(nb);
	fpStart();
	for (let i = 0; i < nb / 4; i++) {
		const b = U32[SB / 4 + i];
		if (pp === 0) F32[SD / 4 + i] = intToF32(I32[SB / 4 + i]);
		else U32[SD / 4 + i] = fToI32(f32ForInt(b), nan32(b), pp === 2);
	}
	fpDone();
	st(reg, SD, L === 1);
}

function cvtE6(): void {
	if (pp === 0) ud();
	noV();
	fpStart();
	if (pp === 2) {
		loadB(L ? 16 : 8);
		for (let i = 0; i < nb / 8; i++) F64[SD / 8 + i] = I32[SB / 4 + i];
		fpDone();
		st(reg, SD, L === 1);
		return;
	}
	loadB(nb);
	clear(SD, 32);
	for (let i = 0; i < nb / 8; i++) U32[SD / 4 + i] = fToI32(f64ForInt(U32, F64, SB / 8 + i), nan64(U32, SB / 8 + i), pp === 1);
	fpDone();
	st(reg, SD, false);
}

// ---------------------------------------------------------------- integer helpers

function s8(v: number): number {
	return v < -128 ? -128 : v > 127 ? 127 : v;
}
function u8s(v: number): number {
	return v < 0 ? 0 : v > 255 ? 255 : v;
}
function s16(v: number): number {
	return v < -32768 ? -32768 : v > 32767 ? 32767 : v;
}
function u16s(v: number): number {
	return v < 0 ? 0 : v > 65535 ? 65535 : v;
}

// element-wise D = f(A, B) over nb bytes for element size 1, 2, 4 (signed views when sg)
function ew(size: number, sg: boolean, f: (a: number, b: number) => number): void {
	if (size === 1) {
		const v = sg ? I8 : U8;
		for (let i = 0; i < nb; i++) U8[SD + i] = f(v[SA + i], v[SB + i]);
	} else if (size === 2) {
		const v = sg ? I16 : U16;
		for (let i = 0; i < nb / 2; i++) U16[SD / 2 + i] = f(v[SA / 2 + i], v[SB / 2 + i]);
	} else {
		const v = sg ? I32 : U32;
		for (let i = 0; i < nb / 4; i++) U32[SD / 4 + i] = f(v[SA / 4 + i], v[SB / 4 + i]);
	}
}

function ew64(f: (a: bigint, b: bigint) => bigint, sg = false): void {
	const v = sg ? I64 : U64;
	for (let i = 0; i < nb / 8; i++) U64[SD / 8 + i] = BigInt.asUintN(64, f(v[SA / 8 + i], v[SB / 8 + i]));
}

function ab(): void {
	ld(vv, SA);
	loadB(nb);
}

// shift of every element of src by count (logical left/right, arithmetic right)
function shiftElems(src: number, size: number, kind: number, count: number): void {
	const bits = size * 8;
	const n = nb / size;
	for (let i = 0; i < n; i++) {
		if (size === 8) {
			const v = U64[src / 8 + i];
			U64[SD / 8 + i] = count >= 64 ? (kind === 2 ? (v >> 63n ? 0xFFFFFFFFFFFFFFFFn : 0n) : 0n)
				: kind === 0 ? BigInt.asUintN(64, v << BigInt(count)) : v >> BigInt(count);
			continue;
		}
		const big = count >= bits;
		if (size === 2) {
			const v = U16[src / 2 + i];
			U16[SD / 2 + i] = kind === 0 ? (big ? 0 : v << count) : kind === 1 ? (big ? 0 : v >>> count) : (I16[src / 2 + i] >> (big ? 15 : count));
		} else {
			const v = U32[src / 4 + i];
			U32[SD / 4 + i] = kind === 0 ? (big ? 0 : v << count) : kind === 1 ? (big ? 0 : v >>> count) : (I32[src / 4 + i] >> (big ? 31 : count));
		}
	}
}

function xmmCount(): number {
	const lo = U32[SB / 4];
	const hi = U32[SB / 4 + 1];
	return hi !== 0 || lo > 255 ? 255 : lo;
}

function intOp0F(op: number): boolean {
	switch (op) {
		case 0x60: case 0x61: case 0x62: case 0x68: case 0x69: case 0x6A: case 0x6C: case 0x6D: {
			ab();
			const high = op === 0x68 || op === 0x69 || op === 0x6A || op === 0x6D;
			const size = op === 0x6C || op === 0x6D ? 8 : 1 << ((op - (high ? 0x68 : 0x60)) & 3);
			// a lane is 16 bytes, or the whole 8-byte MMX register
			const half = nb === 8 ? 4 : 8;
			for (let l = 0; l < nb; l += 16) {
				const base = l + (high ? half : 0);
				for (let i = 0, o = 0; i < half; i += size, o += 2 * size) {
					for (let k = 0; k < size; k++) {
						U8[SD + l + o + k] = U8[SA + base + i + k];
						U8[SD + l + o + size + k] = U8[SB + base + i + k];
					}
				}
			}
			break;
		}
		case 0x63: case 0x67: case 0x6B: {
			ab();
			const n = nb === 8 ? 4 : 8;
			for (let l = 0; l < nb; l += 16) {
				if (op === 0x6B) {
					for (let i = 0; i < n / 2; i++) {
						I16[(SD + l) / 2 + i] = s16(I32[(SA + l) / 4 + i]);
						I16[(SD + l) / 2 + n / 2 + i] = s16(I32[(SB + l) / 4 + i]);
					}
				} else {
					const sat = op === 0x63 ? s8 : u8s;
					for (let i = 0; i < n; i++) {
						U8[SD + l + i] = sat(I16[(SA + l) / 2 + i]);
						U8[SD + l + n + i] = sat(I16[(SB + l) / 2 + i]);
					}
				}
			}
			break;
		}
		case 0x64: ab(); ew(1, true, (a, b) => (a > b ? 0xFF : 0)); break;
		case 0x65: ab(); ew(2, true, (a, b) => (a > b ? 0xFFFF : 0)); break;
		case 0x66: ab(); ew(4, true, (a, b) => (a > b ? -1 : 0)); break;
		case 0x74: ab(); ew(1, false, (a, b) => (a === b ? 0xFF : 0)); break;
		case 0x75: ab(); ew(2, false, (a, b) => (a === b ? 0xFFFF : 0)); break;
		case 0x76: ab(); ew(4, false, (a, b) => (a === b ? -1 : 0)); break;
		case 0x71: case 0x72: case 0x73: {
			regOnly();
			ld(rm, SB);
			const sub = reg & 7;
			const size = op === 0x71 ? 2 : op === 0x72 ? 4 : 8;
			if (op === 0x73 && (sub === 3 || sub === 7)) {
				if (mmxLane) ud();
				const n = imm > 16 ? 16 : imm;
				clear(SD, 32);
				for (let l = 0; l < nb; l += 16) {
					for (let i = 0; i < 16; i++) {
						const s = sub === 3 ? i + n : i - n;
						U8[SD + l + i] = s >= 0 && s < 16 ? U8[SB + l + s] : 0;
					}
				}
			} else if (sub === 2) shiftElems(SB, size, 1, imm);
			else if (sub === 6) shiftElems(SB, size, 0, imm);
			else if (sub === 4 && size !== 8) shiftElems(SB, size, 2, imm);
			else ud();
			st(vv, SD, L === 1);
			return true;
		}
		case 0x70: {
			noV();
			loadB(nb);
			for (let l = 0; l < nb; l += 16) {
				const s = (SB + l) / 2;
				const d = (SD + l) / 2;
				if (pp === 1) {
					for (let i = 0; i < 4; i++) U32[(SD + l) / 4 + i] = U32[(SB + l) / 4 + ((imm >>> (2 * i)) & 3)];
				} else if (pp === 2) {
					for (let i = 0; i < 4; i++) U16[d + i] = U16[s + i];
					for (let i = 0; i < 4; i++) U16[d + 4 + i] = U16[s + 4 + ((imm >>> (2 * i)) & 3)];
				} else {
					for (let i = 0; i < 4; i++) U16[d + i] = U16[s + ((imm >>> (2 * i)) & 3)];
					for (let i = 4; i < 8; i++) U16[d + i] = U16[s + i];
				}
			}
			st(reg, SD, L === 1);
			return true;
		}
		case 0xC4: {
			l0();
			ld(vv, SA);
			copy(SD, SA, 16);
			let v: number;
			if (isMem) {
				H.memRead(0, U8, ST, 2);
				v = U16[ST / 2];
			} else v = H.gpr32(rm) & 0xFFFF;
			U16[SD / 2 + (imm & (nb === 8 ? 3 : 7))] = v;
			st(reg, SD, false);
			return true;
		}
		case 0xC5:
			l0();
			noV();
			regOnly();
			ld(rm, SB);
			setGprResult(reg, U16[SB / 2 + (imm & (nb === 8 ? 3 : 7))]);
			return true;
		case 0xD1: case 0xD2: case 0xD3: case 0xE1: case 0xE2: case 0xF1: case 0xF2: case 0xF3: {
			ld(vv, SA);
			loadB(16);
			const size = 1 << (op & 3);
			const kind = op >= 0xF0 ? 0 : op >= 0xE0 ? 2 : 1;
			shiftElems(SA, size, kind, xmmCount());
			break;
		}
		case 0xD4: ab(); ew64((a, b) => a + b); break;
		case 0xD5: ab(); ew(2, false, (a, b) => Math.imul(a, b)); break;
		case 0xD7: {
			noV();
			regOnly();
			ld(rm, SB);
			let m = 0;
			for (let i = 0; i < nb; i++) m |= (U8[SB + i] >>> 7) << i;
			setGprResult(reg, m);
			return true;
		}
		case 0xD8: ab(); ew(1, false, (a, b) => u8s(a - b)); break;
		case 0xD9: ab(); ew(2, false, (a, b) => u16s(a - b)); break;
		case 0xDA: ab(); ew(1, false, (a, b) => (a < b ? a : b)); break;
		case 0xDB: ab(); ew(4, false, (a, b) => a & b); break;
		case 0xDC: ab(); ew(1, false, (a, b) => u8s(a + b)); break;
		case 0xDD: ab(); ew(2, false, (a, b) => u16s(a + b)); break;
		case 0xDE: ab(); ew(1, false, (a, b) => (a > b ? a : b)); break;
		case 0xDF: ab(); ew(4, false, (a, b) => ~a & b); break;
		case 0xE0: ab(); ew(1, false, (a, b) => (a + b + 1) >>> 1); break;
		case 0xE3: ab(); ew(2, false, (a, b) => (a + b + 1) >>> 1); break;
		case 0xE4: ab(); ew(2, false, (a, b) => (a * b) >>> 16); break;
		case 0xE5: ab(); ew(2, true, (a, b) => (a * b) >> 16); break;
		case 0xE8: ab(); ew(1, true, (a, b) => s8(a - b)); break;
		case 0xE9: ab(); ew(2, true, (a, b) => s16(a - b)); break;
		case 0xEA: ab(); ew(2, true, (a, b) => (a < b ? a : b)); break;
		case 0xEB: ab(); ew(4, false, (a, b) => a | b); break;
		case 0xEC: ab(); ew(1, true, (a, b) => s8(a + b)); break;
		case 0xED: ab(); ew(2, true, (a, b) => s16(a + b)); break;
		case 0xEE: ab(); ew(2, true, (a, b) => (a > b ? a : b)); break;
		case 0xEF: ab(); ew(4, false, (a, b) => a ^ b); break;
		case 0xF4:
			ab();
			for (let i = 0; i < nb / 8; i++) U64[SD / 8 + i] = BigInt(U32[SA / 4 + 2 * i]) * BigInt(U32[SB / 4 + 2 * i]);
			break;
		case 0xF5:
			ab();
			for (let i = 0; i < nb / 4; i++) {
				const a = SA / 2 + 2 * i;
				const b = SB / 2 + 2 * i;
				I32[SD / 4 + i] = (I16[a] * I16[b] + I16[a + 1] * I16[b + 1]) | 0;
			}
			break;
		case 0xF6:
			ab();
			for (let i = 0; i < nb / 8; i++) {
				let s = 0;
				for (let k = 0; k < 8; k++) s += Math.abs(U8[SA + i * 8 + k] - U8[SB + i * 8 + k]);
				U64[SD / 8 + i] = BigInt(s);
			}
			break;
		case 0xF8: ab(); ew(1, false, (a, b) => a - b); break;
		case 0xF9: ab(); ew(2, false, (a, b) => a - b); break;
		case 0xFA: ab(); ew(4, false, (a, b) => a - b); break;
		case 0xFB: ab(); ew64((a, b) => a - b); break;
		case 0xFC: ab(); ew(1, false, (a, b) => a + b); break;
		case 0xFD: ab(); ew(2, false, (a, b) => a + b); break;
		case 0xFE: ab(); ew(4, false, (a, b) => a + b); break;
		default:
			return false;
	}
	st(reg, SD, L === 1);
	return true;
}

// ---------------------------------------------------------------- map 0F38

function exec38(op: number): void {
	if (op >= 0x96 && op <= 0xBF && (op & 0x0F) >= 6) {
		if (pp !== 1) ud();
		fma(op);
		return;
	}
	if (pp !== 1) ud();
	switch (op) {
		case 0x00:
			ab();
			for (let l = 0; l < nb; l += 16) {
				for (let i = 0; i < 16; i++) {
					const c = U8[SB + l + i];
					U8[SD + l + i] = (c & 0x80) !== 0 ? 0 : U8[SA + l + (c & 15)];
				}
			}
			break;
		case 0x01: case 0x02: case 0x03: case 0x05: case 0x06: case 0x07: {
			ab();
			const sub = op >= 5;
			const dw = (op & 3) === 2;
			const sat = (op & 3) === 3;
			for (let l = 0; l < nb; l += 16) {
				if (dw) {
					for (let i = 0; i < 2; i++) {
						const a = (SA + l) / 4 + 2 * i;
						const b = (SB + l) / 4 + 2 * i;
						I32[(SD + l) / 4 + i] = sub ? I32[a] - I32[a + 1] : I32[a] + I32[a + 1];
						I32[(SD + l) / 4 + 2 + i] = sub ? I32[b] - I32[b + 1] : I32[b] + I32[b + 1];
					}
				} else {
					for (let i = 0; i < 4; i++) {
						const a = (SA + l) / 2 + 2 * i;
						const b = (SB + l) / 2 + 2 * i;
						let x = sub ? I16[a] - I16[a + 1] : I16[a] + I16[a + 1];
						let y = sub ? I16[b] - I16[b + 1] : I16[b] + I16[b + 1];
						if (sat) {
							x = s16(x);
							y = s16(y);
						}
						I16[(SD + l) / 2 + i] = x;
						I16[(SD + l) / 2 + 4 + i] = y;
					}
				}
			}
			break;
		}
		case 0x04:
			ab();
			for (let i = 0; i < nb / 2; i++) {
				I16[SD / 2 + i] = s16(U8[SA + 2 * i] * I8[SB + 2 * i] + U8[SA + 2 * i + 1] * I8[SB + 2 * i + 1]);
			}
			break;
		case 0x08: ab(); ew(1, true, (a, b) => (b < 0 ? -a : b === 0 ? 0 : a)); break;
		case 0x09: ab(); ew(2, true, (a, b) => (b < 0 ? -a : b === 0 ? 0 : a)); break;
		case 0x0A: ab(); ew(4, true, (a, b) => (b < 0 ? -a : b === 0 ? 0 : a)); break;
		case 0x0B: ab(); ew(2, true, (a, b) => (((a * b) >> 14) + 1) >> 1); break;
		case 0x0C: case 0x0D:
			if (W) ud();
			ab();
			permil(op === 0x0D, SA, (i) => (op === 0x0D ? (U32[SB / 4 + 2 * i] >>> 1) & 1 : U32[SB / 4 + i] & 3));
			break;
		case 0x0E: case 0x0F: case 0x17: {
			if (W && op !== 0x17) ud();
			noV();
			ld(reg, SA);
			loadB(nb);
			let z = true;
			let c = true;
			if (op === 0x17) {
				for (let i = 0; i < nb / 4; i++) {
					if ((U32[SA / 4 + i] & U32[SB / 4 + i]) !== 0) z = false;
					if ((~U32[SA / 4 + i] & U32[SB / 4 + i]) !== 0) c = false;
				}
			} else {
				const step = op === 0x0F ? 8 : 4;
				for (let i = step - 1; i < nb; i += step) {
					if ((U8[SA + i] & U8[SB + i] & 0x80) !== 0) z = false;
					if ((~U8[SA + i] & U8[SB + i] & 0x80) !== 0) c = false;
				}
			}
			setArith((z ? F_ZF : 0) | (c ? F_CF : 0));
			return;
		}
		case 0x13:
			if (W) ud();
			noV();
			loadB(L ? 16 : 8);
			fpStart();
			for (let i = 0; i < nb / 4; i++) U32[SD / 4 + i] = halfToF32Bits(U16[SB / 2 + i]);
			fpDone();
			break;
		case 0x16: case 0x36:
			l1();
			if (W) ud();
			ab();
			for (let i = 0; i < 8; i++) U32[SD / 4 + i] = U32[SB / 4 + (U32[SA / 4 + i] & 7)];
			break;
		case 0x18: case 0x19: case 0x1A: case 0x58: case 0x59: case 0x5A: case 0x78: case 0x79:
			broadcast(op);
			return;
		case 0x1C: case 0x1D: case 0x1E: {
			noV();
			loadB(nb);
			const size = 1 << (op - 0x1C);
			for (let i = 0; i < nb / size; i++) {
				if (size === 1) U8[SD + i] = Math.abs(I8[SB + i]);
				else if (size === 2) U16[SD / 2 + i] = Math.abs(I16[SB / 2 + i]);
				else U32[SD / 4 + i] = Math.abs(I32[SB / 4 + i]);
			}
			break;
		}
		case 0x20: case 0x21: case 0x22: case 0x23: case 0x24: case 0x25:
		case 0x30: case 0x31: case 0x32: case 0x33: case 0x34: case 0x35:
			pmovx(op);
			return;
		case 0x28: ab(); ew64((a, b) => BigInt.asIntN(32, a) * BigInt.asIntN(32, b), true); break;
		case 0x29: ab(); ew64((a, b) => (a === b ? -1n : 0n)); break;
		case 0x2A:
			noV();
			memOnly();
			loadAligned(nb, SB);
			st(reg, SB, L === 1);
			return;
		case 0x2B:
			ab();
			for (let l = 0; l < nb; l += 16) {
				for (let i = 0; i < 4; i++) {
					U16[(SD + l) / 2 + i] = u16s(I32[(SA + l) / 4 + i]);
					U16[(SD + l) / 2 + 4 + i] = u16s(I32[(SB + l) / 4 + i]);
				}
			}
			break;
		case 0x2C: case 0x2D: case 0x2E: case 0x2F:
			if (W) ud();
			maskMov(op >= 0x2E, (op & 1) === 1);
			return;
		case 0x8C: case 0x8E:
			maskMov(op === 0x8E, W === 1);
			return;
		case 0x37: ab(); ew64((a, b) => (a > b ? -1n : 0n), true); break;
		case 0x38: ab(); ew(1, true, (a, b) => (a < b ? a : b)); break;
		case 0x39: ab(); ew(4, true, (a, b) => (a < b ? a : b)); break;
		case 0x3A: ab(); ew(2, false, (a, b) => (a < b ? a : b)); break;
		case 0x3B: ab(); ew(4, false, (a, b) => (a < b ? a : b)); break;
		case 0x3C: ab(); ew(1, true, (a, b) => (a > b ? a : b)); break;
		case 0x3D: ab(); ew(4, true, (a, b) => (a > b ? a : b)); break;
		case 0x3E: ab(); ew(2, false, (a, b) => (a > b ? a : b)); break;
		case 0x3F: ab(); ew(4, false, (a, b) => (a > b ? a : b)); break;
		case 0x40: ab(); ew(4, false, (a, b) => Math.imul(a, b)); break;
		case 0x41: {
			l0();
			noV();
			loadB(16);
			let m = U16[SB / 2];
			let idx = 0;
			for (let i = 1; i < 8; i++) {
				if (U16[SB / 2 + i] < m) {
					m = U16[SB / 2 + i];
					idx = i;
				}
			}
			clear(SD, 32);
			U16[SD / 2] = m;
			U16[SD / 2 + 1] = idx;
			break;
		}
		case 0x45: case 0x46: case 0x47: {
			ab();
			const kind = op === 0x47 ? 0 : op === 0x45 ? 1 : 2;
			if (W) {
				if (kind === 2) ud();
				for (let i = 0; i < nb / 8; i++) {
					const c = U64[SB / 8 + i];
					const v = U64[SA / 8 + i];
					U64[SD / 8 + i] = c > 63n ? 0n : kind === 0 ? BigInt.asUintN(64, v << c) : v >> c;
				}
			} else {
				for (let i = 0; i < nb / 4; i++) {
					const c = U32[SB / 4 + i];
					const v = U32[SA / 4 + i];
					U32[SD / 4 + i] = kind === 2 ? I32[SA / 4 + i] >> (c > 31 ? 31 : c) : c > 31 ? 0 : kind === 0 ? v << c : v >>> c;
				}
			}
			break;
		}
		case 0xDB:
			l0();
			noV();
			loadB(16);
			U8.set(aesimc(U8.slice(SB, SB + 16)), SD);
			clear(SD + 16, 16);
			break;
		case 0xDC: case 0xDD: case 0xDE: case 0xDF: {
			l0();
			ab();
			const s = U8.slice(SA, SA + 16);
			const k = U8.slice(SB, SB + 16);
			U8.set(op === 0xDC ? aesenc(s, k) : op === 0xDD ? aesenclast(s, k) : op === 0xDE ? aesdec(s, k) : aesdeclast(s, k), SD);
			break;
		}
		default:
			ud();
	}
	st(reg, SD, L === 1);
}

// vpermilps / vpermilpd: element i of each lane takes src element sel(i) of the same lane
function permil(pd: boolean, src: number, sel: (i: number) => number): void {
	if (pd) {
		for (let i = 0; i < nb / 8; i++) U64[SD / 8 + i] = U64[src / 8 + (i & ~1) + sel(i)];
	} else {
		for (let i = 0; i < nb / 4; i++) U32[SD / 4 + i] = U32[src / 4 + (i & ~3) + sel(i)];
	}
}

function broadcast(op: number): void {
	noV();
	if (op === 0x18 || op === 0x19 || op === 0x1A || op === 0x5A) {
		if (W) ud();
	}
	let size: number;
	switch (op) {
		case 0x18: case 0x58: size = 4; break;
		case 0x19: case 0x59: size = 8; break;
		case 0x1A: case 0x5A: size = 16; break;
		case 0x78: size = 1; break;
		default: size = 2;
	}
	if (op === 0x19 || size === 16) l1();
	if (size === 16) memOnly();
	loadB(size);
	for (let i = 0; i < nb; i += size) copy(SD + i, SB, size);
	st(reg, SD, L === 1);
}

function pmovx(op: number): void {
	noV();
	const sx = op < 0x30;
	const k = op & 15;
	const from = k < 3 ? 1 : k < 5 ? 2 : 4;
	const to = k === 0 ? 2 : k === 1 || k === 3 ? 4 : 8;
	const n = nb / to;
	loadB(n * from);
	for (let i = 0; i < n; i++) {
		let v: number;
		if (from === 1) v = sx ? I8[SB + i] : U8[SB + i];
		else if (from === 2) v = sx ? I16[SB / 2 + i] : U16[SB / 2 + i];
		else v = sx ? I32[SB / 4 + i] : U32[SB / 4 + i];
		if (to === 2) U16[SD / 2 + i] = v;
		else if (to === 4) U32[SD / 4 + i] = v;
		else U64[SD / 8 + i] = BigInt.asUintN(64, BigInt(v));
	}
	st(reg, SD, L === 1);
}

// vmaskmovps/pd and vpmaskmovd/q: masked-off elements are neither read nor written, so they
// cannot fault
function maskMov(store: boolean, q: boolean): void {
	memOnly();
	ld(vv, SA);
	const size = q ? 8 : 4;
	if (!store) {
		clear(SD, 32);
		for (let i = 0; i < nb; i += size) {
			if ((U8[SA + i + size - 1] & 0x80) !== 0) H.memRead(i, U8, SD + i, size);
		}
		st(reg, SD, L === 1);
		return;
	}
	ld(reg, SC);
	for (let i = 0; i < nb; i += size) {
		if ((U8[SA + i + size - 1] & 0x80) !== 0) H.memWrite(i, U8, SC + i, size);
	}
}

// ---------------------------------------------------------------- FMA3

function fma(op: number): void {
	const kind = op & 0x0F;
	const scalar = kind >= 8 && (kind & 1) === 1;
	const pd = W === 1;
	const size = pd ? 8 : 4;
	ld(reg, SC);
	ld(vv, SA);
	loadB(scalar ? size : nb);
	const order = op >>> 4;
	const a = order === 9 ? SC : SA;
	const b = order === 0xA ? SC : SB;
	const c = order === 9 ? SA : order === 0xA ? SB : SC;
	const n = scalar ? 1 : nb / size;
	if (scalar) copy(SD, SC, 16);
	// a NaN result propagates the first NaN in multiplicand, multiplier, addend order
	fpStart();
	for (let i = 0; i < n; i++) {
		const negP = kind >= 0xC;
		let negC: boolean;
		if (kind === 6) negC = (i & 1) === 0;
		else if (kind === 7) negC = (i & 1) === 1;
		else negC = kind === 0xA || kind === 0xB || kind === 0xE || kind === 0xF;
		if (pd) f64Fma(U32, F64, SD / 8 + i, a / 8 + i, b / 8 + i, c / 8 + i, negP, negC);
		else f32Fma(U32, SD / 4 + i, a / 4 + i, b / 4 + i, c / 4 + i, negP, negC);
	}
	fpDone();
	st(reg, SD, !scalar && L === 1);
}

// ---------------------------------------------------------------- map 0F3A

function exec3A(op: number): void {
	if (pp !== 1) ud();
	switch (op) {
		case 0x00: case 0x01:
			l1();
			if (!W) ud();
			noV();
			loadB(32);
			for (let i = 0; i < 4; i++) U64[SD / 8 + i] = U64[SB / 8 + ((imm >>> (2 * i)) & 3)];
			break;
		case 0x02:
			if (W) ud();
			ab();
			for (let i = 0; i < nb / 4; i++) U32[SD / 4 + i] = U32[((imm >>> (i & 7)) & 1 ? SB : SA) / 4 + i];
			break;
		case 0x04: case 0x05:
			if (W) ud();
			noV();
			loadB(nb);
			if (op === 0x05) permil(true, SB, (i) => (imm >>> i) & 1);
			else permil(false, SB, (i) => (imm >>> (2 * (i & 3))) & 3);
			break;
		case 0x06: case 0x46:
			l1();
			if (W) ud();
			ab();
			for (let h = 0; h < 2; h++) {
				const c = (imm >>> (4 * h)) & 15;
				if (c & 8) clear(SD + 16 * h, 16);
				else copy(SD + 16 * h, (c & 2 ? SB : SA) + 16 * (c & 1), 16);
			}
			break;
		case 0x08: case 0x09:
			noV();
			loadB(nb);
			fpStart();
			if (op === 0x09) for (let i = 0; i < nb / 8; i++) round64(U32, F64, SD / 8 + i, SB / 8 + i, imm);
			else for (let i = 0; i < nb / 4; i++) U32[SD / 4 + i] = round32(U32[SB / 4 + i], imm);
			fpDone();
			break;
		case 0x0A: case 0x0B:
			ld(vv, SA);
			loadB(op === 0x0B ? 8 : 4);
			copy(SD, SA, 16);
			fpStart();
			if (op === 0x0B) round64(U32, F64, SD / 8, SB / 8, imm);
			else U32[SD / 4] = round32(U32[SB / 4], imm);
			fpDone();
			st(reg, SD, false);
			return;
		case 0x0C:
			ab();
			for (let i = 0; i < nb / 4; i++) U32[SD / 4 + i] = U32[((imm >>> i) & 1 ? SB : SA) / 4 + i];
			break;
		case 0x0D:
			ab();
			for (let i = 0; i < nb / 8; i++) U64[SD / 8 + i] = U64[((imm >>> i) & 1 ? SB : SA) / 8 + i];
			break;
		case 0x0E:
			ab();
			for (let i = 0; i < nb / 2; i++) U16[SD / 2 + i] = U16[((imm >>> (i & 7)) & 1 ? SB : SA) / 2 + i];
			break;
		case 0x0F:
			ab();
			for (let l = 0; l < nb; l += 16) {
				for (let i = 0; i < 16; i++) {
					const s = i + imm;
					U8[SD + l + i] = s < 16 ? U8[SB + l + s] : s < 32 ? U8[SA + l + s - 16] : 0;
				}
			}
			break;
		case 0x14: case 0x15: case 0x16: case 0x17: {
			l0();
			// the host CPU raises #UD for VEX.W1 vpextrd outside 64-bit mode
			if (op === 0x16 && W && !H.mode64) ud();
			noV();
			ld(reg, SC);
			const q = op === 0x16 && W === 1 && H.mode64;
			const size = op === 0x14 ? 1 : op === 0x15 ? 2 : q ? 8 : 4;
			const off = SC + (imm & (16 / size - 1)) * size;
			if (isMem) {
				H.memWrite(0, U8, off, size);
				return;
			}
			if (q) H.setGpr64(rm, U64[off / 8]);
			else setGprResultRm(size === 1 ? U8[off] : size === 2 ? U16[off / 2] : U32[off / 4]);
			return;
		}
		case 0x18: case 0x38:
			l1();
			if (W) ud();
			ld(vv, SA);
			loadB(16);
			copy(SD, SA, 32);
			copy(SD + 16 * (imm & 1), SB, 16);
			break;
		case 0x19: case 0x39:
			l1();
			if (W) ud();
			noV();
			ld(reg, SC);
			if (isMem) {
				H.memWrite(0, U8, SC + 16 * (imm & 1), 16);
				return;
			}
			copy(SD, SC + 16 * (imm & 1), 16);
			st(rm, SD, false);
			return;
		case 0x1D: {
			if (W) ud();
			noV();
			ld(reg, SC);
			const n = nb / 4;
			clear(SD, 32);
			fpStart();
			for (let i = 0; i < n; i++) U16[SD / 2 + i] = f32ToHalfBits(U32[SC / 4 + i], imm);
			fpDone();
			if (isMem) H.memWrite(0, U8, SD, n * 2);
			else st(rm, SD, false);
			return;
		}
		case 0x20: case 0x22: {
			l0();
			if (op === 0x22 && W && !H.mode64) ud();
			ld(vv, SA);
			copy(SD, SA, 16);
			const q = op === 0x22 && W === 1 && H.mode64;
			const size = op === 0x20 ? 1 : q ? 8 : 4;
			const off = SD + (imm & (16 / size - 1)) * size;
			if (isMem) H.memRead(0, U8, off, size);
			else if (q) U64[off / 8] = H.gpr64(rm);
			else if (size === 1) U8[off] = H.gpr32(rm);
			else U32[off / 4] = H.gpr32(rm);
			st(reg, SD, false);
			return;
		}
		case 0x21: {
			l0();
			ld(vv, SA);
			let v: number;
			if (isMem) {
				H.memRead(0, U8, ST, 4);
				v = U32[ST / 4];
			} else {
				ld(rm, SB);
				v = U32[SB / 4 + ((imm >>> 6) & 3)];
			}
			copy(SD, SA, 16);
			U32[SD / 4 + ((imm >>> 4) & 3)] = v;
			for (let i = 0; i < 4; i++) if ((imm >>> i) & 1) U32[SD / 4 + i] = 0;
			st(reg, SD, false);
			return;
		}
		case 0x40: case 0x41:
			dotProduct(op === 0x41);
			return;
		case 0x42:
			ab();
			for (let l = 0; l < nb; l += 16) {
				const c = l === 0 ? imm & 7 : (imm >>> 3) & 7;
				const ao = l + ((c >>> 2) & 1) * 4;
				const bo = l + (c & 3) * 4;
				for (let i = 0; i < 8; i++) {
					let s = 0;
					for (let k = 0; k < 4; k++) s += Math.abs(U8[SA + ao + i + k] - U8[SB + bo + k]);
					U16[(SD + l) / 2 + i] = s;
				}
			}
			break;
		case 0x44:
			l0();
			ab();
			U8.set(pclmulqdq(U8.slice(SA, SA + 16), U8.slice(SB, SB + 16), imm), SD);
			break;
		case 0x4A: case 0x4B: case 0x4C: {
			if (W) ud();
			ab();
			ld(H.mode64 ? imm >>> 4 : (imm >>> 4) & 7, SC);
			const size = op === 0x4A ? 4 : op === 0x4B ? 8 : 1;
			for (let i = 0; i < nb; i += size) copy(SD + i, (U8[SC + i + size - 1] & 0x80 ? SB : SA) + i, size);
			break;
		}
		case 0x60: case 0x61: case 0x62: case 0x63:
			l0();
			noV();
			pcmpStr(op);
			return;
		case 0xDF:
			l0();
			noV();
			loadB(16);
			U8.set(aeskeygenassist(U8.slice(SB, SB + 16), imm), SD);
			break;
		default:
			ud();
	}
	st(reg, SD, L === 1);
}

function setGprResultRm(v: number): void {
	if (H.mode64) H.setGpr64(rm, BigInt(v >>> 0));
	else H.setGpr32(rm, v >>> 0);
}

function dotProduct(pd: boolean): void {
	if (pd) l0();
	ab();
	clear(SD, 32);
	fpStart();
	for (let l = 0; l < nb; l += 16) {
		const t = ST / 4;
		if (pd) {
			for (let i = 0; i < 2; i++) {
				if ((imm >>> (4 + i)) & 1) f64Op(FP_MUL, U32, F64, ST / 8 + i, SA / 8 + i, SB / 8 + i);
				else F64[ST / 8 + i] = 0;
			}
			f64Op(FP_ADD, U32, F64, ST / 8 + 2, ST / 8, ST / 8 + 1);
			for (let i = 0; i < 2; i++) if ((imm >>> i) & 1) U64[SD / 8 + i] = U64[ST / 8 + 2];
			continue;
		}
		for (let i = 0; i < 4; i++) {
			if ((imm >>> (4 + i)) & 1) f32Op(FP_MUL, U32, t + i, (SA + l) / 4 + i, (SB + l) / 4 + i);
			else U32[t + i] = 0;
		}
		f32Op(FP_ADD, U32, t + 4, t, t + 1);
		f32Op(FP_ADD, U32, t + 5, t + 2, t + 3);
		f32Op(FP_ADD, U32, t + 6, t + 4, t + 5);
		for (let i = 0; i < 4; i++) if ((imm >>> i) & 1) U32[(SD + l) / 4 + i] = U32[t + 6];
	}
	fpDone();
	st(reg, SD, L === 1);
}

// PCMPESTRI/PCMPESTRM/PCMPISTRI/PCMPISTRM
function pcmpStr(op: number): void {
	ld(reg, SA);
	loadB(16);
	const words = (imm & 1) !== 0;
	const signed = (imm & 2) !== 0;
	const n = words ? 8 : 16;
	const el = (base: number, i: number): number => (words ? (signed ? I16[base / 2 + i] : U16[base / 2 + i]) : (signed ? I8[base + i] : U8[base + i]));
	let la: number;
	let lb: number;
	if (op <= 0x61) {
		const q = W === 1 && H.mode64;
		const ea = q ? Number(BigInt.asIntN(64, H.gpr64(0))) : H.gpr32(0) | 0;
		const ed = q ? Number(BigInt.asIntN(64, H.gpr64(2))) : H.gpr32(2) | 0;
		la = Math.min(Math.abs(ea), n);
		lb = Math.min(Math.abs(ed), n);
	} else {
		la = n;
		lb = n;
		for (let i = 0; i < n; i++) if (el(SA, i) === 0) { la = i; break; }
		for (let i = 0; i < n; i++) if (el(SB, i) === 0) { lb = i; break; }
	}
	const agg = (imm >>> 2) & 3;
	let res = 0;
	for (let j = 0; j < n; j++) {
		let bit = 0;
		if (agg === 0) {
			if (j < lb) for (let i = 0; i < la; i++) if (el(SA, i) === el(SB, j)) { bit = 1; break; }
		} else if (agg === 1) {
			if (j < lb) {
				for (let i = 0; i + 1 < la; i += 2) {
					if (el(SA, i) <= el(SB, j) && el(SB, j) <= el(SA, i + 1)) { bit = 1; break; }
				}
			}
		} else if (agg === 2) {
			if (j < la && j < lb) bit = el(SA, j) === el(SB, j) ? 1 : 0;
			else bit = j >= la && j >= lb ? 1 : 0;
		} else {
			bit = 1;
			for (let k = 0; k < n - j; k++) {
				if (k >= la) break;
				if (j + k >= lb || el(SA, k) !== el(SB, j + k)) { bit = 0; break; }
			}
		}
		res |= bit << j;
	}
	const pol = (imm >>> 4) & 3;
	const full = (1 << n) - 1;
	if (pol === 1) res = ~res & full;
	else if (pol === 3) res = (res ^ ((1 << lb) - 1)) & full;
	let fl = 0;
	if (res !== 0) fl |= F_CF;
	if (lb < n) fl |= F_ZF;
	if (la < n) fl |= F_SF;
	if (res & 1) fl |= F_OF;
	if ((op & 1) === 1) {
		let idx = n;
		if (res !== 0) idx = (imm & 0x40) !== 0 ? 31 - Math.clz32(res) : 31 - Math.clz32(res & -res);
		setGprResultReg(1, idx);
	} else {
		clear(SD, 32);
		if ((imm & 0x40) !== 0) {
			for (let j = 0; j < n; j++) {
				if ((res >>> j) & 1) {
					if (words) U16[SD / 2 + j] = 0xFFFF;
					else U8[SD + j] = 0xFF;
				}
			}
		} else U32[SD / 4] = res;
		st(0, SD, false);
	}
	setArith(fl);
}

function setGprResultReg(r: number, v: number): void {
	if (H.mode64) H.setGpr64(r, BigInt(v >>> 0));
	else H.setGpr32(r, v >>> 0);
}

// ---------------------------------------------------------------- BMI1 / BMI2

const M64 = 0xFFFFFFFFFFFFFFFFn;

function gprSrc(q: boolean): bigint {
	if (isMem) {
		H.memRead(0, U8, ST, q ? 8 : 4);
		return q ? U64[ST / 8] : BigInt(U32[ST / 4]);
	}
	return q ? H.gpr64(rm) : BigInt(H.gpr32(rm));
}

function gprGet(r: number, q: boolean): bigint {
	return q ? H.gpr64(r) : BigInt(H.gpr32(r));
}

function gprSet(r: number, v: bigint, q: boolean): void {
	if (q) H.setGpr64(r, v & M64);
	else H.setGpr32(r, Number(v & 0xFFFFFFFFn));
}

function szFlags(v: bigint, q: boolean): number {
	let f = 0;
	if (v === 0n) f |= F_ZF;
	if ((v >> (q ? 63n : 31n)) & 1n) f |= F_SF;
	return f;
}

// AF and PF are undefined after these; they are left as they were
function setBmiFlags(f: number): void {
	H.setFlags((H.getFlags() & ~(F_CF | F_ZF | F_SF | F_OF)) | f);
}

function execGpr(map: number, op: number): void {
	if (L !== 0) ud();
	const q = W === 1 && H.mode64;
	const bits = q ? 64n : 32n;
	const mask = q ? M64 : 0xFFFFFFFFn;
	if (map === 3) {
		// rorx
		if (pp !== 3) ud();
		noV();
		const v = gprSrc(q);
		const c = BigInt(imm & (q ? 63 : 31));
		gprSet(reg, ((v >> c) | (v << (bits - c))) & mask, q);
		return;
	}
	switch (op) {
		case 0xF2: {
			if (pp !== 0) ud();
			const r = ~gprGet(vv, q) & gprSrc(q) & mask;
			gprSet(reg, r, q);
			setBmiFlags(szFlags(r, q));
			return;
		}
		case 0xF3: {
			if (pp !== 0) ud();
			const sub = reg & 7;
			const s = gprSrc(q);
			let r: bigint;
			let f: number;
			if (sub === 1) {
				r = (s - 1n) & s & mask;
				f = szFlags(r, q) | (s === 0n ? F_CF : 0);
			} else if (sub === 2) {
				r = ((s - 1n) ^ s) & mask;
				f = (szFlags(r, q) & F_SF) | (s === 0n ? F_CF : 0);
			} else if (sub === 3) {
				r = -s & s & mask;
				f = szFlags(r, q) | (s !== 0n ? F_CF : 0);
			} else return ud();
			gprSet(vv, r, q);
			setBmiFlags(f);
			return;
		}
		case 0xF5: {
			if (pp === 0) {
				// bzhi
				const s = gprSrc(q);
				const n = gprGet(vv, q) & 0xFFn;
				let r = s;
				let cf = 0;
				if (n < bits) r = s & ((1n << n) - 1n);
				else cf = F_CF;
				gprSet(reg, r, q);
				setBmiFlags(szFlags(r, q) | cf);
				return;
			}
			if (pp === 1) ud();
			const src = gprGet(vv, q);
			const m = gprSrc(q);
			let r = 0n;
			let k = 0n;
			for (let i = 0n; i < bits; i++) {
				if ((m >> i) & 1n) {
					if (pp === 2) {
						// pext
						if ((src >> i) & 1n) r |= 1n << k;
					} else if ((src >> k) & 1n) r |= 1n << i;
					k++;
				}
			}
			gprSet(reg, r, q);
			return;
		}
		case 0xF6: {
			if (pp !== 3) ud();
			const p = gprGet(2, q) * gprSrc(q);
			gprSet(vv, p & mask, q);
			gprSet(reg, (p >> bits) & mask, q);
			return;
		}
		case 0xF7: {
			const s = gprSrc(q);
			const c = gprGet(vv, q);
			if (pp === 0) {
				// bextr
				const start = c & 0xFFn;
				const len = (c >> 8n) & 0xFFn;
				let r = start >= bits ? 0n : s >> start;
				if (len < bits) r &= (1n << len) - 1n;
				gprSet(reg, r, q);
				setBmiFlags(r === 0n ? F_ZF : 0);
				return;
			}
			const n = c & (bits - 1n);
			let r: bigint;
			if (pp === 1) r = (s << n) & mask;
			else if (pp === 3) r = s >> n;
			else r = BigInt.asUintN(Number(bits), BigInt.asIntN(Number(bits), s) >> n);
			gprSet(reg, r, q);
			return;
		}
		default:
			ud();
	}
}

// ---------------------------------------------------------------- AVX2 gathers

// Elements complete in order; a fault leaves the finished elements in the destination with
// their mask elements cleared, which is what a restarted gather expects.
function gather(op: number, idx: number, scale: number): void {
	nb = L ? 32 : 16;
	const ds = W ? 8 : 4;
	const is = (op & 1) !== 0 ? 8 : 4;
	const n = nb / Math.max(ds, is);
	if (reg === vv || reg === idx || vv === idx) ud();
	ld(reg, SD);
	ld(vv, SA);
	ld(idx, SB);
	const wide = n * ds === 32;
	let done = false;
	try {
		for (let i = 0; i < n; i++) {
			// a masked-off element also counts as done, so a fault after it leaves its mask cleared
			if ((U8[SA + i * ds + ds - 1] & 0x80) === 0) {
				clear(SA + i * ds, ds);
				continue;
			}
			const off = is === 4 ? I32[SB / 4 + i] : Number(I64[SB / 8 + i]);
			H.memRead(off * scale, U8, SD + i * ds, ds);
			clear(SA + i * ds, ds);
		}
		done = true;
	} finally {
		if (done) clear(SA, 32);
		if (!wide) {
			clear(SD + n * ds, 32 - n * ds);
			clear(SA + n * ds, 32 - n * ds);
		}
		st(reg, SD, wide);
		st(vv, SA, wide);
	}
}

// ---------------------------------------------------------------- legacy SSE and MMX forms

// 1: SSE, 16-byte memory operands aligned; 2: MMX register form; 3: SSE, memory unaligned
function legacyKind(map: number, op: number): number {
	if (map === 1) return legacyKind0F(op);
	if (map === 2) {
		if (pp === 0) {
			if (op <= 0x0B || (op >= 0x1C && op <= 0x1E)) return 2;
			return op >= 0xC8 && op <= 0xCD ? 1 : 0;
		}
		if (pp !== 1) return 0;
		if (op <= 0x0B || op === 0x10 || op === 0x14 || op === 0x15 || op === 0x17) return 1;
		if ((op >= 0x1C && op <= 0x1E) || (op >= 0x20 && op <= 0x25) || (op >= 0x28 && op <= 0x2B)) return 1;
		if ((op >= 0x30 && op <= 0x35) || (op >= 0x37 && op <= 0x41) || (op >= 0xDB && op <= 0xDF)) return 1;
		return 0;
	}
	if (pp === 0) return op === 0x0F ? 2 : op === 0xCC ? 1 : 0;
	if (pp !== 1) return 0;
	if ((op >= 0x08 && op <= 0x0F) || (op >= 0x14 && op <= 0x17) || (op >= 0x20 && op <= 0x22)) return 1;
	if ((op >= 0x40 && op <= 0x42) || op === 0x44 || op === 0xDF) return 1;
	return op >= 0x60 && op <= 0x63 ? 3 : 0;
}

// 0F map: 1 SSE whose 16-byte memory operand must be aligned, 3 SSE without that rule, 2 MMX
function legacyKind0F(op: number): number {
	switch (op) {
		case 0x10: case 0x11: return 3;
		case 0x12: case 0x16: return pp <= 1 ? 3 : (op === 0x12 || pp === 2) ? 1 : 0;
		case 0x13: case 0x17: return pp <= 1 ? 3 : 0;
		case 0x14: case 0x15: case 0x28: case 0x29: case 0x2B: case 0x2E: case 0x2F: case 0x50:
		case 0x54: case 0x55: case 0x56: case 0x57: case 0xC6:
			return pp <= 1 ? 1 : 0;
		case 0x2A: case 0x2C: case 0x2D:
		case 0x51: case 0x58: case 0x59: case 0x5A: case 0x5C: case 0x5D: case 0x5E: case 0x5F: case 0xC2:
			return 1;
		case 0x52: case 0x53: return pp === 0 || pp === 2 ? 1 : 0;
		case 0x5B: return pp <= 2 ? 1 : 0;
		case 0x7C: case 0x7D: case 0xD0: return pp === 1 || pp === 3 ? 1 : 0;
		case 0xE6: return pp !== 0 ? 1 : 0;
		case 0xF0: return pp === 3 ? 3 : 0;
		case 0xD6: return pp !== 0 ? 3 : 0;
		case 0x6E: return pp === 0 ? 2 : pp === 1 ? 3 : 0;
		case 0x7E: return pp === 0 ? 2 : pp <= 2 ? 3 : 0;
		case 0x6F: case 0x7F: return pp === 0 ? 2 : pp === 1 ? 1 : pp === 2 ? 3 : 0;
		case 0x70: return pp === 0 ? 2 : 1;
		case 0x6C: case 0x6D: return pp === 1 ? 1 : 0;
		default:
			break;
	}
	// packed integer ops: 66 is the XMM form, no prefix the MMX form
	const int =
		(op >= 0x60 && op <= 0x6B) || (op >= 0x71 && op <= 0x76) || op === 0xC4 || op === 0xC5 ||
		(op >= 0xD1 && op <= 0xD5) || (op >= 0xD7 && op <= 0xE5) || (op >= 0xE7 && op <= 0xEF) ||
		(op >= 0xF1 && op <= 0xFE);
	if (!int) return 0;
	return pp === 0 ? 2 : pp === 1 ? 1 : 0;
}

// MMX register moves of the 0F map (MOVD, MOVQ, MOVNTQ, MASKMOVQ); false for the lane ops
function mmxMove(op: number): boolean {
	const q = W === 1 && H.mode64;
	switch (op) {
		case 0x6E:
			clear(SD, 32);
			if (isMem) H.memRead(0, U8, SD, q ? 8 : 4);
			else if (q) U64[SD / 8] = H.gpr64(rm);
			else U32[SD / 4] = H.gpr32(rm);
			mmStoreFrom(reg, SD);
			return true;
		case 0x7E:
			mmLoad(reg, SC);
			if (isMem) H.memWrite(0, U8, SC, q ? 8 : 4);
			else if (q) H.setGpr64(rm, U64[SC / 8]);
			else H.setGpr32(rm, U32[SC / 4]);
			return true;
		case 0x6F:
			if (isMem) H.memRead(0, U8, SD, 8);
			else mmLoad(rm, SD);
			mmStoreFrom(reg, SD);
			return true;
		case 0x7F:
		case 0xE7:
			if (op === 0xE7) memOnly();
			mmLoad(reg, SC);
			if (isMem) H.memWrite(0, U8, SC, 8);
			else mmStoreFrom(rm, SC);
			return true;
		case 0xF7:
			regOnly();
			mmLoad(reg, SC);
			mmLoad(rm, SB);
			H.useRdi();
			// the host checks the whole 8-byte destination even for bytes the mask leaves alone
			H.memRead(0, U8, ST, 1);
			H.memRead(7, U8, ST, 1);
			for (let i = 0; i < 8; i++) if ((U8[SB + i] & 0x80) !== 0) H.memWrite(i, U8, SC + i, 1);
			return true;
		default:
			return false;
	}
}

// MOVQ2DQ (F3 0F D6) xmm <- mm and MOVDQ2Q (F2 0F D6) mm <- xmm, register forms only
function movqMmXmm(): void {
	regOnly();
	if (pp === 2) {
		clear(SD, 32);
		mmLoad(rm, SD);
		clear(SD + 8, 24);
		H.mmxEnter!();
		st(reg, SD, false);
		return;
	}
	ld(rm, SB);
	mmStoreFrom(reg, SB);
}

// whether legacyExecute runs this opcode for the mandatory prefix pfx (0 none, 1 66, 2 F3, 3 F2)
export function legacyClaims(map: number, op: number, pfx: number): boolean {
	pp = pfx;
	return legacyKind(map, op) !== 0;
}

// Legacy (66/F2/F3/no prefix) forms of the SSE3, SSSE3, SSE4.1, SSE4.2, AES-NI, PCLMULQDQ and
// SHA instructions, and the MMX forms of SSSE3 and the MMX/SSE conversions, on the VEX lane
// code. map is 1 (0F), 2 (0F 38) or 3 (0F 3A) and op the opcode byte, already fetched; pfx is
// the mandatory prefix as VEX.pp (0 none, 1 66, 2 F3, 3 F2) and rex the REX bits WRXB.
export function legacyExecute(h: VexHost, map: number, op: number, pfx: number, rex: number): void {
	H = h;
	legacy = true;
	L = 0;
	nb = 16;
	pp = pfx;
	W = (rex >>> 3) & 1;
	const kind = legacyKind(map, op);
	if (kind === 0) ud();
	const modrm = h.fetch8();
	const bx = rex & 1;
	reg = ((modrm >>> 3) & 7) | (((rex >>> 2) & 1) << 3);
	rm = (modrm & 7) | (bx << 3);
	isMem = (modrm >>> 6) !== 3;
	if (isMem) h.decodeMem(modrm, (rex >>> 1) & 1, bx);
	imm = hasImm(map, op) ? h.fetch8() : 0;
	vv = reg;
	// the shift-immediate groups and a register MOVSS/MOVSD store write ModRM.rm, which is then
	// also the first source
	if (map === 1 && ((op >= 0x71 && op <= 0x73) || (op === 0x11 && pp >= 2 && !isMem))) vv = rm;
	alignReq = kind === 1;
	const mmx = kind === 2;
	if (h.legacyUsable && !h.legacyUsable(mmx)) ud();
	if (h.cr0Ts()) h.fault(VEC_NM);
	if (mmx && map === 1) {
		mmReg();
		if (mmxMove(op)) {
			H.mmxEnter!();
			return;
		}
		nb = 8;
		mmxLane = true;
		try {
			if (!intOp0F(op)) ud();
		} finally {
			mmxLane = false;
		}
		H.mmxEnter!();
		return;
	}
	if (mmx) {
		mmxOp(map, op);
		return;
	}
	if (map === 1) {
		if ((op === 0x2A || op === 0x2C || op === 0x2D) && pp <= 1) cvtPi(op);
		else if (op === 0xD6 && pp >= 2) movqMmXmm();
		else exec0F(op);
		return;
	}
	if (map === 2) {
		if (pp === 0) shaOp(op);
		else if (op === 0x10 || op === 0x14 || op === 0x15) blendvX0(op);
		else exec38(op);
		return;
	}
	if (pp === 0) shaOp(0x100 | op);
	else exec3A(op);
}

function mmReg(): Uint8Array {
	const mm = H.mm;
	if (!mm || !H.mmxEnter) return ud();
	return mm;
}

// result of an MMX form in SD (8 bytes) to mm(reg); the switch to MMX state comes after every
// check that can fault
function mmStore(r: number): void {
	const mm = mmReg();
	H.mmxEnter!();
	const d = (r & 7) * 8;
	for (let i = 0; i < 8; i++) mm[d + i] = U8[SD + i];
}

// 8 bytes at off to mm(r), switching the x87 unit to MMX state
function mmStoreFrom(r: number, off: number): void {
	const mm = mmReg();
	H.mmxEnter!();
	const d = (r & 7) * 8;
	for (let i = 0; i < 8; i++) mm[d + i] = U8[off + i];
}

function mmLoad(r: number, off: number): void {
	const mm = mmReg();
	const s = (r & 7) * 8;
	for (let i = 0; i < 8; i++) U8[off + i] = mm[s + i];
}

// 64-bit MMX forms of SSSE3 (0F 38 00..0B, 1C..1E) and PALIGNR (0F 3A 0F)
function mmxOp(map: number, op: number): void {
	mmLoad(reg, SA);
	if (isMem) H.memRead(0, U8, SB, 8);
	else mmLoad(rm, SB);
	nb = 8;
	if (map === 3) {
		for (let i = 0; i < 8; i++) {
			const s = i + imm;
			U8[SD + i] = s < 8 ? U8[SB + s] : s < 16 ? U8[SA + s - 8] : 0;
		}
		mmStore(reg);
		return;
	}
	switch (op) {
		case 0x00:
			for (let i = 0; i < 8; i++) {
				const c = U8[SB + i];
				U8[SD + i] = (c & 0x80) !== 0 ? 0 : U8[SA + (c & 7)];
			}
			break;
		case 0x01: case 0x02: case 0x03: case 0x05: case 0x06: case 0x07: {
			const sub = op >= 5;
			if ((op & 3) === 2) {
				I32[SD / 4] = sub ? I32[SA / 4] - I32[SA / 4 + 1] : I32[SA / 4] + I32[SA / 4 + 1];
				I32[SD / 4 + 1] = sub ? I32[SB / 4] - I32[SB / 4 + 1] : I32[SB / 4] + I32[SB / 4 + 1];
				break;
			}
			const sat = (op & 3) === 3;
			for (let i = 0; i < 4; i++) {
				const s = (i < 2 ? SA : SB) / 2 + 2 * (i & 1);
				const v = sub ? I16[s] - I16[s + 1] : I16[s] + I16[s + 1];
				I16[SD / 2 + i] = sat ? s16(v) : v;
			}
			break;
		}
		case 0x04:
			for (let i = 0; i < 4; i++) {
				I16[SD / 2 + i] = s16(U8[SA + 2 * i] * I8[SB + 2 * i] + U8[SA + 2 * i + 1] * I8[SB + 2 * i + 1]);
			}
			break;
		case 0x08: ew(1, true, (a, b) => (b < 0 ? -a : b === 0 ? 0 : a)); break;
		case 0x09: ew(2, true, (a, b) => (b < 0 ? -a : b === 0 ? 0 : a)); break;
		case 0x0A: ew(4, true, (a, b) => (b < 0 ? -a : b === 0 ? 0 : a)); break;
		case 0x0B: ew(2, true, (a, b) => (((a * b) >> 14) + 1) >> 1); break;
		case 0x1C: for (let i = 0; i < 8; i++) U8[SD + i] = Math.abs(I8[SB + i]); break;
		case 0x1D: for (let i = 0; i < 4; i++) U16[SD / 2 + i] = Math.abs(I16[SB / 2 + i]); break;
		case 0x1E: for (let i = 0; i < 2; i++) U32[SD / 4 + i] = Math.abs(I32[SB / 4 + i]); break;
		default: ud();
	}
	mmStore(reg);
}

// CVTPI2PS/CVTPI2PD (0F 2A), CVTTPS2PI/CVTTPD2PI (0F 2C), CVTPS2PI/CVTPD2PI (0F 2D); a register
// operand on the MMX side switches the x87 unit to MMX state
function cvtPi(op: number): void {
	const pd = pp === 1;
	if (op === 0x2A) {
		const fromMm = !isMem;
		if (isMem) H.memRead(0, U8, SB, 8);
		else mmLoad(rm, SB);
		ld(reg, SD);
		fpStart();
		if (pd) {
			F64[SD / 8] = I32[SB / 4];
			F64[SD / 8 + 1] = I32[SB / 4 + 1];
		} else {
			F32[SD / 4] = intToF32(I32[SB / 4]);
			F32[SD / 4 + 1] = intToF32(I32[SB / 4 + 1]);
		}
		fpDone();
		if (fromMm) H.mmxEnter!();
		st(reg, SD, false);
		return;
	}
	mmReg();
	loadB(pd ? 16 : 8);
	fpStart();
	for (let i = 0; i < 2; i++) {
		if (pd) U32[SD / 4 + i] = fToI32(f64ForInt(U32, F64, SB / 8 + i), nan64(U32, SB / 8 + i), op === 0x2C);
		else U32[SD / 4 + i] = fToI32(f32ForInt(U32[SB / 4 + i]), nan32(U32[SB / 4 + i]), op === 0x2C);
	}
	fpDone();
	mmStore(reg);
}

// PBLENDVB, BLENDVPS, BLENDVPD (66 0F 38 10/14/15): the mask is XMM0
function blendvX0(op: number): void {
	ab();
	ld(0, SC);
	const size = op === 0x10 ? 1 : op === 0x14 ? 4 : 8;
	for (let i = 0; i < 16; i += size) copy(SD + i, (U8[SC + i + size - 1] & 0x80 ? SB : SA) + i, size);
	st(reg, SD, false);
}

// SHA1NEXTE..SHA256MSG2 (0F 38 C8..CD) and SHA1RNDS4 (0F 3A CC, passed as 0x1CC); SHA256RNDS2
// takes its message plus round constants from XMM0
function shaOp(op: number): void {
	ab();
	const a = U8.slice(SA, SA + 16);
	const b = U8.slice(SB, SB + 16);
	let r: Uint8Array;
	switch (op) {
		case 0xC8: r = sha1nexte(a, b); break;
		case 0xC9: r = sha1msg1(a, b); break;
		case 0xCA: r = sha1msg2(a, b); break;
		case 0xCB:
			ld(0, SC);
			r = sha256rnds2(a, b, U8.slice(SC, SC + 16));
			break;
		case 0xCC: r = sha256msg1(a, b); break;
		case 0xCD: r = sha256msg2(a, b); break;
		default: r = sha1rnds4(a, b, imm);
	}
	U8.set(r, SD);
	st(reg, SD, false);
}
