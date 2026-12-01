// The parts of Emscripten's musl libc that fastfetch 2.71.0 relies on for its
// text, as functions over byte strings: each JS string holds one byte per
// char (0-255). ctype in the C locale, strto* with end offsets, and
// vsnprintf (musl src/stdio/vfprintf.c) including exact float rounding:
// musl formats the exact binary value and breaks a tie to even.

export const isspace = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r';
export const isdigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';
export const isalpha = (c: string | undefined): boolean => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'));
export const isalnum = (c: string | undefined): boolean => isalpha(c) || isdigit(c);
export const isxdigit = (c: string | undefined): boolean => isdigit(c) || (c !== undefined && ((c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')));
export const isupper = (c: string | undefined): boolean => c !== undefined && c >= 'A' && c <= 'Z';
export const islower = (c: string | undefined): boolean => c !== undefined && c >= 'a' && c <= 'z';
export const isprint = (c: string | undefined): boolean => c !== undefined && c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) < 0x7f;
export const ispunct = (c: string | undefined): boolean => isprint(c) && !isalnum(c) && c !== ' ';
export const toupper = (c: string): string => (c >= 'a' && c <= 'z' ? String.fromCharCode(c.charCodeAt(0) - 32) : c);
export const tolower = (c: string): string => (c >= 'A' && c <= 'Z' ? String.fromCharCode(c.charCodeAt(0) + 32) : c);
export const lowerAscii = (s: string): string => s.replace(/[A-Z]+/g, m => m.toLowerCase());
export const upperAscii = (s: string): string => s.replace(/[a-z]+/g, m => m.toUpperCase());

// a C string ends at its first NUL
export const cstr = (s: string): string => {
	const i = s.indexOf('\0');
	return i < 0 ? s : s.slice(0, i);
};
export const strcmp = (a: string, b: string): number => {
	a = cstr(a); b = cstr(b);
	return a < b ? -1 : a > b ? 1 : 0;
};
export const strcasecmp = (a: string, b: string): number => strcmp(lowerAscii(a), lowerAscii(b));
export const strncmp = (a: string, b: string, n: number): number => strcmp(cstr(a).slice(0, n), cstr(b).slice(0, n));
export const strncasecmp = (a: string, b: string, n: number): number => strncmp(lowerAscii(a), lowerAscii(b), n);
// index of the first match, -1 if none (strstr, strcasestr)
export const strstr = (hay: string, needle: string): number => cstr(hay).indexOf(cstr(needle));
export const strcasestr = (hay: string, needle: string): number => lowerAscii(cstr(hay)).indexOf(lowerAscii(cstr(needle)));

// strtoul, strtol, strtoull, strtoll: [value, end]; end === start when nothing was parsed.
// Values are numbers (exact up to 2^53) or BigInt through strtoBig for 64 bit callers.
export function strtoBig(s: string, start = 0, base = 10): [bigint, number, boolean] {
	let i = start;
	while (isspace(s[i])) i++;
	let neg = false;
	if (s[i] === '+' || s[i] === '-') { neg = s[i] === '-'; i++; }
	if ((base === 0 || base === 16) && s[i] === '0' && (s[i + 1] === 'x' || s[i + 1] === 'X') && isxdigit(s[i + 2])) { i += 2; base = 16; }
	else if (base === 0) base = s[i] === '0' ? 8 : 10;
	const digitsStart = i;
	let v = 0n;
	for (;; i++) {
		const c = s[i];
		if (c === undefined) break;
		const d = isdigit(c) ? c.charCodeAt(0) - 48 : isalpha(c) ? lowerAscii(c).charCodeAt(0) - 87 : 99;
		if (d >= base) break;
		v = v * BigInt(base) + BigInt(d);
	}
	if (i === digitsStart) return [0n, start, neg];
	return [neg ? -v : v, i, neg];
}
const U64 = (1n << 64n) - 1n;
export function strtoull(s: string, start = 0, base = 10): [bigint, number] {
	const [v, end, neg] = strtoBig(s, start, base);
	if (end === start) return [0n, start];
	const mag = neg ? -v : v;
	if (mag > U64) return [U64, end];
	return [neg ? (U64 + 1n - mag) & U64 : mag, end];
}
export function strtoll(s: string, start = 0, base = 10): [bigint, number] {
	const [v, end] = strtoBig(s, start, base);
	const max = (1n << 63n) - 1n, min = -(1n << 63n);
	return [v > max ? max : v < min ? min : v, end];
}
// unsigned long and long are 32 bits on wasm32
export function strtoul(s: string, start = 0, base = 10): [number, number] {
	const [v, end, neg] = strtoBig(s, start, base);
	if (end === start) return [0, start];
	const mag = neg ? -v : v;
	if (mag > 0xffffffffn) return [0xffffffff, end];
	return [Number(neg ? (0x100000000n - mag) & 0xffffffffn : mag), end];
}
export function strtol(s: string, start = 0, base = 10): [number, number] {
	const [v, end] = strtoBig(s, start, base);
	return [v > 0x7fffffffn ? 0x7fffffff : v < -0x80000000n ? -0x80000000 : Number(v), end];
}
// strtod: decimal and hex floats, inf, nan, as musl reads them
export function strtod(s: string, start = 0): [number, number] {
	let i = start;
	while (isspace(s[i])) i++;
	const rest = s.slice(i);
	let m = /^[+-]?(?:inf(?:inity)?|nan(?:\([0-9A-Za-z_]*\))?)/i.exec(rest);
	if (m) {
		const t = m[0].toLowerCase();
		const neg = t.startsWith('-');
		return [t.includes('nan') ? NaN : neg ? -Infinity : Infinity, i + m[0].length];
	}
	m = /^[+-]?0[xX](?:[0-9a-fA-F]+\.?[0-9a-fA-F]*|\.[0-9a-fA-F]+)(?:[pP][+-]?[0-9]+)?/.exec(rest);
	if (m) {
		const t = m[0];
		const neg = t[0] === '-';
		const body = t.replace(/^[+-]?0[xX]/, '');
		const [mant, exp] = body.split(/[pP]/);
		const [ip, fp = ''] = mant.split('.');
		let v = 0;
		for (const c of ip) v = v * 16 + parseInt(c, 16);
		let scale = 1 / 16;
		for (const c of fp) { v += parseInt(c, 16) * scale; scale /= 16; }
		v *= Math.pow(2, exp ? parseInt(exp, 10) : 0);
		return [neg ? -v : v, i + t.length];
	}
	m = /^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(rest);
	if (!m) return [0, start];
	return [Number(m[0]), i + m[0].length];
}
export const atoi = (s: string): number => strtol(s, 0, 10)[0];

// ---- exact decimal expansion of a double ----

function exactParts(x: number): { neg: boolean; num: bigint; exp2: number } {
	const buf = new DataView(new ArrayBuffer(8));
	buf.setFloat64(0, x);
	const hi = buf.getUint32(0), lo = buf.getUint32(4);
	const neg = (hi >>> 31) === 1;
	const e = (hi >>> 20) & 0x7ff;
	let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
	let exp2: number;
	if (e === 0) exp2 = -1074;
	else { mant |= 1n << 52n; exp2 = e - 1075; }
	return { neg, num: mant, exp2 };
}
// digits of |x| rounded to PREC places after the point, ties to even: [intDigits, fracDigits]
function fixedDigits(x: number, prec: number): [string, string] {
	const { num, exp2 } = exactParts(x);
	// |x| = num * 2^exp2; scaled = |x| * 10^prec
	let n = num * 10n ** BigInt(prec), d = 1n;
	if (exp2 >= 0) n <<= BigInt(exp2); else d <<= BigInt(-exp2);
	let q = n / d;
	const r = n - q * d;
	const twice = r * 2n;
	if (twice > d || (twice === d && (q & 1n) === 1n)) q++;
	let digits = q.toString();
	if (prec === 0) return [digits, ''];
	digits = digits.padStart(prec + 1, '0');
	return [digits.slice(0, digits.length - prec), digits.slice(digits.length - prec)];
}
// d.ddd e+XX digits for %e with PREC places, ties to even
function expDigits(x: number, prec: number): [string, number] {
	if (x === 0) return ['0'.repeat(prec + 1), 0];
	const { num, exp2 } = exactParts(x);
	let e10 = Math.floor(Math.log10(Math.abs(x)));
	for (;;) {
		// value / 10^(e10-prec)
		const shift = prec - e10;
		let n = num, d = 1n;
		if (exp2 >= 0) n <<= BigInt(exp2); else d <<= BigInt(-exp2);
		if (shift >= 0) n *= 10n ** BigInt(shift); else d *= 10n ** BigInt(-shift);
		let q = n / d;
		const r = n - q * d;
		const twice = r * 2n;
		if (twice > d || (twice === d && (q & 1n) === 1n)) q++;
		const s = q.toString();
		if (s.length === prec + 2) { e10++; continue; }
		if (s.length === prec) { e10--; continue; }
		return [s, e10];
	}
}

export function formatFloat(x: number, conv: string, prec: number, flags: string): string {
	const upper = conv === conv.toUpperCase();
	const lc = conv.toLowerCase();
	const sign = x < 0 || Object.is(x, -0) ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
	if (!Number.isFinite(x)) {
		const t = Number.isNaN(x) ? 'nan' : 'inf';
		return (Number.isNaN(x) ? (flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '') : sign) + (upper ? t.toUpperCase() : t);
	}
	const alt = flags.includes('#');
	if (lc === 'f') {
		const [ip, fp] = fixedDigits(x, prec);
		return sign + ip + (prec > 0 || alt ? '.' : '') + fp;
	}
	if (lc === 'e') {
		const [d, e] = expDigits(x, prec);
		const es = (e < 0 ? '-' : '+') + String(Math.abs(e)).padStart(2, '0');
		return sign + d[0] + (prec > 0 || alt ? '.' : '') + d.slice(1) + (upper ? 'E' : 'e') + es;
	}
	// %g
	const p = prec === 0 ? 1 : prec;
	const [, e] = expDigits(x, p - 1);
	let out: string;
	if (e < -4 || e >= p) {
		const [d] = expDigits(x, p - 1);
		let frac = d.slice(1);
		if (!alt) frac = frac.replace(/0+$/, '');
		const es = (e < 0 ? '-' : '+') + String(Math.abs(e)).padStart(2, '0');
		out = d[0] + (frac || alt ? '.' : '') + frac + (upper ? 'E' : 'e') + es;
	} else {
		const [ip, fp0] = fixedDigits(x, p - 1 - e);
		let fp = fp0;
		if (!alt) fp = fp.replace(/0+$/, '');
		out = ip + (fp || alt ? '.' : '') + fp;
	}
	return sign + out;
}

export type PrintfArg = string | number | bigint | boolean | null | undefined;

// vsnprintf for the conversions fastfetch uses. Integers are given as
// number or bigint; length modifiers only choose the C type's width.
export function sprintf(fmt: string, ...args: PrintfArg[]): string {
	let out = '', ai = 0;
	const next = (): PrintfArg => args[ai++];
	for (let i = 0; i < fmt.length; i++) {
		const ch = fmt[i];
		if (ch !== '%') { out += ch; continue; }
		i++;
		if (fmt[i] === '%') { out += '%'; continue; }
		let flags = '';
		while ('-+ #0'.includes(fmt[i]) && i < fmt.length) flags += fmt[i++];
		let width: number | undefined;
		if (fmt[i] === '*') { width = Number(next()); i++; if (width < 0) { flags += '-'; width = -width; } }
		else { let w = ''; while (isdigit(fmt[i])) w += fmt[i++]; if (w) width = Number(w); }
		let prec: number | undefined;
		if (fmt[i] === '.') {
			i++;
			if (fmt[i] === '*') { prec = Number(next()); i++; if (prec < 0) prec = undefined; }
			else { let p = ''; while (isdigit(fmt[i])) p += fmt[i++]; prec = p ? Number(p) : 0; }
		}
		let len = '';
		while ('hlLqjzt'.includes(fmt[i]) && i < fmt.length) len += fmt[i++];
		const conv = fmt[i];
		let body: string;
		let numeric = false;
		const bits = len === 'll' || len === 'j' || len === 'q' || len === 'L' ? 64 : len === 'hh' ? 8 : len === 'h' ? 16 : 32;
		switch (conv) {
			case 'd': case 'i': {
				numeric = true;
				let v = BigInt(next() as number | bigint);
				v = BigInt.asIntN(bits, v);
				const neg = v < 0n;
				let digits = (neg ? -v : v).toString();
				if (prec !== undefined) digits = prec === 0 && digits === '0' ? '' : digits.padStart(prec, '0');
				body = (neg ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '') + digits;
				break;
			}
			case 'u': case 'x': case 'X': case 'o': {
				numeric = true;
				const v = BigInt.asUintN(bits, BigInt(next() as number | bigint));
				let digits = v.toString(conv === 'u' ? 10 : conv === 'o' ? 8 : 16);
				if (conv === 'X') digits = digits.toUpperCase();
				if (prec !== undefined) digits = prec === 0 && v === 0n ? '' : digits.padStart(prec, '0');
				if (flags.includes('#') && v !== 0n) {
					if (conv === 'x') digits = '0x' + digits;
					else if (conv === 'X') digits = '0X' + digits;
					else if (conv === 'o' && !digits.startsWith('0')) digits = '0' + digits;
				}
				body = digits;
				break;
			}
			case 'f': case 'F': case 'e': case 'E': case 'g': case 'G':
				numeric = true;
				body = formatFloat(Number(next()), conv, prec ?? 6, flags);
				break;
			case 'c': body = String.fromCharCode(Number(next()) & 0xff); break;
			case 's': {
				const v = next();
				let s = v == null ? '(null)' : cstr(String(v));
				if (prec !== undefined) s = s.slice(0, prec);
				body = s;
				break;
			}
			case 'p': body = '0x' + BigInt(next() as number).toString(16); break;
			default: throw Error('sprintf: unsupported conversion %' + conv);
		}
		if (width !== undefined && body.length < width) {
			const pad = width - body.length;
			if (flags.includes('-')) body += ' '.repeat(pad);
			else if (flags.includes('0') && numeric && (prec === undefined || 'fFeEgG'.includes(conv)) && /[0-9]/.test(body)) {
				const m = /^([+\- ]?(?:0[xX])?)(.*)$/.exec(body)!;
				body = m[1] + '0'.repeat(pad) + m[2];
			} else body = ' '.repeat(pad) + body;
		}
		out += body;
	}
	return out;
}

// UTF-8 bytes of a JS (UTF-16) string, as a byte string
export const u8 = (s: string): string => {
	const bytes = new TextEncoder().encode(s);
	let out = '';
	for (let i = 0; i < bytes.length; i += 4096) out += String.fromCharCode(...bytes.subarray(i, i + 4096));
	return out;
};
export const bytesToBinary = (bytes: Uint8Array): string => {
	let out = '';
	for (let i = 0; i < bytes.length; i += 4096) out += String.fromCharCode(...bytes.subarray(i, i + 4096));
	return out;
};
export const binaryToBytes = (s: string): Uint8Array => {
	const out = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
	return out;
};
// a byte string read as UTF-8 (for display only, never for output)
export const fromU8 = (s: string): string => new TextDecoder().decode(binaryToBytes(s));
