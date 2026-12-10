// Self-contained x86/x86-64 SIMD unit (SSE, SSE2, SSE3, SSSE3, SSE4.1, SSE4.2)
// plus scalar modern ISA helpers (POPCNT, LZCNT, TZCNT, MOVBE, BMI1, BMI2, RDRAND).

export type MemWriteFn<A extends number | bigint = number> = (addr: A, val: number) => void;
export type MemReadFn<A extends number | bigint = number> = (addr: A) => number;

export interface SimdCompareFlags {
	zf: boolean;
	pf: boolean;
	cf: boolean;
}

export interface PtestFlags {
	zf: boolean;
	cf: boolean;
}

export interface PcmpStrFlags {
	cf: boolean;
	zf: boolean;
	sf: boolean;
	of: boolean;
	af: boolean;
	pf: boolean;
}

export interface PcmpStrIndexResult extends PcmpStrFlags {
	ecx: number;
}

export interface XgetbvResult {
	eax: number;
	edx: number;
}

export interface RdrandResult32 {
	value: number;
	cf: boolean;
}

export interface RdrandResult64 {
	value: bigint;
	cf: boolean;
}

const MASK32_BIG = 0xFFFFFFFFn;
const MASK64_BIG = 0xFFFFFFFFFFFFFFFFn;
const SIGN64_BIG = 0x8000000000000000n;
const INT32_MIN_VAL = -2147483648;
const INT32_MAX_VAL = 2147483647;
const INT64_MIN_F64 = -9223372036854775808.0;
const INT64_MAX_EXCL_F64 = 9223372036854775808.0;

// XCR0 valid bits: bit 0 = x87, bit 1 = SSE, bit 2 = AVX.
export const XCR0_X87 = 1n;
export const XCR0_SSE = 2n;
export const XCR0_AVX = 4n;
export const XCR0_SUPPORTED_MASK = XCR0_X87 | XCR0_SSE | XCR0_AVX;

export const MXCSR_DEFAULT = 0x1F80;
export const MXCSR_MASK_DEFAULT = 0xFFFF;

// Reflected Castagnoli polynomial (0x1EDC6F41 reversed) for SSE4.2 CRC32.
const CRC32C_POLY_REV = 0x82F63B78;
const CRC32C_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let bit = 0; bit < 8; bit++) {
		c = (c & 1) !== 0 ? ((c >>> 1) ^ CRC32C_POLY_REV) >>> 0 : (c >>> 1);
	}
	CRC32C_TABLE[i] = c;
}

function roundNearestEven(x: number): number {
	if (!Number.isFinite(x)) return x;
	const f = Math.floor(x);
	const diff = x - f;
	let res: number;
	if (diff > 0.5) res = f + 1;
	else if (diff < 0.5) res = f;
	else res = (f % 2 === 0) ? f : f + 1;
	if (res === 0 && x < 0) return -0;
	return res;
}

function roundByMode(x: number, mode: number): number {
	if (!Number.isFinite(x)) return x;
	switch (mode & 3) {
		case 0: return roundNearestEven(x);
		case 1: return Math.floor(x);
		case 2: return Math.ceil(x);
		case 3: return Math.trunc(x);
		default: return roundNearestEven(x);
	}
}

function floatToInt32(x: number, mode: number): number {
	const r = roundByMode(x, mode);
	if (!Number.isFinite(r) || r < INT32_MIN_VAL || r > INT32_MAX_VAL) {
		return INT32_MIN_VAL;
	}
	return r | 0;
}

function floatToInt64Bits(x: number, mode: number): bigint {
	const r = roundByMode(x, mode);
	if (!Number.isFinite(r) || r < INT64_MIN_F64 || r >= INT64_MAX_EXCL_F64) {
		return SIGN64_BIG;
	}
	return BigInt.asUintN(64, BigInt(r));
}

function satI8(v: number): number {
	if (v < -128) return -128;
	if (v > 127) return 127;
	return v;
}

function satU8(v: number): number {
	if (v < 0) return 0;
	if (v > 255) return 255;
	return v;
}

function satI16(v: number): number {
	if (v < -32768) return -32768;
	if (v > 32767) return 32767;
	return v;
}

function satU16(v: number): number {
	if (v < 0) return 0;
	if (v > 65535) return 65535;
	return v;
}

function fpComparePred(a: number, b: number, pred: number): boolean {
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

export type XmmSource = number | Uint8Array;

export class SimdUnit {
	readonly xmmBuffer: ArrayBuffer;
	readonly xmmBytes: Uint8Array;
	readonly xmmU8: Uint8Array;
	readonly xmmI8: Int8Array;
	readonly xmmU16: Uint16Array;
	readonly xmmI16: Int16Array;
	readonly xmmU32: Uint32Array;
	readonly xmmI32: Int32Array;
	readonly xmmF32: Float32Array;
	readonly xmmF64: Float64Array;
	readonly xmmI64: BigInt64Array;
	readonly xmmU64: BigUint64Array;
	readonly xmmView: DataView;

	readonly mmBuffer: ArrayBuffer;
	readonly mmBytes: Uint8Array;
	readonly mmU8: Uint8Array;
	readonly mmI8: Int8Array;
	readonly mmU16: Uint16Array;
	readonly mmI16: Int16Array;
	readonly mmU32: Uint32Array;
	readonly mmI32: Int32Array;
	readonly mmI64: BigInt64Array;
	readonly mmU64: BigUint64Array;
	readonly mmView: DataView;

	// x87 FPU state mirrored in FXSAVE / FXRSTOR.
	fcw = 0x037F;
	fsw = 0x0000;
	ftw = 0x00;
	fop = 0x0000;
	fip = 0n;
	fcs = 0x0000;
	fdp = 0n;
	fds = 0x0000;
	readonly stBytes = new Uint8Array(128);

	mxcsr = MXCSR_DEFAULT;
	mxcsrMask = MXCSR_MASK_DEFAULT;
	xcr0 = XCR0_X87;

	// Pre-allocated 16-byte scratch buffers avoid per-instruction heap allocations
	// and prevent aliasing bugs when dst === src.
	private readonly srcBuf = new ArrayBuffer(16);
	readonly srcU8 = new Uint8Array(this.srcBuf);
	private readonly srcI8 = new Int8Array(this.srcBuf);
	private readonly srcU16 = new Uint16Array(this.srcBuf);
	private readonly srcI16 = new Int16Array(this.srcBuf);
	private readonly srcU32 = new Uint32Array(this.srcBuf);
	private readonly srcI32 = new Int32Array(this.srcBuf);
	private readonly srcF32 = new Float32Array(this.srcBuf);
	private readonly srcF64 = new Float64Array(this.srcBuf);
	private readonly srcI64 = new BigInt64Array(this.srcBuf);
	private readonly srcU64 = new BigUint64Array(this.srcBuf);

	private readonly tmpBuf = new ArrayBuffer(16);
	private readonly tmpU8 = new Uint8Array(this.tmpBuf);
	private readonly tmpI8 = new Int8Array(this.tmpBuf);
	private readonly tmpU16 = new Uint16Array(this.tmpBuf);
	private readonly tmpI16 = new Int16Array(this.tmpBuf);
	private readonly tmpU32 = new Uint32Array(this.tmpBuf);
	private readonly tmpI32 = new Int32Array(this.tmpBuf);
	private readonly tmpF32 = new Float32Array(this.tmpBuf);
	private readonly tmpF64 = new Float64Array(this.tmpBuf);
	private readonly tmpU64 = new BigUint64Array(this.tmpBuf);

	constructor() {
		this.xmmBuffer = new ArrayBuffer(256);
		this.xmmBytes = new Uint8Array(this.xmmBuffer);
		this.xmmU8 = this.xmmBytes;
		this.xmmI8 = new Int8Array(this.xmmBuffer);
		this.xmmU16 = new Uint16Array(this.xmmBuffer);
		this.xmmI16 = new Int16Array(this.xmmBuffer);
		this.xmmU32 = new Uint32Array(this.xmmBuffer);
		this.xmmI32 = new Int32Array(this.xmmBuffer);
		this.xmmF32 = new Float32Array(this.xmmBuffer);
		this.xmmF64 = new Float64Array(this.xmmBuffer);
		this.xmmI64 = new BigInt64Array(this.xmmBuffer);
		this.xmmU64 = new BigUint64Array(this.xmmBuffer);
		this.xmmView = new DataView(this.xmmBuffer);

		this.mmBuffer = new ArrayBuffer(64);
		this.mmBytes = new Uint8Array(this.mmBuffer);
		this.mmU8 = this.mmBytes;
		this.mmI8 = new Int8Array(this.mmBuffer);
		this.mmU16 = new Uint16Array(this.mmBuffer);
		this.mmI16 = new Int16Array(this.mmBuffer);
		this.mmU32 = new Uint32Array(this.mmBuffer);
		this.mmI32 = new Int32Array(this.mmBuffer);
		this.mmI64 = new BigInt64Array(this.mmBuffer);
		this.mmU64 = new BigUint64Array(this.mmBuffer);
		this.mmView = new DataView(this.mmBuffer);
	}

	reset(): void {
		this.xmmBytes.fill(0);
		this.mmBytes.fill(0);
		this.stBytes.fill(0);
		this.fcw = 0x037F;
		this.fsw = 0x0000;
		this.ftw = 0x00;
		this.fop = 0x0000;
		this.fip = 0n;
		this.fcs = 0x0000;
		this.fdp = 0n;
		this.fds = 0x0000;
		this.mxcsr = MXCSR_DEFAULT;
		this.mxcsrMask = MXCSR_MASK_DEFAULT;
		this.xcr0 = XCR0_X87;
	}

	// ---- Register accessors ----

	getXmmSlice(reg: number): Uint8Array {
		const off = (reg & 15) << 4;
		return this.xmmBytes.subarray(off, off + 16);
	}

	setSrc128(lo: bigint, hi: bigint): Uint8Array {
		this.srcU64[0] = lo;
		this.srcU64[1] = hi;
		return this.srcU8;
	}

	getXmmU64(reg: number, lane: 0 | 1): bigint {
		return this.xmmU64[((reg & 15) << 1) + lane];
	}

	setXmmU64(reg: number, lane: 0 | 1, val: bigint): void {
		this.xmmU64[((reg & 15) << 1) + lane] = val;
	}

	getXmmU32(reg: number, lane: 0 | 1 | 2 | 3): number {
		return this.xmmU32[((reg & 15) << 2) + lane];
	}

	setXmmU32(reg: number, lane: 0 | 1 | 2 | 3, val: number): void {
		this.xmmU32[((reg & 15) << 2) + lane] = val >>> 0;
	}

	getXmmI32(reg: number, lane: 0 | 1 | 2 | 3): number {
		return this.xmmI32[((reg & 15) << 2) + lane];
	}

	setXmmI32(reg: number, lane: 0 | 1 | 2 | 3, val: number): void {
		this.xmmI32[((reg & 15) << 2) + lane] = val | 0;
	}

	getXmmF32(reg: number, lane: 0 | 1 | 2 | 3): number {
		return this.xmmF32[((reg & 15) << 2) + lane];
	}

	setXmmF32(reg: number, lane: 0 | 1 | 2 | 3, val: number): void {
		this.xmmF32[((reg & 15) << 2) + lane] = val;
	}

	getXmmF64(reg: number, lane: 0 | 1): number {
		return this.xmmF64[((reg & 15) << 1) + lane];
	}

	setXmmF64(reg: number, lane: 0 | 1, val: number): void {
		this.xmmF64[((reg & 15) << 1) + lane] = val;
	}

	private getRoundingMode(): number {
		return (this.mxcsr >>> 13) & 3;
	}

	private loadSrc(src: XmmSource): void {
		if (typeof src === 'number') {
			const o = (src & 15) << 2;
			this.srcU32[0] = this.xmmU32[o];
			this.srcU32[1] = this.xmmU32[o + 1];
			this.srcU32[2] = this.xmmU32[o + 2];
			this.srcU32[3] = this.xmmU32[o + 3];
			return;
		}
		if (src === this.srcU8) return;
		if (src.length >= 16) {
			for (let i = 0; i < 16; i++) this.srcU8[i] = src[i];
		} else {
			this.srcU32[0] = 0;
			this.srcU32[1] = 0;
			this.srcU32[2] = 0;
			this.srcU32[3] = 0;
			for (let i = 0; i < src.length; i++) this.srcU8[i] = src[i];
		}
	}

	private loadSrcScalarF32(src: XmmSource): number {
		if (typeof src === 'number') {
			return this.xmmF32[(src & 15) << 2];
		}
		this.srcU8[0] = src[0];
		this.srcU8[1] = src[1];
		this.srcU8[2] = src[2];
		this.srcU8[3] = src[3];
		return this.srcF32[0];
	}

	private loadSrcScalarF64(src: XmmSource): number {
		if (typeof src === 'number') {
			return this.xmmF64[(src & 15) << 1];
		}
		for (let i = 0; i < 8; i++) this.srcU8[i] = src[i];
		return this.srcF64[0];
	}

	private commitTmp(dst: number): void {
		const o = (dst & 15) << 2;
		this.xmmU32[o] = this.tmpU32[0];
		this.xmmU32[o + 1] = this.tmpU32[1];
		this.xmmU32[o + 2] = this.tmpU32[2];
		this.xmmU32[o + 3] = this.tmpU32[3];
	}

	// ---- FXSAVE / FXRSTOR (exact 512-byte Intel layout) ----

	fxsave<A extends number | bigint = number>(
		writeU8: MemWriteFn<A>,
		writeU16: MemWriteFn<A>,
		writeU32: MemWriteFn<A>,
		addr: A,
		is64Bit: boolean,
	): void {
		const at = (off: number): A =>
			(typeof addr === 'bigint' ? addr + BigInt(off) : (addr as number) + off) as A;

		writeU16(at(0), this.fcw & 0xFFFF);
		writeU16(at(2), this.fsw & 0xFFFF);
		writeU8(at(4), this.ftw & 0xFF);
		writeU8(at(5), 0);
		writeU16(at(6), this.fop & 0xFFFF);

		if (is64Bit) {
			writeU32(at(8), Number(this.fip & MASK32_BIG));
			writeU32(at(12), Number((this.fip >> 32n) & MASK32_BIG));
			writeU32(at(16), Number(this.fdp & MASK32_BIG));
			writeU32(at(20), Number((this.fdp >> 32n) & MASK32_BIG));
		} else {
			writeU32(at(8), Number(this.fip & MASK32_BIG));
			writeU16(at(12), this.fcs & 0xFFFF);
			writeU16(at(14), 0);
			writeU32(at(16), Number(this.fdp & MASK32_BIG));
			writeU16(at(20), this.fds & 0xFFFF);
			writeU16(at(22), 0);
		}

		writeU32(at(24), this.mxcsr >>> 0);
		writeU32(at(28), this.mxcsrMask >>> 0);

		// ST0-ST7 / MM0-MM7 at +32..+159 (8 x 16 bytes)
		for (let i = 0; i < 128; i++) {
			writeU8(at(32 + i), this.stBytes[i]);
		}

		// XMM0-XMM7 (+160..+287) in 32-bit mode, XMM0-XMM15 (+160..+415) in 64-bit mode
		const xmmCount = is64Bit ? 16 : 8;
		for (let r = 0; r < xmmCount; r++) {
			const base = 160 + r * 16;
			const u32Idx = r * 4;
			writeU32(at(base), this.xmmU32[u32Idx]);
			writeU32(at(base + 4), this.xmmU32[u32Idx + 1]);
			writeU32(at(base + 8), this.xmmU32[u32Idx + 2]);
			writeU32(at(base + 12), this.xmmU32[u32Idx + 3]);
		}
		if (!is64Bit) {
			for (let off = 288; off < 416; off += 4) {
				writeU32(at(off), 0);
			}
		}

		// Reserved +416..+511
		for (let off = 416; off < 512; off += 4) {
			writeU32(at(off), 0);
		}
	}

	fxrstor<A extends number | bigint = number>(
		readU8: MemReadFn<A>,
		readU16: MemReadFn<A>,
		readU32: MemReadFn<A>,
		addr: A,
		is64Bit: boolean,
	): void {
		const at = (off: number): A =>
			(typeof addr === 'bigint' ? addr + BigInt(off) : (addr as number) + off) as A;

		this.fcw = readU16(at(0)) & 0xFFFF;
		this.fsw = readU16(at(2)) & 0xFFFF;
		this.ftw = readU8(at(4)) & 0xFF;
		this.fop = readU16(at(6)) & 0xFFFF;

		if (is64Bit) {
			const fipLo = BigInt(readU32(at(8)) >>> 0);
			const fipHi = BigInt(readU32(at(12)) >>> 0);
			this.fip = (fipHi << 32n) | fipLo;
			const fdpLo = BigInt(readU32(at(16)) >>> 0);
			const fdpHi = BigInt(readU32(at(20)) >>> 0);
			this.fdp = (fdpHi << 32n) | fdpLo;
		} else {
			this.fip = BigInt(readU32(at(8)) >>> 0);
			this.fcs = readU16(at(12)) & 0xFFFF;
			this.fdp = BigInt(readU32(at(16)) >>> 0);
			this.fds = readU16(at(20)) & 0xFFFF;
		}

		this.mxcsr = (readU32(at(24)) >>> 0) & this.mxcsrMask;

		// Restore ST0-ST7 and mirror low 8 bytes of each slot into MM0-MM7.
		for (let i = 0; i < 128; i++) {
			this.stBytes[i] = readU8(at(32 + i)) & 0xFF;
		}
		for (let s = 0; s < 8; s++) {
			const stOff = s * 16;
			const mmOff = s * 8;
			for (let b = 0; b < 8; b++) {
				this.mmBytes[mmOff + b] = this.stBytes[stOff + b];
			}
		}

		const xmmCount = is64Bit ? 16 : 8;
		for (let r = 0; r < xmmCount; r++) {
			const base = 160 + r * 16;
			const u32Idx = r * 4;
			this.xmmU32[u32Idx] = readU32(at(base)) >>> 0;
			this.xmmU32[u32Idx + 1] = readU32(at(base + 4)) >>> 0;
			this.xmmU32[u32Idx + 2] = readU32(at(base + 8)) >>> 0;
			this.xmmU32[u32Idx + 3] = readU32(at(base + 12)) >>> 0;
		}
	}

	// ---- XGETBV / XSETBV ----

	xgetbv(ecx: number): XgetbvResult {
		if ((ecx >>> 0) !== 0) {
			throw new RangeError(`Unsupported XCR index ${ecx >>> 0}`);
		}
		return {
			eax: Number(this.xcr0 & MASK32_BIG),
			edx: Number((this.xcr0 >> 32n) & MASK32_BIG),
		};
	}

	xsetbv(ecx: number, eax: number, edx: number): boolean {
		if ((ecx >>> 0) !== 0) return false;
		const val = (BigInt(edx >>> 0) << 32n) | BigInt(eax >>> 0);
		// x87 (bit 0) must remain set; AVX (bit 2) requires SSE (bit 1).
		if ((val & XCR0_X87) === 0n) return false;
		if ((val & ~XCR0_SUPPORTED_MASK) !== 0n) return false;
		if ((val & XCR0_AVX) !== 0n && (val & XCR0_SSE) === 0n) return false;
		this.xcr0 = val;
		return true;
	}

	// ---- SSE / SSE2 Floating-Point Moves ----

	movups(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.xmmU32[o] = this.srcU32[0];
		this.xmmU32[o + 1] = this.srcU32[1];
		this.xmmU32[o + 2] = this.srcU32[2];
		this.xmmU32[o + 3] = this.srcU32[3];
	}

	movaps(dst: number, src: XmmSource): void {
		this.movups(dst, src);
	}

	movupd(dst: number, src: XmmSource): void {
		this.movups(dst, src);
	}

	movapd(dst: number, src: XmmSource): void {
		this.movups(dst, src);
	}

	movntps(dst: number, src: XmmSource): void {
		this.movups(dst, src);
	}

	movntpd(dst: number, src: XmmSource): void {
		this.movups(dst, src);
	}

	movss(dst: number, src: XmmSource, isMem = false): void {
		const o = (dst & 15) << 2;
		let bits: number;
		if (typeof src === 'number') {
			bits = this.xmmU32[(src & 15) << 2];
		} else {
			this.srcU8[0] = src[0];
			this.srcU8[1] = src[1];
			this.srcU8[2] = src[2];
			this.srcU8[3] = src[3];
			bits = this.srcU32[0];
		}
		this.xmmU32[o] = bits;
		if (isMem) {
			this.xmmU32[o + 1] = 0;
			this.xmmU32[o + 2] = 0;
			this.xmmU32[o + 3] = 0;
		}
	}

	movsd(dst: number, src: XmmSource, isMem = false): void {
		const o = (dst & 15) << 1;
		let bits: bigint;
		if (typeof src === 'number') {
			bits = this.xmmU64[(src & 15) << 1];
		} else {
			for (let i = 0; i < 8; i++) this.srcU8[i] = src[i];
			bits = this.srcU64[0];
		}
		this.xmmU64[o] = bits;
		if (isMem) {
			this.xmmU64[o + 1] = 0n;
		}
	}

	movhlps(dst: number, src: number): void {
		const d = (dst & 15) << 1;
		const s = (src & 15) << 1;
		this.xmmU64[d] = this.xmmU64[s + 1];
	}

	movlhps(dst: number, src: number): void {
		const d = (dst & 15) << 1;
		const s = (src & 15) << 1;
		this.xmmU64[d + 1] = this.xmmU64[s];
	}

	movlps(dst: number, lo64: bigint): void {
		this.xmmU64[(dst & 15) << 1] = lo64;
	}

	movhps(dst: number, hi64: bigint): void {
		this.xmmU64[((dst & 15) << 1) + 1] = hi64;
	}

	movlpd(dst: number, lo64: bigint): void {
		this.xmmU64[(dst & 15) << 1] = lo64;
	}

	movhpd(dst: number, hi64: bigint): void {
		this.xmmU64[((dst & 15) << 1) + 1] = hi64;
	}

	movmskps(src: number): number {
		const o = (src & 15) << 2;
		return (
			((this.xmmU32[o] >>> 31) & 1) |
			(((this.xmmU32[o + 1] >>> 31) & 1) << 1) |
			(((this.xmmU32[o + 2] >>> 31) & 1) << 2) |
			(((this.xmmU32[o + 3] >>> 31) & 1) << 3)
		);
	}

	movmskpd(src: number): number {
		const o = (src & 15) << 2;
		return (((this.xmmU32[o + 1] >>> 31) & 1) | (((this.xmmU32[o + 3] >>> 31) & 1) << 1));
	}

	// ---- SSE / SSE2 Floating-Point Arithmetic ----

	addps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmF32[o + i] = this.xmmF32[o + i] + this.srcF32[i];
	}

	addpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.xmmF64[o] + this.srcF64[0];
		this.xmmF64[o + 1] = this.xmmF64[o + 1] + this.srcF64[1];
	}

	addss(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 2;
		this.xmmF32[o] = this.xmmF32[o] + this.loadSrcScalarF32(src);
	}

	addsd(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.xmmF64[o] + this.loadSrcScalarF64(src);
	}

	subps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmF32[o + i] = this.xmmF32[o + i] - this.srcF32[i];
	}

	subpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.xmmF64[o] - this.srcF64[0];
		this.xmmF64[o + 1] = this.xmmF64[o + 1] - this.srcF64[1];
	}

	subss(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 2;
		this.xmmF32[o] = this.xmmF32[o] - this.loadSrcScalarF32(src);
	}

	subsd(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.xmmF64[o] - this.loadSrcScalarF64(src);
	}

	mulps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmF32[o + i] = this.xmmF32[o + i] * this.srcF32[i];
	}

	mulpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.xmmF64[o] * this.srcF64[0];
		this.xmmF64[o + 1] = this.xmmF64[o + 1] * this.srcF64[1];
	}

	mulss(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 2;
		this.xmmF32[o] = this.xmmF32[o] * this.loadSrcScalarF32(src);
	}

	mulsd(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.xmmF64[o] * this.loadSrcScalarF64(src);
	}

	divps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmF32[o + i] = this.xmmF32[o + i] / this.srcF32[i];
	}

	divpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.xmmF64[o] / this.srcF64[0];
		this.xmmF64[o + 1] = this.xmmF64[o + 1] / this.srcF64[1];
	}

	divss(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 2;
		this.xmmF32[o] = this.xmmF32[o] / this.loadSrcScalarF32(src);
	}

	divsd(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.xmmF64[o] / this.loadSrcScalarF64(src);
	}

	minps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			const a = this.xmmF32[o + i];
			const b = this.srcF32[i];
			this.xmmF32[o + i] = a < b ? a : b;
		}
	}

	minpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		for (let i = 0; i < 2; i++) {
			const a = this.xmmF64[o + i];
			const b = this.srcF64[i];
			this.xmmF64[o + i] = a < b ? a : b;
		}
	}

	minss(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 2;
		const a = this.xmmF32[o];
		const b = this.loadSrcScalarF32(src);
		this.xmmF32[o] = a < b ? a : b;
	}

	minsd(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 1;
		const a = this.xmmF64[o];
		const b = this.loadSrcScalarF64(src);
		this.xmmF64[o] = a < b ? a : b;
	}

	maxps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			const a = this.xmmF32[o + i];
			const b = this.srcF32[i];
			this.xmmF32[o + i] = a > b ? a : b;
		}
	}

	maxpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		for (let i = 0; i < 2; i++) {
			const a = this.xmmF64[o + i];
			const b = this.srcF64[i];
			this.xmmF64[o + i] = a > b ? a : b;
		}
	}

	maxss(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 2;
		const a = this.xmmF32[o];
		const b = this.loadSrcScalarF32(src);
		this.xmmF32[o] = a > b ? a : b;
	}

	maxsd(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 1;
		const a = this.xmmF64[o];
		const b = this.loadSrcScalarF64(src);
		this.xmmF64[o] = a > b ? a : b;
	}

	sqrtps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmF32[o + i] = Math.sqrt(this.srcF32[i]);
	}

	sqrtpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmF64[o] = Math.sqrt(this.srcF64[0]);
		this.xmmF64[o + 1] = Math.sqrt(this.srcF64[1]);
	}

	sqrtss(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 2;
		this.xmmF32[o] = Math.sqrt(this.loadSrcScalarF32(src));
	}

	sqrtsd(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 1;
		this.xmmF64[o] = Math.sqrt(this.loadSrcScalarF64(src));
	}

	rsqrtps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmF32[o + i] = 1 / Math.sqrt(this.srcF32[i]);
	}

	rsqrtss(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 2;
		this.xmmF32[o] = 1 / Math.sqrt(this.loadSrcScalarF32(src));
	}

	rcpps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmF32[o + i] = 1 / this.srcF32[i];
	}

	rcpss(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 2;
		this.xmmF32[o] = 1 / this.loadSrcScalarF32(src);
	}

	// ---- SSE / SSE2 Bitwise FP ----

	andps(dst: number, src: XmmSource): void {
		this.pand(dst, src);
	}

	andpd(dst: number, src: XmmSource): void {
		this.pand(dst, src);
	}

	andnps(dst: number, src: XmmSource): void {
		this.pandn(dst, src);
	}

	andnpd(dst: number, src: XmmSource): void {
		this.pandn(dst, src);
	}

	orps(dst: number, src: XmmSource): void {
		this.por(dst, src);
	}

	orpd(dst: number, src: XmmSource): void {
		this.por(dst, src);
	}

	xorps(dst: number, src: XmmSource): void {
		this.pxor(dst, src);
	}

	xorpd(dst: number, src: XmmSource): void {
		this.pxor(dst, src);
	}

	// ---- SSE / SSE2 FP Compare ----

	cmpps(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			this.xmmU32[o + i] = fpComparePred(this.xmmF32[o + i], this.srcF32[i], imm8) ? 0xFFFFFFFF : 0;
		}
	}

	cmppd(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		for (let i = 0; i < 2; i++) {
			this.xmmU64[o + i] = fpComparePred(this.xmmF64[o + i], this.srcF64[i], imm8) ? MASK64_BIG : 0n;
		}
	}

	cmpss(dst: number, src: XmmSource, imm8: number): void {
		const o = (dst & 15) << 2;
		const b = this.loadSrcScalarF32(src);
		this.xmmU32[o] = fpComparePred(this.xmmF32[o], b, imm8) ? 0xFFFFFFFF : 0;
	}

	cmpsd(dst: number, src: XmmSource, imm8: number): void {
		const o = (dst & 15) << 1;
		const b = this.loadSrcScalarF64(src);
		this.xmmU64[o] = fpComparePred(this.xmmF64[o], b, imm8) ? MASK64_BIG : 0n;
	}

	comiss(dst: number, src: XmmSource): SimdCompareFlags {
		const a = this.xmmF32[(dst & 15) << 2];
		const b = this.loadSrcScalarF32(src);
		if (Number.isNaN(a) || Number.isNaN(b)) return { zf: true, pf: true, cf: true };
		if (a > b) return { zf: false, pf: false, cf: false };
		if (a < b) return { zf: false, pf: false, cf: true };
		return { zf: true, pf: false, cf: false };
	}

	ucomiss(dst: number, src: XmmSource): SimdCompareFlags {
		return this.comiss(dst, src);
	}

	comisd(dst: number, src: XmmSource): SimdCompareFlags {
		const a = this.xmmF64[(dst & 15) << 1];
		const b = this.loadSrcScalarF64(src);
		if (Number.isNaN(a) || Number.isNaN(b)) return { zf: true, pf: true, cf: true };
		if (a > b) return { zf: false, pf: false, cf: false };
		if (a < b) return { zf: false, pf: false, cf: true };
		return { zf: true, pf: false, cf: false };
	}

	ucomisd(dst: number, src: XmmSource): SimdCompareFlags {
		return this.comisd(dst, src);
	}

	// ---- SSE / SSE2 FP Shuffle & Unpack ----

	shufps(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.tmpU32[0] = this.xmmU32[o + (imm8 & 3)];
		this.tmpU32[1] = this.xmmU32[o + ((imm8 >>> 2) & 3)];
		this.tmpU32[2] = this.srcU32[(imm8 >>> 4) & 3];
		this.tmpU32[3] = this.srcU32[(imm8 >>> 6) & 3];
		this.commitTmp(dst);
	}

	shufpd(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.tmpU64[0] = this.xmmU64[o + (imm8 & 1)];
		this.tmpU64[1] = this.srcU64[(imm8 >>> 1) & 1];
		this.commitTmp(dst);
	}

	unpcklps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.tmpU32[0] = this.xmmU32[o];
		this.tmpU32[1] = this.srcU32[0];
		this.tmpU32[2] = this.xmmU32[o + 1];
		this.tmpU32[3] = this.srcU32[1];
		this.commitTmp(dst);
	}

	unpckhps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.tmpU32[0] = this.xmmU32[o + 2];
		this.tmpU32[1] = this.srcU32[2];
		this.tmpU32[2] = this.xmmU32[o + 3];
		this.tmpU32[3] = this.srcU32[3];
		this.commitTmp(dst);
	}

	unpcklpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.tmpU64[0] = this.xmmU64[o];
		this.tmpU64[1] = this.srcU64[0];
		this.commitTmp(dst);
	}

	unpckhpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.tmpU64[0] = this.xmmU64[o + 1];
		this.tmpU64[1] = this.srcU64[1];
		this.commitTmp(dst);
	}

	// ---- SSE / SSE2 Conversions ----

	cvtsi2ss(dst: number, val: number | bigint): void {
		const o = (dst & 15) << 2;
		this.xmmF32[o] = typeof val === 'bigint' ? Number(BigInt.asIntN(64, val)) : (val | 0);
	}

	cvtsi2sd(dst: number, val: number | bigint): void {
		const o = (dst & 15) << 1;
		this.xmmF64[o] = typeof val === 'bigint' ? Number(BigInt.asIntN(64, val)) : (val | 0);
	}

	cvtss2si(src: XmmSource, is64 = false): bigint {
		const v = this.loadSrcScalarF32(src);
		const mode = this.getRoundingMode();
		return is64 ? floatToInt64Bits(v, mode) : BigInt(floatToInt32(v, mode) >>> 0);
	}

	cvttss2si(src: XmmSource, is64 = false): bigint {
		const v = this.loadSrcScalarF32(src);
		return is64 ? floatToInt64Bits(v, 3) : BigInt(floatToInt32(v, 3) >>> 0);
	}

	cvtsd2si(src: XmmSource, is64 = false): bigint {
		const v = this.loadSrcScalarF64(src);
		const mode = this.getRoundingMode();
		return is64 ? floatToInt64Bits(v, mode) : BigInt(floatToInt32(v, mode) >>> 0);
	}

	cvttsd2si(src: XmmSource, is64 = false): bigint {
		const v = this.loadSrcScalarF64(src);
		return is64 ? floatToInt64Bits(v, 3) : BigInt(floatToInt32(v, 3) >>> 0);
	}

	cvtss2sd(dst: number, src: XmmSource): void {
		this.xmmF64[(dst & 15) << 1] = this.loadSrcScalarF32(src);
	}

	cvtsd2ss(dst: number, src: XmmSource): void {
		this.xmmF32[(dst & 15) << 2] = this.loadSrcScalarF64(src);
	}

	cvtdq2ps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmF32[o + i] = this.srcI32[i];
	}

	cvtps2dq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		const mode = this.getRoundingMode();
		for (let i = 0; i < 4; i++) this.xmmI32[o + i] = floatToInt32(this.srcF32[i], mode);
	}

	cvttps2dq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmI32[o + i] = floatToInt32(this.srcF32[i], 3);
	}

	cvtdq2pd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.srcI32[0];
		this.xmmF64[o + 1] = this.srcI32[1];
	}

	cvtpd2dq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		const mode = this.getRoundingMode();
		this.xmmI32[o] = floatToInt32(this.srcF64[0], mode);
		this.xmmI32[o + 1] = floatToInt32(this.srcF64[1], mode);
		this.xmmI32[o + 2] = 0;
		this.xmmI32[o + 3] = 0;
	}

	cvttpd2dq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.xmmI32[o] = floatToInt32(this.srcF64[0], 3);
		this.xmmI32[o + 1] = floatToInt32(this.srcF64[1], 3);
		this.xmmI32[o + 2] = 0;
		this.xmmI32[o + 3] = 0;
	}

	cvtps2pd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.srcF32[0];
		this.xmmF64[o + 1] = this.srcF32[1];
	}

	cvtpd2ps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.xmmF32[o] = this.srcF64[0];
		this.xmmF32[o + 1] = this.srcF64[1];
		this.xmmU32[o + 2] = 0;
		this.xmmU32[o + 3] = 0;
	}

	// ---- SSE2 Packed Integer Moves & Bitwise ----

	movdqa(dst: number, src: XmmSource): void {
		this.movups(dst, src);
	}

	movdqu(dst: number, src: XmmSource): void {
		this.movups(dst, src);
	}

	movntdq(dst: number, src: XmmSource): void {
		this.movups(dst, src);
	}

	movdFromGpr(dst: number, val32: number): void {
		const o = (dst & 15) << 2;
		this.xmmU32[o] = val32 >>> 0;
		this.xmmU32[o + 1] = 0;
		this.xmmU32[o + 2] = 0;
		this.xmmU32[o + 3] = 0;
	}

	movdToGpr(src: number): number {
		return this.xmmU32[(src & 15) << 2];
	}

	movqFromGpr(dst: number, val64: bigint): void {
		const o = (dst & 15) << 1;
		this.xmmU64[o] = val64 & MASK64_BIG;
		this.xmmU64[o + 1] = 0n;
	}

	movqToGpr(src: number): bigint {
		return this.xmmU64[(src & 15) << 1];
	}

	movq(dst: number, src: XmmSource): void {
		const o = (dst & 15) << 1;
		let lo: bigint;
		if (typeof src === 'number') {
			lo = this.xmmU64[(src & 15) << 1];
		} else {
			for (let i = 0; i < 8; i++) this.srcU8[i] = src[i];
			lo = this.srcU64[0];
		}
		this.xmmU64[o] = lo;
		this.xmmU64[o + 1] = 0n;
	}

	pmovmskb(src: number): number {
		const o = (src & 15) << 4;
		let mask = 0;
		for (let i = 0; i < 16; i++) {
			if ((this.xmmU8[o + i] & 0x80) !== 0) mask |= 1 << i;
		}
		return mask;
	}

	pand(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] &= this.srcU32[i];
	}

	pandn(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] = (~this.xmmU32[o + i]) & this.srcU32[i];
	}

	por(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] |= this.srcU32[i];
	}

	pxor(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] ^= this.srcU32[i];
	}

	// ---- SSE2 Packed Integer Add / Sub ----

	paddb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) this.xmmU8[o + i] = (this.xmmU8[o + i] + this.srcU8[i]) & 0xFF;
	}

	paddw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = (this.xmmU16[o + i] + this.srcU16[i]) & 0xFFFF;
	}

	paddd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] = (this.xmmU32[o + i] + this.srcU32[i]) >>> 0;
	}

	paddq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmU64[o] = (this.xmmU64[o] + this.srcU64[0]) & MASK64_BIG;
		this.xmmU64[o + 1] = (this.xmmU64[o + 1] + this.srcU64[1]) & MASK64_BIG;
	}

	paddsb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) this.xmmI8[o + i] = satI8(this.xmmI8[o + i] + this.srcI8[i]);
	}

	paddsw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmI16[o + i] = satI16(this.xmmI16[o + i] + this.srcI16[i]);
	}

	paddusb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) this.xmmU8[o + i] = satU8(this.xmmU8[o + i] + this.srcU8[i]);
	}

	paddusw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = satU16(this.xmmU16[o + i] + this.srcU16[i]);
	}

	psubb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) this.xmmU8[o + i] = (this.xmmU8[o + i] - this.srcU8[i]) & 0xFF;
	}

	psubw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = (this.xmmU16[o + i] - this.srcU16[i]) & 0xFFFF;
	}

	psubd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] = (this.xmmU32[o + i] - this.srcU32[i]) >>> 0;
	}

	psubq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmU64[o] = (this.xmmU64[o] - this.srcU64[0]) & MASK64_BIG;
		this.xmmU64[o + 1] = (this.xmmU64[o + 1] - this.srcU64[1]) & MASK64_BIG;
	}

	psubsb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) this.xmmI8[o + i] = satI8(this.xmmI8[o + i] - this.srcI8[i]);
	}

	psubsw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmI16[o + i] = satI16(this.xmmI16[o + i] - this.srcI16[i]);
	}

	psubusb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) this.xmmU8[o + i] = satU8(this.xmmU8[o + i] - this.srcU8[i]);
	}

	psubusw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = satU16(this.xmmU16[o + i] - this.srcU16[i]);
	}

	// ---- SSE2 Packed Integer Compare / Min / Max / Avg / SAD ----

	pcmpeqb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) this.xmmU8[o + i] = this.xmmU8[o + i] === this.srcU8[i] ? 0xFF : 0;
	}

	pcmpeqw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = this.xmmU16[o + i] === this.srcU16[i] ? 0xFFFF : 0;
	}

	pcmpeqd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] = this.xmmU32[o + i] === this.srcU32[i] ? 0xFFFFFFFF : 0;
	}

	pcmpgtb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) this.xmmU8[o + i] = this.xmmI8[o + i] > this.srcI8[i] ? 0xFF : 0;
	}

	pcmpgtw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = this.xmmI16[o + i] > this.srcI16[i] ? 0xFFFF : 0;
	}

	pcmpgtd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] = this.xmmI32[o + i] > this.srcI32[i] ? 0xFFFFFFFF : 0;
	}

	pminub(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) {
			const a = this.xmmU8[o + i];
			const b = this.srcU8[i];
			this.xmmU8[o + i] = a < b ? a : b;
		}
	}

	pmaxub(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) {
			const a = this.xmmU8[o + i];
			const b = this.srcU8[i];
			this.xmmU8[o + i] = a > b ? a : b;
		}
	}

	pminsw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) {
			const a = this.xmmI16[o + i];
			const b = this.srcI16[i];
			this.xmmI16[o + i] = a < b ? a : b;
		}
	}

	pmaxsw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) {
			const a = this.xmmI16[o + i];
			const b = this.srcI16[i];
			this.xmmI16[o + i] = a > b ? a : b;
		}
	}

	pavgb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) {
			this.xmmU8[o + i] = (this.xmmU8[o + i] + this.srcU8[i] + 1) >>> 1;
		}
	}

	pavgw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) {
			this.xmmU16[o + i] = (this.xmmU16[o + i] + this.srcU16[i] + 1) >>> 1;
		}
	}

	psadbw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const ob = (dst & 15) << 4;
		let sumLo = 0;
		for (let i = 0; i < 8; i++) sumLo += Math.abs(this.xmmU8[ob + i] - this.srcU8[i]);
		let sumHi = 0;
		for (let i = 8; i < 16; i++) sumHi += Math.abs(this.xmmU8[ob + i] - this.srcU8[i]);
		const oq = (dst & 15) << 1;
		this.xmmU64[oq] = BigInt(sumLo & 0xFFFF);
		this.xmmU64[oq + 1] = BigInt(sumHi & 0xFFFF);
	}

	// ---- SSE2 Packed Integer Multiply ----

	pmullw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmI16[o + i] = (this.xmmI16[o + i] * this.srcI16[i]) & 0xFFFF;
	}

	pmulhw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmI16[o + i] = (this.xmmI16[o + i] * this.srcI16[i]) >> 16;
	}

	pmulhuw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = (this.xmmU16[o + i] * this.srcU16[i]) >>> 16;
	}

	pmuludq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const od = (dst & 15) << 2;
		const a0 = BigInt(this.xmmU32[od]);
		const b0 = BigInt(this.srcU32[0]);
		const a1 = BigInt(this.xmmU32[od + 2]);
		const b1 = BigInt(this.srcU32[2]);
		const oq = (dst & 15) << 1;
		this.xmmU64[oq] = a0 * b0;
		this.xmmU64[oq + 1] = a1 * b1;
	}

	pmaddwd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const ow = (dst & 15) << 3;
		for (let i = 0; i < 4; i++) {
			const p0 = this.xmmI16[ow + i * 2] * this.srcI16[i * 2];
			const p1 = this.xmmI16[ow + i * 2 + 1] * this.srcI16[i * 2 + 1];
			this.tmpI32[i] = (p0 + p1) | 0;
		}
		this.commitTmp(dst);
	}

	// ---- SSE2 Packed Shifts ----

	private readShiftCount(src: XmmSource): number {
		this.loadSrc(src);
		const c = this.srcU64[0];
		return c > 64n ? 64 : Number(c);
	}

	psllw(dst: number, count: number): void {
		const c = count >>> 0;
		const o = (dst & 15) << 3;
		if (c >= 16) {
			for (let i = 0; i < 8; i++) this.xmmU16[o + i] = 0;
			return;
		}
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = (this.xmmU16[o + i] << c) & 0xFFFF;
	}

	psllwXmm(dst: number, src: XmmSource): void {
		this.psllw(dst, this.readShiftCount(src));
	}

	pslld(dst: number, count: number): void {
		const c = count >>> 0;
		const o = (dst & 15) << 2;
		if (c >= 32) {
			for (let i = 0; i < 4; i++) this.xmmU32[o + i] = 0;
			return;
		}
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] = (this.xmmU32[o + i] << c) >>> 0;
	}

	pslldXmm(dst: number, src: XmmSource): void {
		this.pslld(dst, this.readShiftCount(src));
	}

	psllq(dst: number, count: number): void {
		const c = count >>> 0;
		const o = (dst & 15) << 1;
		if (c >= 64) {
			this.xmmU64[o] = 0n;
			this.xmmU64[o + 1] = 0n;
			return;
		}
		const cb = BigInt(c);
		this.xmmU64[o] = (this.xmmU64[o] << cb) & MASK64_BIG;
		this.xmmU64[o + 1] = (this.xmmU64[o + 1] << cb) & MASK64_BIG;
	}

	psllqXmm(dst: number, src: XmmSource): void {
		this.psllq(dst, this.readShiftCount(src));
	}

	psrlw(dst: number, count: number): void {
		const c = count >>> 0;
		const o = (dst & 15) << 3;
		if (c >= 16) {
			for (let i = 0; i < 8; i++) this.xmmU16[o + i] = 0;
			return;
		}
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = this.xmmU16[o + i] >>> c;
	}

	psrlwXmm(dst: number, src: XmmSource): void {
		this.psrlw(dst, this.readShiftCount(src));
	}

	psrld(dst: number, count: number): void {
		const c = count >>> 0;
		const o = (dst & 15) << 2;
		if (c >= 32) {
			for (let i = 0; i < 4; i++) this.xmmU32[o + i] = 0;
			return;
		}
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] = this.xmmU32[o + i] >>> c;
	}

	psrldXmm(dst: number, src: XmmSource): void {
		this.psrld(dst, this.readShiftCount(src));
	}

	psrlq(dst: number, count: number): void {
		const c = count >>> 0;
		const o = (dst & 15) << 1;
		if (c >= 64) {
			this.xmmU64[o] = 0n;
			this.xmmU64[o + 1] = 0n;
			return;
		}
		const cb = BigInt(c);
		this.xmmU64[o] = this.xmmU64[o] >> cb;
		this.xmmU64[o + 1] = this.xmmU64[o + 1] >> cb;
	}

	psrlqXmm(dst: number, src: XmmSource): void {
		this.psrlq(dst, this.readShiftCount(src));
	}

	psraw(dst: number, count: number): void {
		const c = Math.min(count >>> 0, 15);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmI16[o + i] = this.xmmI16[o + i] >> c;
	}

	psrawXmm(dst: number, src: XmmSource): void {
		this.psraw(dst, this.readShiftCount(src));
	}

	psrad(dst: number, count: number): void {
		const c = Math.min(count >>> 0, 31);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmI32[o + i] = this.xmmI32[o + i] >> c;
	}

	psradXmm(dst: number, src: XmmSource): void {
		this.psrad(dst, this.readShiftCount(src));
	}

	pslldq(dst: number, imm8: number): void {
		const shift = imm8 & 0xFF;
		const o = (dst & 15) << 4;
		if (shift >= 16) {
			this.tmpU32[0] = 0;
			this.tmpU32[1] = 0;
			this.tmpU32[2] = 0;
			this.tmpU32[3] = 0;
			this.commitTmp(dst);
			return;
		}
		for (let i = 0; i < shift; i++) this.tmpU8[i] = 0;
		for (let i = shift; i < 16; i++) this.tmpU8[i] = this.xmmU8[o + i - shift];
		this.commitTmp(dst);
	}

	psrldq(dst: number, imm8: number): void {
		const shift = imm8 & 0xFF;
		const o = (dst & 15) << 4;
		if (shift >= 16) {
			this.tmpU32[0] = 0;
			this.tmpU32[1] = 0;
			this.tmpU32[2] = 0;
			this.tmpU32[3] = 0;
			this.commitTmp(dst);
			return;
		}
		for (let i = 0; i < 16 - shift; i++) this.tmpU8[i] = this.xmmU8[o + i + shift];
		for (let i = 16 - shift; i < 16; i++) this.tmpU8[i] = 0;
		this.commitTmp(dst);
	}

	// ---- SSE2 Unpack & Pack ----

	punpcklbw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 8; i++) {
			this.tmpU8[i * 2] = this.xmmU8[o + i];
			this.tmpU8[i * 2 + 1] = this.srcU8[i];
		}
		this.commitTmp(dst);
	}

	punpckhbw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 8; i++) {
			this.tmpU8[i * 2] = this.xmmU8[o + 8 + i];
			this.tmpU8[i * 2 + 1] = this.srcU8[8 + i];
		}
		this.commitTmp(dst);
	}

	punpcklwd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 4; i++) {
			this.tmpU16[i * 2] = this.xmmU16[o + i];
			this.tmpU16[i * 2 + 1] = this.srcU16[i];
		}
		this.commitTmp(dst);
	}

	punpckhwd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 4; i++) {
			this.tmpU16[i * 2] = this.xmmU16[o + 4 + i];
			this.tmpU16[i * 2 + 1] = this.srcU16[4 + i];
		}
		this.commitTmp(dst);
	}

	punpckldq(dst: number, src: XmmSource): void {
		this.unpcklps(dst, src);
	}

	punpckhdq(dst: number, src: XmmSource): void {
		this.unpckhps(dst, src);
	}

	punpcklqdq(dst: number, src: XmmSource): void {
		this.unpcklpd(dst, src);
	}

	punpckhqdq(dst: number, src: XmmSource): void {
		this.unpckhpd(dst, src);
	}

	packsswb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.tmpI8[i] = satI8(this.xmmI16[o + i]);
		for (let i = 0; i < 8; i++) this.tmpI8[8 + i] = satI8(this.srcI16[i]);
		this.commitTmp(dst);
	}

	packssdw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.tmpI16[i] = satI16(this.xmmI32[o + i]);
		for (let i = 0; i < 4; i++) this.tmpI16[4 + i] = satI16(this.srcI32[i]);
		this.commitTmp(dst);
	}

	packuswb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.tmpU8[i] = satU8(this.xmmI16[o + i]);
		for (let i = 0; i < 8; i++) this.tmpU8[8 + i] = satU8(this.srcI16[i]);
		this.commitTmp(dst);
	}

	// ---- SSE2 Shuffle / Insert / Extract ----

	pshufd(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		this.tmpU32[0] = this.srcU32[imm8 & 3];
		this.tmpU32[1] = this.srcU32[(imm8 >>> 2) & 3];
		this.tmpU32[2] = this.srcU32[(imm8 >>> 4) & 3];
		this.tmpU32[3] = this.srcU32[(imm8 >>> 6) & 3];
		this.commitTmp(dst);
	}

	pshufhw(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		this.tmpU16[0] = this.srcU16[0];
		this.tmpU16[1] = this.srcU16[1];
		this.tmpU16[2] = this.srcU16[2];
		this.tmpU16[3] = this.srcU16[3];
		this.tmpU16[4] = this.srcU16[4 + (imm8 & 3)];
		this.tmpU16[5] = this.srcU16[4 + ((imm8 >>> 2) & 3)];
		this.tmpU16[6] = this.srcU16[4 + ((imm8 >>> 4) & 3)];
		this.tmpU16[7] = this.srcU16[4 + ((imm8 >>> 6) & 3)];
		this.commitTmp(dst);
	}

	pshuflw(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		this.tmpU16[0] = this.srcU16[imm8 & 3];
		this.tmpU16[1] = this.srcU16[(imm8 >>> 2) & 3];
		this.tmpU16[2] = this.srcU16[(imm8 >>> 4) & 3];
		this.tmpU16[3] = this.srcU16[(imm8 >>> 6) & 3];
		this.tmpU16[4] = this.srcU16[4];
		this.tmpU16[5] = this.srcU16[5];
		this.tmpU16[6] = this.srcU16[6];
		this.tmpU16[7] = this.srcU16[7];
		this.commitTmp(dst);
	}

	pinsrw(dst: number, val16: number, imm8: number): void {
		const o = (dst & 15) << 3;
		this.xmmU16[o + (imm8 & 7)] = val16 & 0xFFFF;
	}

	pextrw(src: number, imm8: number): number {
		return this.xmmU16[((src & 15) << 3) + (imm8 & 7)];
	}

	// ---- SSE3 ----

	movddup(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmU64[o] = this.srcU64[0];
		this.xmmU64[o + 1] = this.srcU64[0];
	}

	movsldup(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.xmmU32[o] = this.srcU32[0];
		this.xmmU32[o + 1] = this.srcU32[0];
		this.xmmU32[o + 2] = this.srcU32[2];
		this.xmmU32[o + 3] = this.srcU32[2];
	}

	movshdup(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.xmmU32[o] = this.srcU32[1];
		this.xmmU32[o + 1] = this.srcU32[1];
		this.xmmU32[o + 2] = this.srcU32[3];
		this.xmmU32[o + 3] = this.srcU32[3];
	}

	lddqu(dst: number, src: XmmSource): void {
		this.movdqu(dst, src);
	}

	addsubps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.xmmF32[o] = this.xmmF32[o] - this.srcF32[0];
		this.xmmF32[o + 1] = this.xmmF32[o + 1] + this.srcF32[1];
		this.xmmF32[o + 2] = this.xmmF32[o + 2] - this.srcF32[2];
		this.xmmF32[o + 3] = this.xmmF32[o + 3] + this.srcF32[3];
	}

	addsubpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmF64[o] = this.xmmF64[o] - this.srcF64[0];
		this.xmmF64[o + 1] = this.xmmF64[o + 1] + this.srcF64[1];
	}

	haddps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.tmpF32[0] = this.xmmF32[o] + this.xmmF32[o + 1];
		this.tmpF32[1] = this.xmmF32[o + 2] + this.xmmF32[o + 3];
		this.tmpF32[2] = this.srcF32[0] + this.srcF32[1];
		this.tmpF32[3] = this.srcF32[2] + this.srcF32[3];
		this.commitTmp(dst);
	}

	haddpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.tmpF64[0] = this.xmmF64[o] + this.xmmF64[o + 1];
		this.tmpF64[1] = this.srcF64[0] + this.srcF64[1];
		this.commitTmp(dst);
	}

	hsubps(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.tmpF32[0] = this.xmmF32[o] - this.xmmF32[o + 1];
		this.tmpF32[1] = this.xmmF32[o + 2] - this.xmmF32[o + 3];
		this.tmpF32[2] = this.srcF32[0] - this.srcF32[1];
		this.tmpF32[3] = this.srcF32[2] - this.srcF32[3];
		this.commitTmp(dst);
	}

	hsubpd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.tmpF64[0] = this.xmmF64[o] - this.xmmF64[o + 1];
		this.tmpF64[1] = this.srcF64[0] - this.srcF64[1];
		this.commitTmp(dst);
	}

	// ---- SSSE3 ----

	pshufb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) {
			const ctl = this.srcU8[i];
			this.tmpU8[i] = (ctl & 0x80) !== 0 ? 0 : this.xmmU8[o + (ctl & 0x0F)];
		}
		this.commitTmp(dst);
	}

	palignr(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		const shift = imm8 & 0xFF;
		for (let i = 0; i < 16; i++) {
			const idx = i + shift;
			if (idx < 16) this.tmpU8[i] = this.srcU8[idx];
			else if (idx < 32) this.tmpU8[i] = this.xmmU8[o + idx - 16];
			else this.tmpU8[i] = 0;
		}
		this.commitTmp(dst);
	}

	pabsb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) {
			const v = this.srcI8[i];
			this.xmmU8[o + i] = v < 0 ? -v : v;
		}
	}

	pabsw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) {
			const v = this.srcI16[i];
			this.xmmU16[o + i] = v < 0 ? -v : v;
		}
	}

	pabsd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			const v = this.srcI32[i];
			this.xmmU32[o + i] = (v < 0 ? -v : v) >>> 0;
		}
	}

	psignb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) {
			const s = this.srcI8[i];
			if (s < 0) this.xmmI8[o + i] = -this.xmmI8[o + i];
			else if (s === 0) this.xmmI8[o + i] = 0;
		}
	}

	psignw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) {
			const s = this.srcI16[i];
			if (s < 0) this.xmmI16[o + i] = -this.xmmI16[o + i];
			else if (s === 0) this.xmmI16[o + i] = 0;
		}
	}

	psignd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			const s = this.srcI32[i];
			if (s < 0) this.xmmI32[o + i] = -this.xmmI32[o + i];
			else if (s === 0) this.xmmI32[o + i] = 0;
		}
	}

	phaddw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		this.tmpI16[0] = this.xmmI16[o] + this.xmmI16[o + 1];
		this.tmpI16[1] = this.xmmI16[o + 2] + this.xmmI16[o + 3];
		this.tmpI16[2] = this.xmmI16[o + 4] + this.xmmI16[o + 5];
		this.tmpI16[3] = this.xmmI16[o + 6] + this.xmmI16[o + 7];
		this.tmpI16[4] = this.srcI16[0] + this.srcI16[1];
		this.tmpI16[5] = this.srcI16[2] + this.srcI16[3];
		this.tmpI16[6] = this.srcI16[4] + this.srcI16[5];
		this.tmpI16[7] = this.srcI16[6] + this.srcI16[7];
		this.commitTmp(dst);
	}

	phaddd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.tmpI32[0] = (this.xmmI32[o] + this.xmmI32[o + 1]) | 0;
		this.tmpI32[1] = (this.xmmI32[o + 2] + this.xmmI32[o + 3]) | 0;
		this.tmpI32[2] = (this.srcI32[0] + this.srcI32[1]) | 0;
		this.tmpI32[3] = (this.srcI32[2] + this.srcI32[3]) | 0;
		this.commitTmp(dst);
	}

	phsubw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		this.tmpI16[0] = this.xmmI16[o] - this.xmmI16[o + 1];
		this.tmpI16[1] = this.xmmI16[o + 2] - this.xmmI16[o + 3];
		this.tmpI16[2] = this.xmmI16[o + 4] - this.xmmI16[o + 5];
		this.tmpI16[3] = this.xmmI16[o + 6] - this.xmmI16[o + 7];
		this.tmpI16[4] = this.srcI16[0] - this.srcI16[1];
		this.tmpI16[5] = this.srcI16[2] - this.srcI16[3];
		this.tmpI16[6] = this.srcI16[4] - this.srcI16[5];
		this.tmpI16[7] = this.srcI16[6] - this.srcI16[7];
		this.commitTmp(dst);
	}

	phsubd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		this.tmpI32[0] = (this.xmmI32[o] - this.xmmI32[o + 1]) | 0;
		this.tmpI32[1] = (this.xmmI32[o + 2] - this.xmmI32[o + 3]) | 0;
		this.tmpI32[2] = (this.srcI32[0] - this.srcI32[1]) | 0;
		this.tmpI32[3] = (this.srcI32[2] - this.srcI32[3]) | 0;
		this.commitTmp(dst);
	}

	pmaddubsw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 8; i++) {
			const p0 = this.xmmU8[o + i * 2] * this.srcI8[i * 2];
			const p1 = this.xmmU8[o + i * 2 + 1] * this.srcI8[i * 2 + 1];
			this.tmpI16[i] = satI16(p0 + p1);
		}
		this.commitTmp(dst);
	}

	// ---- SSE4.1 ----

	pmulld(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			this.xmmI32[o + i] = Math.imul(this.xmmI32[o + i], this.srcI32[i]);
		}
	}

	ptest(dst: number, src: XmmSource): PtestFlags {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		let andAcc = 0;
		let andnAcc = 0;
		for (let i = 0; i < 4; i++) {
			const a = this.xmmU32[o + i];
			const b = this.srcU32[i];
			andAcc |= a & b;
			andnAcc |= (~a) & b;
		}
		return { zf: andAcc === 0, cf: andnAcc === 0 };
	}

	pcmpeqq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmU64[o] = this.xmmU64[o] === this.srcU64[0] ? MASK64_BIG : 0n;
		this.xmmU64[o + 1] = this.xmmU64[o + 1] === this.srcU64[1] ? MASK64_BIG : 0n;
	}

	pminsb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) {
			const a = this.xmmI8[o + i];
			const b = this.srcI8[i];
			this.xmmI8[o + i] = a < b ? a : b;
		}
	}

	pmaxsb(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		for (let i = 0; i < 16; i++) {
			const a = this.xmmI8[o + i];
			const b = this.srcI8[i];
			this.xmmI8[o + i] = a > b ? a : b;
		}
	}

	pminsd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			const a = this.xmmI32[o + i];
			const b = this.srcI32[i];
			this.xmmI32[o + i] = a < b ? a : b;
		}
	}

	pmaxsd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			const a = this.xmmI32[o + i];
			const b = this.srcI32[i];
			this.xmmI32[o + i] = a > b ? a : b;
		}
	}

	pminuw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) {
			const a = this.xmmU16[o + i];
			const b = this.srcU16[i];
			this.xmmU16[o + i] = a < b ? a : b;
		}
	}

	pmaxuw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) {
			const a = this.xmmU16[o + i];
			const b = this.srcU16[i];
			this.xmmU16[o + i] = a > b ? a : b;
		}
	}

	pminud(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			const a = this.xmmU32[o + i];
			const b = this.srcU32[i];
			this.xmmU32[o + i] = a < b ? a : b;
		}
	}

	pmaxud(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			const a = this.xmmU32[o + i];
			const b = this.srcU32[i];
			this.xmmU32[o + i] = a > b ? a : b;
		}
	}

	pmovsxbw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmI16[o + i] = this.srcI8[i];
	}

	pmovsxbd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmI32[o + i] = this.srcI8[i];
	}

	pmovsxbq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmI64[o] = BigInt(this.srcI8[0]);
		this.xmmI64[o + 1] = BigInt(this.srcI8[1]);
	}

	pmovsxwd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmI32[o + i] = this.srcI16[i];
	}

	pmovsxwq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmI64[o] = BigInt(this.srcI16[0]);
		this.xmmI64[o + 1] = BigInt(this.srcI16[1]);
	}

	pmovsxdq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmI64[o] = BigInt(this.srcI32[0]);
		this.xmmI64[o + 1] = BigInt(this.srcI32[1]);
	}

	pmovzxbw(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) this.xmmU16[o + i] = this.srcU8[i];
	}

	pmovzxbd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] = this.srcU8[i];
	}

	pmovzxbq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmU64[o] = BigInt(this.srcU8[0]);
		this.xmmU64[o + 1] = BigInt(this.srcU8[1]);
	}

	pmovzxwd(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmU32[o + i] = this.srcU16[i];
	}

	pmovzxwq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmU64[o] = BigInt(this.srcU16[0]);
		this.xmmU64[o + 1] = BigInt(this.srcU16[1]);
	}

	pmovzxdq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmU64[o] = BigInt(this.srcU32[0]);
		this.xmmU64[o + 1] = BigInt(this.srcU32[1]);
	}

	blendps(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) {
			if (((imm8 >>> i) & 1) !== 0) this.xmmU32[o + i] = this.srcU32[i];
		}
	}

	blendpd(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		if ((imm8 & 1) !== 0) this.xmmU64[o] = this.srcU64[0];
		if ((imm8 & 2) !== 0) this.xmmU64[o + 1] = this.srcU64[1];
	}

	blendvps(dst: number, src: XmmSource, maskReg = 0): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		const m = (maskReg & 15) << 2;
		for (let i = 0; i < 4; i++) {
			this.tmpU32[i] = (this.xmmU32[m + i] & 0x80000000) !== 0 ? this.srcU32[i] : this.xmmU32[o + i];
		}
		this.commitTmp(dst);
	}

	blendvpd(dst: number, src: XmmSource, maskReg = 0): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		const m32 = (maskReg & 15) << 2;
		this.tmpU64[0] = (this.xmmU32[m32 + 1] & 0x80000000) !== 0 ? this.srcU64[0] : this.xmmU64[o];
		this.tmpU64[1] = (this.xmmU32[m32 + 3] & 0x80000000) !== 0 ? this.srcU64[1] : this.xmmU64[o + 1];
		this.commitTmp(dst);
	}

	pblendvb(dst: number, src: XmmSource, maskReg = 0): void {
		this.loadSrc(src);
		const o = (dst & 15) << 4;
		const m = (maskReg & 15) << 4;
		for (let i = 0; i < 16; i++) {
			this.tmpU8[i] = (this.xmmU8[m + i] & 0x80) !== 0 ? this.srcU8[i] : this.xmmU8[o + i];
		}
		this.commitTmp(dst);
	}

	pblendw(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 3;
		for (let i = 0; i < 8; i++) {
			if (((imm8 >>> i) & 1) !== 0) this.xmmU16[o + i] = this.srcU16[i];
		}
	}

	private resolveRoundMode(imm8: number): number {
		return (imm8 & 4) !== 0 ? this.getRoundingMode() : (imm8 & 3);
	}

	roundps(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const mode = this.resolveRoundMode(imm8);
		const o = (dst & 15) << 2;
		for (let i = 0; i < 4; i++) this.xmmF32[o + i] = roundByMode(this.srcF32[i], mode);
	}

	roundpd(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const mode = this.resolveRoundMode(imm8);
		const o = (dst & 15) << 1;
		this.xmmF64[o] = roundByMode(this.srcF64[0], mode);
		this.xmmF64[o + 1] = roundByMode(this.srcF64[1], mode);
	}

	roundss(dst: number, src: XmmSource, imm8: number): void {
		const mode = this.resolveRoundMode(imm8);
		this.xmmF32[(dst & 15) << 2] = roundByMode(this.loadSrcScalarF32(src), mode);
	}

	roundsd(dst: number, src: XmmSource, imm8: number): void {
		const mode = this.resolveRoundMode(imm8);
		this.xmmF64[(dst & 15) << 1] = roundByMode(this.loadSrcScalarF64(src), mode);
	}

	pinsrb(dst: number, val8: number, imm8: number): void {
		this.xmmU8[((dst & 15) << 4) + (imm8 & 15)] = val8 & 0xFF;
	}

	pinsrd(dst: number, val32: number, imm8: number): void {
		this.xmmU32[((dst & 15) << 2) + (imm8 & 3)] = val32 >>> 0;
	}

	pinsrq(dst: number, val64: bigint, imm8: number): void {
		this.xmmU64[((dst & 15) << 1) + (imm8 & 1)] = val64 & MASK64_BIG;
	}

	pextrb(src: number, imm8: number): number {
		return this.xmmU8[((src & 15) << 4) + (imm8 & 15)];
	}

	pextrd(src: number, imm8: number): number {
		return this.xmmU32[((src & 15) << 2) + (imm8 & 3)];
	}

	pextrq(src: number, imm8: number): bigint {
		return this.xmmU64[((src & 15) << 1) + (imm8 & 1)];
	}

	dpps(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 2;
		let sum = 0;
		for (let i = 0; i < 4; i++) {
			if (((imm8 >>> (4 + i)) & 1) !== 0) {
				sum = Math.fround(sum + Math.fround(this.xmmF32[o + i] * this.srcF32[i]));
			}
		}
		for (let i = 0; i < 4; i++) {
			this.xmmF32[o + i] = ((imm8 >>> i) & 1) !== 0 ? sum : 0;
		}
	}

	dppd(dst: number, src: XmmSource, imm8: number): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		let sum = 0;
		for (let i = 0; i < 2; i++) {
			if (((imm8 >>> (4 + i)) & 1) !== 0) {
				sum += this.xmmF64[o + i] * this.srcF64[i];
			}
		}
		this.xmmF64[o] = (imm8 & 1) !== 0 ? sum : 0;
		this.xmmF64[o + 1] = (imm8 & 2) !== 0 ? sum : 0;
	}

	movntdqa(dst: number, src: XmmSource): void {
		this.movdqa(dst, src);
	}

	// ---- SSE4.2 ----

	pcmpgtq(dst: number, src: XmmSource): void {
		this.loadSrc(src);
		const o = (dst & 15) << 1;
		this.xmmU64[o] = this.xmmI64[o] > this.srcI64[0] ? MASK64_BIG : 0n;
		this.xmmU64[o + 1] = this.xmmI64[o + 1] > this.srcI64[1] ? MASK64_BIG : 0n;
	}

	crc32_8(crc: number, val8: number): number {
		return crc32c8(crc, val8);
	}

	crc32_16(crc: number, val16: number): number {
		return crc32c16(crc, val16);
	}

	crc32_32(crc: number, val32: number): number {
		return crc32c32(crc, val32);
	}

	crc32_64(crc: number, val64: bigint): number {
		return crc32c64(crc, val64);
	}

	private pcmpStrCore(
		dst: number,
		src: XmmSource,
		imm8: number,
		explicit: boolean,
		eax: number,
		edx: number,
	): { intRes2: number; upperBound: number; isWord: boolean; flags: PcmpStrFlags } {
		this.loadSrc(src);
		const isWord = (imm8 & 1) !== 0;
		const isSigned = (imm8 & 2) !== 0;
		const agg = (imm8 >>> 2) & 3;
		const polarity = (imm8 >>> 4) & 3;
		const upperBound = isWord ? 8 : 16;

		const readElem = (isSrc: boolean, idx: number): number => {
			if (isWord) {
				if (isSrc) return isSigned ? this.srcI16[idx] : this.srcU16[idx];
				const o = (dst & 15) << 3;
				return isSigned ? this.xmmI16[o + idx] : this.xmmU16[o + idx];
			}
			if (isSrc) return isSigned ? this.srcI8[idx] : this.srcU8[idx];
			const o = (dst & 15) << 4;
			return isSigned ? this.xmmI8[o + idx] : this.xmmU8[o + idx];
		};

		let len1: number;
		let len2: number;
		if (explicit) {
			const a = Math.abs(eax | 0);
			const d = Math.abs(edx | 0);
			len1 = a > upperBound ? upperBound : a;
			len2 = d > upperBound ? upperBound : d;
		} else {
			len1 = upperBound;
			for (let i = 0; i < upperBound; i++) {
				if (readElem(false, i) === 0) {
					len1 = i;
					break;
				}
			}
			len2 = upperBound;
			for (let i = 0; i < upperBound; i++) {
				if (readElem(true, i) === 0) {
					len2 = i;
					break;
				}
			}
		}

		// Compute IntRes1 according to aggregation operation (Intel SDM Vol. 2B).
		let intRes1 = 0;
		if (agg === 0) {
			// Equal any: bit j is 1 if src[j] is valid and equals any valid dst[i].
			for (let j = 0; j < len2; j++) {
				const b = readElem(true, j);
				for (let i = 0; i < len1; i++) {
					if (readElem(false, i) === b) {
						intRes1 |= 1 << j;
						break;
					}
				}
			}
		} else if (agg === 1) {
			// Ranges: bit j is 1 if src[j] is valid and dst[2k] <= src[j] <= dst[2k+1] for a valid pair.
			for (let j = 0; j < len2; j++) {
				const b = readElem(true, j);
				for (let i = 0; i + 1 < len1; i += 2) {
					const lo = readElem(false, i);
					const hi = readElem(false, i + 1);
					if (b >= lo && b <= hi) {
						intRes1 |= 1 << j;
						break;
					}
				}
			}
		} else if (agg === 2) {
			// Equal each: bit j is 1 if both valid and equal, or both invalid.
			for (let j = 0; j < upperBound; j++) {
				const v1 = j < len1;
				const v2 = j < len2;
				if (!v1 && !v2) {
					intRes1 |= 1 << j;
				} else if (v1 && v2 && readElem(false, j) === readElem(true, j)) {
					intRes1 |= 1 << j;
				}
			}
		} else {
			// Equal ordered (substring search): bit j is 1 if dst[0..len1-1] matches src[j..].
			for (let j = 0; j < upperBound; j++) {
				let match = true;
				for (let i = 0; i < upperBound - j; i++) {
					const v1 = i < len1;
					const v2 = (j + i) < len2;
					if (!v1) {
						// End of needle reached: match holds.
						break;
					}
					if (!v2) {
						// Needle continues past end of haystack: mismatch.
						match = false;
						break;
					}
					if (readElem(false, i) !== readElem(true, j + i)) {
						match = false;
						break;
					}
				}
				if (match) intRes1 |= 1 << j;
			}
		}

		// Apply polarity to produce IntRes2.
		const fullMask = (1 << upperBound) - 1;
		let intRes2 = intRes1 & fullMask;
		if (polarity === 1) {
			intRes2 = (~intRes1) & fullMask;
		} else if (polarity === 3) {
			// Masked negative: only invert bits for valid src elements (j < len2).
			const validMask = len2 === 0 ? 0 : ((1 << len2) - 1);
			intRes2 = (intRes1 ^ validMask) & fullMask;
		}

		const flags: PcmpStrFlags = {
			cf: intRes2 !== 0,
			zf: explicit ? Math.abs(edx | 0) < upperBound : len2 < upperBound,
			sf: explicit ? Math.abs(eax | 0) < upperBound : len1 < upperBound,
			of: (intRes2 & 1) !== 0,
			af: false,
			pf: false,
		};

		return { intRes2, upperBound, isWord, flags };
	}

	pcmpistri(dst: number, src: XmmSource, imm8: number): PcmpStrIndexResult {
		const { intRes2, upperBound, flags } = this.pcmpStrCore(dst, src, imm8, false, 0, 0);
		let ecx = upperBound;
		if (intRes2 !== 0) {
			if ((imm8 & 0x40) === 0) {
				ecx = tzcnt32(intRes2);
			} else {
				ecx = 31 - Math.clz32(intRes2);
			}
		}
		return { ecx, ...flags };
	}

	pcmpestri(dst: number, src: XmmSource, eax: number, edx: number, imm8: number): PcmpStrIndexResult {
		const { intRes2, upperBound, flags } = this.pcmpStrCore(dst, src, imm8, true, eax, edx);
		let ecx = upperBound;
		if (intRes2 !== 0) {
			if ((imm8 & 0x40) === 0) {
				ecx = tzcnt32(intRes2);
			} else {
				ecx = 31 - Math.clz32(intRes2);
			}
		}
		return { ecx, ...flags };
	}

	pcmpistrm(dst: number, src: XmmSource, imm8: number): PcmpStrFlags {
		const { intRes2, upperBound, isWord, flags } = this.pcmpStrCore(dst, src, imm8, false, 0, 0);
		this.writePcmpStrMask(intRes2, upperBound, isWord, (imm8 & 0x40) !== 0);
		return flags;
	}

	pcmpestrm(dst: number, src: XmmSource, eax: number, edx: number, imm8: number): PcmpStrFlags {
		const { intRes2, upperBound, isWord, flags } = this.pcmpStrCore(dst, src, imm8, true, eax, edx);
		this.writePcmpStrMask(intRes2, upperBound, isWord, (imm8 & 0x40) !== 0);
		return flags;
	}

	private writePcmpStrMask(intRes2: number, upperBound: number, isWord: boolean, expand: boolean): void {
		// Result always lands in XMM0 per Intel SDM.
		this.xmmU32[0] = 0;
		this.xmmU32[1] = 0;
		this.xmmU32[2] = 0;
		this.xmmU32[3] = 0;
		if (!expand) {
			this.xmmU32[0] = intRes2 >>> 0;
			return;
		}
		if (isWord) {
			for (let i = 0; i < upperBound; i++) {
				this.xmmU16[i] = ((intRes2 >>> i) & 1) !== 0 ? 0xFFFF : 0;
			}
		} else {
			for (let i = 0; i < upperBound; i++) {
				this.xmmU8[i] = ((intRes2 >>> i) & 1) !== 0 ? 0xFF : 0;
			}
		}
	}
}

// ---- Standalone CRC32C helpers ----

export function crc32c8(crc: number, val8: number): number {
	const c = crc >>> 0;
	return ((c >>> 8) ^ CRC32C_TABLE[(c ^ (val8 & 0xFF)) & 0xFF]) >>> 0;
}

export function crc32c16(crc: number, val16: number): number {
	let c = crc32c8(crc, val16 & 0xFF);
	c = crc32c8(c, (val16 >>> 8) & 0xFF);
	return c;
}

export function crc32c32(crc: number, val32: number): number {
	let c = crc32c8(crc, val32 & 0xFF);
	c = crc32c8(c, (val32 >>> 8) & 0xFF);
	c = crc32c8(c, (val32 >>> 16) & 0xFF);
	c = crc32c8(c, (val32 >>> 24) & 0xFF);
	return c;
}

export function crc32c64(crc: number, val64: bigint): number {
	let c = crc32c32(crc, Number(val64 & MASK32_BIG));
	c = crc32c32(c, Number((val64 >> 32n) & MASK32_BIG));
	return c;
}

// ---- Scalar Modern ISA Helpers ----

export function popcnt32(v: number): number {
	let x = v >>> 0;
	x = x - ((x >>> 1) & 0x55555555);
	x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
	return (Math.imul((x + (x >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24);
}

export function popcnt64(v: bigint): number {
	const u = v & MASK64_BIG;
	return popcnt32(Number(u & MASK32_BIG)) + popcnt32(Number((u >> 32n) & MASK32_BIG));
}

export function lzcnt32(v: number): number {
	return Math.clz32(v >>> 0);
}

export function lzcnt64(v: bigint): number {
	const u = v & MASK64_BIG;
	const hi = Number((u >> 32n) & MASK32_BIG);
	if (hi !== 0) return Math.clz32(hi);
	return 32 + Math.clz32(Number(u & MASK32_BIG));
}

export function tzcnt32(v: number): number {
	const x = v >>> 0;
	if (x === 0) return 32;
	return 31 - Math.clz32((x & -x) >>> 0);
}

export function tzcnt64(v: bigint): number {
	const u = v & MASK64_BIG;
	if (u === 0n) return 64;
	const lo = Number(u & MASK32_BIG);
	if (lo !== 0) return tzcnt32(lo);
	return 32 + tzcnt32(Number((u >> 32n) & MASK32_BIG));
}

export function movbe16(v: number): number {
	return (((v & 0xFF) << 8) | ((v >>> 8) & 0xFF)) & 0xFFFF;
}

export function movbe32(v: number): number {
	return (
		(((v & 0xFF) << 24) |
		((v & 0xFF00) << 8) |
		((v >>> 8) & 0xFF00) |
		((v >>> 24) & 0xFF)) >>> 0
	);
}

export function movbe64(v: bigint): bigint {
	const u = v & MASK64_BIG;
	const lo = BigInt(movbe32(Number(u & MASK32_BIG)));
	const hi = BigInt(movbe32(Number((u >> 32n) & MASK32_BIG)));
	return (lo << 32n) | hi;
}

// ---- BMI1 ----

export function andn32(src1: number, src2: number): number {
	return ((~src1) & src2) >>> 0;
}

export function andn64(src1: bigint, src2: bigint): bigint {
	return ((~src1) & src2) & MASK64_BIG;
}

export function bextr32(src: number, ctrl: number): number {
	const start = ctrl & 0xFF;
	const len = (ctrl >>> 8) & 0xFF;
	if (start >= 32 || len === 0) return 0;
	const shifted = (src >>> 0) >>> start;
	if (len >= 32) return shifted;
	return (shifted & ((1 << len) - 1)) >>> 0;
}

export function bextr64(src: bigint, ctrl: bigint): bigint {
	const start = Number(ctrl & 0xFFn);
	const len = Number((ctrl >> 8n) & 0xFFn);
	if (start >= 64 || len === 0) return 0n;
	const shifted = (src & MASK64_BIG) >> BigInt(start);
	if (len >= 64) return shifted;
	return shifted & ((1n << BigInt(len)) - 1n);
}

export function blsi32(v: number): number {
	const u = v >>> 0;
	return (u & (-u)) >>> 0;
}

export function blsi64(v: bigint): bigint {
	const u = v & MASK64_BIG;
	return (u & (-u)) & MASK64_BIG;
}

export function blsmsk32(v: number): number {
	const u = v >>> 0;
	return (u ^ ((u - 1) >>> 0)) >>> 0;
}

export function blsmsk64(v: bigint): bigint {
	const u = v & MASK64_BIG;
	return (u ^ ((u - 1n) & MASK64_BIG)) & MASK64_BIG;
}

export function blsr32(v: number): number {
	const u = v >>> 0;
	return (u & ((u - 1) >>> 0)) >>> 0;
}

export function blsr64(v: bigint): bigint {
	const u = v & MASK64_BIG;
	return (u & ((u - 1n) & MASK64_BIG)) & MASK64_BIG;
}

export const bmi1 = {
	andn32,
	andn64,
	bextr32,
	bextr64,
	blsi32,
	blsi64,
	blsmsk32,
	blsmsk64,
	blsr32,
	blsr64,
};

// ---- BMI2 ----

export function bzhi32(src: number, idx: number): number {
	const n = idx & 0xFF;
	if (n >= 32) return src >>> 0;
	if (n === 0) return 0;
	return ((src >>> 0) & ((1 << n) - 1)) >>> 0;
}

export function bzhi64(src: bigint, idx: bigint): bigint {
	const n = Number(idx & 0xFFn);
	if (n >= 64) return src & MASK64_BIG;
	if (n === 0) return 0n;
	return (src & MASK64_BIG) & ((1n << BigInt(n)) - 1n);
}

export function pdep32(src: number, mask: number): number {
	const s = src >>> 0;
	let m = mask >>> 0;
	let res = 0;
	let srcBit = 0;
	while (m !== 0) {
		const lowest = (m & (-m)) >>> 0;
		if (((s >>> srcBit) & 1) !== 0) res = (res | lowest) >>> 0;
		m = (m ^ lowest) >>> 0;
		srcBit++;
	}
	return res >>> 0;
}

export function pdep64(src: bigint, mask: bigint): bigint {
	const s = src & MASK64_BIG;
	let m = mask & MASK64_BIG;
	let res = 0n;
	let srcBit = 0n;
	while (m !== 0n) {
		const lowest = m & (-m);
		if (((s >> srcBit) & 1n) !== 0n) res |= lowest;
		m ^= lowest;
		srcBit++;
	}
	return res & MASK64_BIG;
}

export function pext32(src: number, mask: number): number {
	const s = src >>> 0;
	let m = mask >>> 0;
	let res = 0;
	let dstBit = 0;
	while (m !== 0) {
		const lowest = (m & (-m)) >>> 0;
		if ((s & lowest) !== 0) res = (res | (1 << dstBit)) >>> 0;
		m = (m ^ lowest) >>> 0;
		dstBit++;
	}
	return res >>> 0;
}

export function pext64(src: bigint, mask: bigint): bigint {
	const s = src & MASK64_BIG;
	let m = mask & MASK64_BIG;
	let res = 0n;
	let dstBit = 0n;
	while (m !== 0n) {
		const lowest = m & (-m);
		if ((s & lowest) !== 0n) res |= 1n << dstBit;
		m ^= lowest;
		dstBit++;
	}
	return res & MASK64_BIG;
}

export function rorx32(src: number, imm8: number): number {
	const c = imm8 & 31;
	const u = src >>> 0;
	if (c === 0) return u;
	return ((u >>> c) | (u << (32 - c))) >>> 0;
}

export function rorx64(src: bigint, imm8: number): bigint {
	const c = BigInt(imm8 & 63);
	const u = src & MASK64_BIG;
	if (c === 0n) return u;
	return ((u >> c) | (u << (64n - c))) & MASK64_BIG;
}

export function sarx32(src: number, cnt: number): number {
	return ((src | 0) >> (cnt & 31)) >>> 0;
}

export function sarx64(src: bigint, cnt: bigint): bigint {
	const s = BigInt.asIntN(64, src);
	return BigInt.asUintN(64, s >> (cnt & 63n));
}

export function shlx32(src: number, cnt: number): number {
	return ((src >>> 0) << (cnt & 31)) >>> 0;
}

export function shlx64(src: bigint, cnt: bigint): bigint {
	return ((src & MASK64_BIG) << (cnt & 63n)) & MASK64_BIG;
}

export function shrx32(src: number, cnt: number): number {
	return ((src >>> 0) >>> (cnt & 31)) >>> 0;
}

export function shrx64(src: bigint, cnt: bigint): bigint {
	return (src & MASK64_BIG) >> (cnt & 63n);
}

export const bmi2 = {
	bzhi32,
	bzhi64,
	pdep32,
	pdep64,
	pext32,
	pext64,
	rorx32,
	rorx64,
	sarx32,
	sarx64,
	shlx32,
	shlx64,
	shrx32,
	shrx64,
};

// ---- RDRAND ----

const rdrandScratch = new Uint32Array(2);

export function rdrand32(): RdrandResult32 {
	if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
		globalThis.crypto.getRandomValues(rdrandScratch.subarray(0, 1));
		return { value: rdrandScratch[0] >>> 0, cf: true };
	}
	return { value: (Math.random() * 0x100000000) >>> 0, cf: true };
}

export function rdrand64(): RdrandResult64 {
	if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
		globalThis.crypto.getRandomValues(rdrandScratch);
		const value = (BigInt(rdrandScratch[1] >>> 0) << 32n) | BigInt(rdrandScratch[0] >>> 0);
		return { value, cf: true };
	}
	const lo = BigInt((Math.random() * 0x100000000) >>> 0);
	const hi = BigInt((Math.random() * 0x100000000) >>> 0);
	return { value: (hi << 32n) | lo, cf: true };
}
