// Spec-compliant x87 FPU (0xD8-0xDF) and MMX (MM0-MM7) execution unit.
// Designed to be instantiated and delegated to by both Cpu16 and X64Engine.

import {
	addRound, bigToF64, divRound, expOf, finOf, fromWords, hiWord, ldexp, loWord, mulRound, roundFin, rr, sqrtRound,
	EXT_EMAX, EXT_EMIN, F32_EMAX, F32_EMIN, F64_EMAX, F64_EMIN, FL_DE, FL_IE, FL_OE, FL_PE, FL_UE, FL_ZE,
	RC_DOWN, RC_NEAREST, RC_UP, RC_ZERO,
} from './x87Float.ts';

export const X87_CW_RESET = 0x037F;
export const X87_TW_RESET = 0xFFFF;

export const X87_SW_IE = 0x0001;
export const X87_SW_DE = 0x0002;
export const X87_SW_ZE = 0x0004;
export const X87_SW_OE = 0x0008;
export const X87_SW_UE = 0x0010;
export const X87_SW_PE = 0x0020;
export const X87_SW_SF = 0x0040;
export const X87_SW_ES = 0x0080;
export const X87_SW_C0 = 0x0100;
export const X87_SW_C1 = 0x0200;
export const X87_SW_C2 = 0x0400;
export const X87_SW_C3 = 0x4000;
export const X87_SW_B = 0x8000;

export const X87_TAG_VALID = 0;
export const X87_TAG_ZERO = 1;
export const X87_TAG_SPECIAL = 2;
export const X87_TAG_EMPTY = 3;

export const EFLAGS_CF = 0x0001;
export const EFLAGS_PF = 0x0004;
export const EFLAGS_ZF = 0x0040;

export interface X87CompareFlags {
	zf: boolean;
	pf: boolean;
	cf: boolean;
}

export interface X87MemAccess {
	readBytes(offset: number, length: number): Uint8Array;
	writeBytes(offset: number, data: Uint8Array): void;
}

export interface X87ExecContext {
	mem?: X87MemAccess;
	eflags?: number;
	is32Bit?: boolean;
	isProtected?: boolean;
	ip?: number | bigint;
	dp?: number | bigint;
	cs?: number;
	ds?: number;
	setFlags?: (flags: X87CompareFlags) => void;
	setAx?: (ax: number) => void;
}

export interface X87ExecResult {
	flags?: X87CompareFlags;
	ax?: number;
	// undefined encoding: the caller raises #UD
	ud?: boolean;
}

export interface MmxExecContext {
	mem?: X87MemAccess;
	imm8?: number;
	gpr32?: number;
	setGpr32?: (val: number) => void;
}

export interface MmxExecResult {
	gpr32?: number;
}

// Reusable scratch buffer for exact IEEE 754 float32/float64 bit conversions.
const scratchBuf = new ArrayBuffer(8);
const scratchView = new DataView(scratchBuf);

const TWO_POW_63 = 9223372036854775808;
const MAX_BCD_INT = 999999999999999999n;
const MIN_I16 = -32768;
const MAX_I16 = 32767;
const MIN_I32 = -2147483648;
const MAX_I32 = 2147483647;
const MIN_I64_BI = -9223372036854775808n;
const MAX_I64_BI = 9223372036854775807n;

function float64ToBits(val: number): bigint {
	scratchView.setFloat64(0, val, true);
	return scratchView.getBigUint64(0, true);
}

function bitsToFloat64(bits: bigint): number {
	scratchView.setBigUint64(0, bits, true);
	return scratchView.getFloat64(0, true);
}

function isNegativeZeroOrNeg(val: number): boolean {
	return (float64ToBits(val) >> 63n) !== 0n;
}

function isSubnormal64(val: number): boolean {
	if (!Number.isFinite(val) || val === 0) return false;
	const bits = float64ToBits(val);
	const exp = (bits >> 52n) & 0x7FFn;
	return exp === 0n;
}

/**
 * Convert an 80-bit IEEE 754 extended-precision float (little-endian) to float64.
 * Handles normals, unnormals, subnormals, +/-0, +/-Infinity and NaN with
 * exact round-to-nearest-even conversion to IEEE 754 binary64.
 */
export function readFloat80(bytes: Uint8Array, offset = 0): number {
	const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 10);
	let mant = view.getBigUint64(0, true);
	const signExp = view.getUint16(8, true);
	const sign = (signExp >>> 15) & 1;
	const exp = signExp & 0x7FFF;
	const signBit = BigInt(sign) << 63n;

	if (exp === 0x7FFF) {
		// Low 63 bits zero = Infinity (bit 63 is explicit integer bit, ignored for pseudo-Inf).
		if ((mant & 0x7FFFFFFFFFFFFFFFn) === 0n) {
			return sign ? -Infinity : Infinity;
		}
		// Preserve NaN sign and quiet/payload bits where possible.
		const payload = (mant >> 11n) & 0x000FFFFFFFFFFFFFn;
		return bitsToFloat64(signBit | 0x7FF8000000000000n | payload);
	}

	if (exp === 0) {
		// Both zero and 80-bit subnormals (< 2^-16382) underflow to +/-0 in float64.
		return sign ? -0 : 0;
	}

	if (mant === 0n) {
		return sign ? -0 : 0;
	}

	let e = exp - 16383;
	// Normalize unnormal 80-bit values (integer bit 63 clear).
	while ((mant & 0x8000000000000000n) === 0n) {
		mant <<= 1n;
		e--;
	}

	if (e > 1023) {
		return sign ? -Infinity : Infinity;
	}

	if (e >= -1022) {
		// Normal float64: shift 64-bit significand right by 11 bits with round-to-nearest-even.
		let sig53 = mant >> 11n;
		const rem = mant & 0x7FFn;
		if (rem > 0x400n || (rem === 0x400n && (sig53 & 1n) !== 0n)) {
			sig53 += 1n;
			if (sig53 >= (1n << 53n)) {
				sig53 >>= 1n;
				e += 1;
				if (e > 1023) {
					return sign ? -Infinity : Infinity;
				}
			}
		}
		const exp64 = BigInt(e + 1023) << 52n;
		return bitsToFloat64(signBit | exp64 | (sig53 & 0x000FFFFFFFFFFFFFn));
	}

	if (e >= -1075) {
		// Subnormal float64: shift right by (11 + (-1022 - e)) = (-1011 - e), in [12, 64].
		const shift = -1011 - e;
		let sub: bigint;
		if (shift === 64) {
			sub = mant > 0x8000000000000000n ? 1n : 0n;
		} else {
			const s = BigInt(shift);
			sub = mant >> s;
			const half = 1n << (s - 1n);
			const rem = mant & ((1n << s) - 1n);
			if (rem > half || (rem === half && (sub & 1n) !== 0n)) {
				sub += 1n;
			}
		}
		if (sub >= (1n << 52n)) {
			// Rounded up to smallest normal float64.
			return bitsToFloat64(signBit | (1n << 52n));
		}
		return bitsToFloat64(signBit | sub);
	}

	return sign ? -0 : 0;
}

/**
 * Convert an IEEE 754 float64 to 80-bit extended-precision float (little-endian).
 * Handles normals, float64 subnormals (promoted to 80-bit normals), +/-0, +/-Infinity and NaN.
 */
export function writeFloat80(val: number, out = new Uint8Array(10), offset = 0): Uint8Array {
	const bits = float64ToBits(val);
	const sign = Number((bits >> 63n) & 1n);
	const exp64 = Number((bits >> 52n) & 0x7FFn);
	const frac64 = bits & 0x000FFFFFFFFFFFFFn;

	let exp80 = 0;
	let mant80 = 0n;

	if (exp64 === 0x7FF) {
		exp80 = 0x7FFF;
		if (frac64 === 0n) {
			mant80 = 0x8000000000000000n;
		} else {
			// Canonical quiet NaN preserving payload.
			mant80 = 0xC000000000000000n | (frac64 << 11n);
		}
	} else if (exp64 === 0) {
		if (frac64 === 0n) {
			exp80 = 0;
			mant80 = 0n;
		} else {
			// Float64 subnormal: value = frac64 * 2^-1074 = (frac64 << k) * 2^(-1011 - k - 63).
			let m = frac64;
			let e = -1011;
			while ((m & 0x8000000000000000n) === 0n) {
				m <<= 1n;
				e--;
			}
			exp80 = e + 16383;
			mant80 = m;
		}
	} else {
		exp80 = exp64 + 15360;
		mant80 = 0x8000000000000000n | (frac64 << 11n);
	}

	const view = new DataView(out.buffer, out.byteOffset + offset, 10);
	view.setBigUint64(0, mant80, true);
	view.setUint16(8, (sign << 15) | exp80, true);
	return out;
}

/**
 * Round a float64 to an integer according to x87 Control Word RC bits (bits 10..11).
 */
export function roundWithControl(val: number, cw: number): number {
	if (!Number.isFinite(val) || val === 0) return val;
	const rc = (cw >>> 10) & 3;
	switch (rc) {
		case 0: {
			// Round to nearest even.
			const f = Math.floor(val);
			const diff = val - f;
			if (diff > 0.5) return f + 1;
			if (diff < 0.5) return f;
			// Exact tie: choose even integer.
			return (f % 2 === 0) ? f : f + 1;
		}
		case 1:
			return Math.floor(val);
		case 2:
			return Math.ceil(val);
		case 3:
			return Math.trunc(val);
		default:
			return val;
	}
}

/**
 * Decode an 80-bit packed BCD integer (18 decimal digits + sign byte) into float64.
 */
export function readBcd80(bytes: Uint8Array, offset = 0): number {
	let acc = 0n;
	let mul = 1n;
	for (let i = 0; i < 9; i++) {
		const b = bytes[offset + i];
		const lo = b & 0x0F;
		const hi = (b >>> 4) & 0x0F;
		acc += BigInt(lo) * mul;
		mul *= 10n;
		acc += BigInt(hi) * mul;
		mul *= 10n;
	}
	const neg = (bytes[offset + 9] & 0x80) !== 0;
	if (acc === 0n) {
		return neg ? -0 : 0;
	}
	const num = Number(acc);
	return neg ? -num : num;
}

/**
 * Encode a float64 into 80-bit packed BCD (18 decimal digits + sign byte).
 * Returns false if the value was out of range or non-finite (indefinite written).
 */
export function writeBcd80(val: number, cw: number, out = new Uint8Array(10), offset = 0): boolean {
	const rounded = roundWithControl(val, cw);
	if (!Number.isFinite(rounded)) {
		writeBcdIndefinite(out, offset);
		return false;
	}
	const neg = isNegativeZeroOrNeg(rounded);
	const absVal = Math.abs(rounded);
	if (absVal > 999999999999999999) {
		writeBcdIndefinite(out, offset);
		return false;
	}
	let n = BigInt(Math.trunc(absVal));
	if (n > MAX_BCD_INT) {
		writeBcdIndefinite(out, offset);
		return false;
	}
	for (let i = 0; i < 9; i++) {
		const lo = Number(n % 10n);
		n /= 10n;
		const hi = Number(n % 10n);
		n /= 10n;
		out[offset + i] = (hi << 4) | lo;
	}
	out[offset + 9] = neg ? 0x80 : 0x00;
	return true;
}

function writeBcdIndefinite(out: Uint8Array, offset: number): void {
	for (let i = 0; i < 7; i++) out[offset + i] = 0x00;
	out[offset + 7] = 0xC0;
	out[offset + 8] = 0xFF;
	out[offset + 9] = 0xFF;
}

function clampI8(v: number): number {
	if (v > 127) return 127;
	if (v < -128) return -128;
	return v;
}

function clampU8(v: number): number {
	if (v > 255) return 255;
	if (v < 0) return 0;
	return v;
}

function clampI16(v: number): number {
	if (v > 32767) return 32767;
	if (v < -32768) return -32768;
	return v;
}

function clampU16(v: number): number {
	if (v > 65535) return 65535;
	if (v < 0) return 0;
	return v;
}

function tagForValue(val: number): number {
	if (Number.isNaN(val) || !Number.isFinite(val) || isSubnormal64(val)) {
		return X87_TAG_SPECIAL;
	}
	if (val === 0) {
		return X87_TAG_ZERO;
	}
	return X87_TAG_VALID;
}

export interface X87MmxState {
	stBytes: number[];
	top: number;
	cw: number;
	sw: number;
	tw: number;
	fip: string;
	fdp: string;
	fcs: number;
	fds: number;
	fop: number;
	inMmxMode: boolean;
	mmBytes: number[];
}

export class X87MmxUnit {
	// x87 physical register stack ST0..ST7
	public readonly st = new Float64Array(8);
	public top = 0;
	public cw = X87_CW_RESET;
	public sw = 0;
	public tw = X87_TW_RESET;
	public fip = 0n;
	public fdp = 0n;
	public fcs = 0;
	public fds = 0;
	public fop = 0;
	public inMmxMode = false;

	// MMX register file MM0..MM7 (64 bytes, 8 x 64-bit registers) with typed views
	public readonly mmBytes = new Uint8Array(64);
	public readonly mmI8: Int8Array;
	public readonly mmU8: Uint8Array;
	public readonly mmI16: Int16Array;
	public readonly mmU16: Uint16Array;
	public readonly mmI32: Int32Array;
	public readonly mmU32: Uint32Array;
	public readonly mmI64: BigInt64Array;
	public readonly mmU64: BigUint64Array;

	// Temporary 8-byte operand scratch for MMX memory/register loads
	private readonly mmTmpBytes = new Uint8Array(8);
	private readonly mmTmpI8: Int8Array;
	private readonly mmTmpU8: Uint8Array;
	private readonly mmTmpI16: Int16Array;
	private readonly mmTmpU16: Uint16Array;
	private readonly mmTmpI32: Int32Array;
	private readonly mmTmpU32: Uint32Array;
	private readonly mmTmpU64: BigUint64Array;

	constructor() {
		const buf = this.mmBytes.buffer;
		this.mmI8 = new Int8Array(buf);
		this.mmU8 = this.mmBytes;
		this.mmI16 = new Int16Array(buf);
		this.mmU16 = new Uint16Array(buf);
		this.mmI32 = new Int32Array(buf);
		this.mmU32 = new Uint32Array(buf);
		this.mmI64 = new BigInt64Array(buf);
		this.mmU64 = new BigUint64Array(buf);

		const tbuf = this.mmTmpBytes.buffer;
		this.mmTmpI8 = new Int8Array(tbuf);
		this.mmTmpU8 = this.mmTmpBytes;
		this.mmTmpI16 = new Int16Array(tbuf);
		this.mmTmpU16 = new Uint16Array(tbuf);
		this.mmTmpI32 = new Int32Array(tbuf);
		this.mmTmpU32 = new Uint32Array(tbuf);
		this.mmTmpU64 = new BigUint64Array(tbuf);

		this.reset();
	}

	public reset(): void {
		this.st.fill(0);
		this.mmBytes.fill(0);
		this.fninit();
	}

	public fninit(): void {
		this.cw = X87_CW_RESET;
		this.sw = 0;
		this.tw = X87_TW_RESET;
		this.top = 0;
		this.fip = 0n;
		this.fdp = 0n;
		this.fcs = 0;
		this.fds = 0;
		this.fop = 0;
		this.inMmxMode = false;
	}

	public exportFxsave(target: {
		fcw: number;
		fsw: number;
		ftw: number;
		fop: number;
		fip: bigint;
		fcs: number;
		fdp: bigint;
		fds: number;
		stBytes: Uint8Array;
	}): void {
		target.fcw = this.cw & 0xFFFF;
		target.fsw = this.getStatusWord() & 0xFFFF;
		let abridgedFtw = 0;
		for (let p = 0; p < 8; p++) {
			if (this.getTag(p) !== X87_TAG_EMPTY) {
				abridgedFtw |= 1 << p;
			}
		}
		target.ftw = abridgedFtw;
		target.fop = this.fop & 0xFFFF;
		target.fip = this.fip;
		target.fcs = this.fcs & 0xFFFF;
		target.fdp = this.fdp;
		target.fds = this.fds & 0xFFFF;
		target.stBytes.fill(0);
		if (this.inMmxMode) {
			for (let i = 0; i < 8; i++) {
				target.stBytes.set(this.mmBytes.subarray(i * 8, i * 8 + 8), i * 16);
				target.stBytes[i * 16 + 8] = 0xFF;
				target.stBytes[i * 16 + 9] = 0xFF;
			}
		} else {
			const tmp = new Uint8Array(10);
			for (let i = 0; i < 8; i++) {
				writeFloat80(this.st[(this.top + i) & 7], tmp, 0);
				target.stBytes.set(tmp, i * 16);
			}
		}
	}

	// raw register file for VM snapshots. FXSAVE rounds ST through 80-bit and drops the tag
	// classes, so a resume from it would not continue bit for bit; this keeps the doubles,
	// the full tag word and the MMX file exactly as they are.
	public exportState(): X87MmxState {
		const stBytes = new Uint8Array(this.st.buffer, this.st.byteOffset, 64);
		return {
			stBytes: Array.from(stBytes),
			top: this.top & 7,
			cw: this.cw & 0xFFFF,
			sw: this.sw & 0xFFFF,
			tw: this.tw & 0xFFFF,
			fip: this.fip.toString(16),
			fdp: this.fdp.toString(16),
			fcs: this.fcs & 0xFFFF,
			fds: this.fds & 0xFFFF,
			fop: this.fop & 0xFFFF,
			inMmxMode: this.inMmxMode,
			mmBytes: Array.from(this.mmBytes),
		};
	}

	public importState(state: X87MmxState): void {
		const stBytes = new Uint8Array(this.st.buffer, this.st.byteOffset, 64);
		stBytes.fill(0);
		for (let i = 0; i < Math.min(64, state.stBytes.length); i++) stBytes[i] = state.stBytes[i] & 0xFF;
		this.top = state.top & 7;
		this.cw = state.cw & 0xFFFF;
		this.sw = state.sw & 0xFFFF;
		this.tw = state.tw & 0xFFFF;
		this.fip = BigInt('0x' + (state.fip || '0'));
		this.fdp = BigInt('0x' + (state.fdp || '0'));
		this.fcs = state.fcs & 0xFFFF;
		this.fds = state.fds & 0xFFFF;
		this.fop = state.fop & 0xFFFF;
		this.inMmxMode = Boolean(state.inMmxMode);
		this.mmBytes.fill(0);
		for (let i = 0; i < Math.min(64, state.mmBytes.length); i++) this.mmBytes[i] = state.mmBytes[i] & 0xFF;
	}

	public importFxrstor(src: {
		fcw: number;
		fsw: number;
		ftw: number;
		fop: number;
		fip: bigint;
		fcs: number;
		fdp: bigint;
		fds: number;
		stBytes: Uint8Array;
	}): void {
		this.cw = src.fcw & 0xFFFF;
		this.setStatusWord(src.fsw & 0xFFFF);
		this.tw = 0;
		for (let p = 0; p < 8; p++) {
			const nonEmpty = (src.ftw & (1 << p)) !== 0;
			this.setTag(p, nonEmpty ? X87_TAG_VALID : X87_TAG_EMPTY);
		}
		this.fop = src.fop & 0xFFFF;
		this.fip = src.fip;
		this.fcs = src.fcs & 0xFFFF;
		this.fdp = src.fdp;
		this.fds = src.fds & 0xFFFF;
		for (let i = 0; i < 8; i++) {
			this.st[(this.top + i) & 7] = readFloat80(src.stBytes, i * 16);
			this.mmBytes.set(src.stBytes.subarray(i * 16, i * 16 + 8), i * 8);
		}
		this.inMmxMode =
			src.ftw === 0xFF &&
			this.top === 0 &&
			src.stBytes[8] === 0xFF &&
			src.stBytes[9] === 0xFF;
	}

	public fnclex(): void {
		this.sw &= ~(0x00FF | X87_SW_B);
	}

	public getStatusWord(): number {
		return (this.sw & ~0x3800) | ((this.top & 7) << 11);
	}

	public setStatusWord(val: number): void {
		this.sw = val & 0xFFFF;
		this.top = (val >>> 11) & 7;
	}

	public physIndex(stIndex: number): number {
		return (this.top + stIndex) & 7;
	}

	public getTag(physReg: number): number {
		return (this.tw >>> ((physReg & 7) * 2)) & 3;
	}

	public setTag(physReg: number, tag: number): void {
		const shift = (physReg & 7) * 2;
		this.tw = (this.tw & ~(3 << shift)) | ((tag & 3) << shift);
	}

	public getSt(i: number): number {
		return this.st[(this.top + i) & 7];
	}

	// word view of st for NaN payloads, which a JS number may not carry through intact
	private stWords: Uint32Array | null = null;
	// the 80-bit image of a physical register that a double cannot hold exactly (64-bit
	// significands, extended exponents, denormals, unsupported encodings), kept so FSTP m80,
	// FNSAVE and FXSAVE write back the bits FLD m80 or FRSTOR loaded
	private readonly raw: (Uint8Array | null)[] = [null, null, null, null, null, null, null, null];
	private readonly rawHi = new Uint32Array(8);
	private readonly rawLo = new Uint32Array(8);
	private readonly opA = new X87Operand();
	private readonly opB = new X87Operand();
	private resV = 0;
	private resUp = false;
	private resIndef = false;
	private intInexact = false;

	private get stW(): Uint32Array {
		return this.stWords ??= new Uint32Array(this.st.buffer, this.st.byteOffset, 16);
	}

	public setSt(i: number, val: number): void {
		const p = (this.top + i) & 7;
		this.st[p] = val;
		this.raw[p] = null;
		this.setTag(p, classOf(val));
	}

	// the 80-bit image of ST(i), exact for every double including NaN payloads
	public stBytes80(i: number, out = new Uint8Array(10), offset = 0): Uint8Array {
		const p = (this.top + i) & 7;
		const r = this.rawOf(p);
		if (r) out.set(r, offset);
		else encode80(this.stW[p * 2 + 1], this.stW[p * 2], out, offset);
		return out;
	}

	public push(val: number): void {
		if (!this.isEmpty(7)) {
			if (this.stackOverflow()) {
				this.top = (this.top - 1) & 7;
				this.syncSwTop();
				this.setIndef(0);
			}
			return;
		}
		this.top = (this.top - 1) & 7;
		this.syncSwTop();
		this.setSt(0, val);
		this.sw &= ~X87_SW_C1;
	}

	public pop(): number {
		const val = this.st[this.top];
		this.popOnly();
		return val;
	}

	private popOnly(): void {
		this.setTag(this.top, X87_TAG_EMPTY);
		this.top = (this.top + 1) & 7;
		this.syncSwTop();
	}

	private pushRaw(): void {
		this.top = (this.top - 1) & 7;
		this.syncSwTop();
	}

	private syncSwTop(): void {
		this.sw = (this.sw & ~0x3800) | ((this.top & 7) << 11);
	}

	private isEmpty(i: number): boolean {
		return this.getTag((this.top + i) & 7) === X87_TAG_EMPTY;
	}

	private setWords(i: number, hi: number, lo: number): void {
		const p = (this.top + i) & 7;
		const w = this.stW;
		w[p * 2 + 1] = hi;
		w[p * 2] = lo;
		this.raw[p] = null;
		this.setTag(p, classOfWords(hi, lo));
	}

	private classOfPhys(p: number): number {
		const r = this.rawOf(p);
		return r ? classOfExt(r) : classOfWords(this.stW[p * 2 + 1], this.stW[p * 2]);
	}

	private setIndef(i: number): void {
		this.setWords(i, INDEF_HI, 0);
	}

	private copySt(from: number, to: number): void {
		const pf = (this.top + from) & 7;
		const r = this.rawOf(pf);
		this.setWords(to, this.stW[pf * 2 + 1], this.stW[pf * 2]);
		if (r) this.setRaw((this.top + to) & 7, r);
	}

	// the image is set after the register's words, and stays valid while they are unchanged:
	// code that writes st[] directly (snapshots, test harnesses) drops it that way
	private setRaw(p: number, r: Uint8Array): void {
		this.raw[p] = r;
		this.rawHi[p] = this.stW[p * 2 + 1];
		this.rawLo[p] = this.stW[p * 2];
		this.setTag(p, classOfExt(r));
	}

	private rawOf(p: number): Uint8Array | null {
		const r = this.raw[p];
		if (r === null) return null;
		if (this.rawHi[p] !== this.stW[p * 2 + 1] || this.rawLo[p] !== this.stW[p * 2]) {
			this.raw[p] = null;
			return null;
		}
		return r;
	}

	private setConditionCodes(c3: boolean, c2: boolean, c1: boolean, c0: boolean): void {
		this.sw &= ~(X87_SW_C3 | X87_SW_C2 | X87_SW_C1 | X87_SW_C0);
		if (c3) this.sw |= X87_SW_C3;
		if (c2) this.sw |= X87_SW_C2;
		if (c1) this.sw |= X87_SW_C1;
		if (c0) this.sw |= X87_SW_C0;
	}

	private setC1(on: boolean): void {
		this.sw = on ? this.sw | X87_SW_C1 : this.sw & ~X87_SW_C1;
	}

	// ES and B summarize the exception flags that are unmasked in the control word
	private updateEs(): void {
		if ((this.sw & 0x3F & ~this.cw) !== 0) this.sw |= X87_SW_ES | X87_SW_B;
		else this.sw &= ~(X87_SW_ES | X87_SW_B);
	}

	private raise(flags: number): void {
		this.sw |= flags & 0x7F;
		this.updateEs();
	}

	private unmasked(flags: number): boolean {
		return (flags & ~this.cw & 0x3F) !== 0;
	}

	// commits a result's flags; false when an unmasked invalid, zero divide or denormal
	// exception leaves the destination unchanged
	private commit(flags: number, up: boolean): boolean {
		this.setC1(up);
		this.raise(flags);
		return !this.unmasked(flags & (FL_IE | FL_ZE | FL_DE));
	}

	// stack underflow (an empty operand); true when the masked response applies
	private stackUnderflow(): boolean {
		this.setC1(false);
		this.raise(FL_IE | X87_SW_SF);
		return (this.cw & 1) !== 0;
	}

	private stackOverflow(): boolean {
		this.setC1(true);
		this.raise(FL_IE | X87_SW_SF);
		return (this.cw & 1) !== 0;
	}

	private precision(): number {
		const pc = (this.cw >>> 8) & 3;
		return pc === 0 ? 24 : pc === 2 ? 53 : 64;
	}

	private rc(): number {
		return (this.cw >>> 10) & 3;
	}

	private loadReg(o: X87Operand, i: number): void {
		const p = (this.top + i) & 7;
		o.hi = this.stW[p * 2 + 1];
		o.lo = this.stW[p * 2];
		o.v = this.st[p];
		const r = this.rawOf(p);
		o.den = r !== null && extDenormal(r);
		o.bad = r !== null && extUnsupported(r);
	}

	// the flags and result of a rounded operation (no tiny or overflow case reaches here from
	// double operands in the extended exponent range)
	private takeRounded(): number {
		this.resV = rr.value;
		this.resUp = rr.up;
		return rr.inexact ? FL_PE : 0;
	}

	private roundToPc(x: number): number {
		this.resUp = false;
		const p = this.precision();
		if (p >= 53 || x === 0 || !Number.isFinite(x) || Math.fround(x) === x) {
			this.resV = x;
			return 0;
		}
		mulRound(x, 1, p, this.rc());
		return this.takeRounded();
	}

	// x op y on non-NaN operands, rounded to the precision control: flags; result in resV
	private arith(op: number, x: number, y: number): number {
		this.resUp = false;
		this.resIndef = false;
		const rc = this.rc();
		switch (op) {
			case OP_ADD:
			case OP_SUB:
			case OP_SUBR: {
				if (op === OP_SUB) y = -y;
				else if (op === OP_SUBR) x = -x;
				const xf = Number.isFinite(x);
				const yf = Number.isFinite(y);
				if (!xf || !yf) {
					if (!xf && !yf && x !== y) {
						this.resIndef = true;
						return FL_IE;
					}
					this.resV = xf ? y : x;
					return 0;
				}
				if (x === 0 && y === 0) {
					this.resV = signOf(x) === signOf(y) ? x : rc === RC_DOWN ? -0 : 0;
					return 0;
				}
				if (x === 0) return this.roundToPc(y);
				if (y === 0) return this.roundToPc(x);
				if (!addRound(x, y, this.precision(), rc)) {
					this.resV = rc === RC_DOWN ? -0 : 0;
					return 0;
				}
				return this.takeRounded();
			}
			case OP_MUL: {
				const neg = signOf(x) !== signOf(y);
				const xf = Number.isFinite(x);
				const yf = Number.isFinite(y);
				if ((!xf && y === 0) || (!yf && x === 0)) {
					this.resIndef = true;
					return FL_IE;
				}
				if (!xf || !yf) {
					this.resV = neg ? -Infinity : Infinity;
					return 0;
				}
				if (x === 0 || y === 0) {
					this.resV = neg ? -0 : 0;
					return 0;
				}
				mulRound(x, y, this.precision(), rc);
				return this.takeRounded();
			}
			default: {
				// OP_DIV and OP_DIVR
				if (op === OP_DIVR) {
					const t = x;
					x = y;
					y = t;
				}
				const neg = signOf(x) !== signOf(y);
				const xf = Number.isFinite(x);
				const yf = Number.isFinite(y);
				if ((!xf && !yf) || (x === 0 && y === 0)) {
					this.resIndef = true;
					return FL_IE;
				}
				if (!xf) {
					this.resV = neg ? -Infinity : Infinity;
					return 0;
				}
				if (!yf || x === 0) {
					this.resV = neg ? -0 : 0;
					return 0;
				}
				if (y === 0) {
					this.resV = neg ? -Infinity : Infinity;
					return FL_ZE;
				}
				divRound(x, y, this.precision(), rc);
				return this.takeRounded();
			}
		}
	}

	// the NaN result of an operation with a NaN operand, quieted, into opA
	private pickNan(a: X87Operand, b: X87Operand): void {
		let r: X87Operand;
		const an = a.isNan();
		const bn = b.isNan();
		if (an && bn) {
			const as = a.isSnan();
			const bs = b.isSnan();
			if (as && !bs) r = b;
			else if (bs && !as) r = a;
			else {
				const ah = a.hi & 0xFFFFF;
				const bh = b.hi & 0xFFFFF;
				r = bh > ah || (bh === ah && b.lo >>> 0 > a.lo >>> 0) ? b : a;
			}
		} else {
			r = an ? a : b;
		}
		const hi = (r.hi | QUIET) >>> 0;
		const lo = r.lo;
		this.opA.hi = hi;
		this.opA.lo = lo;
	}

	// FADD..FDIVR family: dst = dst op src (src a register, or the operand in opB)
	private binop(op: number, dst: number, src: number, pop: boolean): void {
		if (this.isEmpty(dst) || (src >= 0 && this.isEmpty(src))) {
			if (this.stackUnderflow()) {
				this.setIndef(dst);
				if (pop) this.popOnly();
			}
			return;
		}
		const a = this.opA;
		const b = this.opB;
		this.loadReg(a, dst);
		if (src >= 0) this.loadReg(b, src);
		if (a.bad || b.bad || a.isNan() || b.isNan()) {
			const fl = a.bad || b.bad || a.isSnan() || b.isSnan() ? FL_IE : 0;
			if (a.bad || b.bad) {
				this.opA.hi = INDEF_HI;
				this.opA.lo = 0;
			} else {
				this.pickNan(a, b);
			}
			if (this.commit(fl, false)) {
				this.setWords(dst, this.opA.hi, this.opA.lo);
				if (pop) this.popOnly();
			}
			return;
		}
		const den = a.den || b.den ? FL_DE : 0;
		const fl = this.arith(op, a.v, b.v) | den;
		if (!this.commit(fl, this.resUp)) return;
		if (this.resIndef) this.setIndef(dst);
		else this.setSt(dst, this.resV);
		if (pop) this.popOnly();
	}

	// FCOM, FUCOM, FICOM and FTST: src is a register, or -1 for the operand in opB
	private compareSw(src: number, quiet: boolean, pops: number): void {
		if (this.isEmpty(0) || (src >= 0 && this.isEmpty(src))) {
			if (this.stackUnderflow()) {
				this.setConditionCodes(true, true, false, true);
				for (let k = 0; k < pops; k++) this.popOnly();
			}
			return;
		}
		const a = this.opA;
		const b = this.opB;
		this.loadReg(a, 0);
		if (src >= 0) this.loadReg(b, src);
		const ord = this.compareOps(a, b, quiet);
		if (ord === CMP_MASKED_OUT) return;
		this.setConditionCodes(ord === 0 || ord === CMP_UNORDERED, ord === CMP_UNORDERED, false, ord < 0 || ord === CMP_UNORDERED);
		for (let k = 0; k < pops; k++) this.popOnly();
	}

	// ordering of two operands with the compare flags raised: -1, 0, 1, unordered, or masked
	// out when an unmasked invalid or denormal exception stops the instruction
	private compareOps(a: X87Operand, b: X87Operand, quiet: boolean): number {
		let flags: number;
		let ord: number;
		if (a.bad || b.bad || a.isNan() || b.isNan()) {
			flags = !quiet || a.bad || b.bad || a.isSnan() || b.isSnan() ? FL_IE : 0;
			ord = CMP_UNORDERED;
		} else {
			flags = a.den || b.den ? FL_DE : 0;
			ord = a.v > b.v ? 1 : a.v < b.v ? -1 : 0;
		}
		this.raise(flags);
		if (this.unmasked(flags & (FL_IE | FL_DE))) return CMP_MASKED_OUT;
		return ord;
	}

	// FCOMI, FUCOMI and the popping forms
	private compareFlags(i: number, quiet: boolean, pop: boolean, ctx: X87ExecContext): X87ExecResult {
		let ord: number;
		if (this.isEmpty(0) || this.isEmpty(i)) {
			if (!this.stackUnderflow()) return {};
			ord = CMP_UNORDERED;
		} else {
			this.loadReg(this.opA, 0);
			this.loadReg(this.opB, i);
			ord = this.compareOps(this.opA, this.opB, quiet);
			if (ord === CMP_MASKED_OUT) return {};
		}
		this.setC1(false);
		if (pop) this.popOnly();
		const flags: X87CompareFlags = ord === CMP_UNORDERED
			? { zf: true, pf: true, cf: true }
			: { zf: ord === 0, pf: false, cf: ord < 0 };
		ctx.setFlags?.(flags);
		return { flags };
	}

	private readF32(o: X87Operand, mem: X87MemAccess): void {
		const b = mem.readBytes(0, 4);
		const bits = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
		o.setF32(bits);
	}

	private readF64(o: X87Operand, mem: X87MemAccess): void {
		const b = mem.readBytes(0, 8);
		const lo = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
		const hi = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
		o.setF64(hi, lo);
	}

	private readInt(o: X87Operand, mem: X87MemAccess, bytes: number): void {
		const b = mem.readBytes(0, bytes);
		const v = new DataView(b.buffer, b.byteOffset, bytes);
		o.setNumber(bytes === 2 ? v.getInt16(0, true) : bytes === 4 ? v.getInt32(0, true) : Number(v.getBigInt64(0, true)));
	}

	// the memory operand of the arithmetic and compare forms: D8 m32fp, DA m32int, DC m64fp, DE m16int
	private readArithOperand(opcode: number, mem: X87MemAccess): void {
		switch (opcode) {
			case 0xD8: this.readF32(this.opB, mem); break;
			case 0xDA: this.readInt(this.opB, mem, 4); break;
			case 0xDC: this.readF64(this.opB, mem); break;
			default: this.readInt(this.opB, mem, 2); break;
		}
	}

	// FLD from memory, with the operand already in opB
	private loadPush(): void {
		if (!this.isEmpty(7)) {
			if (this.stackOverflow()) {
				this.pushRaw();
				this.setIndef(0);
			}
			return;
		}
		const o = this.opB;
		let flags = o.den ? FL_DE : 0;
		if (o.isSnan()) flags |= FL_IE;
		if (!this.commit(flags, false)) return;
		this.pushRaw();
		if (o.isNan()) this.setWords(0, (o.hi | QUIET) >>> 0, o.lo);
		else this.setSt(0, o.v);
		this.setC1(false);
	}

	private finishStore(flags: number, up: boolean, pop: boolean, write: () => void): void {
		const unmaskedInvalid = (flags & FL_IE) !== 0 && (this.cw & 1) === 0;
		if (!unmaskedInvalid) write();
		this.commit(flags & ~X87_SW_SF, up);
		if ((flags & X87_SW_SF) !== 0) {
			this.sw |= X87_SW_SF;
			this.setC1(false);
		}
		if (unmaskedInvalid) return;
		if (pop) this.popOnly();
	}

	// FST/FSTP to m32fp or m64fp
	private storeFloat(mem: X87MemAccess, single: boolean, pop: boolean): void {
		const n = single ? 4 : 8;
		const out = new Uint8Array(n);
		const dv = new DataView(out.buffer);
		let flags = 0;
		let up = false;
		const o = this.opA;
		if (this.isEmpty(0)) {
			flags = FL_IE | X87_SW_SF;
			if (single) dv.setUint32(0, 0xFFC00000, true);
			else dv.setUint32(4, INDEF_HI, true);
		} else {
			this.loadReg(o, 0);
			if (o.bad) {
				flags = FL_IE;
				if (single) dv.setUint32(0, 0xFFC00000, true);
				else dv.setUint32(4, INDEF_HI, true);
			} else if (o.isNan()) {
				if (o.isSnan()) flags = FL_IE;
				const hi = (o.hi | QUIET) >>> 0;
				if (single) dv.setUint32(0, ((hi & 0x80000000) | 0x7F800000 | ((hi & 0xFFFFF) << 3) | (o.lo >>> 29)) >>> 0, true);
				else {
					dv.setUint32(0, o.lo, true);
					dv.setUint32(4, hi, true);
				}
			} else {
				const x = o.v;
				let v = x;
				const ax = Math.abs(x);
				const minNormal = single ? 1.1754943508222875e-38 : 2.2250738585072014e-308;
				if (x !== 0 && Number.isFinite(x) && (ax < minNormal || (single && Math.fround(x) !== x))) {
					const f = finOf(x);
					if (single) roundFin(f.neg, f.m, f.e, false, 24, this.rc(), F32_EMIN, F32_EMAX);
					else roundFin(f.neg, f.m, f.e, false, 53, this.rc(), F64_EMIN, F64_EMAX);
					v = rr.value;
					up = rr.up;
					if (rr.overflow) flags = FL_OE | FL_PE;
					else {
						if (rr.inexact) flags |= FL_PE;
						if (rr.tiny && (rr.inexact || (this.cw & FL_UE) === 0)) flags |= FL_UE;
					}
				}
				if (single) dv.setFloat32(0, v, true);
				else dv.setFloat64(0, v, true);
			}
		}
		this.finishStore(flags, up, pop, () => mem.writeBytes(0, out));
	}

	// FIST, FISTP and FISTTP (truncate) to m16int, m32int or m64int
	private storeInt(mem: X87MemAccess, bytes: number, truncate: boolean, pop: boolean): void {
		const out = new Uint8Array(bytes);
		const dv = new DataView(out.buffer);
		let flags = 0;
		let up = false;
		let ok = false;
		let r = 0;
		if (this.isEmpty(0)) {
			flags = FL_IE | X87_SW_SF;
		} else {
			this.loadReg(this.opA, 0);
			const x = this.opA.v;
			if (Number.isFinite(x) && !this.opA.bad) {
				r = this.roundInt(x, truncate ? RC_ZERO : this.rc());
				const lim = bytes === 2 ? 32768 : bytes === 4 ? 2147483648 : 9223372036854775808;
				if (r < lim && r >= -lim) {
					ok = true;
					if (this.intInexact) {
						flags = FL_PE;
						up = Math.abs(r) > Math.abs(x);
					}
				} else {
					flags = FL_IE;
				}
			} else {
				flags = FL_IE;
			}
		}
		if (bytes === 2) dv.setInt16(0, ok ? r : -32768, true);
		else if (bytes === 4) dv.setInt32(0, ok ? r : -2147483648, true);
		else dv.setBigInt64(0, ok ? BigInt(r) : -9223372036854775808n, true);
		this.finishStore(flags, up, pop, () => mem.writeBytes(0, out));
	}

	// rounds a finite double to an integral double with the rounding control
	private roundInt(x: number, rc: number): number {
		if (Math.abs(x) >= 4503599627370496) {
			this.intInexact = false;
			return x;
		}
		let r: number;
		switch (rc) {
			case RC_NEAREST: {
				const f = Math.floor(x);
				const d = x - f;
				r = d > 0.5 ? f + 1 : d < 0.5 ? f : (f % 2 === 0 ? f : f + 1);
				break;
			}
			case RC_DOWN: r = Math.floor(x); break;
			case RC_UP: r = Math.ceil(x); break;
			default: r = Math.trunc(x); break;
		}
		this.intInexact = r !== x;
		if (r === 0) r = signOf(x) ? -0 : 0;
		return r;
	}

	private storeBcd(mem: X87MemAccess): void {
		const out = new Uint8Array(10);
		let flags = 0;
		let up = false;
		let ok = false;
		if (this.isEmpty(0)) {
			flags = FL_IE | X87_SW_SF;
		} else {
			this.loadReg(this.opA, 0);
			const x = this.opA.v;
			if (Number.isFinite(x) && !this.opA.bad) {
				const mag = Math.abs(this.roundInt(x, this.rc()));
				if (mag < 1e18) {
					ok = true;
					if (this.intInexact) {
						flags = FL_PE;
						up = true;
					}
					let n = BigInt(mag);
					for (let i = 0; i < 9; i++) {
						const lo = Number(n % 10n);
						n /= 10n;
						const hi = Number(n % 10n);
						n /= 10n;
						out[i] = (hi << 4) | lo;
					}
					out[9] = signOf(x) ? 0x80 : 0;
				} else {
					flags = FL_IE;
				}
			} else {
				flags = FL_IE;
			}
		}
		if (!ok) out.set([0, 0, 0, 0, 0, 0, 0, 0xC0, 0xFF, 0xFF]);
		this.finishStore(flags, up, true, () => mem.writeBytes(0, out));
	}

	private storeExt(mem: X87MemAccess): void {
		const out = new Uint8Array(10);
		let flags = 0;
		if (this.isEmpty(0)) {
			flags = FL_IE | X87_SW_SF;
			encode80(INDEF_HI, 0, out, 0);
		} else {
			this.stBytes80(0, out, 0);
		}
		this.finishStore(flags, false, true, () => mem.writeBytes(0, out));
	}

	// FST/FSTP ST(i); nce is D9 D8+i, which copies and pops without the underflow check
	private storeReg(i: number, pop: boolean, nce: boolean): void {
		if (nce) {
			if (!this.isEmpty(0)) this.copySt(0, i);
			this.popOnly();
			return;
		}
		if (this.isEmpty(0)) {
			if (this.stackUnderflow()) {
				this.setIndef(i);
				if (pop) this.popOnly();
			}
			return;
		}
		this.copySt(0, i);
		this.setC1(false);
		if (pop) this.popOnly();
	}

	private saveEnv(mem: X87MemAccess, is32Bit: boolean, real: boolean, regs: boolean): void {
		const elen = is32Bit ? 28 : 14;
		const buf = new Uint8Array(elen + (regs ? 80 : 0));
		const v = new DataView(buf.buffer);
		const swVal = this.getStatusWord();
		const tw = this.fullTag();
		const fip = real ? Number(((BigInt(this.fcs) << 4n) + this.fip) & 0xFFFFFFFFn) : Number(this.fip & 0xFFFFFFFFn);
		const fdp = real ? Number(((BigInt(this.fds) << 4n) + this.fdp) & 0xFFFFFFFFn) : Number(this.fdp & 0xFFFFFFFFn);
		if (is32Bit) {
			v.setUint16(0, this.cw, true);
			v.setUint16(2, 0xFFFF, true);
			v.setUint16(4, swVal, true);
			v.setUint16(6, 0xFFFF, true);
			v.setUint16(8, tw, true);
			v.setUint16(10, 0xFFFF, true);
			if (real) {
				v.setUint16(12, fip & 0xFFFF, true);
				v.setUint32(16, ((((fip >>> 16) & 0xFFFF) << 12) | (this.fop & 0x7FF)) >>> 0, true);
				v.setUint16(20, fdp & 0xFFFF, true);
				v.setUint32(24, (((fdp >>> 16) & 0xFFFF) << 12) >>> 0, true);
			} else {
				v.setUint32(12, fip, true);
				v.setUint16(16, this.fcs & 0xFFFF, true);
				v.setUint16(18, this.fop & 0x7FF, true);
				v.setUint32(20, fdp, true);
				v.setUint16(24, this.fds & 0xFFFF, true);
				v.setUint16(26, 0xFFFF, true);
			}
		} else {
			v.setUint16(0, this.cw, true);
			v.setUint16(2, swVal, true);
			v.setUint16(4, tw, true);
			if (real) {
				v.setUint16(6, fip & 0xFFFF, true);
				v.setUint16(8, (((fip >>> 16) & 0xF) << 12) | (this.fop & 0x7FF), true);
				v.setUint16(10, fdp & 0xFFFF, true);
				v.setUint16(12, ((fdp >>> 16) & 0xF) << 12, true);
			} else {
				v.setUint16(6, fip & 0xFFFF, true);
				v.setUint16(8, this.fcs & 0xFFFF, true);
				v.setUint16(10, fdp & 0xFFFF, true);
				v.setUint16(12, this.fds & 0xFFFF, true);
			}
		}
		if (regs) {
			for (let i = 0; i < 8; i++) this.stBytes80(i, buf, elen + i * 10);
		}
		mem.writeBytes(0, buf);
		if (regs) this.fninit();
		else this.cw |= 0x3F;
	}

	private loadEnv(mem: X87MemAccess, is32Bit: boolean, real: boolean, regs: boolean): void {
		const elen = is32Bit ? 28 : 14;
		const b = mem.readBytes(0, elen + (regs ? 80 : 0));
		const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
		const cw = v.getUint16(0, true);
		const sw = v.getUint16(is32Bit ? 4 : 2, true);
		const tw = v.getUint16(is32Bit ? 8 : 4, true);
		const top = (sw >>> 11) & 7;
		if (regs) {
			for (let i = 0; i < 8; i++) this.load80(b, elen + i * 10, (top + i) & 7);
		}
		// reserved control word bits read back as on FLDCW, and ES and B summarize the loaded
		// exceptions against the loaded masks
		this.cw = (cw & 0x1F3F) | 0x40;
		const es = (sw & ~cw & 0x3F) !== 0 ? X87_SW_ES | X87_SW_B : 0;
		this.top = top;
		this.sw = (sw & ~(X87_SW_ES | X87_SW_B)) | es;
		this.syncSwTop();
		// only empty against non-empty survives; the classes come from the contents
		for (let p = 0; p < 8; p++) {
			const empty = ((tw >>> (p * 2)) & 3) === 3;
			this.setTag(p, empty ? X87_TAG_EMPTY : this.classOfPhys(p));
		}
		if (is32Bit && !real) {
			this.fip = BigInt(v.getUint32(12, true));
			this.fcs = v.getUint16(16, true);
			this.fop = v.getUint16(18, true) & 0x7FF;
			this.fdp = BigInt(v.getUint32(20, true));
			this.fds = v.getUint16(24, true);
		} else if (is32Bit) {
			this.fip = BigInt(v.getUint16(12, true) | (((v.getUint32(16, true) >>> 12) & 0xFFFF) << 16)) & 0xFFFFFFFFn;
			this.fop = v.getUint16(16, true) & 0x7FF;
			this.fdp = BigInt(v.getUint16(20, true) | (((v.getUint32(24, true) >>> 12) & 0xFFFF) << 16)) & 0xFFFFFFFFn;
			this.fcs = 0;
			this.fds = 0;
		} else if (!real) {
			this.fip = BigInt(v.getUint16(6, true));
			this.fcs = v.getUint16(8, true);
			this.fdp = BigInt(v.getUint16(10, true));
			this.fds = v.getUint16(12, true);
		} else {
			this.fip = BigInt(v.getUint16(6, true) | ((v.getUint16(8, true) >>> 12) << 16));
			this.fop = v.getUint16(8, true) & 0x7FF;
			this.fdp = BigInt(v.getUint16(10, true) | ((v.getUint16(12, true) >>> 12) << 16));
			this.fcs = 0;
			this.fds = 0;
		}
	}

	// full tag word with the classes recomputed from the register contents
	public fullTag(): number {
		let t = 0;
		for (let p = 0; p < 8; p++) {
			const c = this.getTag(p) === X87_TAG_EMPTY ? X87_TAG_EMPTY : this.classOfPhys(p);
			t |= c << (p * 2);
		}
		return t;
	}

	// decodes an 80-bit image into physical register p (the tag is left to the caller)
	private load80(b: Uint8Array, off: number, p: number): void {
		decode80(b, off);
		this.stW[p * 2 + 1] = d80.hi;
		this.stW[p * 2] = d80.lo;
		if (d80.exact) this.raw[p] = null;
		else this.setRaw(p, b.slice(off, off + 10));
	}

	private recordLastOp(opcode: number, modrm: number, ctx?: X87ExecContext): void {
		// control instructions (FNINIT, FNCLEX, FLDCW, FNSTCW, FNSTSW, FNSTENV, FLDENV, FNSAVE,
		// FRSTOR) leave FIP, FDP and FOP alone
		this.fop = ((opcode & 7) << 8) | (modrm & 0xFF);
		if (ctx?.ip !== undefined) this.fip = BigInt(ctx.ip);
		if (ctx?.cs !== undefined) this.fcs = ctx.cs & 0xFFFF;
		if ((modrm >>> 6) !== 3) {
			if (ctx?.dp !== undefined) this.fdp = BigInt(ctx.dp);
			if (ctx?.ds !== undefined) this.fds = ctx.ds & 0xFFFF;
		}
	}

	/**
	 * Execute a single x87 FPU instruction (escape opcodes 0xD8-0xDF).
	 * `modrm` is the raw ModRM byte decoded by the host CPU.
	 * When `(modrm >>> 6) !== 3`, `ctx.mem` must provide memory access at the effective address.
	 * A result with `ud` set means the encoding is undefined and nothing was changed.
	 */
	public execX87(opcode: number, modrm: number, ctx: X87ExecContext = {}): X87ExecResult {
		const mod = (modrm >>> 6) & 3;
		const reg = (modrm >>> 3) & 7;
		const rm = modrm & 7;
		const isMem = mod !== 3;
		const mem = ctx.mem;
		if (isMem && !mem) throw new Error(`x87 opcode 0x${opcode.toString(16)} /${reg} requires memory access`);
		if (isMem) {
			if (opcode === 0xD9 && (reg === 1)) return UD;
			if (opcode === 0xDB && (reg === 4 || reg === 6)) return UD;
			if (opcode === 0xDD && reg === 5) return UD;
		} else if (!this.validRegForm(opcode, modrm)) {
			return UD;
		}
		this.inMmxMode = false;
		if (!this.isControl(opcode, modrm)) this.recordLastOp(opcode, modrm, ctx);
		const is32Bit = ctx.is32Bit ?? true;
		const real = !(ctx.isProtected ?? true) || ((ctx.eflags ?? 0) & 0x20000) !== 0;
		const eflags = ctx.eflags ?? 0;

		if (isMem) {
			const m = mem as X87MemAccess;
			switch (opcode) {
				case 0xD8:
				case 0xDA:
				case 0xDC:
				case 0xDE:
					this.readArithOperand(opcode, m);
					if (reg === 2 || reg === 3) this.compareSw(-1, false, reg - 2);
					else this.binop(ARITH_OPS[reg], 0, -1, false);
					return NONE;
				case 0xD9:
					switch (reg) {
						case 0: this.readF32(this.opB, m); this.loadPush(); break;
						case 2: this.storeFloat(m, true, false); break;
						case 3: this.storeFloat(m, true, true); break;
						case 4: this.loadEnv(m, is32Bit, real, false); break;
						case 5: {
							const b = m.readBytes(0, 2);
							this.cw = ((b[0] | (b[1] << 8)) & 0x1F3F) | 0x40;
							this.updateEs();
							break;
						}
						case 6: this.saveEnv(m, is32Bit, real, false); break;
						default: this.writeU16(m, this.cw); break;
					}
					return NONE;
				case 0xDB:
					switch (reg) {
						case 0: this.readInt(this.opB, m, 4); this.loadPush(); break;
						case 1: this.storeInt(m, 4, true, true); break;
						case 2: this.storeInt(m, 4, false, false); break;
						case 3: this.storeInt(m, 4, false, true); break;
						case 5: this.loadExt(m); break;
						default: this.storeExt(m); break;
					}
					return NONE;
				case 0xDD:
					switch (reg) {
						case 0: this.readF64(this.opB, m); this.loadPush(); break;
						case 1: this.storeInt(m, 8, true, true); break;
						case 2: this.storeFloat(m, false, false); break;
						case 3: this.storeFloat(m, false, true); break;
						case 4: this.loadEnv(m, is32Bit, real, true); break;
						case 6: this.saveEnv(m, is32Bit, real, true); break;
						default: this.writeU16(m, this.getStatusWord()); break;
					}
					return NONE;
				default:
					switch (reg) {
						case 0: this.readInt(this.opB, m, 2); this.loadPush(); break;
						case 1: this.storeInt(m, 2, true, true); break;
						case 2: this.storeInt(m, 2, false, false); break;
						case 3: this.storeInt(m, 2, false, true); break;
						case 4: this.readBcd(m); this.loadPush(); break;
						case 5: this.readInt(this.opB, m, 8); this.loadPush(); break;
						case 6: this.storeBcd(m); break;
						default: this.storeInt(m, 8, false, true); break;
					}
					return NONE;
			}
		}

		switch (opcode) {
			case 0xD8:
				if (reg === 2 || reg === 3) this.compareSw(rm, false, reg - 2);
				else this.binop(ARITH_OPS[reg], 0, rm, false);
				return NONE;
			case 0xD9:
				return this.execD9Reg(modrm, reg, rm);
			case 0xDA:
				if (modrm === 0xE9) {
					this.compareSw(1, true, 2);
					return NONE;
				}
				this.fcmov(rm, reg === 0 ? (eflags & EFLAGS_CF) !== 0
					: reg === 1 ? (eflags & EFLAGS_ZF) !== 0
					: reg === 2 ? (eflags & (EFLAGS_CF | EFLAGS_ZF)) !== 0
					: (eflags & EFLAGS_PF) !== 0);
				return NONE;
			case 0xDB:
				if (reg === 4) {
					if (modrm === 0xE2) this.fnclex();
					else if (modrm === 0xE3) this.fninit();
					return NONE;
				}
				if (reg === 5) return this.compareFlags(rm, true, false, ctx);
				if (reg === 6) return this.compareFlags(rm, false, false, ctx);
				this.fcmov(rm, reg === 0 ? (eflags & EFLAGS_CF) === 0
					: reg === 1 ? (eflags & EFLAGS_ZF) === 0
					: reg === 2 ? (eflags & (EFLAGS_CF | EFLAGS_ZF)) === 0
					: (eflags & EFLAGS_PF) === 0);
				return NONE;
			case 0xDC:
				// register forms: DC E0 is FSUBR ST(i),ST(0), DC E8 FSUB, DC F0 FDIVR, DC F8 FDIV
				if (reg === 2 || reg === 3) this.compareSw(rm, false, reg - 2);
				else this.binop(ARITH_OPS_REV[reg], rm, 0, false);
				return NONE;
			case 0xDD:
				switch (reg) {
					case 0: this.setTag(this.physIndex(rm), X87_TAG_EMPTY); break;
					case 1: this.fxch(rm); break;
					case 2: this.storeReg(rm, false, false); break;
					case 3: this.storeReg(rm, true, false); break;
					case 4: this.compareSw(rm, true, 0); break;
					default: this.compareSw(rm, true, 1); break;
				}
				return NONE;
			case 0xDE:
				if (reg === 2) this.compareSw(rm, false, 1);
				else if (reg === 3) this.compareSw(1, false, 2);
				else this.binop(ARITH_OPS_REV[reg], rm, 0, true);
				return NONE;
			default:
				switch (reg) {
					case 0:
						this.setTag(this.physIndex(rm), X87_TAG_EMPTY);
						this.popOnly();
						return NONE;
					case 1: this.fxch(rm); return NONE;
					case 2:
					case 3:
						this.storeReg(rm, true, false);
						return NONE;
					case 4: {
						const ax = this.getStatusWord();
						ctx.setAx?.(ax);
						return { ax };
					}
					case 5: return this.compareFlags(rm, true, true, ctx);
					default: return this.compareFlags(rm, false, true, ctx);
				}
		}
	}

	private static readonly VALID_D9 = new Set([0xD0, 0xE0, 0xE1, 0xE4, 0xE5, 0xE8, 0xE9, 0xEA, 0xEB, 0xEC, 0xED, 0xEE]);

	private validRegForm(opcode: number, modrm: number): boolean {
		const reg = (modrm >>> 3) & 7;
		switch (opcode) {
			case 0xD9:
				return reg <= 1 || reg === 3 || modrm >= 0xF0 || X87MmxUnit.VALID_D9.has(modrm);
			case 0xDA:
				return reg <= 3 || modrm === 0xE9;
			case 0xDB:
				return reg !== 7 && (reg !== 4 || modrm <= 0xE4);
			case 0xDD:
				return reg <= 5;
			case 0xDE:
				return reg !== 3 || modrm === 0xD9;
			case 0xDF:
				return reg <= 3 || modrm === 0xE0 || reg === 5 || reg === 6;
			default:
				return true;
		}
	}

	private isControl(opcode: number, modrm: number): boolean {
		const reg = (modrm >>> 3) & 7;
		if ((modrm >>> 6) !== 3) {
			if (opcode === 0xD9) return reg >= 4;
			if (opcode === 0xDD) return reg === 4 || reg >= 6;
			return false;
		}
		if (opcode === 0xDB) return modrm >= 0xE0 && modrm <= 0xE4;
		return opcode === 0xDF && modrm === 0xE0;
	}

	private writeU16(mem: X87MemAccess, v: number): void {
		mem.writeBytes(0, new Uint8Array([v & 0xFF, (v >>> 8) & 0xFF]));
	}

	private readBcd(mem: X87MemAccess): void {
		const b = mem.readBytes(0, 10);
		this.opB.setNumber(readBcd80(b, 0));
	}

	// FLD m80fp copies the bits without conversion, SNaNs included
	private loadExt(mem: X87MemAccess): void {
		const b = mem.readBytes(0, 10);
		if (!this.isEmpty(7)) {
			if (this.stackOverflow()) {
				this.pushRaw();
				this.setIndef(0);
			}
			return;
		}
		decode80(b, 0);
		this.raise(d80.den ? FL_DE : 0);
		this.pushRaw();
		this.setWords(0, d80.hi, d80.lo);
		if (!d80.exact) this.setRaw(this.top, b.slice(0, 10));
		this.setC1(false);
	}

	private fxch(i: number): void {
		const e0 = this.isEmpty(0);
		const ei = this.isEmpty(i);
		if ((e0 || ei) && !this.stackUnderflow()) return;
		const p0 = this.top;
		const pi = (this.top + i) & 7;
		const w = this.stW;
		const aHi = e0 ? INDEF_HI : w[p0 * 2 + 1];
		const aLo = e0 ? 0 : w[p0 * 2];
		const bHi = ei ? INDEF_HI : w[pi * 2 + 1];
		const bLo = ei ? 0 : w[pi * 2];
		const aRaw = e0 ? null : this.rawOf(p0);
		const bRaw = ei ? null : this.rawOf(pi);
		this.setWords(0, bHi, bLo);
		this.setWords(i, aHi, aLo);
		if (bRaw) this.setRaw(p0, bRaw);
		if (aRaw) this.setRaw(pi, aRaw);
		this.setC1(false);
	}

	private fcmov(i: number, cond: boolean): void {
		if (this.isEmpty(0) || this.isEmpty(i)) {
			if (this.stackUnderflow()) this.setIndef(0);
			return;
		}
		this.setC1(false);
		if (cond) this.copySt(i, 0);
	}

	private execD9Reg(modrm: number, reg: number, rm: number): X87ExecResult {
		if (reg === 0) {
			// FLD ST(i)
			if (this.isEmpty(rm)) {
				if (this.stackUnderflow()) {
					this.pushRaw();
					this.setIndef(0);
				}
				return NONE;
			}
			if (!this.isEmpty(7)) {
				if (this.stackOverflow()) {
					this.pushRaw();
					this.setIndef(0);
				}
				return NONE;
			}
			const p = (this.top + rm) & 7;
			const hi = this.stW[p * 2 + 1];
			const lo = this.stW[p * 2];
			const r = this.rawOf(p);
			this.pushRaw();
			this.setWords(0, hi, lo);
			if (r) this.setRaw(this.top, r);
			this.setC1(false);
			return NONE;
		}
		if (reg === 1) {
			this.fxch(rm);
			return NONE;
		}
		if (reg === 3) {
			this.storeReg(rm, true, true);
			return NONE;
		}
		switch (modrm) {
			case 0xD0: // FNOP
				return NONE;
			case 0xE0: // FCHS
			case 0xE1: { // FABS
				if (this.isEmpty(0)) {
					if (this.stackUnderflow()) this.setIndef(0);
					return NONE;
				}
				const p = this.top;
				const hi = this.stW[p * 2 + 1];
				const r = this.rawOf(p);
				this.setWords(0, (modrm === 0xE0 ? hi ^ 0x80000000 : hi & 0x7FFFFFFF) >>> 0, this.stW[p * 2]);
				if (r) {
					const nr = r.slice();
					nr[9] = modrm === 0xE0 ? nr[9] ^ 0x80 : nr[9] & 0x7F;
					this.setRaw(p, nr);
				}
				this.setC1(false);
				return NONE;
			}
			case 0xE4: // FTST
				this.opB.setNumber(0);
				this.compareSw(-1, false, 0);
				return NONE;
			case 0xE5:
				this.fxam();
				return NONE;
			case 0xFA:
			case 0xFC:
				this.sqrtOrRound(modrm === 0xFA);
				return NONE;
			case 0xFD:
				this.fscale();
				return NONE;
			case 0xF4:
				this.fxtract();
				return NONE;
			case 0xF5:
			case 0xF8:
				this.fprem(modrm === 0xF5);
				return NONE;
			case 0xF6:
			case 0xF7:
				this.top = (this.top + (modrm === 0xF7 ? 1 : 7)) & 7;
				this.syncSwTop();
				this.setC1(false);
				return NONE;
			case 0xF1:
			case 0xF3:
			case 0xF9:
				this.logOrAtan(modrm);
				return NONE;
			case 0xF0:
			case 0xF2:
			case 0xFB:
			case 0xFE:
			case 0xFF:
				this.trig(modrm);
				return NONE;
			default:
				this.loadConstant(modrm);
				return NONE;
		}
	}

	private loadConstant(modrm: number): void {
		const full = !this.isEmpty(7);
		if (full && !this.stackOverflow()) return;
		this.pushRaw();
		if (full) {
			this.setIndef(0);
			return;
		}
		const c = X87_CONSTANTS[modrm - 0xE8];
		const rc = this.rc();
		const up = !c.exact && (rc === RC_NEAREST ? c.nearUp : rc === RC_UP);
		this.setSt(0, up ? c.up : c.down);
	}

	private fxam(): void {
		const p = this.top;
		const hi = this.stW[p * 2 + 1];
		const lo = this.stW[p * 2];
		const sign = (hi >>> 31) !== 0;
		if (this.isEmpty(0)) {
			this.setConditionCodes(true, false, sign, true);
			return;
		}
		const r = this.rawOf(p);
		if (r) {
			const rs = (r[9] & 0x80) !== 0;
			if (extUnsupported(r)) this.setConditionCodes(false, false, rs, false);
			else if (extDenormal(r)) this.setConditionCodes(true, true, rs, false);
			else this.setConditionCodes(false, true, rs, false);
			return;
		}
		const e = (hi >>> 20) & 0x7FF;
		const fz = (hi & 0xFFFFF) === 0 && lo === 0;
		if (e === 0x7FF) this.setConditionCodes(false, fz, sign, true);
		else if (e === 0 && fz) this.setConditionCodes(true, false, sign, false);
		else this.setConditionCodes(false, true, sign, false);
	}

	private sqrtOrRound(isSqrt: boolean): void {
		if (this.isEmpty(0)) {
			if (this.stackUnderflow()) this.setIndef(0);
			return;
		}
		const a = this.opA;
		this.loadReg(a, 0);
		if (a.bad || a.isNan()) {
			if (this.commit(a.bad || a.isSnan() ? FL_IE : 0, false)) this.setWords(0, (a.hi | QUIET) >>> 0, a.lo);
			return;
		}
		const x = a.v;
		let flags = a.den ? FL_DE : 0;
		let up = false;
		let r = x;
		let indef = false;
		if (isSqrt) {
			if (x === 0 || x === Infinity) {
				r = x;
			} else if (x < 0) {
				indef = true;
				flags |= FL_IE;
			} else {
				sqrtRound(x, this.precision(), this.rc());
				r = rr.value;
				up = rr.up;
				if (rr.inexact) flags |= FL_PE;
			}
		} else if (Number.isFinite(x) && x !== 0) {
			r = this.roundInt(x, this.rc());
			if (this.intInexact) {
				flags |= FL_PE;
				up = Math.abs(r) > Math.abs(x);
			}
		}
		if (!this.commit(flags, up)) return;
		if (indef) this.setIndef(0);
		else this.setSt(0, r);
	}

	private fscale(): void {
		if (this.isEmpty(0) || this.isEmpty(1)) {
			if (this.stackUnderflow()) this.setIndef(0);
			return;
		}
		const a = this.opA;
		const b = this.opB;
		this.loadReg(a, 0);
		this.loadReg(b, 1);
		if (a.bad || b.bad) {
			if (this.commit(FL_IE, false)) this.setIndef(0);
			return;
		}
		if (a.isNan() || b.isNan()) {
			const fl = a.isSnan() || b.isSnan() ? FL_IE : 0;
			this.pickNan(a, b);
			if (this.commit(fl, false)) this.setWords(0, this.opA.hi, this.opA.lo);
			return;
		}
		const x = a.v;
		const y = b.v;
		const den = a.den || b.den ? FL_DE : 0;
		let flags = den;
		let up = false;
		let r = x;
		let indef = false;
		if (!Number.isFinite(x) && y === -Infinity) {
			indef = true;
			flags |= FL_IE;
		} else if (x === 0 && y === Infinity) {
			indef = true;
			flags |= FL_IE;
		} else if (x === 0 || !Number.isFinite(x)) {
			r = x;
		} else if (!Number.isFinite(y)) {
			const neg = signOf(x);
			r = y < 0 ? (neg ? -0 : 0) : (neg ? -Infinity : Infinity);
		} else {
			let n = Math.trunc(y);
			if (n > 1073741824) n = 1073741824;
			if (n < -1073741824) n = -1073741824;
			const f = finOf(x);
			roundFin(f.neg, f.m, f.e + n, false, 64, this.rc(), EXT_EMIN, EXT_EMAX);
			r = rr.value;
			up = rr.up;
			if (rr.overflow) flags |= FL_OE | FL_PE;
			else {
				if (rr.inexact) flags |= FL_PE;
				if (rr.tiny && (rr.inexact || (this.cw & FL_UE) === 0)) flags |= FL_UE;
			}
		}
		if (!this.commit(flags, up)) return;
		if (indef) this.setIndef(0);
		else this.setSt(0, r);
	}

	private fxtract(): void {
		if (this.isEmpty(0)) {
			if (this.stackUnderflow()) {
				this.setIndef(0);
				this.pushRaw();
				this.setIndef(0);
			}
			return;
		}
		if (!this.isEmpty(7)) {
			if (this.stackOverflow()) {
				this.setIndef(0);
				this.pushRaw();
				this.setIndef(0);
			}
			return;
		}
		const a = this.opA;
		this.loadReg(a, 0);
		if (a.bad || a.isNan()) {
			if (!this.commit(a.bad || a.isSnan() ? FL_IE : 0, false)) return;
			const hi = (a.hi | QUIET) >>> 0;
			const lo = a.lo;
			this.setWords(0, hi, lo);
			this.pushRaw();
			this.setWords(0, hi, lo);
			return;
		}
		const x = a.v;
		if (x === 0) {
			if (!this.commit(FL_ZE, false)) return;
			this.setSt(0, -Infinity);
			this.pushRaw();
			this.setSt(0, x);
			return;
		}
		if (!Number.isFinite(x)) {
			this.commit(0, false);
			this.setSt(0, Infinity);
			this.pushRaw();
			this.setSt(0, x);
			return;
		}
		const e = expOf(x);
		if (!this.commit(a.den ? FL_DE : 0, false)) return;
		this.setSt(0, e);
		this.pushRaw();
		this.setSt(0, ldexp(x, -e));
	}

	private fprem(nearest: boolean): void {
		if (this.isEmpty(0) || this.isEmpty(1)) {
			if (this.stackUnderflow()) this.setIndef(0);
			return;
		}
		const a = this.opA;
		const b = this.opB;
		this.loadReg(a, 0);
		this.loadReg(b, 1);
		const an = a.isNan();
		const bn = b.isNan();
		if (a.bad || b.bad || (!an && !Number.isFinite(a.v)) || (!an && !bn && b.v === 0)) {
			if (this.commit(FL_IE, false)) this.setIndef(0);
			this.sw &= ~X87_SW_C2;
			return;
		}
		if (an || bn) {
			const fl = a.isSnan() || b.isSnan() ? FL_IE : 0;
			this.pickNan(a, b);
			if (this.commit(fl, false)) this.setWords(0, this.opA.hi, this.opA.lo);
			this.sw &= ~X87_SW_C2;
			return;
		}
		const x = a.v;
		const y = b.v;
		const den = a.den || b.den ? FL_DE : 0;
		if (x === 0 || !Number.isFinite(y)) {
			this.raise(den);
			this.setConditionCodes(false, false, false, false);
			return;
		}
		// operands as 64-bit significands with bit 63 set: value = mant * 2^(exp - 63)
		const ea = expOf(x);
		const eb = expOf(y);
		const fa = finOf(x);
		const fb = finOf(y);
		const ma = fa.m << BigInt(63 - (ea - fa.e));
		const mb = fb.m << BigInt(63 - (eb - fb.e));
		const d = ea - eb;
		let rem: bigint;
		let remExp: number; // weight of bit 0 of rem
		let sign = fa.neg;
		let q = 0n;
		let partial = false;
		if (d < 0) {
			if (nearest && d === -1 && ma > mb) {
				rem = 2n * mb - ma;
				remExp = ea - 63;
				sign = !sign;
				q = 1n;
			} else {
				if (this.commit(den, false)) this.setConditionCodes(false, false, false, false);
				return;
			}
		} else if (d >= 64) {
			// the hardware reduces the exponent difference to between 32 and 63 per step
			const k = (d & 31) | 32;
			rem = (ma << BigInt(k)) % mb;
			remExp = eb + (d - k) - 63;
			partial = true;
		} else {
			const n = ma << BigInt(d);
			q = n / mb;
			rem = n % mb;
			if (nearest && (2n * rem > mb || (2n * rem === mb && (q & 1n) !== 0n))) {
				q += 1n;
				rem = mb - rem;
				sign = !sign;
			}
			remExp = eb - 63;
		}
		const r = rem === 0n ? (sign ? -0 : 0) : (sign ? -1 : 1) * bigToF64(rem, remExp);
		if (!this.commit(den, false)) return;
		this.setSt(0, r);
		if (partial) {
			this.sw = (this.sw & ~(X87_SW_C3 | X87_SW_C1 | X87_SW_C0)) | X87_SW_C2;
		} else {
			const ql = Number(q & 7n);
			this.setConditionCodes((ql & 2) !== 0, false, (ql & 1) !== 0, (ql & 4) !== 0);
		}
	}

	// F2XM1, FPTAN, FSINCOS, FSIN, FCOS: computed through doubles like the Rust engine
	private trig(modrm: number): void {
		const pushes = modrm === 0xF2 || modrm === 0xFB;
		const f2xm1 = modrm === 0xF0;
		if (this.isEmpty(0)) {
			if (this.stackUnderflow()) {
				this.setIndef(0);
				if (pushes) {
					this.pushRaw();
					this.setIndef(0);
				}
			}
			return;
		}
		if (pushes && !this.isEmpty(7)) {
			if (this.stackOverflow()) {
				this.setIndef(0);
				this.pushRaw();
				this.setIndef(0);
			}
			return;
		}
		const a = this.opA;
		this.loadReg(a, 0);
		const x = a.v;
		if (a.bad || a.isNan() || (!Number.isFinite(x) && !f2xm1)) {
			const nan = !a.bad && a.isNan();
			const fl = !nan || a.isSnan() ? FL_IE : 0;
			if (this.commit(fl, false)) {
				const hi = nan ? (a.hi | QUIET) >>> 0 : INDEF_HI;
				const lo = nan ? a.lo : 0;
				this.setWords(0, hi, lo);
				if (pushes) {
					this.pushRaw();
					this.setWords(0, hi, lo);
				}
			}
			this.sw &= ~X87_SW_C2;
			return;
		}
		// the trigonometric instructions leave operands of 2^63 and up unchanged
		if (!f2xm1 && Math.abs(x) >= 9223372036854775808) {
			this.sw |= X87_SW_C2;
			return;
		}
		const zero = x === 0;
		this.commit((zero || (f2xm1 && !Number.isFinite(x)) ? 0 : FL_PE) | (a.den ? FL_DE : 0), false);
		this.sw &= ~X87_SW_C2;
		switch (modrm) {
			case 0xF0: {
				let r: number;
				if (!Number.isFinite(x)) r = x < 0 ? -1 : Infinity;
				else if (zero || Math.abs(x) > 1) r = x;
				else r = Math.expm1(x * Math.LN2);
				this.setSt(0, r);
				break;
			}
			case 0xF2:
				if (!zero) this.setSt(0, Math.tan(x));
				this.pushRaw();
				this.setSt(0, 1);
				break;
			case 0xFB:
				if (!zero) this.setSt(0, Math.sin(x));
				this.pushRaw();
				this.setSt(0, Math.cos(x));
				break;
			case 0xFE:
				if (!zero) this.setSt(0, Math.sin(x));
				break;
			default:
				this.setSt(0, Math.cos(x));
				break;
		}
	}

	// FYL2X, FPATAN, FYL2XP1: ST(1) = f(ST(1), ST(0)), then pop
	private logOrAtan(modrm: number): void {
		if (this.isEmpty(0) || this.isEmpty(1)) {
			if (this.stackUnderflow()) {
				this.setIndef(1);
				this.popOnly();
			}
			return;
		}
		const a = this.opA;
		const b = this.opB;
		this.loadReg(a, 0);
		this.loadReg(b, 1);
		const den = a.den || b.den ? FL_DE : 0;
		if (a.bad || b.bad) {
			if (this.commit(FL_IE | den, false)) {
				this.setIndef(1);
				this.popOnly();
			}
			return;
		}
		if (a.isNan() || b.isNan()) {
			const fl = a.isSnan() || b.isSnan() ? FL_IE : 0;
			this.pickNan(a, b);
			this.commit(fl, false);
			this.setWords(1, this.opA.hi, this.opA.lo);
			this.popOnly();
			return;
		}
		const va = a.v;
		const vb = b.v;
		let v = 0;
		let invalid = false;
		if (modrm === 0xF3) {
			v = Math.atan2(vb, va);
		} else if (modrm === 0xF1) {
			if (va < 0 || (va === 0 && vb === 0) || (va === 1 && !Number.isFinite(vb)) || (!Number.isFinite(va) && vb === 0)) {
				invalid = true;
			} else if (va === 0) {
				this.raise(FL_ZE);
				v = vb > 0 ? -Infinity : Infinity;
			} else {
				v = vb * Math.log2(va);
			}
		} else if (va <= -1) {
			invalid = true;
		} else {
			v = vb * Math.log1p(va) / Math.LN2;
		}
		if (invalid) {
			if (this.commit(FL_IE | den, false)) {
				this.setIndef(1);
				this.popOnly();
			}
			return;
		}
		this.commit(den | (!Number.isFinite(v) || v === 0 ? 0 : FL_PE), false);
		this.setSt(1, v);
		this.popOnly();
	}

	// =========================================================================
	// MMX Execution Unit (MM0-MM7 aliased to x87 register space)
	// =========================================================================

	private enterMmx(): void {
		// Transitioning to MMX state clears TOP to 0 and marks all x87 tags valid (0x0000).
		this.top = 0;
		this.syncSwTop();
		this.tw = 0x0000;
		this.inMmxMode = true;
	}

	public emms(): void {
		this.tw = X87_TW_RESET;
		this.inMmxMode = false;
	}

	public getMm64(reg: number): bigint {
		return this.mmU64[reg & 7];
	}

	public setMm64(reg: number, val: bigint): void {
		this.enterMmx();
		this.mmU64[reg & 7] = BigInt.asUintN(64, val);
	}

	private loadMmxSrc(mod: number, rm: number, mem?: X87MemAccess): void {
		if (mod === 3) {
			this.mmTmpU64[0] = this.mmU64[rm & 7];
			return;
		}
		if (!mem) {
			throw new Error('MMX memory operand requires ctx.mem');
		}
		this.mmTmpBytes.set(mem.readBytes(0, 8));
	}

	private loadMmxSrc32(mod: number, rm: number, mem?: X87MemAccess): void {
		if (mod === 3) {
			this.mmTmpU64[0] = this.mmU64[rm & 7];
			return;
		}
		if (!mem) {
			throw new Error('MMX memory operand requires ctx.mem');
		}
		this.mmTmpBytes.fill(0);
		this.mmTmpBytes.set(mem.readBytes(0, 4), 0);
	}

	/**
	 * Execute a 2-byte `0F <opcode>` MMX instruction.
	 * For `0F 77` (EMMS), `modrm` is ignored.
	 */
	public execMmx(opcode: number, modrm = 0, ctx: MmxExecContext = {}): MmxExecResult {
		if (opcode === 0x77) {
			this.emms();
			return {};
		}

		const mod = (modrm >>> 6) & 3;
		const reg = (modrm >>> 3) & 7;
		const rm = modrm & 7;
		const isMem = mod !== 3;
		const mem = ctx.mem;

		const requireMem = (): X87MemAccess => {
			if (!mem) {
				throw new Error(`MMX opcode 0F ${opcode.toString(16)} requires memory access`);
			}
			return mem;
		};

		this.enterMmx();

		switch (opcode) {
			// MOVD mm, r/m32
			case 0x6E: {
				let v32: number;
				if (isMem) {
					const b = requireMem().readBytes(0, 4);
					v32 = new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
				} else {
					v32 = (ctx.gpr32 ?? 0) >>> 0;
				}
				this.mmU64[reg] = BigInt(v32);
				return {};
			}

			// MOVD r/m32, mm
			case 0x7E: {
				const v32 = this.mmU32[reg * 2];
				if (isMem) {
					const b = new Uint8Array(4);
					new DataView(b.buffer).setUint32(0, v32, true);
					requireMem().writeBytes(0, b);
					return {};
				}
				ctx.setGpr32?.(v32);
				return { gpr32: v32 };
			}

			// MOVQ mm, mm/m64
			case 0x6F: {
				this.loadMmxSrc(mod, rm, mem);
				this.mmU64[reg] = this.mmTmpU64[0];
				return {};
			}

			// MOVQ mm/m64, mm
			case 0x7F: {
				if (isMem) {
					const b = new Uint8Array(8);
					b.set(this.mmBytes.subarray(reg * 8, reg * 8 + 8));
					requireMem().writeBytes(0, b);
				} else {
					this.mmU64[rm] = this.mmU64[reg];
				}
				return {};
			}

			// PADDB / PADDW / PADDD
			case 0xFC: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmU8[base + i] = (this.mmU8[base + i] + this.mmTmpU8[i]) & 0xFF;
				return {};
			}
			case 0xFD: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmU16[base + i] = (this.mmU16[base + i] + this.mmTmpU16[i]) & 0xFFFF;
				return {};
			}
			case 0xFE: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 2;
				for (let i = 0; i < 2; i++) this.mmU32[base + i] = (this.mmU32[base + i] + this.mmTmpU32[i]) >>> 0;
				return {};
			}

			// PADDSB / PADDSW / PADDUSB / PADDUSW
			case 0xEC: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmI8[base + i] = clampI8(this.mmI8[base + i] + this.mmTmpI8[i]);
				return {};
			}
			case 0xED: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmI16[base + i] = clampI16(this.mmI16[base + i] + this.mmTmpI16[i]);
				return {};
			}
			case 0xDC: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmU8[base + i] = clampU8(this.mmU8[base + i] + this.mmTmpU8[i]);
				return {};
			}
			case 0xDD: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmU16[base + i] = clampU16(this.mmU16[base + i] + this.mmTmpU16[i]);
				return {};
			}

			// PSUBB / PSUBW / PSUBD
			case 0xF8: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmU8[base + i] = (this.mmU8[base + i] - this.mmTmpU8[i]) & 0xFF;
				return {};
			}
			case 0xF9: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmU16[base + i] = (this.mmU16[base + i] - this.mmTmpU16[i]) & 0xFFFF;
				return {};
			}
			case 0xFA: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 2;
				for (let i = 0; i < 2; i++) this.mmU32[base + i] = (this.mmU32[base + i] - this.mmTmpU32[i]) >>> 0;
				return {};
			}

			// PSUBSB / PSUBSW / PSUBUSB / PSUBUSW
			case 0xE8: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmI8[base + i] = clampI8(this.mmI8[base + i] - this.mmTmpI8[i]);
				return {};
			}
			case 0xE9: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmI16[base + i] = clampI16(this.mmI16[base + i] - this.mmTmpI16[i]);
				return {};
			}
			case 0xD8: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmU8[base + i] = clampU8(this.mmU8[base + i] - this.mmTmpU8[i]);
				return {};
			}
			case 0xD9: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmU16[base + i] = clampU16(this.mmU16[base + i] - this.mmTmpU16[i]);
				return {};
			}

			// PMULLW / PMULHW / PMULHUW / PMADDWD
			case 0xD5: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmI16[base + i] = (this.mmI16[base + i] * this.mmTmpI16[i]) & 0xFFFF;
				return {};
			}
			case 0xE5: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmI16[base + i] = (this.mmI16[base + i] * this.mmTmpI16[i]) >> 16;
				return {};
			}
			case 0xE4: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmU16[base + i] = (this.mmU16[base + i] * this.mmTmpU16[i]) >>> 16;
				return {};
			}
			case 0xF5: {
				this.loadMmxSrc(mod, rm, mem);
				const wBase = reg * 4;
				const dBase = reg * 2;
				const p0 = this.mmI16[wBase + 0] * this.mmTmpI16[0];
				const p1 = this.mmI16[wBase + 1] * this.mmTmpI16[1];
				const p2 = this.mmI16[wBase + 2] * this.mmTmpI16[2];
				const p3 = this.mmI16[wBase + 3] * this.mmTmpI16[3];
				this.mmI32[dBase + 0] = (p0 + p1) | 0;
				this.mmI32[dBase + 1] = (p2 + p3) | 0;
				return {};
			}

			// PAND / PANDN / POR / PXOR
			case 0xDB: {
				this.loadMmxSrc(mod, rm, mem);
				this.mmU64[reg] = this.mmU64[reg] & this.mmTmpU64[0];
				return {};
			}
			case 0xDF: {
				this.loadMmxSrc(mod, rm, mem);
				this.mmU64[reg] = (~this.mmU64[reg]) & this.mmTmpU64[0];
				return {};
			}
			case 0xEB: {
				this.loadMmxSrc(mod, rm, mem);
				this.mmU64[reg] = this.mmU64[reg] | this.mmTmpU64[0];
				return {};
			}
			case 0xEF: {
				this.loadMmxSrc(mod, rm, mem);
				this.mmU64[reg] = this.mmU64[reg] ^ this.mmTmpU64[0];
				return {};
			}

			// PCMPEQB / PCMPEQW / PCMPEQD
			case 0x74: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmU8[base + i] = this.mmU8[base + i] === this.mmTmpU8[i] ? 0xFF : 0;
				return {};
			}
			case 0x75: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmU16[base + i] = this.mmU16[base + i] === this.mmTmpU16[i] ? 0xFFFF : 0;
				return {};
			}
			case 0x76: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 2;
				for (let i = 0; i < 2; i++) this.mmU32[base + i] = this.mmU32[base + i] === this.mmTmpU32[i] ? 0xFFFFFFFF : 0;
				return {};
			}

			// PCMPGTB / PCMPGTW / PCMPGTD
			case 0x64: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmU8[base + i] = this.mmI8[base + i] > this.mmTmpI8[i] ? 0xFF : 0;
				return {};
			}
			case 0x65: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmU16[base + i] = this.mmI16[base + i] > this.mmTmpI16[i] ? 0xFFFF : 0;
				return {};
			}
			case 0x66: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 2;
				for (let i = 0; i < 2; i++) this.mmU32[base + i] = this.mmI32[base + i] > this.mmTmpI32[i] ? 0xFFFFFFFF : 0;
				return {};
			}

			// Immediate shifts: 0F 71 (word), 0F 72 (dword), 0F 73 (qword)
			case 0x71: {
				const cnt = (ctx.imm8 ?? 0) & 0xFF;
				if (reg === 2) this.shiftRightLogicalW(rm, BigInt(cnt));
				else if (reg === 4) this.shiftRightArithW(rm, BigInt(cnt));
				else if (reg === 6) this.shiftLeftW(rm, BigInt(cnt));
				return {};
			}
			case 0x72: {
				const cnt = (ctx.imm8 ?? 0) & 0xFF;
				if (reg === 2) this.shiftRightLogicalD(rm, BigInt(cnt));
				else if (reg === 4) this.shiftRightArithD(rm, BigInt(cnt));
				else if (reg === 6) this.shiftLeftD(rm, BigInt(cnt));
				return {};
			}
			case 0x73: {
				const cnt = (ctx.imm8 ?? 0) & 0xFF;
				if (reg === 2) this.shiftRightLogicalQ(rm, BigInt(cnt));
				else if (reg === 6) this.shiftLeftQ(rm, BigInt(cnt));
				return {};
			}

			// Register/memory shifts: PSRLW/D/Q, PSRAW/D, PSLLW/D/Q
			case 0xD1: this.loadMmxSrc(mod, rm, mem); this.shiftRightLogicalW(reg, this.mmTmpU64[0]); return {};
			case 0xD2: this.loadMmxSrc(mod, rm, mem); this.shiftRightLogicalD(reg, this.mmTmpU64[0]); return {};
			case 0xD3: this.loadMmxSrc(mod, rm, mem); this.shiftRightLogicalQ(reg, this.mmTmpU64[0]); return {};
			case 0xE1: this.loadMmxSrc(mod, rm, mem); this.shiftRightArithW(reg, this.mmTmpU64[0]); return {};
			case 0xE2: this.loadMmxSrc(mod, rm, mem); this.shiftRightArithD(reg, this.mmTmpU64[0]); return {};
			case 0xF1: this.loadMmxSrc(mod, rm, mem); this.shiftLeftW(reg, this.mmTmpU64[0]); return {};
			case 0xF2: this.loadMmxSrc(mod, rm, mem); this.shiftLeftD(reg, this.mmTmpU64[0]); return {};
			case 0xF3: this.loadMmxSrc(mod, rm, mem); this.shiftLeftQ(reg, this.mmTmpU64[0]); return {};

			// PUNPCKLBW / PUNPCKLWD / PUNPCKLDQ
			case 0x60: {
				this.loadMmxSrc32(mod, rm, mem);
				const base = reg * 8;
				const d0 = this.mmU8[base + 0], d1 = this.mmU8[base + 1], d2 = this.mmU8[base + 2], d3 = this.mmU8[base + 3];
				this.mmU8[base + 0] = d0; this.mmU8[base + 1] = this.mmTmpU8[0];
				this.mmU8[base + 2] = d1; this.mmU8[base + 3] = this.mmTmpU8[1];
				this.mmU8[base + 4] = d2; this.mmU8[base + 5] = this.mmTmpU8[2];
				this.mmU8[base + 6] = d3; this.mmU8[base + 7] = this.mmTmpU8[3];
				return {};
			}
			case 0x61: {
				this.loadMmxSrc32(mod, rm, mem);
				const base = reg * 4;
				const d0 = this.mmU16[base + 0], d1 = this.mmU16[base + 1];
				this.mmU16[base + 0] = d0; this.mmU16[base + 1] = this.mmTmpU16[0];
				this.mmU16[base + 2] = d1; this.mmU16[base + 3] = this.mmTmpU16[1];
				return {};
			}
			case 0x62: {
				this.loadMmxSrc32(mod, rm, mem);
				const base = reg * 2;
				this.mmU32[base + 1] = this.mmTmpU32[0];
				return {};
			}

			// PUNPCKHBW / PUNPCKHWD / PUNPCKHDQ
			case 0x68: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				const d4 = this.mmU8[base + 4], d5 = this.mmU8[base + 5], d6 = this.mmU8[base + 6], d7 = this.mmU8[base + 7];
				this.mmU8[base + 0] = d4; this.mmU8[base + 1] = this.mmTmpU8[4];
				this.mmU8[base + 2] = d5; this.mmU8[base + 3] = this.mmTmpU8[5];
				this.mmU8[base + 4] = d6; this.mmU8[base + 5] = this.mmTmpU8[6];
				this.mmU8[base + 6] = d7; this.mmU8[base + 7] = this.mmTmpU8[7];
				return {};
			}
			case 0x69: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				const d2 = this.mmU16[base + 2], d3 = this.mmU16[base + 3];
				this.mmU16[base + 0] = d2; this.mmU16[base + 1] = this.mmTmpU16[2];
				this.mmU16[base + 2] = d3; this.mmU16[base + 3] = this.mmTmpU16[3];
				return {};
			}
			case 0x6A: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 2;
				this.mmU32[base + 0] = this.mmU32[base + 1];
				this.mmU32[base + 1] = this.mmTmpU32[1];
				return {};
			}

			// PACKSSWB / PACKUSWB / PACKSSDW
			case 0x63: {
				this.loadMmxSrc(mod, rm, mem);
				const wBase = reg * 4;
				const bBase = reg * 8;
				const w0 = this.mmI16[wBase + 0], w1 = this.mmI16[wBase + 1];
				const w2 = this.mmI16[wBase + 2], w3 = this.mmI16[wBase + 3];
				this.mmI8[bBase + 0] = clampI8(w0);
				this.mmI8[bBase + 1] = clampI8(w1);
				this.mmI8[bBase + 2] = clampI8(w2);
				this.mmI8[bBase + 3] = clampI8(w3);
				this.mmI8[bBase + 4] = clampI8(this.mmTmpI16[0]);
				this.mmI8[bBase + 5] = clampI8(this.mmTmpI16[1]);
				this.mmI8[bBase + 6] = clampI8(this.mmTmpI16[2]);
				this.mmI8[bBase + 7] = clampI8(this.mmTmpI16[3]);
				return {};
			}
			case 0x67: {
				this.loadMmxSrc(mod, rm, mem);
				const wBase = reg * 4;
				const bBase = reg * 8;
				const w0 = this.mmI16[wBase + 0], w1 = this.mmI16[wBase + 1];
				const w2 = this.mmI16[wBase + 2], w3 = this.mmI16[wBase + 3];
				this.mmU8[bBase + 0] = clampU8(w0);
				this.mmU8[bBase + 1] = clampU8(w1);
				this.mmU8[bBase + 2] = clampU8(w2);
				this.mmU8[bBase + 3] = clampU8(w3);
				this.mmU8[bBase + 4] = clampU8(this.mmTmpI16[0]);
				this.mmU8[bBase + 5] = clampU8(this.mmTmpI16[1]);
				this.mmU8[bBase + 6] = clampU8(this.mmTmpI16[2]);
				this.mmU8[bBase + 7] = clampU8(this.mmTmpI16[3]);
				return {};
			}
			case 0x6B: {
				this.loadMmxSrc(mod, rm, mem);
				const dBase = reg * 2;
				const wBase = reg * 4;
				const d0 = this.mmI32[dBase + 0], d1 = this.mmI32[dBase + 1];
				this.mmI16[wBase + 0] = clampI16(d0);
				this.mmI16[wBase + 1] = clampI16(d1);
				this.mmI16[wBase + 2] = clampI16(this.mmTmpI32[0]);
				this.mmI16[wBase + 3] = clampI16(this.mmTmpI32[1]);
				return {};
			}

			// PSHUFW mm, mm/m64, imm8
			case 0x70: {
				this.loadMmxSrc(mod, rm, mem);
				const imm = (ctx.imm8 ?? 0) & 0xFF;
				const base = reg * 4;
				this.mmU16[base + 0] = this.mmTmpU16[(imm >>> 0) & 3];
				this.mmU16[base + 1] = this.mmTmpU16[(imm >>> 2) & 3];
				this.mmU16[base + 2] = this.mmTmpU16[(imm >>> 4) & 3];
				this.mmU16[base + 3] = this.mmTmpU16[(imm >>> 6) & 3];
				return {};
			}

			// PAVGB / PAVGW
			case 0xE0: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmU8[base + i] = (this.mmU8[base + i] + this.mmTmpU8[i] + 1) >>> 1;
				return {};
			}
			case 0xE3: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmU16[base + i] = (this.mmU16[base + i] + this.mmTmpU16[i] + 1) >>> 1;
				return {};
			}

			// PMINUB / PMAXUB / PMINSW / PMAXSW
			case 0xDA: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmU8[base + i] = Math.min(this.mmU8[base + i], this.mmTmpU8[i]);
				return {};
			}
			case 0xDE: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				for (let i = 0; i < 8; i++) this.mmU8[base + i] = Math.max(this.mmU8[base + i], this.mmTmpU8[i]);
				return {};
			}
			case 0xEA: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmI16[base + i] = Math.min(this.mmI16[base + i], this.mmTmpI16[i]);
				return {};
			}
			case 0xEE: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 4;
				for (let i = 0; i < 4; i++) this.mmI16[base + i] = Math.max(this.mmI16[base + i], this.mmTmpI16[i]);
				return {};
			}

			// PSADBW mm, mm/m64
			case 0xF6: {
				this.loadMmxSrc(mod, rm, mem);
				const base = reg * 8;
				let sum = 0;
				for (let i = 0; i < 8; i++) {
					sum += Math.abs(this.mmU8[base + i] - this.mmTmpU8[i]);
				}
				this.mmU64[reg] = BigInt(sum);
				return {};
			}

			// PMOVMSKB r32, mm
			case 0xD7: {
				const base = rm * 8;
				let mask = 0;
				for (let i = 0; i < 8; i++) {
					if ((this.mmU8[base + i] & 0x80) !== 0) {
						mask |= 1 << i;
					}
				}
				ctx.setGpr32?.(mask);
				return { gpr32: mask };
			}

			// PEXTRW r32, mm, imm8
			case 0xC5: {
				const lane = (ctx.imm8 ?? 0) & 3;
				const val = this.mmU16[rm * 4 + lane];
				ctx.setGpr32?.(val);
				return { gpr32: val };
			}

			// PINSRW mm, r32/m16, imm8
			case 0xC4: {
				const lane = (ctx.imm8 ?? 0) & 3;
				let word: number;
				if (isMem) {
					const b = requireMem().readBytes(0, 2);
					word = new DataView(b.buffer, b.byteOffset, 2).getUint16(0, true);
				} else {
					word = (ctx.gpr32 ?? 0) & 0xFFFF;
				}
				this.mmU16[reg * 4 + lane] = word;
				return {};
			}

			// PADDQ mm, mm/m64
			case 0xD4: {
				this.loadMmxSrc(mod, rm, mem);
				this.mmU64[reg] = BigInt.asUintN(64, this.mmU64[reg] + this.mmTmpU64[0]);
				return {};
			}

			// PSUBQ mm, mm/m64
			case 0xFB: {
				this.loadMmxSrc(mod, rm, mem);
				this.mmU64[reg] = BigInt.asUintN(64, this.mmU64[reg] - this.mmTmpU64[0]);
				return {};
			}

			// PMULUDQ mm, mm/m64
			case 0xF4: {
				this.loadMmxSrc(mod, rm, mem);
				const a = BigInt(this.mmU32[reg * 2] >>> 0);
				const b = BigInt(this.mmTmpU32[0] >>> 0);
				this.mmU64[reg] = BigInt.asUintN(64, a * b);
				return {};
			}

			// MOVNTQ m64, mm
			case 0xE7: {
				const b = new Uint8Array(8);
				b.set(this.mmBytes.subarray(reg * 8, reg * 8 + 8));
				requireMem().writeBytes(0, b);
				return {};
			}

			default:
				throw new Error(`Unsupported MMX opcode 0F ${opcode.toString(16)}`);
		}
	}

	private shiftLeftW(dst: number, count: bigint): void {
		const base = dst * 4;
		if (count >= 16n) {
			this.mmU64[dst] = 0n;
			return;
		}
		const c = Number(count);
		for (let i = 0; i < 4; i++) this.mmU16[base + i] = (this.mmU16[base + i] << c) & 0xFFFF;
	}

	private shiftLeftD(dst: number, count: bigint): void {
		const base = dst * 2;
		if (count >= 32n) {
			this.mmU64[dst] = 0n;
			return;
		}
		const c = Number(count);
		for (let i = 0; i < 2; i++) this.mmU32[base + i] = (this.mmU32[base + i] << c) >>> 0;
	}

	private shiftLeftQ(dst: number, count: bigint): void {
		if (count >= 64n) {
			this.mmU64[dst] = 0n;
			return;
		}
		this.mmU64[dst] = BigInt.asUintN(64, this.mmU64[dst] << count);
	}

	private shiftRightLogicalW(dst: number, count: bigint): void {
		const base = dst * 4;
		if (count >= 16n) {
			this.mmU64[dst] = 0n;
			return;
		}
		const c = Number(count);
		for (let i = 0; i < 4; i++) this.mmU16[base + i] = this.mmU16[base + i] >>> c;
	}

	private shiftRightLogicalD(dst: number, count: bigint): void {
		const base = dst * 2;
		if (count >= 32n) {
			this.mmU64[dst] = 0n;
			return;
		}
		const c = Number(count);
		for (let i = 0; i < 2; i++) this.mmU32[base + i] = this.mmU32[base + i] >>> c;
	}

	private shiftRightLogicalQ(dst: number, count: bigint): void {
		if (count >= 64n) {
			this.mmU64[dst] = 0n;
			return;
		}
		this.mmU64[dst] = this.mmU64[dst] >> count;
	}

	private shiftRightArithW(dst: number, count: bigint): void {
		const base = dst * 4;
		const c = count >= 16n ? 15 : Number(count);
		for (let i = 0; i < 4; i++) this.mmI16[base + i] = this.mmI16[base + i] >> c;
	}

	private shiftRightArithD(dst: number, count: bigint): void {
		const base = dst * 2;
		const c = count >= 32n ? 31 : Number(count);
		for (let i = 0; i < 2; i++) this.mmI32[base + i] = this.mmI32[base + i] >> c;
	}
}

const INDEF_HI = 0xFFF80000;
const QUIET = 0x00080000;
const NONE: X87ExecResult = Object.freeze({});
const UD: X87ExecResult = Object.freeze({ ud: true });

const OP_ADD = 0;
const OP_MUL = 1;
const OP_SUB = 4;
const OP_SUBR = 5;
const OP_DIV = 6;
const OP_DIVR = 7;
// ModRM reg field to operation: ST(0) = ST(0) op src for D8 and the memory forms, and
// ST(i) = ST(i) op ST(0) for the DC and DE register forms, where /4../7 swap direction
const ARITH_OPS = [OP_ADD, OP_MUL, -1, -1, OP_SUB, OP_SUBR, OP_DIV, OP_DIVR];
const ARITH_OPS_REV = [OP_ADD, OP_MUL, -1, -1, OP_SUBR, OP_SUB, OP_DIVR, OP_DIV];

const CMP_UNORDERED = 2;
const CMP_MASKED_OUT = 3;

function signOf(x: number): boolean {
	return x < 0 || (x === 0 && 1 / x < 0);
}

// tag class in extended terms: a double's subnormals are normal extended values
function classOf(val: number): number {
	if (val === 0) return X87_TAG_ZERO;
	if (val - val !== 0) return X87_TAG_SPECIAL;
	return X87_TAG_VALID;
}

function classOfWords(hi: number, lo: number): number {
	const e = (hi >>> 20) & 0x7FF;
	if (e === 0x7FF) return X87_TAG_SPECIAL;
	if (e === 0 && (hi & 0xFFFFF) === 0 && lo === 0) return X87_TAG_ZERO;
	return X87_TAG_VALID;
}

const f32Cvt = new Float32Array(1);
const f32CvtW = new Uint32Array(f32Cvt.buffer);

class X87Operand {
	v = 0;
	hi = 0;
	lo = 0;
	den = false;
	// an unsupported 80-bit encoding (unnormal, pseudo-infinity, pseudo-NaN): invalid operand
	bad = false;

	isNan(): boolean {
		return (this.hi & 0x7FF00000) === 0x7FF00000 && ((this.hi & 0xFFFFF) | this.lo) !== 0;
	}

	isSnan(): boolean {
		return this.isNan() && (this.hi & QUIET) === 0;
	}

	setNumber(x: number): void {
		this.v = x;
		this.hi = hiWord(x);
		this.lo = loWord(x);
		this.den = false;
		this.bad = false;
	}

	// the f32 payload of a NaN keeps its bits left aligned, as the hardware converts it
	setF32(bits: number): void {
		const e = (bits >>> 23) & 0xFF;
		const f = bits & 0x7FFFFF;
		if (e === 0xFF && f !== 0) {
			this.hi = ((bits & 0x80000000) | 0x7FF00000 | (f >>> 3)) >>> 0;
			this.lo = ((f & 7) << 29) >>> 0;
			this.v = NaN;
			this.den = false;
			this.bad = false;
			return;
		}
		f32CvtW[0] = bits;
		this.setNumber(f32Cvt[0]);
		this.den = e === 0 && f !== 0;
	}

	setF64(hi: number, lo: number): void {
		this.hi = hi;
		this.lo = lo;
		const e = (hi >>> 20) & 0x7FF;
		const fz = ((hi & 0xFFFFF) | lo) === 0;
		this.v = e === 0x7FF && !fz ? NaN : fromWords(hi, lo);
		this.den = e === 0 && !fz;
		this.bad = false;
	}
}

// 80-bit image of a double given as words; NaN payloads move to the top of the significand
function encode80(hi: number, lo: number, out: Uint8Array, off: number): void {
	const e = (hi >>> 20) & 0x7FF;
	if (e !== 0x7FF || ((hi & 0xFFFFF) | lo) === 0) {
		writeFloat80(fromWords(hi, lo), out as Parameters<typeof writeFloat80>[1], off);
		return;
	}
	const mHi = (0x80000000 | ((hi & 0xFFFFF) << 11) | (lo >>> 21)) >>> 0;
	const mLo = (lo << 11) >>> 0;
	const se = ((hi >>> 31) << 15) | 0x7FFF;
	out[off] = mLo & 0xFF;
	out[off + 1] = (mLo >>> 8) & 0xFF;
	out[off + 2] = (mLo >>> 16) & 0xFF;
	out[off + 3] = mLo >>> 24;
	out[off + 4] = mHi & 0xFF;
	out[off + 5] = (mHi >>> 8) & 0xFF;
	out[off + 6] = (mHi >>> 16) & 0xFF;
	out[off + 7] = mHi >>> 24;
	out[off + 8] = se & 0xFF;
	out[off + 9] = se >>> 8;
}

const d80 = { hi: 0, lo: 0, den: false, exact: true };
const exactCheck = new Uint8Array(10);

// an 80-bit image as double words; unnormals and pseudo encodings, which every x87 since
// the 387 treats as invalid operands, read as the indefinite (the caller keeps the image)
function decode80(b: Uint8Array, off: number): void {
	const mLo = (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
	const mHi = (b[off + 4] | (b[off + 5] << 8) | (b[off + 6] << 16) | (b[off + 7] << 24)) >>> 0;
	const se = b[off + 8] | (b[off + 9] << 8);
	const e = se & 0x7FFF;
	const sign = (se & 0x8000) !== 0 ? 0x80000000 : 0;
	const int = (mHi >>> 31) !== 0;
	d80.den = false;
	if (e === 0x7FFF) {
		if (!int) {
			d80.hi = INDEF_HI;
			d80.lo = 0;
		} else if ((mHi & 0x7FFFFFFF) === 0 && mLo === 0) {
			d80.hi = (sign | 0x7FF00000) >>> 0;
			d80.lo = 0;
		} else {
			const fh = (mHi >>> 11) & 0xFFFFF;
			let fl = ((mHi << 21) | (mLo >>> 11)) >>> 0;
			if (fh === 0 && fl === 0) fl = 1;
			d80.hi = (sign | 0x7FF00000 | fh) >>> 0;
			d80.lo = fl;
		}
		finishDecode(b, off);
		return;
	}
	if (e !== 0 && !int) {
		d80.hi = INDEF_HI;
		d80.lo = 0;
		d80.exact = false;
		return;
	}
	d80.den = e === 0 && (mHi | mLo) !== 0;
	const v = readFloat80(b, off);
	d80.hi = hiWord(v);
	d80.lo = loWord(v);
	finishDecode(b, off);
}

// whether the double words reproduce the 80-bit image exactly
function finishDecode(b: Uint8Array, off: number): void {
	encode80(d80.hi, d80.lo, exactCheck, 0);
	let same = true;
	for (let i = 0; i < 10; i++) if (exactCheck[i] !== b[off + i]) same = false;
	d80.exact = same;
}

function extDenormal(r: Uint8Array): boolean {
	return (r[8] | ((r[9] & 0x7F) << 8)) === 0 && (r[0] | r[1] | r[2] | r[3] | r[4] | r[5] | r[6] | r[7]) !== 0;
}

function extUnsupported(r: Uint8Array): boolean {
	const e = r[8] | ((r[9] & 0x7F) << 8);
	return e !== 0 && (r[7] & 0x80) === 0;
}

function classOfExt(r: Uint8Array): number {
	const e = r[8] | ((r[9] & 0x7F) << 8);
	const mz = (r[0] | r[1] | r[2] | r[3] | r[4] | r[5] | r[6] | r[7]) === 0;
	if (e === 0 && mz) return X87_TAG_ZERO;
	if (e === 0 || e === 0x7FFF || (r[7] & 0x80) === 0) return X87_TAG_SPECIAL;
	return X87_TAG_VALID;
}

interface X87Constant {
	exact: boolean;
	nearUp: boolean;
	down: number;
	up: number;
}

// FLD1..FLDZ: the significand truncated to 64 bits, and whether round to nearest rounds it up
function x87Constant(mant: bigint, exp: number, nearUp: boolean, exact: boolean): X87Constant {
	const e = exp - 16383 - 63;
	return { exact, nearUp, down: bigToF64(mant, e), up: bigToF64(mant + 1n, e) };
}

const X87_CONSTANTS: X87Constant[] = [
	x87Constant(1n << 63n, 0x3FFF, false, true),
	x87Constant(0xD49A784BCD1B8AFEn, 0x4000, false, false),
	x87Constant(0xB8AA3B295C17F0BBn, 0x3FFF, true, false),
	x87Constant(0xC90FDAA22168C234n, 0x4000, true, false),
	x87Constant(0x9A209A84FBCFF798n, 0x3FFD, true, false),
	x87Constant(0xB17217F7D1CF79ABn, 0x3FFE, true, false),
	{ exact: true, nearUp: false, down: 0, up: 0 },
];
