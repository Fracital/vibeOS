// Modern x86-64 ISA unit: VEX, AVX, AVX2, FMA3, F16C, BMI1, BMI2, ADX, MOVBE, AES-NI, PCLMULQDQ, SHA-NI.

export const VEX_MAP_0F = 1;
export const VEX_MAP_0F38 = 2;
export const VEX_MAP_0F3A = 3;

export const VEX_PP_NONE = 0;
export const VEX_PP_66 = 1;
export const VEX_PP_F3 = 2;
export const VEX_PP_F2 = 3;

export interface VexPrefix {
	map: number;
	pp: number;
	L: number;
	W: number;
	vvvv: number;
	R: number;
	X: number;
	B: number;
}

export function decodeVex2(byte1: number): VexPrefix {
	const b = byte1 & 0xff;
	return {
		map: VEX_MAP_0F,
		pp: b & 0x03,
		L: (b >>> 2) & 1,
		W: 0,
		vvvv: (~b >>> 3) & 0x0f,
		R: ((b >>> 7) & 1) ^ 1,
		X: 0,
		B: 0,
	};
}

export function decodeVex3(byte1: number, byte2: number): VexPrefix {
	const b1 = byte1 & 0xff;
	const b2 = byte2 & 0xff;
	return {
		map: b1 & 0x1f,
		pp: b2 & 0x03,
		L: (b2 >>> 2) & 1,
		W: (b2 >>> 7) & 1,
		vvvv: (~b2 >>> 3) & 0x0f,
		R: ((b1 >>> 7) & 1) ^ 1,
		X: ((b1 >>> 6) & 1) ^ 1,
		B: ((b1 >>> 5) & 1) ^ 1,
	};
}

// 256-bit YMM register bank (16 x 32 bytes = 512 bytes).

export class YmmBank {
	public readonly data: Uint8Array;
	public readonly view: DataView;

	constructor() {
		this.data = new Uint8Array(512);
		this.view = new DataView(this.data.buffer);
	}

	public zeroUpper(reg: number): void {
		const base = (reg & 15) * 32;
		this.data.fill(0, base + 16, base + 32);
	}

	public vzeroupper(): void {
		for (let i = 0; i < 16; i++) {
			const base = i * 32;
			this.data.fill(0, base + 16, base + 32);
		}
	}

	public vzeroall(): void {
		this.data.fill(0);
	}

	public getXmmBytes(reg: number): Uint8Array {
		const base = (reg & 15) * 32;
		return this.data.slice(base, base + 16);
	}

	public getYmmBytes(reg: number): Uint8Array {
		const base = (reg & 15) * 32;
		return this.data.slice(base, base + 32);
	}

	public setXmmBytes(reg: number, bytes: Uint8Array, zeroUpperBits = true): void {
		const r = reg & 15;
		const base = r * 32;
		const len = Math.min(16, bytes.length);
		for (let i = 0; i < len; i++) {
			this.data[base + i] = bytes[i];
		}
		if (zeroUpperBits) {
			this.data.fill(0, base + 16, base + 32);
		}
	}

	public setYmmBytes(reg: number, bytes: Uint8Array): void {
		const base = (reg & 15) * 32;
		const len = Math.min(32, bytes.length);
		for (let i = 0; i < len; i++) {
			this.data[base + i] = bytes[i];
		}
		if (len < 32) {
			this.data.fill(0, base + len, base + 32);
		}
	}

	public writeVexDest(reg: number, L: number, src: Uint8Array): void {
		if (L === 0) {
			this.setXmmBytes(reg, src, true);
			return;
		}
		this.setYmmBytes(reg, src);
	}

	public getF32(reg: number, lane: number): number {
		const base = (reg & 15) * 32;
		return this.view.getFloat32(base + (lane & 7) * 4, true);
	}

	public setF32(reg: number, lane: number, value: number): void {
		const base = (reg & 15) * 32;
		this.view.setFloat32(base + (lane & 7) * 4, value, true);
	}

	public getF64(reg: number, lane: number): number {
		const base = (reg & 15) * 32;
		return this.view.getFloat64(base + (lane & 3) * 8, true);
	}

	public setF64(reg: number, lane: number, value: number): void {
		const base = (reg & 15) * 32;
		this.view.setFloat64(base + (lane & 3) * 8, value, true);
	}

	public getU32(reg: number, lane: number): number {
		const base = (reg & 15) * 32;
		return this.view.getUint32(base + (lane & 7) * 4, true);
	}

	public setU32(reg: number, lane: number, value: number): void {
		const base = (reg & 15) * 32;
		this.view.setUint32(base + (lane & 7) * 4, value >>> 0, true);
	}

	public getU64(reg: number, lane: number): bigint {
		const base = (reg & 15) * 32;
		return this.view.getBigUint64(base + (lane & 3) * 8, true);
	}

	public setU64(reg: number, lane: number, value: bigint): void {
		const base = (reg & 15) * 32;
		this.view.setBigUint64(base + (lane & 3) * 8, BigInt.asUintN(64, value), true);
	}
}

// Scalar modern extensions: BMI1, BMI2, ADX, MOVBE.

export interface FlagsResult32 {
	result: number;
	zf: boolean;
	cf: boolean;
	sf: boolean;
	of: boolean;
}

export interface FlagsResult64 {
	result: bigint;
	zf: boolean;
	cf: boolean;
	sf: boolean;
	of: boolean;
}

const MASK64 = 0xffffffffffffffffn;
const SIGN64 = 0x8000000000000000n;

// BMI1

export function andn32(src1: number, src2: number): FlagsResult32 {
	const result = (~src1 & src2) >>> 0;
	return {
		result,
		zf: result === 0,
		cf: false,
		sf: (result & 0x80000000) !== 0,
		of: false,
	};
}

export function andn64(src1: bigint, src2: bigint): FlagsResult64 {
	const result = (~BigInt.asUintN(64, src1) & BigInt.asUintN(64, src2)) & MASK64;
	return {
		result,
		zf: result === 0n,
		cf: false,
		sf: (result & SIGN64) !== 0n,
		of: false,
	};
}

export function andn(src1: number, src2: number): FlagsResult32;
export function andn(src1: bigint, src2: bigint): FlagsResult64;
export function andn(src1: number | bigint, src2: number | bigint): FlagsResult32 | FlagsResult64 {
	if (typeof src1 === 'bigint') {
		return andn64(src1, src2 as bigint);
	}
	return andn32(src1, src2 as number);
}

export function bextr32(src1: number, src2: number): FlagsResult32 {
	const start = src2 & 0xff;
	const len = (src2 >>> 8) & 0xff;
	let result = 0;
	if (start < 32 && len > 0) {
		const shifted = (src1 >>> 0) >>> start;
		if (len >= 32) {
			result = shifted >>> 0;
		} else {
			result = (shifted & ((1 << len) - 1)) >>> 0;
		}
	}
	return {
		result,
		zf: result === 0,
		cf: false,
		sf: false,
		of: false,
	};
}

export function bextr64(src1: bigint, src2: bigint): FlagsResult64 {
	const ctrl = Number(src2 & 0xffffn);
	const start = ctrl & 0xff;
	const len = (ctrl >>> 8) & 0xff;
	let result = 0n;
	if (start < 64 && len > 0) {
		const shifted = BigInt.asUintN(64, src1) >> BigInt(start);
		if (len >= 64) {
			result = shifted & MASK64;
		} else {
			result = shifted & ((1n << BigInt(len)) - 1n);
		}
	}
	return {
		result,
		zf: result === 0n,
		cf: false,
		sf: false,
		of: false,
	};
}

export function bextr(src1: number, src2: number): FlagsResult32;
export function bextr(src1: bigint, src2: bigint): FlagsResult64;
export function bextr(src1: number | bigint, src2: number | bigint): FlagsResult32 | FlagsResult64 {
	if (typeof src1 === 'bigint') {
		return bextr64(src1, src2 as bigint);
	}
	return bextr32(src1, src2 as number);
}

export function blsi32(src: number): FlagsResult32 {
	const v = src >>> 0;
	const result = (v & -v) >>> 0;
	return {
		result,
		zf: result === 0,
		cf: v !== 0,
		sf: (result & 0x80000000) !== 0,
		of: false,
	};
}

export function blsi64(src: bigint): FlagsResult64 {
	const v = BigInt.asUintN(64, src);
	const result = (v & BigInt.asUintN(64, -v)) & MASK64;
	return {
		result,
		zf: result === 0n,
		cf: v !== 0n,
		sf: (result & SIGN64) !== 0n,
		of: false,
	};
}

export function blsi(src: number): FlagsResult32;
export function blsi(src: bigint): FlagsResult64;
export function blsi(src: number | bigint): FlagsResult32 | FlagsResult64 {
	if (typeof src === 'bigint') {
		return blsi64(src);
	}
	return blsi32(src);
}

export function blsmsk32(src: number): FlagsResult32 {
	const v = src >>> 0;
	const result = (v ^ ((v - 1) >>> 0)) >>> 0;
	return {
		result,
		zf: false,
		cf: v === 0,
		sf: (result & 0x80000000) !== 0,
		of: false,
	};
}

export function blsmsk64(src: bigint): FlagsResult64 {
	const v = BigInt.asUintN(64, src);
	const result = (v ^ BigInt.asUintN(64, v - 1n)) & MASK64;
	return {
		result,
		zf: false,
		cf: v === 0n,
		sf: (result & SIGN64) !== 0n,
		of: false,
	};
}

export function blsmsk(src: number): FlagsResult32;
export function blsmsk(src: bigint): FlagsResult64;
export function blsmsk(src: number | bigint): FlagsResult32 | FlagsResult64 {
	if (typeof src === 'bigint') {
		return blsmsk64(src);
	}
	return blsmsk32(src);
}

export function blsr32(src: number): FlagsResult32 {
	const v = src >>> 0;
	const result = (v & ((v - 1) >>> 0)) >>> 0;
	return {
		result,
		zf: result === 0,
		cf: v === 0,
		sf: (result & 0x80000000) !== 0,
		of: false,
	};
}

export function blsr64(src: bigint): FlagsResult64 {
	const v = BigInt.asUintN(64, src);
	const result = (v & BigInt.asUintN(64, v - 1n)) & MASK64;
	return {
		result,
		zf: result === 0n,
		cf: v === 0n,
		sf: (result & SIGN64) !== 0n,
		of: false,
	};
}

export function blsr(src: number): FlagsResult32;
export function blsr(src: bigint): FlagsResult64;
export function blsr(src: number | bigint): FlagsResult32 | FlagsResult64 {
	if (typeof src === 'bigint') {
		return blsr64(src);
	}
	return blsr32(src);
}

// BMI2

export function bzhi32(src1: number, src2: number): FlagsResult32 {
	const index = src2 & 0xff;
	const v = src1 >>> 0;
	const cf = index >= 32;
	const result = cf ? v : index === 0 ? 0 : (v & ((1 << index) - 1)) >>> 0;
	return {
		result,
		zf: result === 0,
		cf,
		sf: (result & 0x80000000) !== 0,
		of: false,
	};
}

export function bzhi64(src1: bigint, src2: bigint): FlagsResult64 {
	const index = Number(src2 & 0xffn);
	const v = BigInt.asUintN(64, src1);
	const cf = index >= 64;
	const result = cf ? v : v & ((1n << BigInt(index)) - 1n);
	return {
		result,
		zf: result === 0n,
		cf,
		sf: (result & SIGN64) !== 0n,
		of: false,
	};
}

export function bzhi(src1: number, src2: number): FlagsResult32;
export function bzhi(src1: bigint, src2: bigint): FlagsResult64;
export function bzhi(src1: number | bigint, src2: number | bigint): FlagsResult32 | FlagsResult64 {
	if (typeof src1 === 'bigint') {
		return bzhi64(src1, src2 as bigint);
	}
	return bzhi32(src1, src2 as number);
}

export function mulx32(a: number, b: number): { lo: number; hi: number } {
	const prod = BigInt(a >>> 0) * BigInt(b >>> 0);
	return {
		lo: Number(prod & 0xffffffffn),
		hi: Number((prod >> 32n) & 0xffffffffn),
	};
}

export function mulx64(a: bigint, b: bigint): { lo: bigint; hi: bigint } {
	const prod = BigInt.asUintN(64, a) * BigInt.asUintN(64, b);
	return {
		lo: prod & MASK64,
		hi: (prod >> 64n) & MASK64,
	};
}

export function pdep32(src: number, mask: number): number {
	const s = src >>> 0;
	const m = mask >>> 0;
	let res = 0;
	let k = 0;
	for (let i = 0; i < 32; i++) {
		if ((m >>> i) & 1) {
			if ((s >>> k) & 1) {
				res |= 1 << i;
			}
			k++;
		}
	}
	return res >>> 0;
}

export function pdep64(src: bigint, mask: bigint): bigint {
	const s = BigInt.asUintN(64, src);
	const m = BigInt.asUintN(64, mask);
	let res = 0n;
	let k = 0n;
	for (let i = 0n; i < 64n; i++) {
		if ((m >> i) & 1n) {
			if ((s >> k) & 1n) {
				res |= 1n << i;
			}
			k++;
		}
	}
	return res;
}

export function pext32(src: number, mask: number): number {
	const s = src >>> 0;
	const m = mask >>> 0;
	let res = 0;
	let k = 0;
	for (let i = 0; i < 32; i++) {
		if ((m >>> i) & 1) {
			if ((s >>> i) & 1) {
				res |= 1 << k;
			}
			k++;
		}
	}
	return res >>> 0;
}

export function pext64(src: bigint, mask: bigint): bigint {
	const s = BigInt.asUintN(64, src);
	const m = BigInt.asUintN(64, mask);
	let res = 0n;
	let k = 0n;
	for (let i = 0n; i < 64n; i++) {
		if ((m >> i) & 1n) {
			if ((s >> i) & 1n) {
				res |= 1n << k;
			}
			k++;
		}
	}
	return res;
}

export function rorx32(src: number, imm8: number): number {
	const v = src >>> 0;
	const c = imm8 & 31;
	if (c === 0) return v;
	return ((v >>> c) | (v << (32 - c))) >>> 0;
}

export function rorx64(src: bigint, imm8: number): bigint {
	const v = BigInt.asUintN(64, src);
	const c = BigInt(imm8 & 63);
	if (c === 0n) return v;
	return BigInt.asUintN(64, (v >> c) | (v << (64n - c)));
}

export function sarx32(src: number, count: number): number {
	return ((src | 0) >> (count & 31)) >>> 0;
}

export function sarx64(src: bigint, count: bigint | number): bigint {
	const c = BigInt(Number(typeof count === 'bigint' ? count & 63n : count & 63));
	return BigInt.asUintN(64, BigInt.asIntN(64, src) >> c);
}

export function sarx(src: number, count: number): number;
export function sarx(src: bigint, count: bigint | number): bigint;
export function sarx(src: number | bigint, count: number | bigint): number | bigint {
	if (typeof src === 'bigint') {
		return sarx64(src, count);
	}
	return sarx32(src, Number(count));
}

export function shlx32(src: number, count: number): number {
	return ((src >>> 0) << (count & 31)) >>> 0;
}

export function shlx64(src: bigint, count: bigint | number): bigint {
	const c = BigInt(Number(typeof count === 'bigint' ? count & 63n : count & 63));
	return BigInt.asUintN(64, BigInt.asUintN(64, src) << c);
}

export function shlx(src: number, count: number): number;
export function shlx(src: bigint, count: bigint | number): bigint;
export function shlx(src: number | bigint, count: number | bigint): number | bigint {
	if (typeof src === 'bigint') {
		return shlx64(src, count);
	}
	return shlx32(src, Number(count));
}

export function shrx32(src: number, count: number): number {
	return ((src >>> 0) >>> (count & 31)) >>> 0;
}

export function shrx64(src: bigint, count: bigint | number): bigint {
	const c = BigInt(Number(typeof count === 'bigint' ? count & 63n : count & 63));
	return BigInt.asUintN(64, BigInt.asUintN(64, src) >> c);
}

export function shrx(src: number, count: number): number;
export function shrx(src: bigint, count: bigint | number): bigint;
export function shrx(src: number | bigint, count: number | bigint): number | bigint {
	if (typeof src === 'bigint') {
		return shrx64(src, count);
	}
	return shrx32(src, Number(count));
}

// ADX (independent carry chains: ADCX touches CF only, ADOX touches OF only)

export function adcx32(dst: number, src: number, cf: boolean): { result: number; cf: boolean } {
	const sum = (dst >>> 0) + (src >>> 0) + (cf ? 1 : 0);
	return {
		result: sum >>> 0,
		cf: sum > 0xffffffff,
	};
}

export function adcx64(dst: bigint, src: bigint, cf: boolean): { result: bigint; cf: boolean } {
	const sum = BigInt.asUintN(64, dst) + BigInt.asUintN(64, src) + (cf ? 1n : 0n);
	return {
		result: sum & MASK64,
		cf: (sum >> 64n) !== 0n,
	};
}

export function adox32(dst: number, src: number, of: boolean): { result: number; of: boolean } {
	const sum = (dst >>> 0) + (src >>> 0) + (of ? 1 : 0);
	return {
		result: sum >>> 0,
		of: sum > 0xffffffff,
	};
}

export function adox64(dst: bigint, src: bigint, of: boolean): { result: bigint; of: boolean } {
	const sum = BigInt.asUintN(64, dst) + BigInt.asUintN(64, src) + (of ? 1n : 0n);
	return {
		result: sum & MASK64,
		of: (sum >> 64n) !== 0n,
	};
}

// MOVBE

export function bswap16(v: number): number {
	return (((v & 0xff) << 8) | ((v >>> 8) & 0xff)) & 0xffff;
}

export function bswap32(v: number): number {
	return (
		(((v & 0xff) << 24) |
			((v & 0xff00) << 8) |
			((v >>> 8) & 0xff00) |
			((v >>> 24) & 0xff)) >>>
		0
	);
}

export function bswap64(v: bigint): bigint {
	const x = BigInt.asUintN(64, v);
	let out = 0n;
	for (let i = 0n; i < 8n; i++) {
		const byte = (x >> (i * 8n)) & 0xffn;
		out |= byte << ((7n - i) * 8n);
	}
	return out;
}

// Internal scratch views for IEEE 754 bit conversions.

const scratchBuf = new ArrayBuffer(8);
const scratchF32 = new Float32Array(scratchBuf);
const scratchU32 = new Uint32Array(scratchBuf);
const scratchF64 = new Float64Array(scratchBuf);
const scratchU64 = new BigUint64Array(scratchBuf);

function f32ToBits(v: number): number {
	scratchF32[0] = v;
	return scratchU32[0];
}

function bitsToF32(b: number): number {
	scratchU32[0] = b >>> 0;
	return scratchF32[0];
}

function f64ToBits(v: number): bigint {
	scratchF64[0] = v;
	return scratchU64[0];
}

function bitsToF64(b: bigint): number {
	scratchU64[0] = b;
	return scratchF64[0];
}

// F16C: IEEE 754 binary16 <-> binary32 conversions.

export function halfToFloat32(u16: number): number {
	const h = u16 & 0xffff;
	const sign = (h >>> 15) & 1;
	const exp = (h >>> 10) & 0x1f;
	const frac = h & 0x3ff;

	if (exp === 0) {
		if (frac === 0) {
			return bitsToF32(sign << 31);
		}
		// Normalize binary16 subnormal into binary32 normal.
		let m = frac;
		let e = 127 - 14;
		while ((m & 0x400) === 0) {
			m <<= 1;
			e--;
		}
		m &= 0x3ff;
		return bitsToF32((sign << 31) | (e << 23) | (m << 13));
	}

	if (exp === 31) {
		if (frac === 0) {
			return bitsToF32((sign << 31) | 0x7f800000);
		}
		// Quiet NaN preserving sign and payload.
		return bitsToF32((sign << 31) | 0x7fc00000 | (frac << 13));
	}

	return bitsToF32((sign << 31) | ((exp + 112) << 23) | (frac << 13));
}

function shouldRoundUp(
	mode: number,
	sign: number,
	lsbOdd: boolean,
	aboveHalf: boolean,
	exactHalf: boolean,
	anyRem: boolean
): boolean {
	switch (mode & 3) {
		case 0: // Round to nearest even
			return aboveHalf || (exactHalf && lsbOdd);
		case 1: // Round toward -Infinity
			return sign === 1 && anyRem;
		case 2: // Round toward +Infinity
			return sign === 0 && anyRem;
		case 3: // Round toward zero
		default:
			return false;
	}
}

export function float32ToHalf(f32: number, roundingMode = 0): number {
	const bits = f32ToBits(Math.fround(f32));
	const sign = (bits >>> 31) & 1;
	const exp = (bits >>> 23) & 0xff;
	const frac = bits & 0x7fffff;
	const mode = roundingMode & 3;

	if (exp === 255) {
		if (frac === 0) {
			return (sign << 15) | 0x7c00;
		}
		// Preserve NaN payload and quiet bit.
		return (sign << 15) | 0x7e00 | (frac >>> 13);
	}

	if (exp === 0 && frac === 0) {
		return sign << 15;
	}

	const hExp = exp - 127 + 15;

	if (hExp >= 31) {
		if (mode === 0) return (sign << 15) | 0x7c00;
		if (mode === 1) return sign === 1 ? 0xfc00 : 0x7bff;
		if (mode === 2) return sign === 0 ? 0x7c00 : 0xfbff;
		return (sign << 15) | 0x7bff;
	}

	if (hExp <= 0) {
		// Subnormal or underflow in binary16.
		const sig = exp === 0 ? frac : 0x800000 | frac;
		const shift = 14 - hExp;
		let mant = 0;
		let aboveHalf = false;
		let exactHalf = false;
		let anyRem = false;

		if (shift > 24) {
			anyRem = sig !== 0;
		} else if (shift === 24) {
			const half = 0x800000;
			exactHalf = sig === half;
			aboveHalf = sig > half;
			anyRem = sig !== 0;
		} else {
			mant = sig >>> shift;
			const remMask = (1 << shift) - 1;
			const rem = sig & remMask;
			const half = 1 << (shift - 1);
			exactHalf = rem === half;
			aboveHalf = rem > half;
			anyRem = rem !== 0;
		}

		if (shouldRoundUp(mode, sign, (mant & 1) !== 0, aboveHalf, exactHalf, anyRem)) {
			mant++;
		}
		if (mant >= 0x400) {
			return (sign << 15) | 0x0400;
		}
		return (sign << 15) | mant;
	}

	let mant = frac >>> 13;
	const rem = frac & 0x1fff;
	const aboveHalf = rem > 0x1000;
	const exactHalf = rem === 0x1000;
	const anyRem = rem !== 0;

	if (shouldRoundUp(mode, sign, (mant & 1) !== 0, aboveHalf, exactHalf, anyRem)) {
		mant++;
		if (mant === 0x400) {
			const nextExp = hExp + 1;
			if (nextExp >= 31) {
				return (sign << 15) | 0x7c00;
			}
			return (sign << 15) | (nextExp << 10);
		}
	}
	return (sign << 15) | (hExp << 10) | mant;
}

export function vcvtph2ps(src128: Uint8Array, is256 = false): Uint8Array {
	const lanes = is256 ? 8 : 4;
	const out = new Uint8Array(lanes * 4);
	const sv = new DataView(src128.buffer, src128.byteOffset, src128.byteLength);
	const dv = new DataView(out.buffer);
	for (let i = 0; i < lanes; i++) {
		const h = sv.getUint16(i * 2, true);
		dv.setFloat32(i * 4, halfToFloat32(h), true);
	}
	return out;
}

export function vcvtps2ph(src: Uint8Array, imm8 = 0): Uint8Array {
	const lanes = src.length >= 32 ? 8 : 4;
	const out = new Uint8Array(16);
	const sv = new DataView(src.buffer, src.byteOffset, src.byteLength);
	const dv = new DataView(out.buffer);
	const mode = imm8 & 3;
	for (let i = 0; i < lanes; i++) {
		const f = sv.getFloat32(i * 4, true);
		dv.setUint16(i * 2, float32ToHalf(f, mode), true);
	}
	return out;
}

// FMA3: exact single-rounding fma32 and fma64.

const VELTKAMP_SPLIT = 134217729; // 2^27 + 1

function twoSum(a: number, b: number): [number, number] {
	const s = a + b;
	const v = s - a;
	const e = a - (s - v) + (b - v);
	return [s, e];
}

function twoProd(a: number, b: number): [number, number] {
	const p = a * b;
	const ca = VELTKAMP_SPLIT * a;
	const ah = ca - (ca - a);
	const al = a - ah;
	const cb = VELTKAMP_SPLIT * b;
	const bh = cb - (cb - b);
	const bl = b - bh;
	const e = ah * bh - p + ah * bl + al * bh + al * bl;
	return [p, e];
}

export function fma32(a: number, b: number, c: number): number {
	const fa = Math.fround(a);
	const fb = Math.fround(b);
	const fc = Math.fround(c);

	// Product of two binary32 values is always exact in binary64.
	const p = fa * fb;
	if (!Number.isFinite(p) || !Number.isFinite(fc)) {
		return Math.fround(p + fc);
	}

	const [s, e] = twoSum(p, fc);
	if (e === 0 || s === 0) {
		return Math.fround(s);
	}

	// Round-to-odd on binary64 prevents double-rounding when narrowing to binary32.
	let bits = f64ToBits(s);
	if ((bits & 1n) === 0n) {
		if (s > 0 === e > 0) {
			bits += 1n;
		} else {
			bits -= 1n;
		}
		return Math.fround(bitsToF64(bits));
	}
	return Math.fround(s);
}

function bitLength(n: bigint): number {
	if (n === 0n) return 0;
	return n.toString(2).length;
}

function decomposeF64(v: number): { sign: number; sig: bigint; exp: number } {
	const bits = f64ToBits(v);
	const sign = Number((bits >> 63n) & 1n);
	const rawExp = Number((bits >> 52n) & 0x7ffn);
	const frac = bits & 0xfffffffffffffn;
	if (rawExp === 0) {
		return { sign, sig: frac, exp: -1074 };
	}
	return { sign, sig: 0x10000000000000n | frac, exp: rawExp - 1075 };
}

function fma64ExactBigInt(a: number, b: number, c: number): number {
	const da = decomposeF64(a);
	const db = decomposeF64(b);
	const dc = decomposeF64(c);

	const prodSign = da.sign ^ db.sign;
	const prodMag = da.sig * db.sig;
	const prodExp = da.exp + db.exp;

	if (prodMag === 0n) {
		if (dc.sig === 0n) {
			return prodSign === 1 && dc.sign === 1 ? -0 : 0;
		}
		return c;
	}
	if (dc.sig === 0n) {
		return a * b;
	}

	const minExp = Math.min(prodExp, dc.exp);
	const pScaled = prodMag << BigInt(prodExp - minExp);
	const cScaled = dc.sig << BigInt(dc.exp - minExp);
	const pSigned = prodSign === 1 ? -pScaled : pScaled;
	const cSigned = dc.sign === 1 ? -cScaled : cScaled;
	const total = pSigned + cSigned;

	if (total === 0n) {
		return 0;
	}

	const outSign = total < 0n ? 1n : 0n;
	const absTotal = total < 0n ? -total : total;
	const len = bitLength(absTotal);

	// Value is absTotal * 2^minExp; MSB sits at 2^(minExp + len - 1).
	const msbExp = minExp + len - 1;

	if (msbExp > 1023) {
		return outSign === 1n ? -Infinity : Infinity;
	}

	// For normals, keep 53 bits (shift = len - 53). For subnormals, target LSB at 2^-1074.
	const targetShift = msbExp < -1022 ? -1074 - minExp : len - 53;

	let mant: bigint;
	let finalExp = msbExp;

	if (targetShift <= 0) {
		mant = absTotal << BigInt(-targetShift);
	} else {
		const shiftBig = BigInt(targetShift);
		mant = absTotal >> shiftBig;
		const remMask = (1n << shiftBig) - 1n;
		const rem = absTotal & remMask;
		const half = 1n << (shiftBig - 1n);
		if (rem > half || (rem === half && (mant & 1n) === 1n)) {
			mant += 1n;
		}
	}

	if (msbExp < -1022) {
		if (mant >= 0x10000000000000n) {
			// Rounded up into smallest normal.
			return bitsToF64((outSign << 63n) | (1n << 52n));
		}
		return bitsToF64((outSign << 63n) | mant);
	}

	if (mant >= 0x20000000000000n) {
		mant >>= 1n;
		finalExp += 1;
		if (finalExp > 1023) {
			return outSign === 1n ? -Infinity : Infinity;
		}
	}

	const biasedExp = BigInt(finalExp + 1023);
	const frac = mant & 0xfffffffffffffn;
	return bitsToF64((outSign << 63n) | (biasedExp << 52n) | frac);
}

export function fma64(a: number, b: number, c: number): number {
	if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) {
		return a * b + c;
	}
	if (a === 0 || b === 0) {
		return a * b + c;
	}
	if (c === 0) {
		return a * b;
	}

	// Fast path using Dekker-Veltkamp TwoProd + TwoSum when operands are well within normal range.
	const absA = Math.abs(a);
	const absB = Math.abs(b);
	const absC = Math.abs(c);
	if (
		absA > 1e-120 &&
		absA < 1e120 &&
		absB > 1e-120 &&
		absB < 1e120 &&
		absC > 1e-240 &&
		absC < 1e240
	) {
		const [p, pe] = twoProd(a, b);
		const [s1, t1] = twoSum(p, c);
		const [s2, t2] = twoSum(pe, t1);
		const [hi, lo] = twoSum(s1, s2);
		// If lo is non-zero and not near a halfway tie with t2, hi + lo is exact; otherwise use exact BigInt.
		if (t2 === 0 && lo === 0) {
			return hi;
		}
		if (hi !== 0 && lo !== 0) {
			const sumLo = lo + t2;
			// Check whether lo + t2 could straddle a tie boundary of hi.
			const candidate = hi + sumLo;
			if (candidate === hi + lo && Math.abs(t2) < Math.abs(lo) * 0.25) {
				return candidate;
			}
		}
	}

	return fma64ExactBigInt(a, b, c);
}

export type FmaOp = 'fmadd' | 'fmsub' | 'fnmadd' | 'fnmsub' | 'fmaddsub' | 'fmsubadd';
export type FmaOrder = '132' | '213' | '231';
export type FmaType = 'ps' | 'pd' | 'ss' | 'sd';

function selectFmaOperands(
	order: FmaOrder,
	op1: number,
	op2: number,
	op3: number
): [number, number, number] {
	switch (order) {
		case '132':
			return [op1, op3, op2];
		case '213':
			return [op2, op1, op3];
		case '231':
			return [op2, op3, op1];
	}
}

function evalFmaLane(
	op: FmaOp,
	isF64: boolean,
	lane: number,
	x: number,
	y: number,
	z: number
): number {
	const fn = isF64 ? fma64 : fma32;
	switch (op) {
		case 'fmadd':
			return fn(x, y, z);
		case 'fmsub':
			return fn(x, y, -z);
		case 'fnmadd':
			return fn(-x, y, z);
		case 'fnmsub':
			return fn(-x, y, -z);
		case 'fmaddsub':
			return (lane & 1) === 0 ? fn(x, y, -z) : fn(x, y, z);
		case 'fmsubadd':
			return (lane & 1) === 0 ? fn(x, y, z) : fn(x, y, -z);
	}
}

export function execFma(
	op: FmaOp,
	order: FmaOrder,
	type: FmaType,
	op1: Uint8Array,
	op2: Uint8Array,
	op3: Uint8Array
): Uint8Array {
	const isScalar = type === 'ss' || type === 'sd';
	const isF64 = type === 'pd' || type === 'sd';
	const len = isScalar ? 16 : op1.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const v1 = new DataView(op1.buffer, op1.byteOffset, op1.byteLength);
	const v2 = new DataView(op2.buffer, op2.byteOffset, op2.byteLength);
	const v3 = new DataView(op3.buffer, op3.byteOffset, op3.byteLength);
	const vo = new DataView(out.buffer);

	if (isScalar) {
		out.set(op1.subarray(0, 16));
		const a = isF64 ? v1.getFloat64(0, true) : v1.getFloat32(0, true);
		const b = isF64 ? v2.getFloat64(0, true) : v2.getFloat32(0, true);
		const c = isF64 ? v3.getFloat64(0, true) : v3.getFloat32(0, true);
		const [x, y, z] = selectFmaOperands(order, a, b, c);
		const res = evalFmaLane(op, isF64, 0, x, y, z);
		if (isF64) {
			vo.setFloat64(0, res, true);
		} else {
			vo.setFloat32(0, res, true);
		}
		return out;
	}

	const elemSize = isF64 ? 8 : 4;
	const lanes = len / elemSize;
	for (let i = 0; i < lanes; i++) {
		const off = i * elemSize;
		const a = isF64 ? v1.getFloat64(off, true) : v1.getFloat32(off, true);
		const b = isF64 ? v2.getFloat64(off, true) : v2.getFloat32(off, true);
		const c = isF64 ? v3.getFloat64(off, true) : v3.getFloat32(off, true);
		const [x, y, z] = selectFmaOperands(order, a, b, c);
		const res = evalFmaLane(op, isF64, i, x, y, z);
		if (isF64) {
			vo.setFloat64(off, res, true);
		} else {
			vo.setFloat32(off, res, true);
		}
	}
	return out;
}

export const vfmadd132ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '132', 'ps', a, b, c);
export const vfmadd213ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '213', 'ps', a, b, c);
export const vfmadd231ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '231', 'ps', a, b, c);
export const vfmadd132pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '132', 'pd', a, b, c);
export const vfmadd213pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '213', 'pd', a, b, c);
export const vfmadd231pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '231', 'pd', a, b, c);
export const vfmadd132ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '132', 'ss', a, b, c);
export const vfmadd213ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '213', 'ss', a, b, c);
export const vfmadd231ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '231', 'ss', a, b, c);
export const vfmadd132sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '132', 'sd', a, b, c);
export const vfmadd213sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '213', 'sd', a, b, c);
export const vfmadd231sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmadd', '231', 'sd', a, b, c);

export const vfmsub132ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '132', 'ps', a, b, c);
export const vfmsub213ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '213', 'ps', a, b, c);
export const vfmsub231ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '231', 'ps', a, b, c);
export const vfmsub132pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '132', 'pd', a, b, c);
export const vfmsub213pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '213', 'pd', a, b, c);
export const vfmsub231pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '231', 'pd', a, b, c);
export const vfmsub132ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '132', 'ss', a, b, c);
export const vfmsub213ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '213', 'ss', a, b, c);
export const vfmsub231ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '231', 'ss', a, b, c);
export const vfmsub132sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '132', 'sd', a, b, c);
export const vfmsub213sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '213', 'sd', a, b, c);
export const vfmsub231sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsub', '231', 'sd', a, b, c);

export const vfnmadd132ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '132', 'ps', a, b, c);
export const vfnmadd213ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '213', 'ps', a, b, c);
export const vfnmadd231ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '231', 'ps', a, b, c);
export const vfnmadd132pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '132', 'pd', a, b, c);
export const vfnmadd213pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '213', 'pd', a, b, c);
export const vfnmadd231pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '231', 'pd', a, b, c);
export const vfnmadd132ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '132', 'ss', a, b, c);
export const vfnmadd213ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '213', 'ss', a, b, c);
export const vfnmadd231ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '231', 'ss', a, b, c);
export const vfnmadd132sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '132', 'sd', a, b, c);
export const vfnmadd213sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '213', 'sd', a, b, c);
export const vfnmadd231sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmadd', '231', 'sd', a, b, c);

export const vfnmsub132ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '132', 'ps', a, b, c);
export const vfnmsub213ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '213', 'ps', a, b, c);
export const vfnmsub231ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '231', 'ps', a, b, c);
export const vfnmsub132pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '132', 'pd', a, b, c);
export const vfnmsub213pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '213', 'pd', a, b, c);
export const vfnmsub231pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '231', 'pd', a, b, c);
export const vfnmsub132ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '132', 'ss', a, b, c);
export const vfnmsub213ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '213', 'ss', a, b, c);
export const vfnmsub231ss = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '231', 'ss', a, b, c);
export const vfnmsub132sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '132', 'sd', a, b, c);
export const vfnmsub213sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '213', 'sd', a, b, c);
export const vfnmsub231sd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fnmsub', '231', 'sd', a, b, c);

export const vfmaddsub132ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmaddsub', '132', 'ps', a, b, c);
export const vfmaddsub213ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmaddsub', '213', 'ps', a, b, c);
export const vfmaddsub231ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmaddsub', '231', 'ps', a, b, c);
export const vfmaddsub132pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmaddsub', '132', 'pd', a, b, c);
export const vfmaddsub213pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmaddsub', '213', 'pd', a, b, c);
export const vfmaddsub231pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmaddsub', '231', 'pd', a, b, c);

export const vfmsubadd132ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsubadd', '132', 'ps', a, b, c);
export const vfmsubadd213ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsubadd', '213', 'ps', a, b, c);
export const vfmsubadd231ps = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsubadd', '231', 'ps', a, b, c);
export const vfmsubadd132pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsubadd', '132', 'pd', a, b, c);
export const vfmsubadd213pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsubadd', '213', 'pd', a, b, c);
export const vfmsubadd231pd = (a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array => execFma('fmsubadd', '231', 'pd', a, b, c);

// AVX / AVX2 floating-point & integer vector operations (128-bit and 256-bit).

function mapF32Binary(a: Uint8Array, b: Uint8Array, fn: (x: number, y: number) => number): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 4) {
		vo.setFloat32(off, fn(va.getFloat32(off, true), vb.getFloat32(off, true)), true);
	}
	return out;
}

function mapF64Binary(a: Uint8Array, b: Uint8Array, fn: (x: number, y: number) => number): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 8) {
		vo.setFloat64(off, fn(va.getFloat64(off, true), vb.getFloat64(off, true)), true);
	}
	return out;
}

function mapByteBinary(a: Uint8Array, b: Uint8Array, fn: (x: number, y: number) => number): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	for (let i = 0; i < len; i++) {
		out[i] = fn(a[i], b[i]) & 0xff;
	}
	return out;
}

export const vaddps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF32Binary(a, b, (x, y) => Math.fround(x + y));
export const vaddpd = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF64Binary(a, b, (x, y) => x + y);
export const vsubps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF32Binary(a, b, (x, y) => Math.fround(x - y));
export const vsubpd = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF64Binary(a, b, (x, y) => x - y);
export const vmulps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF32Binary(a, b, (x, y) => Math.fround(x * y));
export const vmulpd = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF64Binary(a, b, (x, y) => x * y);
export const vdivps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF32Binary(a, b, (x, y) => Math.fround(x / y));
export const vdivpd = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF64Binary(a, b, (x, y) => x / y);
export const vminps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF32Binary(a, b, (x, y) => (x < y ? x : y));
export const vminpd = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF64Binary(a, b, (x, y) => (x < y ? x : y));
export const vmaxps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF32Binary(a, b, (x, y) => (x > y ? x : y));
export const vmaxpd = (a: Uint8Array, b: Uint8Array): Uint8Array => mapF64Binary(a, b, (x, y) => (x > y ? x : y));

export function vsqrtps(a: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 4) {
		vo.setFloat32(off, Math.fround(Math.sqrt(va.getFloat32(off, true))), true);
	}
	return out;
}

export function vsqrtpd(a: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 8) {
		vo.setFloat64(off, Math.sqrt(va.getFloat64(off, true)), true);
	}
	return out;
}

export const vandps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapByteBinary(a, b, (x, y) => x & y);
export const vandpd = vandps;
export const vandnps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapByteBinary(a, b, (x, y) => ~x & y);
export const vandnpd = vandnps;
export const vorps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapByteBinary(a, b, (x, y) => x | y);
export const vorpd = vorps;
export const vxorps = (a: Uint8Array, b: Uint8Array): Uint8Array => mapByteBinary(a, b, (x, y) => x ^ y);
export const vxorpd = vxorps;

export const vpand = vandps;
export const vpandn = vandnps;
export const vpor = vorps;
export const vpxor = vxorps;

export const vpaddb = (a: Uint8Array, b: Uint8Array): Uint8Array => mapByteBinary(a, b, (x, y) => x + y);
export const vpsubb = (a: Uint8Array, b: Uint8Array): Uint8Array => mapByteBinary(a, b, (x, y) => x - y);

export function vpaddw(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 2) {
		vo.setUint16(off, (va.getUint16(off, true) + vb.getUint16(off, true)) & 0xffff, true);
	}
	return out;
}

export function vpsubw(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 2) {
		vo.setUint16(off, (va.getUint16(off, true) - vb.getUint16(off, true)) & 0xffff, true);
	}
	return out;
}

export function vpaddd(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 4) {
		vo.setUint32(off, (va.getUint32(off, true) + vb.getUint32(off, true)) >>> 0, true);
	}
	return out;
}

export function vpsubd(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 4) {
		vo.setUint32(off, (va.getUint32(off, true) - vb.getUint32(off, true)) >>> 0, true);
	}
	return out;
}

export function vpaddq(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 8) {
		vo.setBigUint64(off, BigInt.asUintN(64, va.getBigUint64(off, true) + vb.getBigUint64(off, true)), true);
	}
	return out;
}

export function vpsubq(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 8) {
		vo.setBigUint64(off, BigInt.asUintN(64, va.getBigUint64(off, true) - vb.getBigUint64(off, true)), true);
	}
	return out;
}

export const vpcmpeqb = (a: Uint8Array, b: Uint8Array): Uint8Array =>
	mapByteBinary(a, b, (x, y) => (x === y ? 0xff : 0));

export function vpcmpeqw(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 2) {
		vo.setUint16(off, va.getUint16(off, true) === vb.getUint16(off, true) ? 0xffff : 0, true);
	}
	return out;
}

export function vpcmpeqd(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 4) {
		vo.setUint32(off, va.getUint32(off, true) === vb.getUint32(off, true) ? 0xffffffff : 0, true);
	}
	return out;
}

export function vpcmpeqq(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 8) {
		vo.setBigUint64(off, va.getBigUint64(off, true) === vb.getBigUint64(off, true) ? MASK64 : 0n, true);
	}
	return out;
}

export const vpcmpgtb = (a: Uint8Array, b: Uint8Array): Uint8Array =>
	mapByteBinary(a, b, (x, y) => (((x << 24) >> 24) > ((y << 24) >> 24) ? 0xff : 0));

export function vpcmpgtw(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 2) {
		vo.setUint16(off, va.getInt16(off, true) > vb.getInt16(off, true) ? 0xffff : 0, true);
	}
	return out;
}

export function vpcmpgtd(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 4) {
		vo.setUint32(off, va.getInt32(off, true) > vb.getInt32(off, true) ? 0xffffffff : 0, true);
	}
	return out;
}

export function vpcmpgtq(a: Uint8Array, b: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 8) {
		vo.setBigUint64(off, va.getBigInt64(off, true) > vb.getBigInt64(off, true) ? MASK64 : 0n, true);
	}
	return out;
}

export function vpshufb(src: Uint8Array, ctrl: Uint8Array): Uint8Array {
	const len = src.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	for (let lane = 0; lane < len; lane += 16) {
		for (let i = 0; i < 16; i++) {
			const c = ctrl[lane + i];
			out[lane + i] = c & 0x80 ? 0 : src[lane + (c & 0x0f)];
		}
	}
	return out;
}

export function vpsllvd(src: Uint8Array, counts: Uint8Array): Uint8Array {
	const len = src.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const vs = new DataView(src.buffer, src.byteOffset, src.byteLength);
	const vc = new DataView(counts.buffer, counts.byteOffset, counts.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 4) {
		const c = vc.getUint32(off, true);
		vo.setUint32(off, c >= 32 ? 0 : (vs.getUint32(off, true) << c) >>> 0, true);
	}
	return out;
}

export function vpsllvq(src: Uint8Array, counts: Uint8Array): Uint8Array {
	const len = src.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const vs = new DataView(src.buffer, src.byteOffset, src.byteLength);
	const vc = new DataView(counts.buffer, counts.byteOffset, counts.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 8) {
		const c = vc.getBigUint64(off, true);
		vo.setBigUint64(off, c >= 64n ? 0n : BigInt.asUintN(64, vs.getBigUint64(off, true) << c), true);
	}
	return out;
}

export function vpsrlvd(src: Uint8Array, counts: Uint8Array): Uint8Array {
	const len = src.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const vs = new DataView(src.buffer, src.byteOffset, src.byteLength);
	const vc = new DataView(counts.buffer, counts.byteOffset, counts.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 4) {
		const c = vc.getUint32(off, true);
		vo.setUint32(off, c >= 32 ? 0 : vs.getUint32(off, true) >>> c, true);
	}
	return out;
}

export function vpsrlvq(src: Uint8Array, counts: Uint8Array): Uint8Array {
	const len = src.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const vs = new DataView(src.buffer, src.byteOffset, src.byteLength);
	const vc = new DataView(counts.buffer, counts.byteOffset, counts.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 8) {
		const c = vc.getBigUint64(off, true);
		vo.setBigUint64(off, c >= 64n ? 0n : vs.getBigUint64(off, true) >> c, true);
	}
	return out;
}

export function vpsravd(src: Uint8Array, counts: Uint8Array): Uint8Array {
	const len = src.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const vs = new DataView(src.buffer, src.byteOffset, src.byteLength);
	const vc = new DataView(counts.buffer, counts.byteOffset, counts.byteLength);
	const vo = new DataView(out.buffer);
	for (let off = 0; off < len; off += 4) {
		const val = vs.getInt32(off, true);
		const c = vc.getUint32(off, true);
		vo.setUint32(off, c >= 32 ? (val < 0 ? 0xffffffff : 0) : (val >> c) >>> 0, true);
	}
	return out;
}

// Broadcasts

export function vbroadcastss(src: Uint8Array, is256 = true): Uint8Array {
	const len = is256 ? 32 : 16;
	const out = new Uint8Array(len);
	for (let off = 0; off < len; off += 4) {
		out[off] = src[0];
		out[off + 1] = src[1];
		out[off + 2] = src[2];
		out[off + 3] = src[3];
	}
	return out;
}

export function vbroadcastsd(src: Uint8Array): Uint8Array {
	const out = new Uint8Array(32);
	for (let off = 0; off < 32; off += 8) {
		out.set(src.subarray(0, 8), off);
	}
	return out;
}

export function vbroadcastf128(src128: Uint8Array): Uint8Array {
	const out = new Uint8Array(32);
	out.set(src128.subarray(0, 16), 0);
	out.set(src128.subarray(0, 16), 16);
	return out;
}

export const vbroadcasti128 = vbroadcastf128;

export function vpbroadcastb(src: Uint8Array, is256 = true): Uint8Array {
	const out = new Uint8Array(is256 ? 32 : 16);
	out.fill(src[0]);
	return out;
}

export function vpbroadcastw(src: Uint8Array, is256 = true): Uint8Array {
	const len = is256 ? 32 : 16;
	const out = new Uint8Array(len);
	for (let off = 0; off < len; off += 2) {
		out[off] = src[0];
		out[off + 1] = src[1];
	}
	return out;
}

export const vpbroadcastd = vbroadcastss;

export function vpbroadcastq(src: Uint8Array, is256 = true): Uint8Array {
	const len = is256 ? 32 : 16;
	const out = new Uint8Array(len);
	for (let off = 0; off < len; off += 8) {
		out.set(src.subarray(0, 8), off);
	}
	return out;
}

// Permutes, inserts, extracts, tests, blends

export function vperm2f128(a256: Uint8Array, b256: Uint8Array, imm8: number): Uint8Array {
	const out = new Uint8Array(32);
	const pick = (ctrl: number, dstOff: number): void => {
		if (ctrl & 0x08) {
			return;
		}
		switch (ctrl & 0x03) {
			case 0:
				out.set(a256.subarray(0, 16), dstOff);
				break;
			case 1:
				out.set(a256.subarray(16, 32), dstOff);
				break;
			case 2:
				out.set(b256.subarray(0, 16), dstOff);
				break;
			case 3:
				out.set(b256.subarray(16, 32), dstOff);
				break;
		}
	};
	pick(imm8 & 0x0f, 0);
	pick((imm8 >>> 4) & 0x0f, 16);
	return out;
}

export const vperm2i128 = vperm2f128;

export function vpermd(idx256: Uint8Array, src256: Uint8Array): Uint8Array {
	const out = new Uint8Array(32);
	const vi = new DataView(idx256.buffer, idx256.byteOffset, idx256.byteLength);
	const vs = new DataView(src256.buffer, src256.byteOffset, src256.byteLength);
	const vo = new DataView(out.buffer);
	for (let i = 0; i < 8; i++) {
		const sel = vi.getUint32(i * 4, true) & 7;
		vo.setUint32(i * 4, vs.getUint32(sel * 4, true), true);
	}
	return out;
}

export function vpermq(src256: Uint8Array, imm8: number): Uint8Array {
	const out = new Uint8Array(32);
	const vs = new DataView(src256.buffer, src256.byteOffset, src256.byteLength);
	const vo = new DataView(out.buffer);
	for (let i = 0; i < 4; i++) {
		const sel = (imm8 >>> (i * 2)) & 3;
		vo.setBigUint64(i * 8, vs.getBigUint64(sel * 8, true), true);
	}
	return out;
}

export function vpermilps(src: Uint8Array, ctrlOrImm: number | Uint8Array): Uint8Array {
	const len = src.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const vs = new DataView(src.buffer, src.byteOffset, src.byteLength);
	const vo = new DataView(out.buffer);
	if (typeof ctrlOrImm === 'number') {
		for (let lane = 0; lane < len; lane += 16) {
			for (let i = 0; i < 4; i++) {
				const sel = (ctrlOrImm >>> (i * 2)) & 3;
				vo.setUint32(lane + i * 4, vs.getUint32(lane + sel * 4, true), true);
			}
		}
		return out;
	}
	const vc = new DataView(ctrlOrImm.buffer, ctrlOrImm.byteOffset, ctrlOrImm.byteLength);
	for (let lane = 0; lane < len; lane += 16) {
		for (let i = 0; i < 4; i++) {
			const sel = vc.getUint32(lane + i * 4, true) & 3;
			vo.setUint32(lane + i * 4, vs.getUint32(lane + sel * 4, true), true);
		}
	}
	return out;
}

export function vpermilpd(src: Uint8Array, ctrlOrImm: number | Uint8Array): Uint8Array {
	const len = src.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	const vs = new DataView(src.buffer, src.byteOffset, src.byteLength);
	const vo = new DataView(out.buffer);
	if (typeof ctrlOrImm === 'number') {
		for (let lane = 0; lane < len; lane += 16) {
			const laneIdx = lane >>> 4;
			for (let i = 0; i < 2; i++) {
				const sel = (ctrlOrImm >>> (laneIdx * 2 + i)) & 1;
				vo.setBigUint64(lane + i * 8, vs.getBigUint64(lane + sel * 8, true), true);
			}
		}
		return out;
	}
	const vc = new DataView(ctrlOrImm.buffer, ctrlOrImm.byteOffset, ctrlOrImm.byteLength);
	for (let lane = 0; lane < len; lane += 16) {
		for (let i = 0; i < 2; i++) {
			// Variable VPERMILPD selects using bit 1 of each 64-bit control lane.
			const sel = (vc.getUint32(lane + i * 8, true) >>> 1) & 1;
			vo.setBigUint64(lane + i * 8, vs.getBigUint64(lane + sel * 8, true), true);
		}
	}
	return out;
}

export function vinsertf128(a256: Uint8Array, b128: Uint8Array, imm8: number): Uint8Array {
	const out = new Uint8Array(32);
	out.set(a256.subarray(0, 32));
	const dstOff = (imm8 & 1) === 0 ? 0 : 16;
	out.set(b128.subarray(0, 16), dstOff);
	return out;
}

export const vinserti128 = vinsertf128;

export function vextractf128(a256: Uint8Array, imm8: number): Uint8Array {
	const srcOff = (imm8 & 1) === 0 ? 0 : 16;
	return a256.slice(srcOff, srcOff + 16);
}

export const vextracti128 = vextractf128;

export interface TestFlags {
	zf: boolean;
	cf: boolean;
	sf: boolean;
	of: boolean;
}

export function vtestps(a: Uint8Array, b: Uint8Array): TestFlags {
	const len = a.length >= 32 ? 32 : 16;
	let zf = true;
	let cf = true;
	for (let off = 3; off < len; off += 4) {
		const sa = (a[off] >>> 7) & 1;
		const sb = (b[off] >>> 7) & 1;
		if ((sa & sb) !== 0) zf = false;
		if (((sa ^ 1) & sb) !== 0) cf = false;
	}
	return { zf, cf, sf: false, of: false };
}

export function vtestpd(a: Uint8Array, b: Uint8Array): TestFlags {
	const len = a.length >= 32 ? 32 : 16;
	let zf = true;
	let cf = true;
	for (let off = 7; off < len; off += 8) {
		const sa = (a[off] >>> 7) & 1;
		const sb = (b[off] >>> 7) & 1;
		if ((sa & sb) !== 0) zf = false;
		if (((sa ^ 1) & sb) !== 0) cf = false;
	}
	return { zf, cf, sf: false, of: false };
}

export function vblendvps(a: Uint8Array, b: Uint8Array, mask: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	for (let off = 0; off < len; off += 4) {
		const pickB = (mask[off + 3] & 0x80) !== 0;
		const src = pickB ? b : a;
		out[off] = src[off];
		out[off + 1] = src[off + 1];
		out[off + 2] = src[off + 2];
		out[off + 3] = src[off + 3];
	}
	return out;
}

export function vblendvpd(a: Uint8Array, b: Uint8Array, mask: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	for (let off = 0; off < len; off += 8) {
		const pickB = (mask[off + 7] & 0x80) !== 0;
		const src = pickB ? b : a;
		out.set(src.subarray(off, off + 8), off);
	}
	return out;
}

export function vpblendvb(a: Uint8Array, b: Uint8Array, mask: Uint8Array): Uint8Array {
	const len = a.length >= 32 ? 32 : 16;
	const out = new Uint8Array(len);
	for (let i = 0; i < len; i++) {
		out[i] = (mask[i] & 0x80) !== 0 ? b[i] : a[i];
	}
	return out;
}

// Hardware Crypto ISA: AES-NI (FIPS-197)

const AES_SBOX = new Uint8Array([
	0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
	0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
	0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
	0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
	0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
	0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
	0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
	0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
	0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
	0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
	0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
	0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
	0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
	0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
	0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
	0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const AES_INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
	AES_INV_SBOX[AES_SBOX[i]] = i;
}

const SHIFT_ROWS = [0, 5, 10, 15, 4, 9, 14, 3, 8, 13, 2, 7, 12, 1, 6, 11];
const INV_SHIFT_ROWS = [0, 13, 10, 7, 4, 1, 14, 11, 8, 5, 2, 15, 12, 9, 6, 3];

function gfMul(a: number, b: number): number {
	let p = 0;
	let x = a & 0xff;
	let y = b & 0xff;
	for (let i = 0; i < 8; i++) {
		if (y & 1) p ^= x;
		const hi = x & 0x80;
		x = (x << 1) & 0xff;
		if (hi) x ^= 0x1b;
		y >>>= 1;
	}
	return p;
}

function mixColumns(state: Uint8Array): Uint8Array {
	const out = new Uint8Array(16);
	for (let c = 0; c < 16; c += 4) {
		const s0 = state[c];
		const s1 = state[c + 1];
		const s2 = state[c + 2];
		const s3 = state[c + 3];
		out[c] = gfMul(s0, 2) ^ gfMul(s1, 3) ^ s2 ^ s3;
		out[c + 1] = s0 ^ gfMul(s1, 2) ^ gfMul(s2, 3) ^ s3;
		out[c + 2] = s0 ^ s1 ^ gfMul(s2, 2) ^ gfMul(s3, 3);
		out[c + 3] = gfMul(s0, 3) ^ s1 ^ s2 ^ gfMul(s3, 2);
	}
	return out;
}

function invMixColumns(state: Uint8Array): Uint8Array {
	const out = new Uint8Array(16);
	for (let c = 0; c < 16; c += 4) {
		const s0 = state[c];
		const s1 = state[c + 1];
		const s2 = state[c + 2];
		const s3 = state[c + 3];
		out[c] = gfMul(s0, 14) ^ gfMul(s1, 11) ^ gfMul(s2, 13) ^ gfMul(s3, 9);
		out[c + 1] = gfMul(s0, 9) ^ gfMul(s1, 14) ^ gfMul(s2, 11) ^ gfMul(s3, 13);
		out[c + 2] = gfMul(s0, 13) ^ gfMul(s1, 9) ^ gfMul(s2, 14) ^ gfMul(s3, 11);
		out[c + 3] = gfMul(s0, 11) ^ gfMul(s1, 13) ^ gfMul(s2, 9) ^ gfMul(s3, 14);
	}
	return out;
}

export function aesenc(state: Uint8Array, roundKey: Uint8Array): Uint8Array {
	const tmp = new Uint8Array(16);
	for (let i = 0; i < 16; i++) {
		tmp[i] = AES_SBOX[state[SHIFT_ROWS[i]]];
	}
	const mixed = mixColumns(tmp);
	for (let i = 0; i < 16; i++) {
		mixed[i] ^= roundKey[i];
	}
	return mixed;
}

export function aesenclast(state: Uint8Array, roundKey: Uint8Array): Uint8Array {
	const out = new Uint8Array(16);
	for (let i = 0; i < 16; i++) {
		out[i] = AES_SBOX[state[SHIFT_ROWS[i]]] ^ roundKey[i];
	}
	return out;
}

export function aesdec(state: Uint8Array, roundKey: Uint8Array): Uint8Array {
	const tmp = new Uint8Array(16);
	for (let i = 0; i < 16; i++) {
		tmp[i] = AES_INV_SBOX[state[INV_SHIFT_ROWS[i]]];
	}
	const mixed = invMixColumns(tmp);
	for (let i = 0; i < 16; i++) {
		mixed[i] ^= roundKey[i];
	}
	return mixed;
}

export function aesdeclast(state: Uint8Array, roundKey: Uint8Array): Uint8Array {
	const out = new Uint8Array(16);
	for (let i = 0; i < 16; i++) {
		out[i] = AES_INV_SBOX[state[INV_SHIFT_ROWS[i]]] ^ roundKey[i];
	}
	return out;
}

export function aesimc(src: Uint8Array): Uint8Array {
	return invMixColumns(src);
}

export function aeskeygenassist(src: Uint8Array, rcon: number): Uint8Array {
	const out = new Uint8Array(16);
	const rc = rcon & 0xff;
	// SubWord(X1) -> dword 0, RotWord(SubWord(X1)) ^ RCON -> dword 1.
	const s10 = AES_SBOX[src[4]];
	const s11 = AES_SBOX[src[5]];
	const s12 = AES_SBOX[src[6]];
	const s13 = AES_SBOX[src[7]];
	out[0] = s10;
	out[1] = s11;
	out[2] = s12;
	out[3] = s13;
	out[4] = s11 ^ rc;
	out[5] = s12;
	out[6] = s13;
	out[7] = s10;

	// SubWord(X3) -> dword 2, RotWord(SubWord(X3)) ^ RCON -> dword 3.
	const s30 = AES_SBOX[src[12]];
	const s31 = AES_SBOX[src[13]];
	const s32 = AES_SBOX[src[14]];
	const s33 = AES_SBOX[src[15]];
	out[8] = s30;
	out[9] = s31;
	out[10] = s32;
	out[11] = s33;
	out[12] = s31 ^ rc;
	out[13] = s32;
	out[14] = s33;
	out[15] = s30;
	return out;
}

// PCLMULQDQ: 64x64 -> 128-bit carry-less multiply over GF(2).

export function pclmulqdq(a128: Uint8Array, b128: Uint8Array, imm8: number): Uint8Array {
	const va = new DataView(a128.buffer, a128.byteOffset, a128.byteLength);
	const vb = new DataView(b128.buffer, b128.byteOffset, b128.byteLength);
	const x = va.getBigUint64((imm8 & 0x01) !== 0 ? 8 : 0, true);
	const y = vb.getBigUint64((imm8 & 0x10) !== 0 ? 8 : 0, true);

	let prod = 0n;
	for (let i = 0n; i < 64n; i++) {
		if ((y >> i) & 1n) {
			prod ^= x << i;
		}
	}

	const out = new Uint8Array(16);
	const vo = new DataView(out.buffer);
	vo.setBigUint64(0, prod & MASK64, true);
	vo.setBigUint64(8, (prod >> 64n) & MASK64, true);
	return out;
}

// SHA-NI: SHA-1 and SHA-256 (NIST FIPS 180-4)

function rol32(v: number, n: number): number {
	return ((v << n) | (v >>> (32 - n))) >>> 0;
}

function ror32(v: number, n: number): number {
	return ((v >>> n) | (v << (32 - n))) >>> 0;
}

export function sha1rnds4(src1: Uint8Array, src2: Uint8Array, imm8: number): Uint8Array {
	const v1 = new DataView(src1.buffer, src1.byteOffset, src1.byteLength);
	const v2 = new DataView(src2.buffer, src2.byteOffset, src2.byteLength);

	let a = v1.getUint32(12, true);
	let b = v1.getUint32(8, true);
	let c = v1.getUint32(4, true);
	let d = v1.getUint32(0, true);
	let e = 0;

	const w = [
		v2.getUint32(12, true),
		v2.getUint32(8, true),
		v2.getUint32(4, true),
		v2.getUint32(0, true),
	];

	const fnId = imm8 & 3;
	const k =
		fnId === 0 ? 0x5a827999 : fnId === 1 ? 0x6ed9eba1 : fnId === 2 ? 0x8f1bbcdc : 0xca62c1d6;

	for (let i = 0; i < 4; i++) {
		let f: number;
		if (fnId === 0) {
			f = ((b & c) ^ (~b & d)) >>> 0;
		} else if (fnId === 2) {
			f = ((b & c) ^ (b & d) ^ (c & d)) >>> 0;
		} else {
			f = (b ^ c ^ d) >>> 0;
		}
		const nextA = (f + rol32(a, 5) + w[i] + (i === 0 ? 0 : e) + k) >>> 0;
		e = d;
		d = c;
		c = rol32(b, 30);
		b = a;
		a = nextA;
	}

	const out = new Uint8Array(16);
	const vo = new DataView(out.buffer);
	vo.setUint32(12, a, true);
	vo.setUint32(8, b, true);
	vo.setUint32(4, c, true);
	vo.setUint32(0, d, true);
	return out;
}

export function sha1nexte(src1: Uint8Array, src2: Uint8Array): Uint8Array {
	const v1 = new DataView(src1.buffer, src1.byteOffset, src1.byteLength);
	const v2 = new DataView(src2.buffer, src2.byteOffset, src2.byteLength);
	const out = new Uint8Array(16);
	out.set(src2.subarray(0, 16));
	const vo = new DataView(out.buffer);
	const tmp = rol32(v1.getUint32(12, true), 30);
	vo.setUint32(12, (v2.getUint32(12, true) + tmp) >>> 0, true);
	return out;
}

export function sha1msg1(src1: Uint8Array, src2: Uint8Array): Uint8Array {
	const v1 = new DataView(src1.buffer, src1.byteOffset, src1.byteLength);
	const v2 = new DataView(src2.buffer, src2.byteOffset, src2.byteLength);
	const w0 = v1.getUint32(12, true);
	const w1 = v1.getUint32(8, true);
	const w2 = v1.getUint32(4, true);
	const w3 = v1.getUint32(0, true);
	const w4 = v2.getUint32(12, true);
	const w5 = v2.getUint32(8, true);

	const out = new Uint8Array(16);
	const vo = new DataView(out.buffer);
	vo.setUint32(12, (w0 ^ w2) >>> 0, true);
	vo.setUint32(8, (w1 ^ w3) >>> 0, true);
	vo.setUint32(4, (w2 ^ w4) >>> 0, true);
	vo.setUint32(0, (w3 ^ w5) >>> 0, true);
	return out;
}

export function sha1msg2(src1: Uint8Array, src2: Uint8Array): Uint8Array {
	const v1 = new DataView(src1.buffer, src1.byteOffset, src1.byteLength);
	const v2 = new DataView(src2.buffer, src2.byteOffset, src2.byteLength);
	const w13 = v2.getUint32(8, true);
	const w14 = v2.getUint32(4, true);
	const w15 = v2.getUint32(0, true);

	const w16 = rol32(v1.getUint32(12, true) ^ w13, 1);
	const w17 = rol32(v1.getUint32(8, true) ^ w14, 1);
	const w18 = rol32(v1.getUint32(4, true) ^ w15, 1);
	const w19 = rol32(v1.getUint32(0, true) ^ w16, 1);

	const out = new Uint8Array(16);
	const vo = new DataView(out.buffer);
	vo.setUint32(12, w16, true);
	vo.setUint32(8, w17, true);
	vo.setUint32(4, w18, true);
	vo.setUint32(0, w19, true);
	return out;
}

function sha256Ch(e: number, f: number, g: number): number {
	return ((e & f) ^ (~e & g)) >>> 0;
}

function sha256Maj(a: number, b: number, c: number): number {
	return ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
}

function sha256CapSigma0(a: number): number {
	return (ror32(a, 2) ^ ror32(a, 13) ^ ror32(a, 22)) >>> 0;
}

function sha256CapSigma1(e: number): number {
	return (ror32(e, 6) ^ ror32(e, 11) ^ ror32(e, 25)) >>> 0;
}

function sha256Sigma0(x: number): number {
	return (ror32(x, 7) ^ ror32(x, 18) ^ (x >>> 3)) >>> 0;
}

function sha256Sigma1(x: number): number {
	return (ror32(x, 17) ^ ror32(x, 19) ^ (x >>> 10)) >>> 0;
}

export function sha256rnds2(src1: Uint8Array, src2: Uint8Array, wk: Uint8Array): Uint8Array {
	const v1 = new DataView(src1.buffer, src1.byteOffset, src1.byteLength);
	const v2 = new DataView(src2.buffer, src2.byteOffset, src2.byteLength);
	const vw = new DataView(wk.buffer, wk.byteOffset, wk.byteLength);

	let a = v2.getUint32(12, true);
	let b = v2.getUint32(8, true);
	let e = v2.getUint32(4, true);
	let f = v2.getUint32(0, true);

	let c = v1.getUint32(12, true);
	let d = v1.getUint32(8, true);
	let g = v1.getUint32(4, true);
	let h = v1.getUint32(0, true);

	const wks = [vw.getUint32(0, true), vw.getUint32(4, true)];

	for (let r = 0; r < 2; r++) {
		const t1 = (sha256Ch(e, f, g) + sha256CapSigma1(e) + wks[r] + h) >>> 0;
		const t2 = (sha256Maj(a, b, c) + sha256CapSigma0(a)) >>> 0;
		const nextA = (t1 + t2) >>> 0;
		const nextE = (t1 + d) >>> 0;
		h = g;
		g = f;
		f = e;
		e = nextE;
		d = c;
		c = b;
		b = a;
		a = nextA;
	}

	const out = new Uint8Array(16);
	const vo = new DataView(out.buffer);
	vo.setUint32(12, a, true);
	vo.setUint32(8, b, true);
	vo.setUint32(4, e, true);
	vo.setUint32(0, f, true);
	return out;
}

export function sha256msg1(src1: Uint8Array, src2: Uint8Array): Uint8Array {
	const v1 = new DataView(src1.buffer, src1.byteOffset, src1.byteLength);
	const v2 = new DataView(src2.buffer, src2.byteOffset, src2.byteLength);
	const w0 = v1.getUint32(0, true);
	const w1 = v1.getUint32(4, true);
	const w2 = v1.getUint32(8, true);
	const w3 = v1.getUint32(12, true);
	const w4 = v2.getUint32(0, true);

	const out = new Uint8Array(16);
	const vo = new DataView(out.buffer);
	vo.setUint32(0, (w0 + sha256Sigma0(w1)) >>> 0, true);
	vo.setUint32(4, (w1 + sha256Sigma0(w2)) >>> 0, true);
	vo.setUint32(8, (w2 + sha256Sigma0(w3)) >>> 0, true);
	vo.setUint32(12, (w3 + sha256Sigma0(w4)) >>> 0, true);
	return out;
}

export function sha256msg2(src1: Uint8Array, src2: Uint8Array): Uint8Array {
	const v1 = new DataView(src1.buffer, src1.byteOffset, src1.byteLength);
	const v2 = new DataView(src2.buffer, src2.byteOffset, src2.byteLength);
	const w14 = v2.getUint32(8, true);
	const w15 = v2.getUint32(12, true);

	const w16 = (v1.getUint32(0, true) + sha256Sigma1(w14)) >>> 0;
	const w17 = (v1.getUint32(4, true) + sha256Sigma1(w15)) >>> 0;
	const w18 = (v1.getUint32(8, true) + sha256Sigma1(w16)) >>> 0;
	const w19 = (v1.getUint32(12, true) + sha256Sigma1(w17)) >>> 0;

	const out = new Uint8Array(16);
	const vo = new DataView(out.buffer);
	vo.setUint32(0, w16, true);
	vo.setUint32(4, w17, true);
	vo.setUint32(8, w18, true);
	vo.setUint32(12, w19, true);
	return out;
}
