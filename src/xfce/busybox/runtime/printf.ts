// musl vfprintf.c as Emscripten builds it (MIT, Copyright 2005-2020 Rich
// Felker et al.): long double printed at double precision, no %m (an
// invalid conversion, so the whole call prints nothing and fails with
// EINVAL), wasm32 sizes (int, long, size_t and pointers are 32 bits).
// C varargs are an array: a number or bigint for integer conversions,
// a C string (binary string) or null for %s, a number for floating point.
// Ported: pop_arg, out, pad, fmt_x, fmt_o, fmt_u, fmt_fp, getint,
// printf_core, __vfprintf_internal, plus the printf family entry points.
// Excluded: %S/%C/%lc/%ls (wide characters; no BusyBox applet of the
// configuration passes them), %n.

import { errnoState } from './module.ts';
import { EINVAL, EOVERFLOW } from './errno.ts';
import { type FILE, fwritex, ferror, towrite, stdout, stringFile, F_ERR } from './stdio.ts';

export type Arg = number | bigint | string | null | undefined;

const ALT_FORM = 1 << (0x23 - 0x20), ZERO_PAD = 1 << (0x30 - 0x20), LEFT_ADJ = 1 << (0x2d - 0x20),
	PAD_POS = 1 << (0x20 - 0x20), MARK_POS = 1 << (0x2b - 0x20), GROUPED = 1 << (0x27 - 0x20);
const FLAGMASK = ALT_FORM | ZERO_PAD | LEFT_ADJ | PAD_POS | MARK_POS | GROUPED;

const BARE = 0, LPRE = 1, LLPRE = 2, HPRE = 3, HHPRE = 4, BIGLPRE = 5, ZTPRE = 6, JPRE = 7, STOP = 8,
	PTR = 9, INT = 10, UINT = 11, ULLONG = 12, LONG = 13, ULONG = 14, SHORT = 15, USHORT = 16, CHAR = 17, UCHAR = 18,
	LLONG = 19, SIZET = 20, IMAX = 21, UMAX = 22, PDIFF = 23, UIPTR = 24, DBL = 25, LDBL = 26, NOARG = 27;

const table = (m: Record<string, number>): Record<string, number> => m;
const states: Record<string, number>[] = [
	table({
		d: INT, i: INT, o: UINT, u: UINT, x: UINT, X: UINT, e: DBL, f: DBL, g: DBL, a: DBL, E: DBL, F: DBL, G: DBL, A: DBL,
		c: INT, C: UINT, s: PTR, S: PTR, p: UIPTR, n: PTR, l: LPRE, h: HPRE, L: BIGLPRE, z: ZTPRE, j: JPRE, t: ZTPRE,
	}),
	table({
		d: LONG, i: LONG, o: ULONG, u: ULONG, x: ULONG, X: ULONG, e: DBL, f: DBL, g: DBL, a: DBL, E: DBL, F: DBL, G: DBL, A: DBL,
		c: UINT, s: PTR, n: PTR, l: LLPRE,
	}),
	table({ d: LLONG, i: LLONG, o: ULLONG, u: ULLONG, x: ULLONG, X: ULLONG, n: PTR }),
	table({ d: SHORT, i: SHORT, o: USHORT, u: USHORT, x: USHORT, X: USHORT, n: PTR, h: HHPRE }),
	table({ d: CHAR, i: CHAR, o: UCHAR, u: UCHAR, x: UCHAR, X: UCHAR, n: PTR }),
	table({ e: LDBL, f: LDBL, g: LDBL, a: LDBL, E: LDBL, F: LDBL, G: LDBL, A: LDBL, n: PTR }),
	table({ d: PDIFF, i: PDIFF, o: SIZET, u: SIZET, x: SIZET, X: SIZET, n: PTR }),
	table({ d: IMAX, i: IMAX, o: UMAX, u: UMAX, x: UMAX, X: UMAX, n: PTR }),
];

interface ArgVal {
	i: bigint;	// uintmax_t
	f: number;
	p: string | null;
}

const big = (v: Arg): bigint => (typeof v === 'bigint' ? v : typeof v === 'number' ? BigInt(Math.trunc(v)) : 0n);
const u64 = (v: bigint): bigint => BigInt.asUintN(64, v);

function popArg(arg: ArgVal, type: number, ap: { args: Arg[]; at: number }): void {
	const v = ap.args[ap.at++];
	switch (type) {
		case PTR: arg.p = typeof v === 'string' ? v : null; break;
		case INT: case LONG: case PDIFF: arg.i = u64(BigInt.asIntN(32, big(v))); break;
		case UINT: case ULONG: case SIZET: case UIPTR: arg.i = BigInt.asUintN(32, big(v)); break;
		case ULLONG: case UMAX: arg.i = u64(big(v)); break;
		case SHORT: arg.i = u64(BigInt.asIntN(16, big(v))); break;
		case USHORT: arg.i = BigInt.asUintN(16, big(v)); break;
		case CHAR: arg.i = u64(BigInt.asIntN(8, big(v))); break;
		case UCHAR: arg.i = BigInt.asUintN(8, big(v)); break;
		case LLONG: case IMAX: arg.i = u64(BigInt.asIntN(64, big(v))); break;
		case DBL: case LDBL: arg.f = typeof v === 'number' ? v : Number(v ?? 0); break;
	}
}

const latin = (s: string): Uint8Array => {
	const b = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
	return b;
};

function out(f: FILE, s: string): void {
	if (!ferror(f)) {
		const b = latin(s);
		fwritex(b, b.length, f);
	}
}

function pad(f: FILE, c: string, w: number, l: number, fl: number): void {
	if (fl & (LEFT_ADJ | ZERO_PAD) || l >= w) return;
	l = w - l;
	const chunk = c.repeat(Math.min(l, 256));
	for (; l >= 256; l -= 256) out(f, chunk);
	out(f, chunk.slice(0, l));
}

const xdigits = '0123456789ABCDEF';

function fmtX(x: bigint, lower: number): string {
	let s = '';
	for (; x; x >>= 4n) s = String.fromCharCode(xdigits.charCodeAt(Number(x & 15n)) | lower) + s;
	return s;
}

function fmtO(x: bigint): string {
	let s = '';
	for (; x; x >>= 3n) s = String.fromCharCode(48 + Number(x & 7n)) + s;
	return s;
}

function fmtU(x: bigint): string {
	return x ? x.toString() : '';
}

// frexp () for doubles: [mantissa in [0.5, 1), exponent]
function frexp(y: number): [number, number] {
	if (y === 0 || !isFinite(y)) return [y, 0];
	const dv = new DataView(new ArrayBuffer(8));
	dv.setFloat64(0, y);
	let e = (dv.getUint16(0) >> 4) & 0x7ff;
	if (!e) {
		const [m, e2] = frexp(y * 2 ** 64);
		return [m, e2 - 64];
	}
	e = e - 0x3fe;
	dv.setUint16(0, (dv.getUint16(0) & 0x800f) | 0x3fe0);
	return [dv.getFloat64(0), e];
}

function signbit(y: number): boolean {
	return y < 0 || Object.is(y, -0);
}

const DBL_MANT_DIG = 53, DBL_MAX_EXP = 1024, LDBL_EPSILON = 2.220446049250313e-16;

function fmtU32(x: number): string {
	return x ? String(x) : '';
}

function fmtFp(f: FILE, y: number, w: number, p: number, fl: number, t: number, ps: number): number {
	const maxMantDig = DBL_MANT_DIG;
	const maxExp = DBL_MAX_EXP;
	const maxMantSlots = 1 + Math.trunc((maxMantDig - 29 + 7) / 8) + 1;
	const maxExpSlots = Math.trunc((maxExp + maxMantDig + 28 + 8) / 9);
	const bufsize = maxMantSlots + maxExpSlots;
	const bigv = new Uint32Array(bufsize);
	let a: number, d: number, r: number, z: number;
	let e2 = 0, e: number, i: number, j: number, l: number;
	let prefix = '-0X+0X 0X-0x+0x 0x';
	let pl = 1;
	let estr = '';
	if (signbit(y)) {
		y = -y;
	} else if (fl & MARK_POS) {
		prefix = prefix.slice(3);
	} else if (fl & PAD_POS) {
		prefix = prefix.slice(6);
	} else {
		prefix = prefix.slice(1);
		pl = 0;
	}
	if (!isFinite(y)) {
		let s = (t & 32) ? 'inf' : 'INF';
		if (y !== y) s = (t & 32) ? 'nan' : 'NAN';
		pad(f, ' ', w, 3 + pl, fl & ~ZERO_PAD);
		out(f, prefix.slice(0, pl));
		out(f, s);
		pad(f, ' ', w, 3 + pl, fl ^ LEFT_ADJ);
		return Math.max(w, 3 + pl);
	}
	[y, e2] = frexp(y);
	y *= 2;
	if (y) e2--;
	if ((t | 32) === 0x61) {
		if (t & 32) prefix = prefix.slice(9);
		pl += 2;
		if (p >= 0 && p < Math.trunc((DBL_MANT_DIG - 1 + 3) / 4)) {
			const round = 2 ** (DBL_MANT_DIG - 1 - (p * 4));
			if (prefix[0] === '-') {
				y = -y;
				y -= round;
				y += round;
				y = -y;
			} else {
				y += round;
				y -= round;
			}
		}
		estr = fmtU32(e2 < 0 ? -e2 : e2);
		if (estr === '') estr = '0';
		estr = (e2 < 0 ? '-' : '+') + estr;
		estr = String.fromCharCode(t + (0x70 - 0x61)) + estr;
		let s = '';
		do {
			const x = Math.trunc(y);
			s += String.fromCharCode(xdigits.charCodeAt(x) | (t & 32));
			y = 16 * (y - x);
			if (s.length === 1 && (y || p > 0 || (fl & ALT_FORM))) s += '.';
		} while (y);
		if (p > 0x7fffffff - 2 - estr.length - pl) return -1;
		if (p && s.length - 2 < p) l = (p + 2) + estr.length;
		else l = s.length + estr.length;
		pad(f, ' ', w, pl + l, fl);
		out(f, prefix.slice(0, pl));
		pad(f, '0', w, pl + l, fl ^ ZERO_PAD);
		out(f, s);
		pad(f, '0', l - estr.length - s.length, 0, 0);
		out(f, estr);
		pad(f, ' ', w, pl + l, fl ^ LEFT_ADJ);
		return Math.max(w, pl + l);
	}
	if (p < 0) p = 6;
	if (y) {
		y *= 2 ** 28;
		e2 -= 28;
	}
	if (e2 < 0) a = r = z = 0;
	else a = r = z = bufsize - maxMantSlots - 1;
	do {
		bigv[z] = y;
		y = 1000000000 * (y - bigv[z++]);
	} while (y);
	while (e2 > 0) {
		let carry = 0n;
		const sh = Math.min(29, e2);
		for (d = z - 1; d >= a; d--) {
			const x = (BigInt(bigv[d]) << BigInt(sh)) + carry;
			bigv[d] = Number(x % 1000000000n);
			carry = x / 1000000000n;
		}
		if (carry) bigv[--a] = Number(carry);
		while (z > a && !bigv[z - 1]) z--;
		e2 -= sh;
	}
	while (e2 < 0) {
		let carry = 0;
		const sh = Math.min(9, -e2), need = 1 + Math.trunc((p + Math.trunc(DBL_MANT_DIG / 3) + 8) / 9);
		for (d = a; d < z; d++) {
			const rm = bigv[d] & ((1 << sh) - 1);
			bigv[d] = (bigv[d] >>> sh) + carry;
			carry = (1000000000 >>> sh) * rm;
		}
		if (!bigv[a]) a++;
		if (carry) bigv[z++] = carry;
		const b = (t | 32) === 0x66 ? r : a;
		if (z - b > need) z = b + need;
		e2 += sh;
	}
	if (a < z) for (i = 10, e = 9 * (r - a); bigv[a] >= i; i *= 10, e++);
	else e = 0;
	j = p - ((t | 32) !== 0x66 ? 1 : 0) * e - ((t | 32) === 0x67 && p ? 1 : 0);
	if (j < 9 * (z - r - 1)) {
		d = r + 1 + (Math.trunc((j + 9 * DBL_MAX_EXP) / 9) - DBL_MAX_EXP);
		j += 9 * DBL_MAX_EXP;
		j %= 9;
		for (i = 10, j++; j < 9; i *= 10, j++);
		const x = bigv[d] % i;
		if (x || d + 1 !== z) {
			let round = 2 / LDBL_EPSILON;
			let small;
			if ((Math.trunc(bigv[d] / i) & 1) || (i === 1000000000 && d > a && (bigv[d - 1] & 1))) round += 2;
			if (x < i / 2) small = 0.5;
			else if (x === i / 2 && d + 1 === z) small = 1.0;
			else small = 1.5;
			if (pl && prefix[0] === '-') {
				round *= -1;
				small *= -1;
			}
			bigv[d] -= x;
			if (round + small !== round) {
				bigv[d] = bigv[d] + i;
				while (bigv[d] > 999999999) {
					bigv[d--] = 0;
					if (d < a) bigv[--a] = 0;
					bigv[d]++;
				}
				for (i = 10, e = 9 * (r - a); bigv[a] >= i; i *= 10, e++);
			}
		}
		if (z > d + 1) z = d + 1;
	}
	for (; z > a && !bigv[z - 1]; z--);
	if ((t | 32) === 0x67) {
		if (!p) p++;
		if (p > e && e >= -4) {
			t--;
			p -= e + 1;
		} else {
			t -= 2;
			p--;
		}
		if (!(fl & ALT_FORM)) {
			if (z > a && bigv[z - 1]) for (i = 10, j = 0; bigv[z - 1] % i === 0; i *= 10, j++);
			else j = 9;
			if ((t | 32) === 0x66) p = Math.min(p, Math.max(0, 9 * (z - r - 1) - j));
			else p = Math.min(p, Math.max(0, 9 * (z - r - 1) + e - j));
		}
	}
	if (p > 0x7fffffff - 1 - (p || (fl & ALT_FORM) ? 1 : 0)) return -1;
	l = 1 + p + (p || (fl & ALT_FORM) ? 1 : 0);
	if ((t | 32) === 0x66) {
		if (e > 0x7fffffff - l) return -1;
		if (e > 0) l += e;
	} else {
		estr = fmtU32(e < 0 ? -e : e);
		while (estr.length < 2) estr = '0' + estr;
		estr = (e < 0 ? '-' : '+') + estr;
		estr = String.fromCharCode(t) + estr;
		if (estr.length > 0x7fffffff - l) return -1;
		l += estr.length;
	}
	if (l > 0x7fffffff - pl) return -1;
	pad(f, ' ', w, pl + l, fl);
	out(f, prefix.slice(0, pl));
	pad(f, '0', w, pl + l, fl ^ ZERO_PAD);
	if ((t | 32) === 0x66) {
		if (a > r) a = r;
		for (d = a; d <= r; d++) {
			let s = fmtU32(bigv[d]);
			if (d !== a) s = s.padStart(9, '0');
			else if (s === '') s = '0';
			out(f, s);
		}
		if (p || (fl & ALT_FORM)) out(f, '.');
		for (; d < z && p > 0; d++, p -= 9) {
			const s = fmtU32(bigv[d]).padStart(9, '0');
			out(f, s.slice(0, Math.min(9, p)));
		}
		pad(f, '0', p + 9, 9, 0);
	} else {
		if (z <= a) z = a + 1;
		for (d = a; d < z && p >= 0; d++) {
			let s = fmtU32(bigv[d]);
			if (s === '') s = '0';
			if (d !== a) {
				s = s.padStart(9, '0');
			} else {
				out(f, s[0]);
				s = s.slice(1);
				if (p > 0 || (fl & ALT_FORM)) out(f, '.');
			}
			out(f, s.slice(0, Math.min(s.length, p)));
			p -= s.length;
		}
		pad(f, '0', p + 18, 18, 0);
		out(f, estr);
	}
	pad(f, ' ', w, pl + l, fl ^ LEFT_ADJ);
	return Math.max(w, pl + l);
}

const isdigit = (c: string | undefined): boolean => c != null && c >= '0' && c <= '9';

function printfCore(f: FILE | null, fmt: string, ap: { args: Arg[]; at: number }, nlArg: ArgVal[], nlType: number[]): number {
	let s = 0;
	let l10n = 0, fl;
	let w, p, xp;
	const arg: ArgVal = { i: 0n, f: 0, p: null };
	let argpos;
	let st, ps;
	let cnt = 0, l = 0;
	let prefix: string;
	let t, pl;
	const getint = () => {
		let i;
		for (i = 0; isdigit(fmt[s]); s++) {
			const dgt = fmt.charCodeAt(s) - 48;
			if (i > Math.floor(0x7fffffff / 10) || dgt > 0x7fffffff - 10 * i) i = -1;
			else if (i >= 0) i = 10 * i + dgt;
		}
		return i;
	};
	const inval = () => {
		errnoState.errno = EINVAL;
		return -1;
	};
	const overflow = () => {
		errnoState.errno = EOVERFLOW;
		return -1;
	};
	for (;;) {
		if (l > 0x7fffffff - cnt) return overflow();
		cnt += l;
		if (s >= fmt.length || fmt[s] === '\0') break;
		const a0 = s;
		for (; s < fmt.length && fmt[s] !== '\0' && fmt[s] !== '%'; s++);
		let z0 = s;
		for (; fmt[s] === '%' && fmt[s + 1] === '%'; z0++, s += 2);
		l = z0 - a0;
		if (f) out(f, fmt.slice(a0, z0));
		if (l) continue;
		if (isdigit(fmt[s + 1]) && fmt[s + 2] === '$') {
			l10n = 1;
			argpos = fmt.charCodeAt(s + 1) - 48;
			s += 3;
		} else {
			argpos = -1;
			s++;
		}
		for (fl = 0; s < fmt.length && (fmt.charCodeAt(s) - 32) >>> 0 < 32 && (FLAGMASK & (1 << (fmt.charCodeAt(s) - 32))); s++)
			fl |= 1 << (fmt.charCodeAt(s) - 32);
		if (fmt[s] === '*') {
			if (isdigit(fmt[s + 1]) && fmt[s + 2] === '$') {
				l10n = 1;
				if (!f) {
					nlType[fmt.charCodeAt(s + 1) - 48] = INT;
					w = 0;
				} else w = Number(BigInt.asIntN(32, nlArg[fmt.charCodeAt(s + 1) - 48].i));
				s += 3;
			} else if (!l10n) {
				w = f ? Number(BigInt.asIntN(32, big(ap.args[ap.at++]))) : 0;
				s++;
			} else return inval();
			if (w < 0) {
				fl |= LEFT_ADJ;
				w = -w;
			}
		} else if ((w = getint()) < 0) return overflow();
		if (fmt[s] === '.' && fmt[s + 1] === '*') {
			if (isdigit(fmt[s + 2]) && fmt[s + 3] === '$') {
				if (!f) {
					nlType[fmt.charCodeAt(s + 2) - 48] = INT;
					p = 0;
				} else p = Number(BigInt.asIntN(32, nlArg[fmt.charCodeAt(s + 2) - 48].i));
				s += 4;
			} else if (!l10n) {
				p = f ? Number(BigInt.asIntN(32, big(ap.args[ap.at++]))) : 0;
				s += 2;
			} else return inval();
			xp = p >= 0 ? 1 : 0;
		} else if (fmt[s] === '.') {
			s++;
			p = getint();
			xp = 1;
		} else {
			p = -1;
			xp = 0;
		}
		st = 0;
		do {
			const c = fmt[s];
			if (c == null || c < 'A' || c > 'z') return inval();
			ps = st;
			st = states[st][c] ?? 0;
			s++;
		} while (st - 1 < STOP && st !== 0);
		if (!st) return inval();
		if (st === NOARG) {
			if (argpos >= 0) return inval();
		} else {
			if (argpos >= 0) {
				if (!f) nlType[argpos] = st;
				else Object.assign(arg, nlArg[argpos]);
			} else if (f) popArg(arg, st, ap);
			else return 0;
		}
		if (!f) continue;
		if (ferror(f)) return -1;
		let a = '';
		prefix = '-+   0X0x';
		pl = 0;
		t = fmt.charCodeAt(s - 1);
		if (ps && (t & 15) === 3) t &= ~32;
		if (fl & LEFT_ADJ) fl &= ~ZERO_PAD;
		let zeroArg = false;
		let isInt = false;
		switch (String.fromCharCode(t)) {
			case 'n':
				continue;
			case 'p':
				p = Math.max(p, 8);
				t = 0x78;
				fl |= ALT_FORM;
			// fallthrough
			case 'x':
			case 'X':
				a = fmtX(arg.i, t & 32);
				if (arg.i && (fl & ALT_FORM)) {
					prefix = prefix.slice(t >> 4);
					pl = 2;
				}
				isInt = true;
				break;
			case 'o':
				a = fmtO(arg.i);
				if ((fl & ALT_FORM) && p < a.length + 1) p = a.length + 1;
				isInt = true;
				break;
			case 'd':
			case 'i':
				pl = 1;
				if (arg.i > 0x7fffffffffffffffn) {
					arg.i = u64(-arg.i);
				} else if (fl & MARK_POS) {
					prefix = prefix.slice(1);
				} else if (fl & PAD_POS) {
					prefix = prefix.slice(2);
				} else pl = 0;
			// fallthrough
			case 'u':
				a = fmtU(arg.i);
				isInt = true;
				break;
			case 'c':
				a = String.fromCharCode(Number(arg.i & 0xffn));
				p = 1;
				fl &= ~ZERO_PAD;
				break;
			case 's': {
				const str = arg.p ?? '(null)';
				let n = str.indexOf('\0');
				if (n < 0) n = str.length;
				if (p >= 0 && n > p) n = p;
				a = str.slice(0, n);
				p = n;
				fl &= ~ZERO_PAD;
				break;
			}
			case 'e': case 'f': case 'g': case 'a':
			case 'E': case 'F': case 'G': case 'A':
				if (xp && p < 0) return overflow();
				l = fmtFp(f, arg.f, w, p, fl, t, ps);
				if (l < 0) return overflow();
				continue;
			default:
				break;
		}
		if (isInt) {
			if (xp && p < 0) return overflow();
			if (xp) fl &= ~ZERO_PAD;
			if (!arg.i && !p) {
				a = '';
				zeroArg = true;
			} else {
				p = Math.max(p, a.length + (!arg.i ? 1 : 0));
			}
		}
		void zeroArg;
		if (p < a.length) p = a.length;
		if (p > 0x7fffffff - pl) return overflow();
		if (w < pl + p) w = pl + p;
		if (w > 0x7fffffff - cnt) return overflow();
		pad(f, ' ', w, pl + p, fl);
		out(f, prefix.slice(0, pl));
		pad(f, '0', w, pl + p, fl ^ ZERO_PAD);
		pad(f, '0', p, a.length, 0);
		out(f, a);
		pad(f, ' ', w, pl + p, fl ^ LEFT_ADJ);
		l = w;
	}
	if (f) return cnt;
	if (!l10n) return 0;
	let i;
	for (i = 1; i <= 9 && nlType[i]; i++) {
		nlArg[i] = { i: 0n, f: 0, p: null };
		popArg(nlArg[i], nlType[i], ap);
	}
	for (; i <= 9 && !nlType[i]; i++);
	if (i <= 9) return inval();
	return 1;
}

// __vfprintf_internal ()
export function vfprintf(f: FILE, fmt: string, args: Arg[]): number {
	const nlType = new Array(10).fill(0);
	const nlArg: ArgVal[] = Array.from({ length: 10 }, () => ({ i: 0n, f: 0, p: null }));
	const ap = { args, at: 0 };
	if (printfCore(null, fmt, ap, nlArg, nlType) < 0) return -1;
	ap.at = 0;
	const olderr = f.flags & F_ERR;
	f.flags &= ~F_ERR;
	let saved: { mem: Uint8Array; buf: number } | null = null;
	if (!f.bufSize) {
		saved = { mem: f.mem, buf: f.buf };
		f.mem = new Uint8Array(f.buf + 80);
		f.bufSize = 80;
		f.wpos = f.wbase = f.wend = 0;
	}
	let ret;
	if (!f.wend && towrite(f)) ret = -1;
	else ret = printfCore(f, fmt, ap, nlArg, nlType);
	if (saved) {
		f.write(f, new Uint8Array(0), 0);
		if (!f.wpos) ret = -1;
		f.mem = saved.mem;
		f.buf = saved.buf;
		f.bufSize = 0;
		f.wpos = f.wbase = f.wend = 0;
	}
	if (ferror(f)) ret = -1;
	f.flags |= olderr;
	return ret;
}

export const fprintf = (f: FILE, fmt: string, ...args: Arg[]): number => vfprintf(f, fmt, args);
export const printf = (fmt: string, ...args: Arg[]): number => vfprintf(stdout, fmt, args);

// vasprintf (): the C string, or null (musl returns -1 and no string)
export function vasprintf(fmt: string, args: Arg[]): string | null {
	const f = stringFile();
	const r = vfprintf(f, fmt, args);
	if (r < 0) return null;
	return f.cookie.text;
}

export const asprintf = (fmt: string, ...args: Arg[]): string | null => vasprintf(fmt, args);

// vsnprintf (): the C string cut to N-1 bytes and the full length (-1 on
// error, with an empty string)
export function vsnprintf(n: number, fmt: string, args: Arg[]): { s: string; len: number } {
	const f = stringFile();
	const r = vfprintf(f, fmt, args);
	const text = f.cookie.text;
	return { s: n ? text.slice(0, n - 1) : '', len: r };
}

export const snprintf = (n: number, fmt: string, ...args: Arg[]): { s: string; len: number } => vsnprintf(n, fmt, args);

// sprintf (): the C string
export function sprintf(fmt: string, ...args: Arg[]): string {
	return vasprintf(fmt, args) ?? '';
}

import { write as fdWrite } from './libc.ts';

// musl src/stdio/vdprintf.c and dprintf.c (BusyBox's fdprintf): the text
// goes straight to FD, no stdio buffer; -1 when formatting or a write
// fails (__stdio_write sets F_ERR and stops)
export function vdprintf(fd: number, fmt: string, args: Arg[]): number {
	const s = vasprintf(fmt, args);
	if (s == null) return -1;
	let b = latin(s);
	while (b.length) {
		const n = fdWrite(fd, b);
		if (n < 0) return -1;
		b = b.subarray(n);
	}
	return s.length;
}

export const dprintf = (fd: number, fmt: string, ...args: Arg[]): number => vdprintf(fd, fmt, args);
