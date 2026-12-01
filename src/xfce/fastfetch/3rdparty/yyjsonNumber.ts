// yyjson 0.13.0 (fastfetch 2.71.0 src/3rdparty/yyjson/yyjson.c), the number
// writers: write_f64_raw (shortest round trip, ".0" kept), write_f64_raw_fixed
// (YYJSON_WRITE_FP_TO_FIXED: 16 or 17 digits from f64_bin_to_dec_fast, cut and
// rounded to `prec` places) and integers. pow10_sig_table entries are the
// 128 bit significands of 10^e, not rounded up, computed here exactly.

const M64 = (1n << 64n) - 1n;
const pow10Cache = new Map<number, [bigint, bigint]>();
function bitLength(v: bigint): number { return v.toString(2).length; }
// pow10_table_get_sig: normalized significand bits [hi, lo] of 10^e, floored
export function pow10TableGetSig(e: number): [bigint, bigint] {
	let hit = pow10Cache.get(e);
	if (hit) return hit;
	let sig: bigint;
	if (e >= 0) {
		const p = 10n ** BigInt(e);
		const bl = bitLength(p);
		sig = bl >= 128 ? p >> BigInt(bl - 128) : p << BigInt(128 - bl);
	} else {
		const d = 10n ** BigInt(-e);
		// 2^s / d with 128 significant bits
		let s = bitLength(d) + 127;
		sig = (1n << BigInt(s)) / d;
		while (bitLength(sig) < 128) { s++; sig = (1n << BigInt(s)) / d; }
		while (bitLength(sig) > 128) { s--; sig = (1n << BigInt(s)) / d; }
	}
	hit = [sig >> 64n, sig & M64];
	pow10Cache.set(e, hit);
	return hit;
}

function decode(x: number): { sign: boolean; sigRaw: bigint; expRaw: number } {
	const v = new DataView(new ArrayBuffer(8));
	v.setFloat64(0, x);
	const raw = v.getBigUint64(0);
	return { sign: (raw >> 63n) === 1n, sigRaw: raw & ((1n << 52n) - 1n), expRaw: Number((raw >> 52n) & 0x7ffn) };
}
const i32 = (v: number): number => v | 0;

// f64_bin_to_dec_fast
function binToDecFast(sigRaw: bigint, expRaw: number, sigBin: bigint, expBin: number): { sigDec: bigint; expDec: number; roundUp: boolean } {
	const irregular = sigRaw === 0n && expRaw > 1;
	const k = i32(expBin * 315653 - (irregular ? 131237 : 0)) >> 20;
	const h = expBin + ((-k * 217707) >> 16);
	const [hi, lo] = pow10TableGetSig(-k);
	const cb = (sigBin << BigInt(h + 1)) & M64;
	const full = cb * ((hi << 64n) | lo);
	const sHi = (full >> 128n) & M64;
	const sLo = (full >> 64n) & M64;
	const u = sLo >= (irregular ? 0x5555555555555555n : 1n << 63n);
	return { sigDec: sHi + (u ? 1n : 0n), expDec: k, roundUp: u };
}

// write_f64_raw: ECMAScript Number#toString digits, ".0" kept, no '+' in the exponent
export function writeF64(x: number): string {
	if (!Number.isFinite(x)) return Number.isNaN(x) ? 'NaN' : x < 0 ? '-Infinity' : 'Infinity';
	if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0';
	let s = String(x);
	if (s.includes('e')) {
		s = s.replace('e+', 'e');
		return s;
	}
	if (!s.includes('.')) s += '.0';
	return s;
}

// write_f64_raw_fixed
export function writeF64Fixed(x: number, prec: number): string {
	if (!Number.isFinite(x)) return Number.isNaN(x) ? 'NaN' : x < 0 ? '-Infinity' : 'Infinity';
	const { sign, sigRaw, expRaw } = decode(x);
	const pre = sign ? '-' : '';
	if (x === 0) return pre + '0.0';
	if (expRaw === 0) return pre + '0.0';
	const sigBin = sigRaw | (1n << 52n);
	const expBin = expRaw - 1023 - 52;
	if (-52 <= expBin && expBin <= 0) {
		let tz = 0;
		for (let t = sigBin; (t & 1n) === 0n && tz < 64; t >>= 1n) tz++;
		if (tz >= -expBin) return pre + (sigBin >> BigInt(-expBin)).toString() + '.0';
	}
	if (Math.abs(x) >= 1e21) return pre + writeF64(Math.abs(x));
	let { sigDec, expDec, roundUp } = binToDecFast(sigRaw, expRaw, sigBin, expBin);
	let sigLen = 16 + (sigDec >= 10n ** 16n ? 1 : 0);
	if (expDec < -1) {
		const cut = -expDec - prec;
		if (cut > sigLen) return pre + '0.0';
		if (cut > 0) {
			sigDec -= roundUp ? 1n : 0n;
			sigLen = 16 + (sigDec >= 10n ** 16n ? 1 : 0);
			const p10 = 10n ** BigInt(cut);
			const div = sigDec / p10, mod = sigDec - div * p10;
			sigDec = div + (mod >= p10 / 2n ? 1n : 0n);
			expDec += cut;
			sigLen -= cut;
			sigLen += sigLen >= 0 && sigDec >= 10n ** BigInt(sigLen) ? 1 : 0;
		}
		if (sigLen <= 0) return pre + '0.0';
	}
	const buf: string[] = new Array(48).fill('0');
	const dotOfs = sigLen + expDec;
	const noPreZero = dotOfs > 0;
	const preOfs = noPreZero ? 0 : 1 - dotOfs;
	const digits = sigDec.toString();
	for (let i = 0; i < digits.length; i++) buf[preOfs + i] = digits[i];
	let numEnd = preOfs + digits.length;
	const numSep = noPreZero ? dotOfs : -dotOfs;
	const moved = buf.slice(numSep, numSep + 16);
	for (let i = 0; i < 16; i++) buf[numSep + 1 + i] = moved[i];
	numEnd += expDec < 0 ? 1 : 0;
	const dotSet = Math.max(dotOfs, 1);
	buf[dotSet] = '.';
	let end = Math.max(dotSet + 2, numEnd);
	if (buf[end - 1] === '0') end--;
	if (buf[end - 1] === '0') end--;
	while (buf[end - 1] === '0') end--;
	if (buf[end - 1] === '.') end++;
	return pre + buf.slice(0, end).join('');
}

export const writeU64 = (v: number | bigint): string => BigInt.asUintN(64, BigInt(v)).toString();
export const writeI64 = (v: number | bigint): string => BigInt.asIntN(64, BigInt(v)).toString();
