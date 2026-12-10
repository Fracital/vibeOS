// Complete C99/C11 + x87/SSE2 CRT math, 64-bit MSVC compiler arithmetic helpers,
// integer math, RNG, and qsort/bsearch implementations.

import type { X86Cpu } from '../x86hle/cpu';
import {
	EINVAL,
	readArg,
	readArgF32,
	readArgF64,
	readArgI32,
	readArgI64,
	readArgU64,
	returnCdecl,
	returnCdecl64,
	returnCdeclF64,
	returnStdcall64,
	returnVoid,
	type CrtRuntimeContext,
} from './crtTypes';

const scratchBuf = new ArrayBuffer(8);
const scratchF64 = new Float64Array(scratchBuf);
const scratchU32 = new Uint32Array(scratchBuf);

function f64Bits(x: number): [number, number] {
	scratchF64[0] = x;
	return [scratchU32[0], scratchU32[1]];
}

function f64FromBits(lo: number, hi: number): number {
	scratchU32[0] = lo >>> 0;
	scratchU32[1] = hi >>> 0;
	return scratchF64[0];
}

function isNegZeroOrNeg(x: number): boolean {
	const [, hi] = f64Bits(x);
	return (hi & 0x8000_0000) !== 0;
}

function copySignF64(x: number, y: number): number {
	const [xlo, xhi] = f64Bits(x);
	const [, yhi] = f64Bits(y);
	return f64FromBits(xlo, (xhi & 0x7fff_ffff) | (yhi & 0x8000_0000));
}

function fpClassF64(x: number): number {
	if (Number.isNaN(x)) return 0x0002; // _FPCLASS_QNAN
	const [lo, hi] = f64Bits(x);
	const neg = (hi & 0x8000_0000) !== 0;
	const exp = (hi >>> 20) & 0x7ff;
	const fracHi = hi & 0x000f_ffff;
	if (exp === 0x7ff) return neg ? 0x0004 : 0x0200; // NINF / PINF
	if (exp === 0) {
		if (lo === 0 && fracHi === 0) return neg ? 0x0020 : 0x0040; // NZ / PZ
		return neg ? 0x0010 : 0x0080; // ND / PD (subnormal)
	}
	return neg ? 0x0008 : 0x0100; // NN / PN
}

function roundHalfEven(x: number): number {
	if (!Number.isFinite(x)) return x;
	const r = Math.round(x);
	// Math.round rounds half toward +Infinity; adjust ties to even
	const diff = Math.abs(x - r);
	if (diff === 0.5 && Math.abs(r) % 2 === 1) {
		return r > x ? r - 1 : r + 1;
	}
	return r;
}

function roundHalfAway(x: number): number {
	if (!Number.isFinite(x) || x === 0) return x;
	return x > 0 ? Math.floor(x + 0.5) : Math.ceil(x - 0.5);
}

function ieeeRemainder(x: number, y: number): number {
	if (!Number.isFinite(x) || Number.isNaN(y) || y === 0) return NaN;
	if (!Number.isFinite(y)) return x;
	const q = roundHalfEven(x / y);
	const r = x - q * y;
	return r === 0 ? copySignF64(0, x) : r;
}

function frexpF64(x: number): [number, number] {
	if (x === 0 || !Number.isFinite(x)) return [x, 0];
	const absX = Math.abs(x);
	let exp = Math.floor(Math.log2(absX)) + 1;
	let mant = absX / Math.pow(2, exp);
	if (mant >= 1.0) {
		mant *= 0.5;
		exp += 1;
	} else if (mant < 0.5) {
		mant *= 2.0;
		exp -= 1;
	}
	return [x < 0 ? -mant : mant, exp];
}

function nextAfterF64(x: number, y: number): number {
	if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
	if (x === y) return y;
	if (x === 0) return y > 0 ? Number.MIN_VALUE : -Number.MIN_VALUE;
	let [lo, hi] = f64Bits(x);
	const neg = (hi & 0x8000_0000) !== 0;
	const towardPos = y > x;
	const incMag = neg ? !towardPos : towardPos;
	if (incMag) {
		lo = (lo + 1) >>> 0;
		if (lo === 0) hi = (hi + 1) >>> 0;
	} else {
		if (lo === 0) hi = (hi - 1) >>> 0;
		lo = (lo - 1) >>> 0;
	}
	return f64FromBits(lo, hi);
}

// =============================================================================
// Exported list of supported math/sort/RNG CRT function names
// =============================================================================

export const CRT_MATH_FUNCTIONS: readonly string[] = [
	// Double math
	'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
	'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh',
	'exp', 'exp2', 'expm1', 'log', 'log10', 'log2', 'log1p',
	'pow', 'sqrt', 'cbrt', 'hypot', '_hypot',
	'ceil', 'floor', 'trunc', 'round', 'rint', 'nearbyint', 'lround', 'llround', 'lrint', 'llrint',
	'fabs', 'fmod', 'remainder', 'modf', 'frexp', 'ldexp', 'scalbn', 'scalbln', '_scalb',
	'ilogb', 'logb', '_logb', 'copysign', '_copysign', 'fmin', 'fmax', 'fdim', 'fma', 'nextafter', '_nextafter', 'nan',
	// Float math
	'sinf', 'cosf', 'tanf', 'asinf', 'acosf', 'atanf', 'atan2f',
	'sinhf', 'coshf', 'tanhf', 'asinhf', 'acoshf', 'atanhf',
	'expf', 'exp2f', 'expm1f', 'logf', 'log10f', 'log2f', 'log1pf',
	'powf', 'sqrtf', 'cbrtf', 'hypotf', '_hypotf',
	'ceilf', 'floorf', 'truncf', 'roundf', 'rintf', 'nearbyintf',
	'fabsf', 'fmodf', 'remainderf', 'modff', 'frexpf', 'ldexpf',
	'copysignf', '_copysignf', 'fminf', 'fmaxf', 'fdimf', 'fmaf',
	// Classification & FPU control
	'_isnan', '_isnanf', '_finite', '_finitef', '_fpclass', '_fpclassf',
	'_dclass', '_fdclass', '_dsign', '_fdsign', '_chgsign', '_chgsignf',
	'_controlfp', '_control87', '_clearfp', '_statusfp', '_fpreset',
	// MSVC x87 _CI* intrinsics
	'_CIacos', '_CIasin', '_CIatan', '_CIatan2', '_CIcos', '_CIcosh',
	'_CIexp', '_CIfmod', '_CIlog', '_CIlog10', '_CIpow', '_CIsin',
	'_CIsinh', '_CIsqrt', '_CItan', '_CItanh',
	// Float-to-int & 64-bit compiler helpers
	'_ftol', '_ftol2', '_ftol2_sse',
	'_allmul', '_alldiv', '_allrem', '_aulldiv', '_aullrem', '_alldvrm', '_aulldvrm',
	'_allshl', '_allshr', '_aullshr',
	// Integer math & bit rotations
	'abs', 'labs', 'llabs', '_abs64', 'div', 'ldiv', 'lldiv',
	'_rotl', '_rotr', '_lrotl', '_lrotr', '_rotl64', '_rotr64',
	// RNG
	'rand', 'srand', 'rand_s',
	// Sort & search
	'qsort', 'qsort_s', 'bsearch', 'bsearch_s', '_lfind', '_lsearch',
];

// =============================================================================
// Dispatcher
// =============================================================================

export function dispatchCrtMath(ctx: CrtRuntimeContext, cpu: X86Cpu, fn: string): boolean {
	const mem = ctx.mem;

	switch (fn) {
		// ---------------------------------------------------------------------
		// Unary double math (arg0: f64 at +0 -> ST(0))
		// ---------------------------------------------------------------------
		case 'sin': returnCdeclF64(cpu, mem, Math.sin(readArgF64(cpu, mem, 0))); return true;
		case 'cos': returnCdeclF64(cpu, mem, Math.cos(readArgF64(cpu, mem, 0))); return true;
		case 'tan': returnCdeclF64(cpu, mem, Math.tan(readArgF64(cpu, mem, 0))); return true;
		case 'asin': returnCdeclF64(cpu, mem, Math.asin(readArgF64(cpu, mem, 0))); return true;
		case 'acos': returnCdeclF64(cpu, mem, Math.acos(readArgF64(cpu, mem, 0))); return true;
		case 'atan': returnCdeclF64(cpu, mem, Math.atan(readArgF64(cpu, mem, 0))); return true;
		case 'sinh': returnCdeclF64(cpu, mem, Math.sinh(readArgF64(cpu, mem, 0))); return true;
		case 'cosh': returnCdeclF64(cpu, mem, Math.cosh(readArgF64(cpu, mem, 0))); return true;
		case 'tanh': returnCdeclF64(cpu, mem, Math.tanh(readArgF64(cpu, mem, 0))); return true;
		case 'asinh': returnCdeclF64(cpu, mem, Math.asinh(readArgF64(cpu, mem, 0))); return true;
		case 'acosh': returnCdeclF64(cpu, mem, Math.acosh(readArgF64(cpu, mem, 0))); return true;
		case 'atanh': returnCdeclF64(cpu, mem, Math.atanh(readArgF64(cpu, mem, 0))); return true;
		case 'exp': returnCdeclF64(cpu, mem, Math.exp(readArgF64(cpu, mem, 0))); return true;
		case 'exp2': returnCdeclF64(cpu, mem, Math.pow(2, readArgF64(cpu, mem, 0))); return true;
		case 'expm1': returnCdeclF64(cpu, mem, Math.expm1(readArgF64(cpu, mem, 0))); return true;
		case 'log': returnCdeclF64(cpu, mem, Math.log(readArgF64(cpu, mem, 0))); return true;
		case 'log10': returnCdeclF64(cpu, mem, Math.log10(readArgF64(cpu, mem, 0))); return true;
		case 'log2': returnCdeclF64(cpu, mem, Math.log2(readArgF64(cpu, mem, 0))); return true;
		case 'log1p': returnCdeclF64(cpu, mem, Math.log1p(readArgF64(cpu, mem, 0))); return true;
		case 'sqrt': returnCdeclF64(cpu, mem, Math.sqrt(readArgF64(cpu, mem, 0))); return true;
		case 'cbrt': returnCdeclF64(cpu, mem, Math.cbrt(readArgF64(cpu, mem, 0))); return true;
		case 'ceil': returnCdeclF64(cpu, mem, Math.ceil(readArgF64(cpu, mem, 0))); return true;
		case 'floor': returnCdeclF64(cpu, mem, Math.floor(readArgF64(cpu, mem, 0))); return true;
		case 'trunc': returnCdeclF64(cpu, mem, Math.trunc(readArgF64(cpu, mem, 0))); return true;
		case 'round': returnCdeclF64(cpu, mem, roundHalfAway(readArgF64(cpu, mem, 0))); return true;
		case 'rint':
		case 'nearbyint': returnCdeclF64(cpu, mem, roundHalfEven(readArgF64(cpu, mem, 0))); return true;
		case 'fabs': returnCdeclF64(cpu, mem, Math.abs(readArgF64(cpu, mem, 0))); return true;
		case '_chgsign': {
			const x = readArgF64(cpu, mem, 0);
			const [lo, hi] = f64Bits(x);
			returnCdeclF64(cpu, mem, f64FromBits(lo, (hi ^ 0x8000_0000) >>> 0));
			return true;
		}
		case 'logb':
		case '_logb': {
			const x = readArgF64(cpu, mem, 0);
			if (x === 0) returnCdeclF64(cpu, mem, -Infinity);
			else if (!Number.isFinite(x)) returnCdeclF64(cpu, mem, Math.abs(x));
			else returnCdeclF64(cpu, mem, Math.floor(Math.log2(Math.abs(x))));
			return true;
		}
		case 'ilogb': {
			const x = readArgF64(cpu, mem, 0);
			let r = 0;
			if (x === 0 || Number.isNaN(x)) r = -2147483648;
			else if (!Number.isFinite(x)) r = 2147483647;
			else r = Math.floor(Math.log2(Math.abs(x))) | 0;
			returnCdecl(cpu, mem, r);
			return true;
		}
		case 'lround': returnCdecl(cpu, mem, roundHalfAway(readArgF64(cpu, mem, 0)) | 0); return true;
		case 'llround': returnCdecl64(cpu, mem, BigInt(Math.trunc(roundHalfAway(readArgF64(cpu, mem, 0))))); return true;
		case 'lrint': returnCdecl(cpu, mem, roundHalfEven(readArgF64(cpu, mem, 0)) | 0); return true;
		case 'llrint': returnCdecl64(cpu, mem, BigInt(Math.trunc(roundHalfEven(readArgF64(cpu, mem, 0))))); return true;
		case 'nan': returnCdeclF64(cpu, mem, NaN); return true;

		// ---------------------------------------------------------------------
		// Binary / Ternary double math (arg0: f64 at +0, arg1: f64 at +8 -> ST(0))
		// ---------------------------------------------------------------------
		case 'atan2': returnCdeclF64(cpu, mem, Math.atan2(readArgF64(cpu, mem, 0), readArgF64(cpu, mem, 8))); return true;
		case 'pow': returnCdeclF64(cpu, mem, Math.pow(readArgF64(cpu, mem, 0), readArgF64(cpu, mem, 8))); return true;
		case 'hypot':
		case '_hypot': returnCdeclF64(cpu, mem, Math.hypot(readArgF64(cpu, mem, 0), readArgF64(cpu, mem, 8))); return true;
		case 'fmod': returnCdeclF64(cpu, mem, readArgF64(cpu, mem, 0) % readArgF64(cpu, mem, 8)); return true;
		case 'remainder': returnCdeclF64(cpu, mem, ieeeRemainder(readArgF64(cpu, mem, 0), readArgF64(cpu, mem, 8))); return true;
		case 'copysign':
		case '_copysign': returnCdeclF64(cpu, mem, copySignF64(readArgF64(cpu, mem, 0), readArgF64(cpu, mem, 8))); return true;
		case 'fmin': {
			const a = readArgF64(cpu, mem, 0);
			const b = readArgF64(cpu, mem, 8);
			const res = Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b);
			returnCdeclF64(cpu, mem, res);
			return true;
		}
		case 'fmax': {
			const a = readArgF64(cpu, mem, 0);
			const b = readArgF64(cpu, mem, 8);
			const res = Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.max(a, b);
			returnCdeclF64(cpu, mem, res);
			return true;
		}
		case 'fdim': {
			const a = readArgF64(cpu, mem, 0);
			const b = readArgF64(cpu, mem, 8);
			const res = Number.isNaN(a) || Number.isNaN(b) ? NaN : a > b ? a - b : 0;
			returnCdeclF64(cpu, mem, res);
			return true;
		}
		case 'fma': {
			const a = readArgF64(cpu, mem, 0);
			const b = readArgF64(cpu, mem, 8);
			const c = readArgF64(cpu, mem, 16);
			returnCdeclF64(cpu, mem, a * b + c);
			return true;
		}
		case 'nextafter':
		case '_nextafter': {
			returnCdeclF64(cpu, mem, nextAfterF64(readArgF64(cpu, mem, 0), readArgF64(cpu, mem, 8)));
			return true;
		}
		case 'modf': {
			const x = readArgF64(cpu, mem, 0);
			const iptr = readArg(cpu, mem, 2);
			const intPart = Math.trunc(x);
			const fracPart = Number.isFinite(x) ? x - intPart : copySignF64(0, x);
			if (iptr !== 0) mem.writeF64(iptr, intPart);
			returnCdeclF64(cpu, mem, fracPart);
			return true;
		}
		case 'frexp': {
			const x = readArgF64(cpu, mem, 0);
			const expPtr = readArg(cpu, mem, 2);
			const [mant, exp] = frexpF64(x);
			if (expPtr !== 0) mem.writeU32(expPtr, exp >>> 0);
			returnCdeclF64(cpu, mem, mant);
			return true;
		}
		case 'ldexp':
		case 'scalbn':
		case 'scalbln':
		case '_scalb': {
			const x = readArgF64(cpu, mem, 0);
			const exp = fn === '_scalb' ? Math.trunc(readArgF64(cpu, mem, 8)) : readArgI32(cpu, mem, 2);
			returnCdeclF64(cpu, mem, x * Math.pow(2, exp));
			return true;
		}

		// ---------------------------------------------------------------------
		// Float (*f) math (arg0: f32 at +0, arg1: f32 at +4 -> ST(0))
		// ---------------------------------------------------------------------
		case 'sinf': returnCdeclF64(cpu, mem, Math.fround(Math.sin(readArgF32(cpu, mem, 0)))); return true;
		case 'cosf': returnCdeclF64(cpu, mem, Math.fround(Math.cos(readArgF32(cpu, mem, 0)))); return true;
		case 'tanf': returnCdeclF64(cpu, mem, Math.fround(Math.tan(readArgF32(cpu, mem, 0)))); return true;
		case 'asinf': returnCdeclF64(cpu, mem, Math.fround(Math.asin(readArgF32(cpu, mem, 0)))); return true;
		case 'acosf': returnCdeclF64(cpu, mem, Math.fround(Math.acos(readArgF32(cpu, mem, 0)))); return true;
		case 'atanf': returnCdeclF64(cpu, mem, Math.fround(Math.atan(readArgF32(cpu, mem, 0)))); return true;
		case 'sinhf': returnCdeclF64(cpu, mem, Math.fround(Math.sinh(readArgF32(cpu, mem, 0)))); return true;
		case 'coshf': returnCdeclF64(cpu, mem, Math.fround(Math.cosh(readArgF32(cpu, mem, 0)))); return true;
		case 'tanhf': returnCdeclF64(cpu, mem, Math.fround(Math.tanh(readArgF32(cpu, mem, 0)))); return true;
		case 'asinhf': returnCdeclF64(cpu, mem, Math.fround(Math.asinh(readArgF32(cpu, mem, 0)))); return true;
		case 'acoshf': returnCdeclF64(cpu, mem, Math.fround(Math.acosh(readArgF32(cpu, mem, 0)))); return true;
		case 'atanhf': returnCdeclF64(cpu, mem, Math.fround(Math.atanh(readArgF32(cpu, mem, 0)))); return true;
		case 'expf': returnCdeclF64(cpu, mem, Math.fround(Math.exp(readArgF32(cpu, mem, 0)))); return true;
		case 'exp2f': returnCdeclF64(cpu, mem, Math.fround(Math.pow(2, readArgF32(cpu, mem, 0)))); return true;
		case 'expm1f': returnCdeclF64(cpu, mem, Math.fround(Math.expm1(readArgF32(cpu, mem, 0)))); return true;
		case 'logf': returnCdeclF64(cpu, mem, Math.fround(Math.log(readArgF32(cpu, mem, 0)))); return true;
		case 'log10f': returnCdeclF64(cpu, mem, Math.fround(Math.log10(readArgF32(cpu, mem, 0)))); return true;
		case 'log2f': returnCdeclF64(cpu, mem, Math.fround(Math.log2(readArgF32(cpu, mem, 0)))); return true;
		case 'log1pf': returnCdeclF64(cpu, mem, Math.fround(Math.log1p(readArgF32(cpu, mem, 0)))); return true;
		case 'sqrtf': returnCdeclF64(cpu, mem, Math.fround(Math.sqrt(readArgF32(cpu, mem, 0)))); return true;
		case 'cbrtf': returnCdeclF64(cpu, mem, Math.fround(Math.cbrt(readArgF32(cpu, mem, 0)))); return true;
		case 'ceilf': returnCdeclF64(cpu, mem, Math.fround(Math.ceil(readArgF32(cpu, mem, 0)))); return true;
		case 'floorf': returnCdeclF64(cpu, mem, Math.fround(Math.floor(readArgF32(cpu, mem, 0)))); return true;
		case 'truncf': returnCdeclF64(cpu, mem, Math.fround(Math.trunc(readArgF32(cpu, mem, 0)))); return true;
		case 'roundf': returnCdeclF64(cpu, mem, Math.fround(roundHalfAway(readArgF32(cpu, mem, 0)))); return true;
		case 'rintf':
		case 'nearbyintf': returnCdeclF64(cpu, mem, Math.fround(roundHalfEven(readArgF32(cpu, mem, 0)))); return true;
		case 'fabsf': returnCdeclF64(cpu, mem, Math.fround(Math.abs(readArgF32(cpu, mem, 0)))); return true;
		case '_chgsignf': returnCdeclF64(cpu, mem, Math.fround(-readArgF32(cpu, mem, 0))); return true;
		case 'atan2f': returnCdeclF64(cpu, mem, Math.fround(Math.atan2(readArgF32(cpu, mem, 0), readArgF32(cpu, mem, 4)))); return true;
		case 'powf': returnCdeclF64(cpu, mem, Math.fround(Math.pow(readArgF32(cpu, mem, 0), readArgF32(cpu, mem, 4)))); return true;
		case 'hypotf':
		case '_hypotf': returnCdeclF64(cpu, mem, Math.fround(Math.hypot(readArgF32(cpu, mem, 0), readArgF32(cpu, mem, 4)))); return true;
		case 'fmodf': returnCdeclF64(cpu, mem, Math.fround(readArgF32(cpu, mem, 0) % readArgF32(cpu, mem, 4))); return true;
		case 'remainderf': returnCdeclF64(cpu, mem, Math.fround(ieeeRemainder(readArgF32(cpu, mem, 0), readArgF32(cpu, mem, 4)))); return true;
		case 'copysignf':
		case '_copysignf': returnCdeclF64(cpu, mem, Math.fround(copySignF64(readArgF32(cpu, mem, 0), readArgF32(cpu, mem, 4)))); return true;
		case 'fminf': {
			const a = readArgF32(cpu, mem, 0);
			const b = readArgF32(cpu, mem, 4);
			returnCdeclF64(cpu, mem, Math.fround(Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b)));
			return true;
		}
		case 'fmaxf': {
			const a = readArgF32(cpu, mem, 0);
			const b = readArgF32(cpu, mem, 4);
			returnCdeclF64(cpu, mem, Math.fround(Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.max(a, b)));
			return true;
		}
		case 'fdimf': {
			const a = readArgF32(cpu, mem, 0);
			const b = readArgF32(cpu, mem, 4);
			returnCdeclF64(cpu, mem, Math.fround(Number.isNaN(a) || Number.isNaN(b) ? NaN : a > b ? a - b : 0));
			return true;
		}
		case 'fmaf': {
			returnCdeclF64(cpu, mem, Math.fround(readArgF32(cpu, mem, 0) * readArgF32(cpu, mem, 4) + readArgF32(cpu, mem, 8)));
			return true;
		}
		case 'modff': {
			const x = readArgF32(cpu, mem, 0);
			const iptr = readArg(cpu, mem, 1);
			const intPart = Math.fround(Math.trunc(x));
			const fracPart = Math.fround(Number.isFinite(x) ? x - intPart : copySignF64(0, x));
			if (iptr !== 0) mem.writeF32(iptr, intPart);
			returnCdeclF64(cpu, mem, fracPart);
			return true;
		}
		case 'frexpf': {
			const x = readArgF32(cpu, mem, 0);
			const expPtr = readArg(cpu, mem, 1);
			const [mant, exp] = frexpF64(x);
			if (expPtr !== 0) mem.writeU32(expPtr, exp >>> 0);
			returnCdeclF64(cpu, mem, Math.fround(mant));
			return true;
		}
		case 'ldexpf': {
			const x = readArgF32(cpu, mem, 0);
			const exp = readArgI32(cpu, mem, 1);
			returnCdeclF64(cpu, mem, Math.fround(x * Math.pow(2, exp)));
			return true;
		}

		// ---------------------------------------------------------------------
		// Classification & FPU control
		// ---------------------------------------------------------------------
		case '_isnan': returnCdecl(cpu, mem, Number.isNaN(readArgF64(cpu, mem, 0)) ? 1 : 0); return true;
		case '_isnanf': returnCdecl(cpu, mem, Number.isNaN(readArgF32(cpu, mem, 0)) ? 1 : 0); return true;
		case '_finite': returnCdecl(cpu, mem, Number.isFinite(readArgF64(cpu, mem, 0)) ? 1 : 0); return true;
		case '_finitef': returnCdecl(cpu, mem, Number.isFinite(readArgF32(cpu, mem, 0)) ? 1 : 0); return true;
		case '_fpclass': returnCdecl(cpu, mem, fpClassF64(readArgF64(cpu, mem, 0))); return true;
		case '_fpclassf': returnCdecl(cpu, mem, fpClassF64(readArgF32(cpu, mem, 0))); return true;
		case '_dclass':
		case '_fdclass': {
			const x = fn === '_dclass' ? readArgF64(cpu, mem, 0) : readArgF32(cpu, mem, 0);
			let cls = -1; // FP_NORMAL
			if (Number.isNaN(x)) cls = 2; // FP_NAN
			else if (!Number.isFinite(x)) cls = 1; // FP_INFINITE
			else if (x === 0) cls = 0; // FP_ZERO
			else if (Math.abs(x) < 2.2250738585072014e-308) cls = -2; // FP_SUBNORMAL
			returnCdecl(cpu, mem, cls);
			return true;
		}
		case '_dsign': returnCdecl(cpu, mem, isNegZeroOrNeg(readArgF64(cpu, mem, 0)) ? 1 : 0); return true;
		case '_fdsign': returnCdecl(cpu, mem, isNegZeroOrNeg(readArgF32(cpu, mem, 0)) ? 1 : 0); return true;

		case '_controlfp':
		case '_control87': {
			const newCw = readArg(cpu, mem, 0);
			const mask = readArg(cpu, mem, 1);
			if (mask !== 0) {
				cpu.fpuControlWord = ((cpu.fpuControlWord & ~mask) | (newCw & mask)) & 0xffff;
			}
			returnCdecl(cpu, mem, cpu.fpuControlWord);
			return true;
		}
		case '_clearfp': {
			const prev = cpu.fpuStatusWord;
			cpu.fpuStatusWord = 0;
			returnCdecl(cpu, mem, prev);
			return true;
		}
		case '_statusfp': {
			returnCdecl(cpu, mem, cpu.fpuStatusWord);
			return true;
		}
		case '_fpreset': {
			cpu.fpuInit();
			returnCdecl(cpu, mem, 0);
			return true;
		}

		// ---------------------------------------------------------------------
		// MSVC x87 _CI* intrinsics (operands on x87 stack, result in ST(0))
		// ---------------------------------------------------------------------
		case '_CIacos': cpu.fpuSet(0, Math.acos(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIasin': cpu.fpuSet(0, Math.asin(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIatan': cpu.fpuSet(0, Math.atan(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIcos': cpu.fpuSet(0, Math.cos(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIcosh': cpu.fpuSet(0, Math.cosh(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIexp': cpu.fpuSet(0, Math.exp(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIlog': cpu.fpuSet(0, Math.log(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIlog10': cpu.fpuSet(0, Math.log10(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIsin': cpu.fpuSet(0, Math.sin(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIsinh': cpu.fpuSet(0, Math.sinh(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIsqrt': cpu.fpuSet(0, Math.sqrt(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CItan': cpu.fpuSet(0, Math.tan(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CItanh': cpu.fpuSet(0, Math.tanh(cpu.fpuGet(0))); returnVoid(cpu, mem); return true;
		case '_CIpow': {
			const exp = cpu.fpuPop();
			const base = cpu.fpuPop();
			cpu.fpuPush(Math.pow(base, exp));
			returnVoid(cpu, mem);
			return true;
		}
		case '_CIatan2': {
			const x = cpu.fpuPop();
			const y = cpu.fpuPop();
			cpu.fpuPush(Math.atan2(y, x));
			returnVoid(cpu, mem);
			return true;
		}
		case '_CIfmod': {
			const y = cpu.fpuPop();
			const x = cpu.fpuPop();
			cpu.fpuPush(x % y);
			returnVoid(cpu, mem);
			return true;
		}

		// ---------------------------------------------------------------------
		// _ftol / _ftol2 / _ftol2_sse: pop ST(0) -> signed 64-bit in EDX:EAX
		// ---------------------------------------------------------------------
		case '_ftol':
		case '_ftol2':
		case '_ftol2_sse': {
			const v = cpu.fpuPop();
			let bi: bigint;
			if (!Number.isFinite(v)) {
				bi = -(1n << 63n);
			} else {
				const t = Math.trunc(v);
				if (t >= 9223372036854775808 || t < -9223372036854775808) {
					bi = -(1n << 63n);
				} else {
					bi = BigInt(t);
				}
			}
			returnCdecl64(cpu, mem, bi);
			return true;
		}

		// ---------------------------------------------------------------------
		// MSVC x86-32 64-bit integer compiler helpers
		// ---------------------------------------------------------------------
		case '_allmul': {
			// __stdcall (16 bytes): int64 a * int64 b -> EDX:EAX
			const a = readArgI64(cpu, mem, 0);
			const b = readArgI64(cpu, mem, 8);
			returnStdcall64(cpu, mem, BigInt.asIntN(64, a * b), 4);
			return true;
		}
		case '_alldiv': {
			// __stdcall (16 bytes): int64 a / int64 b -> EDX:EAX
			const a = readArgI64(cpu, mem, 0);
			const b = readArgI64(cpu, mem, 8);
			const q = b === 0n ? 0n : a / b;
			returnStdcall64(cpu, mem, q, 4);
			return true;
		}
		case '_allrem': {
			// __stdcall (16 bytes): int64 a % int64 b -> EDX:EAX
			const a = readArgI64(cpu, mem, 0);
			const b = readArgI64(cpu, mem, 8);
			const r = b === 0n ? 0n : a % b;
			returnStdcall64(cpu, mem, r, 4);
			return true;
		}
		case '_aulldiv': {
			// __stdcall (16 bytes): uint64 a / uint64 b -> EDX:EAX
			const a = readArgU64(cpu, mem, 0);
			const b = readArgU64(cpu, mem, 8);
			const q = b === 0n ? 0n : a / b;
			returnStdcall64(cpu, mem, q, 4);
			return true;
		}
		case '_aullrem': {
			// __stdcall (16 bytes): uint64 a % uint64 b -> EDX:EAX
			const a = readArgU64(cpu, mem, 0);
			const b = readArgU64(cpu, mem, 8);
			const r = b === 0n ? 0n : a % b;
			returnStdcall64(cpu, mem, r, 4);
			return true;
		}
		case '_alldvrm': {
			// __stdcall (16 bytes): EDX:EAX = a / b, EBX:ECX = a % b
			const a = readArgI64(cpu, mem, 0);
			const b = readArgI64(cpu, mem, 8);
			const q = b === 0n ? 0n : a / b;
			const r = b === 0n ? 0n : BigInt.asUintN(64, a % b);
			cpu.ecx = Number(r & 0xffff_ffffn) >>> 0;
			cpu.ebx = Number((r >> 32n) & 0xffff_ffffn) >>> 0;
			returnStdcall64(cpu, mem, q, 4);
			return true;
		}
		case '_aulldvrm': {
			// __stdcall (16 bytes): EDX:EAX = a / b, EBX:ECX = a % b
			const a = readArgU64(cpu, mem, 0);
			const b = readArgU64(cpu, mem, 8);
			const q = b === 0n ? 0n : a / b;
			const r = b === 0n ? 0n : a % b;
			cpu.ecx = Number(r & 0xffff_ffffn) >>> 0;
			cpu.ebx = Number((r >> 32n) & 0xffff_ffffn) >>> 0;
			returnStdcall64(cpu, mem, q, 4);
			return true;
		}
		case '_allshl': {
			// Register convention: EDX:EAX << CL -> EDX:EAX
			const val = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0);
			const shift = BigInt(cpu.ecx & 0xff);
			const res = shift >= 64n ? 0n : BigInt.asUintN(64, val << shift);
			returnCdecl64(cpu, mem, res);
			return true;
		}
		case '_allshr': {
			// Register convention: signed EDX:EAX >> CL -> EDX:EAX
			const val = BigInt.asIntN(64, (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0));
			const shift = BigInt(cpu.ecx & 0xff);
			const res = shift >= 64n ? (val < 0n ? -1n : 0n) : val >> shift;
			returnCdecl64(cpu, mem, res);
			return true;
		}
		case '_aullshr': {
			// Register convention: unsigned EDX:EAX >>> CL -> EDX:EAX
			const val = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0);
			const shift = BigInt(cpu.ecx & 0xff);
			const res = shift >= 64n ? 0n : val >> shift;
			returnCdecl64(cpu, mem, res);
			return true;
		}

		// ---------------------------------------------------------------------
		// Integer math & bit rotations
		// ---------------------------------------------------------------------
		case 'abs':
		case 'labs': {
			const v = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, v < 0 ? -v : v);
			return true;
		}
		case 'llabs':
		case '_abs64': {
			const v = readArgI64(cpu, mem, 0);
			returnCdecl64(cpu, mem, v < 0n ? -v : v);
			return true;
		}
		case 'div':
		case 'ldiv': {
			// Returns 8-byte div_t { int quot; int rem; } in EDX:EAX (EAX=quot, EDX=rem)
			const numer = readArgI32(cpu, mem, 0);
			const denom = readArgI32(cpu, mem, 1);
			const quot = denom === 0 ? 0 : Math.trunc(numer / denom) | 0;
			const rem = denom === 0 ? 0 : (numer - quot * denom) | 0;
			const retAddr = mem.readU32(cpu.esp);
			cpu.esp = (cpu.esp + 4) >>> 0;
			cpu.eax = quot >>> 0;
			cpu.edx = rem >>> 0;
			cpu.eip = retAddr >>> 0;
			return true;
		}
		case 'lldiv': {
			// 16-byte lldiv_t returned via hidden sret pointer at arg0
			const sret = readArg(cpu, mem, 0);
			const numer = readArgI64(cpu, mem, 4);
			const denom = readArgI64(cpu, mem, 12);
			const quot = denom === 0n ? 0n : numer / denom;
			const rem = denom === 0n ? 0n : numer % denom;
			if (sret !== 0) {
				const uq = BigInt.asUintN(64, quot);
				const ur = BigInt.asUintN(64, rem);
				mem.writeU32(sret, Number(uq & 0xffff_ffffn));
				mem.writeU32((sret + 4) >>> 0, Number((uq >> 32n) & 0xffff_ffffn));
				mem.writeU32((sret + 8) >>> 0, Number(ur & 0xffff_ffffn));
				mem.writeU32((sret + 12) >>> 0, Number((ur >> 32n) & 0xffff_ffffn));
			}
			returnCdecl(cpu, mem, sret);
			return true;
		}
		case '_rotl':
		case '_lrotl': {
			const val = readArg(cpu, mem, 0);
			const shift = readArg(cpu, mem, 1) & 31;
			const res = shift === 0 ? val : ((val << shift) | (val >>> (32 - shift))) >>> 0;
			returnCdecl(cpu, mem, res);
			return true;
		}
		case '_rotr':
		case '_lrotr': {
			const val = readArg(cpu, mem, 0);
			const shift = readArg(cpu, mem, 1) & 31;
			const res = shift === 0 ? val : ((val >>> shift) | (val << (32 - shift))) >>> 0;
			returnCdecl(cpu, mem, res);
			return true;
		}
		case '_rotl64': {
			const val = readArgU64(cpu, mem, 0);
			const shift = BigInt(readArg(cpu, mem, 2) & 63);
			const res = shift === 0n ? val : BigInt.asUintN(64, (val << shift) | (val >> (64n - shift)));
			returnCdecl64(cpu, mem, res);
			return true;
		}
		case '_rotr64': {
			const val = readArgU64(cpu, mem, 0);
			const shift = BigInt(readArg(cpu, mem, 2) & 63);
			const res = shift === 0n ? val : BigInt.asUintN(64, (val >> shift) | (val << (64n - shift)));
			returnCdecl64(cpu, mem, res);
			return true;
		}

		// ---------------------------------------------------------------------
		// RNG (exact MSVC LCG + rand_s)
		// ---------------------------------------------------------------------
		case 'srand': {
			ctx.setRandSeed(readArg(cpu, mem, 0));
			returnCdecl(cpu, mem, 0);
			return true;
		}
		case 'rand': {
			const next = (Math.imul(ctx.getRandSeed(), 214013) + 2531011) >>> 0;
			ctx.setRandSeed(next);
			returnCdecl(cpu, mem, (next >>> 16) & 0x7fff);
			return true;
		}
		case 'rand_s': {
			const pVal = readArg(cpu, mem, 0);
			if (pVal === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			let val: number;
			if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
				const arr = new Uint32Array(1);
				crypto.getRandomValues(arr);
				val = arr[0];
			} else {
				val = (Math.random() * 0x1_0000_0000) >>> 0;
			}
			mem.writeU32(pVal, val);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		// ---------------------------------------------------------------------
		// qsort / qsort_s / bsearch / bsearch_s / _lfind / _lsearch
		// ---------------------------------------------------------------------
		case 'qsort':
		case 'qsort_s': {
			const base = readArg(cpu, mem, 0);
			const nmemb = readArg(cpu, mem, 1);
			const size = readArg(cpu, mem, 2);
			const compar = readArg(cpu, mem, 3);
			const hasContext = fn === 'qsort_s';
			const context = hasContext ? readArg(cpu, mem, 4) : 0;
			const retAddr = mem.readU32(cpu.esp);
			cpu.esp = (cpu.esp + 4) >>> 0;

			if (base !== 0 && nmemb > 1 && size > 0 && compar !== 0) {
				const items: Uint8Array[] = [];
				for (let i = 0; i < nmemb; i++) {
					items.push(mem.readBytes((base + i * size) >>> 0, size));
				}
				const tmpA = mem.heapAlloc(size, false);
				const tmpB = mem.heapAlloc(size, false);
				const onThunk = ctx.getHleThunkCallback();
				items.sort((a, b) => {
					mem.writeBytes(tmpA, a);
					mem.writeBytes(tmpB, b);
					const args = hasContext ? [context, tmpA, tmpB] : [tmpA, tmpB];
					return cpu.callGuestCdecl(compar, args, (addr) => {
						void onThunk?.(addr);
					}) | 0;
				});
				for (let i = 0; i < nmemb; i++) {
					mem.writeBytes((base + i * size) >>> 0, items[i]);
				}
				mem.heapFree(tmpA);
				mem.heapFree(tmpB);
			}
			cpu.eax = 0;
			cpu.eip = retAddr >>> 0;
			return true;
		}

		case 'bsearch':
		case 'bsearch_s': {
			const key = readArg(cpu, mem, 0);
			const base = readArg(cpu, mem, 1);
			const nmemb = readArg(cpu, mem, 2);
			const size = readArg(cpu, mem, 3);
			const compar = readArg(cpu, mem, 4);
			const hasContext = fn === 'bsearch_s';
			const context = hasContext ? readArg(cpu, mem, 5) : 0;
			const retAddr = mem.readU32(cpu.esp);
			cpu.esp = (cpu.esp + 4) >>> 0;

			let found = 0;
			if (base !== 0 && nmemb > 0 && size > 0 && compar !== 0) {
				const onThunk = ctx.getHleThunkCallback();
				let lo = 0;
				let hi = nmemb - 1;
				while (lo <= hi) {
					const mid = (lo + hi) >>> 1;
					const elemPtr = (base + mid * size) >>> 0;
					const args = hasContext ? [context, key, elemPtr] : [key, elemPtr];
					const cmp = cpu.callGuestCdecl(compar, args, (addr) => {
						void onThunk?.(addr);
					}) | 0;
					if (cmp === 0) {
						found = elemPtr;
						break;
					}
					if (cmp < 0) hi = mid - 1;
					else lo = mid + 1;
				}
			}
			cpu.eax = found >>> 0;
			cpu.eip = retAddr >>> 0;
			return true;
		}

		case '_lfind':
		case '_lsearch': {
			const key = readArg(cpu, mem, 0);
			const base = readArg(cpu, mem, 1);
			const pNum = readArg(cpu, mem, 2);
			const width = readArg(cpu, mem, 3);
			const compar = readArg(cpu, mem, 4);
			const retAddr = mem.readU32(cpu.esp);
			cpu.esp = (cpu.esp + 4) >>> 0;

			let found = 0;
			if (base !== 0 && pNum !== 0 && width > 0 && compar !== 0) {
				const num = mem.readU32(pNum);
				const onThunk = ctx.getHleThunkCallback();
				for (let i = 0; i < num; i++) {
					const elemPtr = (base + i * width) >>> 0;
					const cmp = cpu.callGuestCdecl(compar, [key, elemPtr], (addr) => {
						void onThunk?.(addr);
					}) | 0;
					if (cmp === 0) {
						found = elemPtr;
						break;
					}
				}
				if (found === 0 && fn === '_lsearch' && key !== 0) {
					const appendPtr = (base + num * width) >>> 0;
					mem.writeBytes(appendPtr, mem.readBytes(key, width));
					mem.writeU32(pNum, (num + 1) >>> 0);
					found = appendPtr;
				}
			}
			cpu.eax = found >>> 0;
			cpu.eip = retAddr >>> 0;
			return true;
		}

		default:
			return false;
	}
}
