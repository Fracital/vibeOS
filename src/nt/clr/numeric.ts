// CIL arithmetic, comparison and conversion semantics over the value encoding in values.ts.
// Errors are reported through the callback so the interpreter can raise managed
// DivideByZeroException / OverflowException objects.

import { B, CMPK, CV, K_F, K_I4, K_I8, K_O, K_REF } from './compiler';

export type NumFault = (kind: 'div0' | 'overflow' | 'arith') => never;

const I32_MIN = -2147483648;
const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;
const U64_MAX = 2n ** 64n - 1n;

const big = (v: any): bigint => (typeof v === 'bigint' ? v : BigInt(Math.trunc(Number(v))));
const num = (v: any): number => (typeof v === 'bigint' ? Number(BigInt.asIntN(32, v)) : v);

export function binop(op: number, kind: number, a: any, b: any, fault: NumFault): any {
	if (kind === K_F) {
		const x = Number(a);
		const y = Number(b);
		switch (op) {
			case B.ADD:
			case B.ADD_OVF:
			case B.ADD_OVF_UN:
				return x + y;
			case B.SUB:
			case B.SUB_OVF:
			case B.SUB_OVF_UN:
				return x - y;
			case B.MUL:
			case B.MUL_OVF:
			case B.MUL_OVF_UN:
				return x * y;
			case B.DIV:
			case B.DIV_UN:
				return x / y;
			case B.REM:
			case B.REM_UN:
				return x % y;
		}
		return fault('arith');
	}
	if (kind === K_I8) {
		const x = big(a);
		switch (op) {
			case B.SHL:
				return BigInt.asIntN(64, x << BigInt(num(b) & 63));
			case B.SHR:
				return x >> BigInt(num(b) & 63);
			case B.SHR_UN:
				return BigInt.asIntN(64, BigInt.asUintN(64, x) >> BigInt(num(b) & 63));
		}
		const y = big(b);
		switch (op) {
			case B.ADD:
				return BigInt.asIntN(64, x + y);
			case B.SUB:
				return BigInt.asIntN(64, x - y);
			case B.MUL:
				return BigInt.asIntN(64, x * y);
			case B.DIV:
				if (y === 0n) fault('div0');
				if (x === I64_MIN && y === -1n) fault('overflow');
				return x / y;
			case B.DIV_UN:
				if (y === 0n) fault('div0');
				return BigInt.asIntN(64, BigInt.asUintN(64, x) / BigInt.asUintN(64, y));
			case B.REM:
				if (y === 0n) fault('div0');
				if (y === -1n) return 0n;
				return x % y;
			case B.REM_UN:
				if (y === 0n) fault('div0');
				return BigInt.asIntN(64, BigInt.asUintN(64, x) % BigInt.asUintN(64, y));
			case B.AND:
				return x & y;
			case B.OR:
				return x | y;
			case B.XOR:
				return x ^ y;
			case B.ADD_OVF:
			case B.SUB_OVF:
			case B.MUL_OVF: {
				const r = op === B.ADD_OVF ? x + y : op === B.SUB_OVF ? x - y : x * y;
				if (r < I64_MIN || r > I64_MAX) fault('overflow');
				return r;
			}
			case B.ADD_OVF_UN:
			case B.SUB_OVF_UN:
			case B.MUL_OVF_UN: {
				const ux = BigInt.asUintN(64, x);
				const uy = BigInt.asUintN(64, y);
				const r = op === B.ADD_OVF_UN ? ux + uy : op === B.SUB_OVF_UN ? ux - uy : ux * uy;
				if (r < 0n || r > U64_MAX) fault('overflow');
				return BigInt.asIntN(64, r);
			}
		}
		return fault('arith');
	}
	if (kind === K_REF || kind === K_O) {
		// pointer arithmetic on managed references is not modelled; keep the reference
		if (typeof a !== 'number') return a;
		if (typeof b !== 'number') return b;
	}
	const x = num(a) | 0;
	const y = num(b) | 0;
	switch (op) {
		case B.ADD:
			return (x + y) | 0;
		case B.SUB:
			return (x - y) | 0;
		case B.MUL:
			return Math.imul(x, y);
		case B.DIV:
			if (y === 0) fault('div0');
			if (x === I32_MIN && y === -1) fault('overflow');
			return (x / y) | 0;
		case B.DIV_UN:
			if (y === 0) fault('div0');
			return Math.trunc((x >>> 0) / (y >>> 0)) | 0;
		case B.REM:
			if (y === 0) fault('div0');
			if (y === -1) return 0;
			return x % y | 0;
		case B.REM_UN:
			if (y === 0) fault('div0');
			return (x >>> 0) % (y >>> 0) | 0;
		case B.AND:
			return x & y;
		case B.OR:
			return x | y;
		case B.XOR:
			return x ^ y;
		case B.SHL:
			return x << (y & 31);
		case B.SHR:
			return x >> (y & 31);
		case B.SHR_UN:
			return (x >>> (y & 31)) | 0;
		case B.ADD_OVF: {
			const r = x + y;
			if (r < I32_MIN || r > 2147483647) fault('overflow');
			return r;
		}
		case B.SUB_OVF: {
			const r = x - y;
			if (r < I32_MIN || r > 2147483647) fault('overflow');
			return r;
		}
		case B.MUL_OVF: {
			const r = BigInt(x) * BigInt(y);
			if (r < -2147483648n || r > 2147483647n) fault('overflow');
			return Number(r);
		}
		case B.ADD_OVF_UN: {
			const r = (x >>> 0) + (y >>> 0);
			if (r > 0xffffffff) fault('overflow');
			return r | 0;
		}
		case B.SUB_OVF_UN: {
			const r = (x >>> 0) - (y >>> 0);
			if (r < 0) fault('overflow');
			return r | 0;
		}
		case B.MUL_OVF_UN: {
			const r = BigInt(x >>> 0) * BigInt(y >>> 0);
			if (r > 0xffffffffn) fault('overflow');
			return Number(r) | 0;
		}
	}
	return fault('arith');
}

export function unop(op: number, kind: number, a: any): any {
	if (kind === K_F) return op === 0 ? -a : a;
	if (typeof a === 'bigint') return op === 0 ? BigInt.asIntN(64, -a) : ~a;
	return op === 0 ? -a | 0 : ~a;
}

export function compare(cmp: number, kind: number, a: any, b: any): boolean {
	if (kind === K_O || kind === K_REF) {
		switch (cmp) {
			case CMPK.EQ:
				return a === b || (a == null && b == null);
			case CMPK.NE_UN:
				return !(a === b || (a == null && b == null));
			case CMPK.GT_UN:
				return a != null && b == null ? true : a !== b && a != null;
			case CMPK.LT_UN:
				return a == null && b != null;
			default:
				return false;
		}
	}
	if (kind === K_F) {
		const x = Number(a);
		const y = Number(b);
		switch (cmp) {
			case CMPK.EQ:
				return x === y;
			case CMPK.GE:
				return x >= y;
			case CMPK.GT:
				return x > y;
			case CMPK.LE:
				return x <= y;
			case CMPK.LT:
				return x < y;
			case CMPK.NE_UN:
				return x !== y;
			case CMPK.GE_UN:
				return !(x < y);
			case CMPK.GT_UN:
				return !(x <= y);
			case CMPK.LE_UN:
				return !(x > y);
			case CMPK.LT_UN:
				return !(x >= y);
		}
		return false;
	}
	if (kind === K_I8) {
		let x = big(a);
		let y = big(b);
		if (cmp >= CMPK.GE_UN) {
			x = BigInt.asUintN(64, x);
			y = BigInt.asUintN(64, y);
		}
		switch (cmp) {
			case CMPK.EQ:
				return x === y;
			case CMPK.NE_UN:
				return x !== y;
			case CMPK.GE:
			case CMPK.GE_UN:
				return x >= y;
			case CMPK.GT:
			case CMPK.GT_UN:
				return x > y;
			case CMPK.LE:
			case CMPK.LE_UN:
				return x <= y;
			case CMPK.LT:
			case CMPK.LT_UN:
				return x < y;
		}
		return false;
	}
	let x = typeof a === 'number' ? a : num(a);
	let y = typeof b === 'number' ? b : num(b);
	if (typeof a !== 'number' && typeof a !== 'bigint') return compare(cmp, K_O, a, b);
	if (cmp >= CMPK.GE_UN) {
		x >>>= 0;
		y >>>= 0;
	}
	switch (cmp) {
		case CMPK.EQ:
			return x === y;
		case CMPK.NE_UN:
			return x !== y;
		case CMPK.GE:
		case CMPK.GE_UN:
			return x >= y;
		case CMPK.GT:
		case CMPK.GT_UN:
			return x > y;
		case CMPK.LE:
		case CMPK.LE_UN:
			return x <= y;
		case CMPK.LT:
		case CMPK.LT_UN:
			return x < y;
	}
	return false;
}

function truncToI32(x: number): number {
	if (Number.isNaN(x) || x <= -2147483649 || x >= 2147483648) return I32_MIN;
	return Math.trunc(x) | 0;
}

export function convert(target: number, src: number, flags: number, v: any, fault: NumFault): any {
	if (typeof v !== 'number' && typeof v !== 'bigint') {
		// object references and managed pointers pass through conv.i / conv.u
		return v;
	}
	const ovf = (flags & 1) !== 0;
	const un = (flags & 2) !== 0;
	// exact source value as a JS number or bigint
	let exact: number | bigint;
	if (src === K_I8 || typeof v === 'bigint') {
		const b = big(v);
		exact = un ? BigInt.asUintN(64, b) : b;
	} else if (src === K_F) {
		exact = v;
	} else {
		exact = un ? v >>> 0 : v | 0;
	}
	const range = (lo: number, hi: number): number => {
		if (typeof exact === 'bigint') {
			if (exact < BigInt(lo) || exact > BigInt(hi)) fault('overflow');
			return Number(exact);
		}
		if (Number.isNaN(exact)) fault('overflow');
		const t = Math.trunc(exact);
		if (t < lo || t > hi) fault('overflow');
		return t;
	};
	const asI32 = (): number => {
		if (typeof exact === 'bigint') return Number(BigInt.asIntN(32, exact));
		return src === K_F ? truncToI32(exact) : exact | 0;
	};
	switch (target) {
		case CV.I1:
			return ovf ? range(-128, 127) : (asI32() << 24) >> 24;
		case CV.U1:
			return ovf ? range(0, 255) : asI32() & 0xff;
		case CV.I2:
			return ovf ? range(-32768, 32767) : (asI32() << 16) >> 16;
		case CV.U2:
			return ovf ? range(0, 65535) : asI32() & 0xffff;
		case CV.I4:
		case CV.I:
			return ovf ? range(I32_MIN, 2147483647) : asI32();
		case CV.U4:
		case CV.U:
			if (ovf) return range(0, 0xffffffff) | 0;
			if (src === K_F && typeof exact === 'number') {
				if (Number.isNaN(exact)) return 0;
				if (exact >= 0 && exact < 4294967296) return Math.trunc(exact) | 0;
				return truncToI32(exact);
			}
			return asI32();
		case CV.I8: {
			if (typeof exact === 'bigint') {
				if (ovf && (exact < I64_MIN || exact > I64_MAX)) fault('overflow');
				return BigInt.asIntN(64, exact);
			}
			if (Number.isNaN(exact) || !Number.isFinite(exact)) {
				if (ovf) fault('overflow');
				return I64_MIN;
			}
			const t = BigInt(Math.trunc(exact));
			if (ovf && (t < I64_MIN || t > I64_MAX)) fault('overflow');
			return BigInt.asIntN(64, t);
		}
		case CV.U8: {
			if (typeof exact === 'bigint') {
				if (ovf && (exact < 0n || exact > U64_MAX)) fault('overflow');
				return BigInt.asIntN(64, exact);
			}
			if (src !== K_F && !un) {
				// conv.u8 on an int32 zero-extends
				if (ovf && exact < 0) fault('overflow');
				return BigInt(ovf ? exact : (exact as number) >>> 0);
			}
			if (Number.isNaN(exact) || !Number.isFinite(exact)) {
				if (ovf) fault('overflow');
				return 0n;
			}
			const t = BigInt(Math.trunc(exact));
			if (ovf && (t < 0n || t > U64_MAX)) fault('overflow');
			return BigInt.asIntN(64, t);
		}
		case CV.R4:
			return Math.fround(Number(exact));
		case CV.R8:
			return Number(exact);
		case CV.R_UN: {
			if (typeof v === 'bigint') return Number(BigInt.asUintN(64, v));
			return src === K_F ? v : v >>> 0;
		}
	}
	return v;
}

export function truthy(v: any): boolean {
	return v !== null && v !== undefined && v !== 0 && v !== 0n && v !== false;
}

export { K_I4 };
