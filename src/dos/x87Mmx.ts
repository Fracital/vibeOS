// Spec-compliant x87 FPU (0xD8-0xDF) and MMX (MM0-MM7) execution unit.
// Designed to be instantiated and delegated to by both Cpu16 and X64Engine.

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

	public setSt(i: number, val: number): void {
		const p = (this.top + i) & 7;
		this.st[p] = val;
		this.setTag(p, tagForValue(val));
	}

	public push(val: number): void {
		this.top = (this.top - 1) & 7;
		this.syncSwTop();
		if (this.getTag(this.top) !== X87_TAG_EMPTY) {
			// Stack overflow: set IE, SF, C1 and store QNaN indefinite.
			this.sw |= X87_SW_IE | X87_SW_SF | X87_SW_C1;
			this.st[this.top] = NaN;
			this.setTag(this.top, X87_TAG_SPECIAL);
			return;
		}
		this.st[this.top] = val;
		this.setTag(this.top, tagForValue(val));
		this.sw &= ~X87_SW_C1;
	}

	public pop(): number {
		const val = this.st[this.top];
		this.setTag(this.top, X87_TAG_EMPTY);
		this.top = (this.top + 1) & 7;
		this.syncSwTop();
		return val;
	}

	private syncSwTop(): void {
		this.sw = (this.sw & ~0x3800) | ((this.top & 7) << 11);
	}

	private setConditionCodes(c3: boolean, c2: boolean, c1: boolean, c0: boolean): void {
		this.sw &= ~(X87_SW_C3 | X87_SW_C2 | X87_SW_C1 | X87_SW_C0);
		if (c3) this.sw |= X87_SW_C3;
		if (c2) this.sw |= X87_SW_C2;
		if (c1) this.sw |= X87_SW_C1;
		if (c0) this.sw |= X87_SW_C0;
	}

	private compareToSw(a: number, b: number, ordered: boolean): void {
		if (Number.isNaN(a) || Number.isNaN(b)) {
			if (ordered) this.sw |= X87_SW_IE;
			this.setConditionCodes(true, true, false, true);
			return;
		}
		if (a > b) {
			this.setConditionCodes(false, false, false, false);
		} else if (a < b) {
			this.setConditionCodes(false, false, false, true);
		} else {
			this.setConditionCodes(true, false, false, false);
		}
	}

	private compareToFlags(a: number, b: number, ordered: boolean): X87CompareFlags {
		if (Number.isNaN(a) || Number.isNaN(b)) {
			if (ordered) this.sw |= X87_SW_IE;
			return { zf: true, pf: true, cf: true };
		}
		if (a > b) return { zf: false, pf: false, cf: false };
		if (a < b) return { zf: false, pf: false, cf: true };
		return { zf: true, pf: false, cf: false };
	}

	private readMemF32(mem: X87MemAccess): number {
		const b = mem.readBytes(0, 4);
		const v = new DataView(b.buffer, b.byteOffset, 4);
		return v.getFloat32(0, true);
	}

	private writeMemF32(mem: X87MemAccess, val: number): void {
		const b = new Uint8Array(4);
		new DataView(b.buffer).setFloat32(0, val, true);
		mem.writeBytes(0, b);
	}

	private readMemF64(mem: X87MemAccess): number {
		const b = mem.readBytes(0, 8);
		const v = new DataView(b.buffer, b.byteOffset, 8);
		return v.getFloat64(0, true);
	}

	private writeMemF64(mem: X87MemAccess, val: number): void {
		const b = new Uint8Array(8);
		new DataView(b.buffer).setFloat64(0, val, true);
		mem.writeBytes(0, b);
	}

	private readMemI16(mem: X87MemAccess): number {
		const b = mem.readBytes(0, 2);
		return new DataView(b.buffer, b.byteOffset, 2).getInt16(0, true);
	}

	private readMemU16(mem: X87MemAccess): number {
		const b = mem.readBytes(0, 2);
		return new DataView(b.buffer, b.byteOffset, 2).getUint16(0, true);
	}

	private writeMemU16(mem: X87MemAccess, val: number): void {
		const b = new Uint8Array(2);
		new DataView(b.buffer).setUint16(0, val & 0xFFFF, true);
		mem.writeBytes(0, b);
	}

	private readMemI32(mem: X87MemAccess): number {
		const b = mem.readBytes(0, 4);
		return new DataView(b.buffer, b.byteOffset, 4).getInt32(0, true);
	}

	private readMemI64(mem: X87MemAccess): bigint {
		const b = mem.readBytes(0, 8);
		return new DataView(b.buffer, b.byteOffset, 8).getBigInt64(0, true);
	}

	private storeInt16(mem: X87MemAccess, val: number, truncate: boolean): void {
		const r = truncate ? Math.trunc(val) : roundWithControl(val, this.cw);
		const b = new Uint8Array(2);
		const v = new DataView(b.buffer);
		if (!Number.isFinite(r) || r < MIN_I16 || r > MAX_I16) {
			this.sw |= X87_SW_IE;
			v.setInt16(0, -32768, true);
		} else {
			v.setInt16(0, r, true);
		}
		mem.writeBytes(0, b);
	}

	private storeInt32(mem: X87MemAccess, val: number, truncate: boolean): void {
		const r = truncate ? Math.trunc(val) : roundWithControl(val, this.cw);
		const b = new Uint8Array(4);
		const v = new DataView(b.buffer);
		if (!Number.isFinite(r) || r < MIN_I32 || r > MAX_I32) {
			this.sw |= X87_SW_IE;
			v.setInt32(0, -2147483648, true);
		} else {
			v.setInt32(0, r, true);
		}
		mem.writeBytes(0, b);
	}

	private storeInt64(mem: X87MemAccess, val: number, truncate: boolean): void {
		const r = truncate ? Math.trunc(val) : roundWithControl(val, this.cw);
		const b = new Uint8Array(8);
		const v = new DataView(b.buffer);
		if (!Number.isFinite(r) || r < -TWO_POW_63 || r >= TWO_POW_63) {
			this.sw |= X87_SW_IE;
			v.setBigInt64(0, MIN_I64_BI, true);
		} else {
			const bi = BigInt(r);
			if (bi < MIN_I64_BI || bi > MAX_I64_BI) {
				this.sw |= X87_SW_IE;
				v.setBigInt64(0, MIN_I64_BI, true);
			} else {
				v.setBigInt64(0, bi, true);
			}
		}
		mem.writeBytes(0, b);
	}

	private saveEnv(mem: X87MemAccess, is32Bit: boolean, isProtected: boolean): number {
		const swVal = this.getStatusWord();
		if (is32Bit) {
			const buf = new Uint8Array(28);
			const v = new DataView(buf.buffer);
			v.setUint16(0, this.cw, true);
			v.setUint16(2, 0xFFFF, true);
			v.setUint16(4, swVal, true);
			v.setUint16(6, 0xFFFF, true);
			v.setUint16(8, this.tw, true);
			v.setUint16(10, 0xFFFF, true);
			if (isProtected) {
				v.setUint32(12, Number(this.fip & 0xFFFFFFFFn), true);
				v.setUint16(16, this.fcs & 0xFFFF, true);
				v.setUint16(18, this.fop & 0x07FF, true);
				v.setUint32(20, Number(this.fdp & 0xFFFFFFFFn), true);
				v.setUint16(24, this.fds & 0xFFFF, true);
				v.setUint16(26, 0xFFFF, true);
			} else {
				const fip20 = Number(this.fip & 0xFFFFFn);
				const fdp20 = Number(this.fdp & 0xFFFFFn);
				v.setUint16(12, fip20 & 0xFFFF, true);
				v.setUint16(14, 0, true);
				v.setUint16(16, ((fip20 >>> 4) & 0xF000) | (this.fop & 0x07FF), true);
				v.setUint16(18, 0, true);
				v.setUint16(20, fdp20 & 0xFFFF, true);
				v.setUint16(22, 0, true);
				v.setUint16(24, (fdp20 >>> 4) & 0xF000, true);
				v.setUint16(26, 0, true);
			}
			mem.writeBytes(0, buf);
			return 28;
		}
		const buf = new Uint8Array(14);
		const v = new DataView(buf.buffer);
		v.setUint16(0, this.cw, true);
		v.setUint16(2, swVal, true);
		v.setUint16(4, this.tw, true);
		if (isProtected) {
			v.setUint16(6, Number(this.fip & 0xFFFFn), true);
			v.setUint16(8, this.fcs & 0xFFFF, true);
			v.setUint16(10, Number(this.fdp & 0xFFFFn), true);
			v.setUint16(12, this.fds & 0xFFFF, true);
		} else {
			const fip20 = Number(this.fip & 0xFFFFFn);
			const fdp20 = Number(this.fdp & 0xFFFFFn);
			v.setUint16(6, fip20 & 0xFFFF, true);
			v.setUint16(8, ((fip20 >>> 4) & 0xF000) | (this.fop & 0x07FF), true);
			v.setUint16(10, fdp20 & 0xFFFF, true);
			v.setUint16(12, (fdp20 >>> 4) & 0xF000, true);
		}
		mem.writeBytes(0, buf);
		return 14;
	}

	private loadEnv(mem: X87MemAccess, is32Bit: boolean, isProtected: boolean): number {
		if (is32Bit) {
			const b = mem.readBytes(0, 28);
			const v = new DataView(b.buffer, b.byteOffset, 28);
			this.cw = v.getUint16(0, true);
			this.setStatusWord(v.getUint16(4, true));
			this.tw = v.getUint16(8, true);
			if (isProtected) {
				this.fip = BigInt(v.getUint32(12, true));
				this.fcs = v.getUint16(16, true);
				this.fop = v.getUint16(18, true) & 0x07FF;
				this.fdp = BigInt(v.getUint32(20, true));
				this.fds = v.getUint16(24, true);
			} else {
				const loIp = v.getUint16(12, true);
				const hiIpOp = v.getUint16(16, true);
				this.fip = BigInt(((hiIpOp & 0xF000) << 4) | loIp);
				this.fop = hiIpOp & 0x07FF;
				const loDp = v.getUint16(20, true);
				const hiDp = v.getUint16(24, true);
				this.fdp = BigInt(((hiDp & 0xF000) << 4) | loDp);
			}
			return 28;
		}
		const b = mem.readBytes(0, 14);
		const v = new DataView(b.buffer, b.byteOffset, 14);
		this.cw = v.getUint16(0, true);
		this.setStatusWord(v.getUint16(2, true));
		this.tw = v.getUint16(4, true);
		if (isProtected) {
			this.fip = BigInt(v.getUint16(6, true));
			this.fcs = v.getUint16(8, true);
			this.fdp = BigInt(v.getUint16(10, true));
			this.fds = v.getUint16(12, true);
		} else {
			const loIp = v.getUint16(6, true);
			const hiIpOp = v.getUint16(8, true);
			this.fip = BigInt(((hiIpOp & 0xF000) << 4) | loIp);
			this.fop = hiIpOp & 0x07FF;
			const loDp = v.getUint16(10, true);
			const hiDp = v.getUint16(12, true);
			this.fdp = BigInt(((hiDp & 0xF000) << 4) | loDp);
		}
		return 14;
	}

	private doFprem(ieee: boolean): void {
		const a = this.getSt(0);
		const b = this.getSt(1);
		if (Number.isNaN(a) || Number.isNaN(b) || !Number.isFinite(a) || b === 0) {
			this.sw |= X87_SW_IE;
			this.setSt(0, NaN);
			this.sw &= ~X87_SW_C2;
			return;
		}
		if (!Number.isFinite(b)) {
			this.setConditionCodes(false, false, false, false);
			return;
		}
		const ratio = a / b;
		let q: number;
		if (ieee) {
			// Round to nearest even.
			const f = Math.floor(ratio);
			const diff = ratio - f;
			if (diff > 0.5) q = f + 1;
			else if (diff < 0.5) q = f;
			else q = (f % 2 === 0) ? f : f + 1;
		} else {
			q = Math.trunc(ratio);
		}
		let rem = a - q * b;
		if (rem === 0) {
			// Preserve sign of dividend ST(0) when remainder is zero.
			rem = isNegativeZeroOrNeg(a) ? -0 : 0;
		}
		this.setSt(0, rem);
		const qAbs = Math.abs(q);
		const qLow = Number(BigInt(Math.trunc(qAbs)) & 7n);
		// C0 = Q[2], C3 = Q[1], C1 = Q[0], C2 = 0 (complete reduction).
		this.setConditionCodes((qLow & 2) !== 0, false, (qLow & 1) !== 0, (qLow & 4) !== 0);
	}

	private doFxam(): void {
		const p = this.top;
		const tag = this.getTag(p);
		if (tag === X87_TAG_EMPTY) {
			this.setConditionCodes(true, false, false, true);
			return;
		}
		const val = this.st[p];
		const neg = isNegativeZeroOrNeg(val);
		if (Number.isNaN(val)) {
			this.setConditionCodes(false, false, neg, true);
		} else if (!Number.isFinite(val)) {
			this.setConditionCodes(false, true, neg, true);
		} else if (val === 0) {
			this.setConditionCodes(true, false, neg, false);
		} else if (isSubnormal64(val)) {
			this.setConditionCodes(true, true, neg, false);
		} else {
			this.setConditionCodes(false, true, neg, false);
		}
	}

	private doFxtract(): void {
		const val = this.getSt(0);
		if (Number.isNaN(val)) {
			this.setSt(0, NaN);
			this.push(NaN);
			return;
		}
		if (val === 0) {
			this.sw |= X87_SW_ZE;
			const signZero = isNegativeZeroOrNeg(val) ? -0 : 0;
			this.setSt(0, -Infinity);
			this.push(signZero);
			return;
		}
		if (!Number.isFinite(val)) {
			this.setSt(0, Infinity);
			this.push(val);
			return;
		}
		const bits = float64ToBits(val);
		const signBit = bits & 0x8000000000000000n;
		let exp = Number((bits >> 52n) & 0x7FFn) - 1023;
		let frac = bits & 0x000FFFFFFFFFFFFFn;
		if (exp === -1023) {
			// Subnormal float64: normalize significand into [1, 2).
			exp = -1022;
			while ((frac & 0x0010000000000000n) === 0n) {
				frac <<= 1n;
				exp--;
			}
			frac &= 0x000FFFFFFFFFFFFFn;
		}
		const sig = bitsToFloat64(signBit | (1023n << 52n) | frac);
		this.setSt(0, exp);
		this.push(sig);
	}

	private doFcmov(i: number, cond: boolean): void {
		if (cond) {
			this.setSt(0, this.getSt(i));
		}
	}

	private recordLastOp(opcode: number, modrm: number, ctx?: X87ExecContext): void {
		// Control instructions (FNINIT, FNCLEX, FLDCW, FNSTCW, FNSTSW, FNSTENV, FLDENV, FNSAVE, FRSTOR)
		// do not update FIP/FDP/FOP per Intel SDM.
		this.fop = ((opcode & 7) << 8) | (modrm & 0xFF);
		if (ctx?.ip !== undefined) this.fip = BigInt(ctx.ip);
		if (ctx?.dp !== undefined) this.fdp = BigInt(ctx.dp);
		if (ctx?.cs !== undefined) this.fcs = ctx.cs & 0xFFFF;
		if (ctx?.ds !== undefined) this.fds = ctx.ds & 0xFFFF;
	}

	/**
	 * Execute a single x87 FPU instruction (escape opcodes 0xD8-0xDF).
	 * `modrm` is the raw ModRM byte decoded by the host CPU.
	 * When `(modrm >>> 6) !== 3`, `ctx.mem` must provide memory access at the effective address.
	 */
	public execX87(opcode: number, modrm: number, ctx: X87ExecContext = {}): X87ExecResult {
		this.inMmxMode = false;
		const mod = (modrm >>> 6) & 3;
		const reg = (modrm >>> 3) & 7;
		const rm = modrm & 7;
		const isMem = mod !== 3;
		const mem = ctx.mem;
		const is32Bit = ctx.is32Bit ?? true;
		const isProtected = ctx.isProtected ?? true;
		const eflags = ctx.eflags ?? 0;

		const requireMem = (): X87MemAccess => {
			if (!mem) {
				throw new Error(`x87 opcode 0x${opcode.toString(16)} /${reg} requires memory access`);
			}
			return mem;
		};

		switch (opcode) {
			case 0xD8: {
				this.recordLastOp(opcode, modrm, ctx);
				const src = isMem ? this.readMemF32(requireMem()) : this.getSt(rm);
				const st0 = this.getSt(0);
				switch (reg) {
					case 0: this.setSt(0, st0 + src); break;
					case 1: this.setSt(0, st0 * src); break;
					case 2: this.compareToSw(st0, src, true); break;
					case 3: this.compareToSw(st0, src, true); this.pop(); break;
					case 4: this.setSt(0, st0 - src); break;
					case 5: this.setSt(0, src - st0); break;
					case 6:
						if (src === 0 && st0 !== 0 && Number.isFinite(st0)) this.sw |= X87_SW_ZE;
						this.setSt(0, st0 / src);
						break;
					case 7:
						if (st0 === 0 && src !== 0 && Number.isFinite(src)) this.sw |= X87_SW_ZE;
						this.setSt(0, src / st0);
						break;
				}
				return {};
			}

			case 0xD9: {
				if (isMem) {
					const m = requireMem();
					switch (reg) {
						case 0: // FLD m32fp
							this.recordLastOp(opcode, modrm, ctx);
							this.push(this.readMemF32(m));
							break;
						case 2: // FST m32fp
							this.recordLastOp(opcode, modrm, ctx);
							this.writeMemF32(m, this.getSt(0));
							break;
						case 3: // FSTP m32fp
							this.recordLastOp(opcode, modrm, ctx);
							this.writeMemF32(m, this.pop());
							break;
						case 4: // FLDENV
							this.loadEnv(m, is32Bit, isProtected);
							break;
						case 5: // FLDCW
							this.cw = this.readMemU16(m);
							break;
						case 6: // FNSTENV
							this.saveEnv(m, is32Bit, isProtected);
							// FNSTENV masks all exceptions in CW after saving per Intel SDM.
							this.cw |= 0x003F;
							break;
						case 7: // FNSTCW
							this.writeMemU16(m, this.cw);
							break;
					}
					return {};
				}

				this.recordLastOp(opcode, modrm, ctx);
				if (reg === 0) {
					// FLD ST(i)
					const v = this.getSt(rm);
					this.push(v);
					return {};
				}
				if (reg === 1) {
					// FXCH ST(i)
					const p0 = this.physIndex(0);
					const pi = this.physIndex(rm);
					const tmpVal = this.st[p0];
					const tmpTag = this.getTag(p0);
					this.st[p0] = this.st[pi];
					this.setTag(p0, this.getTag(pi));
					this.st[pi] = tmpVal;
					this.setTag(pi, tmpTag);
					this.sw &= ~X87_SW_C1;
					return {};
				}

				switch (modrm) {
					case 0xD0: // FNOP
						break;
					case 0xE0: // FCHS
						this.setSt(0, -this.getSt(0));
						this.sw &= ~X87_SW_C1;
						break;
					case 0xE1: // FABS
						this.setSt(0, Math.abs(this.getSt(0)));
						this.sw &= ~X87_SW_C1;
						break;
					case 0xE4: // FTST
						this.compareToSw(this.getSt(0), 0.0, true);
						break;
					case 0xE5: // FXAM
						this.doFxam();
						break;
					case 0xE8: // FLD1
						this.push(1.0);
						break;
					case 0xE9: // FLDL2T
						this.push(Math.LOG2E * Math.LN10);
						break;
					case 0xEA: // FLDL2E
						this.push(Math.LOG2E);
						break;
					case 0xEB: // FLDPI
						this.push(Math.PI);
						break;
					case 0xEC: // FLDLG2
						this.push(Math.LOG10E * Math.LN2);
						break;
					case 0xED: // FLDLN2
						this.push(Math.LN2);
						break;
					case 0xEE: // FLDZ
						this.push(0.0);
						break;
					case 0xF0: // F2XM1: 2^ST(0) - 1
						this.setSt(0, Math.expm1(this.getSt(0) * Math.LN2));
						break;
					case 0xF1: { // FYL2X: ST(1) = ST(1) * log2(ST(0)), pop
						const x = this.pop();
						const y = this.getSt(0);
						this.setSt(0, y * Math.log2(x));
						break;
					}
					case 0xF2: { // FPTAN
						const x = this.getSt(0);
						if (!Number.isFinite(x) || Math.abs(x) >= TWO_POW_63) {
							this.sw |= X87_SW_C2;
						} else {
							this.sw &= ~X87_SW_C2;
							this.setSt(0, Math.tan(x));
							this.push(1.0);
						}
						break;
					}
					case 0xF3: { // FPATAN: ST(1) = atan2(ST(1), ST(0)), pop
						const x = this.pop();
						const y = this.getSt(0);
						this.setSt(0, Math.atan2(y, x));
						break;
					}
					case 0xF4: // FXTRACT
						this.doFxtract();
						break;
					case 0xF5: // FPREM1
						this.doFprem(true);
						break;
					case 0xF6: // FDECSTP
						this.top = (this.top - 1) & 7;
						this.syncSwTop();
						this.sw &= ~X87_SW_C1;
						break;
					case 0xF7: // FINCSTP
						this.top = (this.top + 1) & 7;
						this.syncSwTop();
						this.sw &= ~X87_SW_C1;
						break;
					case 0xF8: // FPREM
						this.doFprem(false);
						break;
					case 0xF9: { // FYL2XP1: ST(1) = ST(1) * log2(ST(0) + 1), pop
						const x = this.pop();
						const y = this.getSt(0);
						this.setSt(0, y * (Math.log1p(x) / Math.LN2));
						break;
					}
					case 0xFA: { // FSQRT
						const x = this.getSt(0);
						if (x < 0) this.sw |= X87_SW_IE;
						this.setSt(0, Math.sqrt(x));
						break;
					}
					case 0xFB: { // FSINCOS
						const x = this.getSt(0);
						if (!Number.isFinite(x) || Math.abs(x) >= TWO_POW_63) {
							this.sw |= X87_SW_C2;
						} else {
							this.sw &= ~X87_SW_C2;
							this.setSt(0, Math.sin(x));
							this.push(Math.cos(x));
						}
						break;
					}
					case 0xFC: // FRNDINT
						this.setSt(0, roundWithControl(this.getSt(0), this.cw));
						break;
					case 0xFD: { // FSCALE: ST(0) = ST(0) * 2^trunc(ST(1))
						const st0 = this.getSt(0);
						const st1 = this.getSt(1);
						if (Number.isNaN(st0) || Number.isNaN(st1)) {
							this.setSt(0, NaN);
						} else if (st1 === -Infinity) {
							this.setSt(0, st0 === 0 ? st0 : (isNegativeZeroOrNeg(st0) ? -0 : 0));
						} else if (st1 === Infinity) {
							this.setSt(0, st0 === 0 ? NaN : (st0 > 0 ? Infinity : -Infinity));
						} else {
							this.setSt(0, st0 * Math.pow(2, Math.trunc(st1)));
						}
						break;
					}
					case 0xFE: { // FSIN
						const x = this.getSt(0);
						if (!Number.isFinite(x) || Math.abs(x) >= TWO_POW_63) {
							this.sw |= X87_SW_C2;
						} else {
							this.sw &= ~X87_SW_C2;
							this.setSt(0, Math.sin(x));
						}
						break;
					}
					case 0xFF: { // FCOS
						const x = this.getSt(0);
						if (!Number.isFinite(x) || Math.abs(x) >= TWO_POW_63) {
							this.sw |= X87_SW_C2;
						} else {
							this.sw &= ~X87_SW_C2;
							this.setSt(0, Math.cos(x));
						}
						break;
					}
					default:
						if (reg === 3) {
							// Undocumented FSTP ST(i) alias (0xD9 D8..DF)
							this.setSt(rm, this.getSt(0));
							this.pop();
						}
						break;
				}
				return {};
			}

			case 0xDA: {
				this.recordLastOp(opcode, modrm, ctx);
				if (isMem) {
					const src = this.readMemI32(requireMem());
					const st0 = this.getSt(0);
					switch (reg) {
						case 0: this.setSt(0, st0 + src); break;
						case 1: this.setSt(0, st0 * src); break;
						case 2: this.compareToSw(st0, src, true); break;
						case 3: this.compareToSw(st0, src, true); this.pop(); break;
						case 4: this.setSt(0, st0 - src); break;
						case 5: this.setSt(0, src - st0); break;
						case 6:
							if (src === 0 && st0 !== 0) this.sw |= X87_SW_ZE;
							this.setSt(0, st0 / src);
							break;
						case 7:
							if (st0 === 0 && src !== 0) this.sw |= X87_SW_ZE;
							this.setSt(0, src / st0);
							break;
					}
					return {};
				}

				const cf = (eflags & EFLAGS_CF) !== 0;
				const pf = (eflags & EFLAGS_PF) !== 0;
				const zf = (eflags & EFLAGS_ZF) !== 0;
				switch (reg) {
					case 0: this.doFcmov(rm, cf); break;            // FCMOVB
					case 1: this.doFcmov(rm, zf); break;            // FCMOVE
					case 2: this.doFcmov(rm, cf || zf); break;      // FCMOVBE
					case 3: this.doFcmov(rm, pf); break;            // FCMOVU
					case 5:
						if (modrm === 0xE9) {
							// FUCOMPP
							this.compareToSw(this.getSt(0), this.getSt(1), false);
							this.pop();
							this.pop();
						}
						break;
				}
				return {};
			}

			case 0xDB: {
				if (isMem) {
					this.recordLastOp(opcode, modrm, ctx);
					const m = requireMem();
					switch (reg) {
						case 0: // FILD m32int
							this.push(this.readMemI32(m));
							break;
						case 1: // FISTTP m32int (SSE3)
							this.storeInt32(m, this.pop(), true);
							break;
						case 2: // FIST m32int
							this.storeInt32(m, this.getSt(0), false);
							break;
						case 3: // FISTP m32int
							this.storeInt32(m, this.pop(), false);
							break;
						case 5: // FLD m80fp
							this.push(readFloat80(m.readBytes(0, 10), 0));
							break;
						case 7: // FSTP m80fp
							m.writeBytes(0, writeFloat80(this.pop()));
							break;
					}
					return {};
				}

				if (modrm === 0xE2) {
					// FNCLEX / FCLEX
					this.fnclex();
					return {};
				}
				if (modrm === 0xE3) {
					// FNINIT / FINIT
					this.fninit();
					return {};
				}

				this.recordLastOp(opcode, modrm, ctx);
				const cf = (eflags & EFLAGS_CF) !== 0;
				const pf = (eflags & EFLAGS_PF) !== 0;
				const zf = (eflags & EFLAGS_ZF) !== 0;
				switch (reg) {
					case 0: this.doFcmov(rm, !cf); break;            // FCMOVNB
					case 1: this.doFcmov(rm, !zf); break;            // FCMOVNE
					case 2: this.doFcmov(rm, !cf && !zf); break;     // FCMOVNBE
					case 3: this.doFcmov(rm, !pf); break;            // FCMOVNU
					case 5: { // FUCOMI ST(0), ST(i)
						const flags = this.compareToFlags(this.getSt(0), this.getSt(rm), false);
						ctx.setFlags?.(flags);
						return { flags };
					}
					case 6: { // FCOMI ST(0), ST(i)
						const flags = this.compareToFlags(this.getSt(0), this.getSt(rm), true);
						ctx.setFlags?.(flags);
						return { flags };
					}
				}
				return {};
			}

			case 0xDC: {
				this.recordLastOp(opcode, modrm, ctx);
				if (isMem) {
					const src = this.readMemF64(requireMem());
					const st0 = this.getSt(0);
					switch (reg) {
						case 0: this.setSt(0, st0 + src); break;
						case 1: this.setSt(0, st0 * src); break;
						case 2: this.compareToSw(st0, src, true); break;
						case 3: this.compareToSw(st0, src, true); this.pop(); break;
						case 4: this.setSt(0, st0 - src); break;
						case 5: this.setSt(0, src - st0); break;
						case 6:
							if (src === 0 && st0 !== 0) this.sw |= X87_SW_ZE;
							this.setSt(0, st0 / src);
							break;
						case 7:
							if (st0 === 0 && src !== 0) this.sw |= X87_SW_ZE;
							this.setSt(0, src / st0);
							break;
					}
					return {};
				}

				const st0 = this.getSt(0);
				const sti = this.getSt(rm);
				// Note: in 0xDC register form, /4 is FSUBR, /5 is FSUB, /6 is FDIVR, /7 is FDIV.
				switch (reg) {
					case 0: this.setSt(rm, sti + st0); break;
					case 1: this.setSt(rm, sti * st0); break;
					case 4: this.setSt(rm, st0 - sti); break;
					case 5: this.setSt(rm, sti - st0); break;
					case 6:
						if (sti === 0 && st0 !== 0) this.sw |= X87_SW_ZE;
						this.setSt(rm, st0 / sti);
						break;
					case 7:
						if (st0 === 0 && sti !== 0) this.sw |= X87_SW_ZE;
						this.setSt(rm, sti / st0);
						break;
				}
				return {};
			}

			case 0xDD: {
				if (isMem) {
					const m = requireMem();
					switch (reg) {
						case 0: // FLD m64fp
							this.recordLastOp(opcode, modrm, ctx);
							this.push(this.readMemF64(m));
							break;
						case 1: // FISTTP m64int (SSE3)
							this.recordLastOp(opcode, modrm, ctx);
							this.storeInt64(m, this.pop(), true);
							break;
						case 2: // FST m64fp
							this.recordLastOp(opcode, modrm, ctx);
							this.writeMemF64(m, this.getSt(0));
							break;
						case 3: // FSTP m64fp
							this.recordLastOp(opcode, modrm, ctx);
							this.writeMemF64(m, this.pop());
							break;
						case 4: { // FRSTOR m94/108byte
							const envLen = this.loadEnv(m, is32Bit, isProtected);
							const regs = m.readBytes(envLen, 80);
							for (let i = 0; i < 8; i++) {
								this.st[(this.top + i) & 7] = readFloat80(regs, i * 10);
							}
							break;
						}
						case 6: { // FNSAVE m94/108byte
							const envLen = this.saveEnv(m, is32Bit, isProtected);
							const regs = new Uint8Array(80);
							for (let i = 0; i < 8; i++) {
								writeFloat80(this.st[(this.top + i) & 7], regs, i * 10);
							}
							m.writeBytes(envLen, regs);
							this.fninit();
							break;
						}
						case 7: // FNSTSW m2byte
							this.writeMemU16(m, this.getStatusWord());
							break;
					}
					return {};
				}

				this.recordLastOp(opcode, modrm, ctx);
				switch (reg) {
					case 0: // FFREE ST(i)
						this.setTag(this.physIndex(rm), X87_TAG_EMPTY);
						break;
					case 2: // FST ST(i)
						this.setSt(rm, this.getSt(0));
						break;
					case 3: // FSTP ST(i)
						this.setSt(rm, this.getSt(0));
						this.pop();
						break;
					case 4: // FUCOM ST(i)
						this.compareToSw(this.getSt(0), this.getSt(rm), false);
						break;
					case 5: // FUCOMP ST(i)
						this.compareToSw(this.getSt(0), this.getSt(rm), false);
						this.pop();
						break;
				}
				return {};
			}

			case 0xDE: {
				this.recordLastOp(opcode, modrm, ctx);
				if (isMem) {
					const src = this.readMemI16(requireMem());
					const st0 = this.getSt(0);
					switch (reg) {
						case 0: this.setSt(0, st0 + src); break;
						case 1: this.setSt(0, st0 * src); break;
						case 2: this.compareToSw(st0, src, true); break;
						case 3: this.compareToSw(st0, src, true); this.pop(); break;
						case 4: this.setSt(0, st0 - src); break;
						case 5: this.setSt(0, src - st0); break;
						case 6:
							if (src === 0 && st0 !== 0) this.sw |= X87_SW_ZE;
							this.setSt(0, st0 / src);
							break;
						case 7:
							if (st0 === 0 && src !== 0) this.sw |= X87_SW_ZE;
							this.setSt(0, src / st0);
							break;
					}
					return {};
				}

				if (modrm === 0xD9) {
					// FCOMPP
					this.compareToSw(this.getSt(0), this.getSt(1), true);
					this.pop();
					this.pop();
					return {};
				}

				const st0 = this.getSt(0);
				const sti = this.getSt(rm);
				// Note: in 0xDE register form, /4 is FSUBRP, /5 is FSUBP, /6 is FDIVRP, /7 is FDIVP.
				switch (reg) {
					case 0: this.setSt(rm, sti + st0); this.pop(); break;
					case 1: this.setSt(rm, sti * st0); this.pop(); break;
					case 4: this.setSt(rm, st0 - sti); this.pop(); break;
					case 5: this.setSt(rm, sti - st0); this.pop(); break;
					case 6:
						if (sti === 0 && st0 !== 0) this.sw |= X87_SW_ZE;
						this.setSt(rm, st0 / sti);
						this.pop();
						break;
					case 7:
						if (st0 === 0 && sti !== 0) this.sw |= X87_SW_ZE;
						this.setSt(rm, sti / st0);
						this.pop();
						break;
				}
				return {};
			}

			case 0xDF: {
				if (isMem) {
					this.recordLastOp(opcode, modrm, ctx);
					const m = requireMem();
					switch (reg) {
						case 0: // FILD m16int
							this.push(this.readMemI16(m));
							break;
						case 1: // FISTTP m16int (SSE3)
							this.storeInt16(m, this.pop(), true);
							break;
						case 2: // FIST m16int
							this.storeInt16(m, this.getSt(0), false);
							break;
						case 3: // FISTP m16int
							this.storeInt16(m, this.pop(), false);
							break;
						case 4: // FBLD m80bcd
							this.push(readBcd80(m.readBytes(0, 10), 0));
							break;
						case 5: // FILD m64int
							this.push(Number(this.readMemI64(m)));
							break;
						case 6: { // FBSTP m80bcd
							const out = new Uint8Array(10);
							const ok = writeBcd80(this.pop(), this.cw, out, 0);
							if (!ok) this.sw |= X87_SW_IE;
							m.writeBytes(0, out);
							break;
						}
						case 7: // FISTP m64int
							this.storeInt64(m, this.pop(), false);
							break;
					}
					return {};
				}

				if (modrm === 0xE0) {
					// FNSTSW AX / FSTSW AX
					const ax = this.getStatusWord();
					ctx.setAx?.(ax);
					return { ax };
				}

				this.recordLastOp(opcode, modrm, ctx);
				switch (reg) {
					case 0: // FFREEP ST(i)
						this.setTag(this.physIndex(rm), X87_TAG_EMPTY);
						this.pop();
						break;
					case 5: { // FUCOMIP ST(0), ST(i)
						const flags = this.compareToFlags(this.getSt(0), this.getSt(rm), false);
						this.pop();
						ctx.setFlags?.(flags);
						return { flags };
					}
					case 6: { // FCOMIP ST(0), ST(i)
						const flags = this.compareToFlags(this.getSt(0), this.getSt(rm), true);
						this.pop();
						ctx.setFlags?.(flags);
						return { flags };
					}
				}
				return {};
			}

			default:
				throw new Error(`Invalid x87 escape opcode 0x${opcode.toString(16)}`);
		}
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
