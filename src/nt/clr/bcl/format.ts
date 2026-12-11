// .NET Framework number and composite formatting (en-US invariant style):
// standard format strings C D E F G N P R X, custom patterns like "0.00" and "#,##0",
// double.ToString() with 15 significant digits, and String.Format argument holes.

import type { PrimCode } from '../types';

function groupThousands(intPart: string): string {
	return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// round-half-away-from-zero to n decimals, as .NET Framework does for F/N
function toFixedAway(x: number, n: number): string {
	if (!Number.isFinite(x)) return String(x);
	const neg = x < 0;
	const ax = Math.abs(x);
	let s = ax.toFixed(Math.min(n, 100));
	// correct binary halfway artifacts using a precise decimal representation
	const precise = Number(ax.toPrecision(15));
	const f = Math.pow(10, n);
	if (n <= 15 && Number.isFinite(precise * f)) {
		const scaled = precise * f;
		const r = Math.round(scaled + 1e-9 * Math.sign(scaled));
		s = (r / f).toFixed(n);
	}
	return (neg && Number(s) !== 0 ? '-' : '') + s;
}

export function formatDouble(x: number, single = false): string {
	if (Number.isNaN(x)) return 'NaN';
	if (x === Infinity) return 'Infinity';
	if (x === -Infinity) return '-Infinity';
	if (x === 0) return Object.is(x, -0) ? '-0' : '0';
	const digits = single ? 7 : 15;
	const e = x.toExponential(digits - 1);
	const ei = e.indexOf('e');
	let mant = e.slice(0, ei);
	const exp = Number(e.slice(ei + 1));
	const neg = mant.startsWith('-');
	if (neg) mant = mant.slice(1);
	const ds = mant.replace('.', '').replace(/0+$/, '') || '0';
	// .NET uses scientific notation when the exponent is >= the precision or < -5
	if (exp >= -5 && exp < digits) {
		let out: string;
		if (exp >= 0) {
			const ip = ds.slice(0, exp + 1).padEnd(exp + 1, '0');
			const fp = ds.slice(exp + 1);
			out = fp ? `${ip}.${fp}` : ip;
		} else {
			out = `0.${'0'.repeat(-exp - 1)}${ds}`;
		}
		return neg ? `-${out}` : out;
	}
	const m = ds.length > 1 ? `${ds[0]}.${ds.slice(1)}` : ds;
	return `${neg ? '-' : ''}${m}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
}

function intValue(v: any, p: PrimCode): bigint {
	if (typeof v === 'bigint') return p === 'u8' ? BigInt.asUintN(64, v) : v;
	const n = Number(v);
	if (p === 'u4' || p === 'u') return BigInt(n >>> 0);
	return BigInt(Math.trunc(n));
}

function isIntegral(p: PrimCode): boolean {
	return p !== 'r4' && p !== 'r8';
}

export function formatNumber(v: any, p: PrimCode, format: string | null): string {
	if (p === 'bool') return v ? 'True' : 'False';
	if (p === 'char') return String.fromCharCode(Number(v));
	const fmt = (format ?? '').trim();
	if (fmt === '' || fmt === 'G' || fmt === 'g') {
		if (isIntegral(p)) return intValue(v, p).toString();
		return formatDouble(Number(v), p === 'r4');
	}
	const m = /^([CcDdEeFfGgNnPpRrXx])(\d{0,2})$/.exec(fmt);
	if (!m) return formatCustom(isIntegral(p) ? Number(intValue(v, p)) : Number(v), fmt);
	const kind = m[1];
	const prec = m[2] === '' ? -1 : Number(m[2]);
	switch (kind) {
		case 'D':
		case 'd': {
			const iv = intValue(v, p);
			const neg = iv < 0n;
			const s = (neg ? -iv : iv).toString().padStart(Math.max(prec, 1), '0');
			return neg ? `-${s}` : s;
		}
		case 'X':
		case 'x': {
			let iv: bigint;
			if (typeof v === 'bigint') iv = BigInt.asUintN(64, v);
			else {
				const n = Number(v);
				const bits = p === 'i1' || p === 'u1' ? 8 : p === 'i2' || p === 'u2' ? 16 : 32;
				iv = BigInt.asUintN(bits, BigInt(Math.trunc(n)));
			}
			const s = iv.toString(16).padStart(Math.max(prec, 1), '0');
			return kind === 'X' ? s.toUpperCase() : s;
		}
		case 'F':
		case 'f':
			return toFixedAway(Number(isIntegral(p) ? intValue(v, p) : v), prec < 0 ? 2 : prec);
		case 'N':
		case 'n': {
			const s = toFixedAway(Number(isIntegral(p) ? intValue(v, p) : v), prec < 0 ? 2 : prec);
			const neg = s.startsWith('-');
			const [ip, fp] = (neg ? s.slice(1) : s).split('.');
			return `${neg ? '-' : ''}${groupThousands(ip)}${fp !== undefined ? `.${fp}` : ''}`;
		}
		case 'C':
		case 'c': {
			const s = formatNumber(v, p, `N${prec < 0 ? 2 : prec}`);
			return s.startsWith('-') ? `($${s.slice(1)})` : `$${s}`;
		}
		case 'P':
		case 'p': {
			const s = formatNumber(Number(v) * 100, 'r8', `N${prec < 0 ? 2 : prec}`);
			return `${s} %`;
		}
		case 'E':
		case 'e': {
			const n = Number(v);
			const s = n.toExponential(prec < 0 ? 6 : prec);
			const [mant, ex] = s.split('e');
			const e = Number(ex);
			return `${mant}${kind}${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(3, '0')}`;
		}
		case 'G':
		case 'g': {
			if (isIntegral(p) && prec <= 0) return intValue(v, p).toString();
			const n = Number(v);
			const s = n.toPrecision(prec <= 0 ? 15 : prec);
			return formatDouble(Number(s), false);
		}
		case 'R':
		case 'r': {
			if (isIntegral(p)) return intValue(v, p).toString();
			const n = Number(v);
			const r = formatDouble(n, p === 'r4');
			if (Number(r) === n) return r;
			const s = String(n);
			return s.replace(/e([+-])(\d+)$/, (_, sign, d) => `E${sign}${d.padStart(2, '0')}`);
		}
	}
	return String(v);
}

// custom numeric format strings: 0 # . , % and literal text, with ; sections
export function formatCustom(n: number, fmt: string): string {
	const sections = fmt.split(';');
	let section = sections[0];
	let value = n;
	if (n < 0 && sections.length > 1) {
		section = sections[1];
		value = -n;
	} else if (n === 0 && sections.length > 2) {
		section = sections[2];
	}
	let percent = false;
	let pattern = '';
	let literalPrefix = '';
	let literalSuffix = '';
	let seenDigit = false;
	for (let i = 0; i < section.length; i++) {
		const c = section[i];
		if (c === "'" || c === '"') {
			const end = section.indexOf(c, i + 1);
			const lit = section.slice(i + 1, end < 0 ? undefined : end);
			if (seenDigit) literalSuffix += lit;
			else literalPrefix += lit;
			i = end < 0 ? section.length : end;
			continue;
		}
		if (c === '\\') {
			const lit = section[i + 1] ?? '';
			if (seenDigit) literalSuffix += lit;
			else literalPrefix += lit;
			i++;
			continue;
		}
		if ('0#.,'.includes(c)) {
			pattern += c;
			seenDigit = true;
			continue;
		}
		if (c === '%') percent = true;
		if (seenDigit) literalSuffix += c;
		else literalPrefix += c;
	}
	if (percent) value *= 100;
	const dot = pattern.indexOf('.');
	const intPat = dot >= 0 ? pattern.slice(0, dot) : pattern;
	const fracPat = dot >= 0 ? pattern.slice(dot + 1) : '';
	const grouping = /[0#],[0#]/.test(intPat);
	const minInt = (intPat.replace(/,/g, '').match(/0/g) ?? []).length;
	const maxFrac = fracPat.replace(/,/g, '').length;
	const minFrac = (fracPat.match(/0/g) ?? []).length;
	const neg = value < 0 && sections.length === 1;
	let s = toFixedAway(Math.abs(value), maxFrac);
	let [ip, fp = ''] = s.split('.');
	if (ip === '0' && minInt === 0) ip = '';
	ip = ip.padStart(minInt, '0');
	while (fp.length > minFrac && fp.endsWith('0')) fp = fp.slice(0, -1);
	if (grouping) ip = groupThousands(ip);
	s = fp.length > 0 ? `${ip}.${fp}` : ip;
	if (s === '') s = '0';
	const isZero = Number(s.replace(/,/g, '')) === 0;
	return `${neg && !isZero ? '-' : ''}${literalPrefix}${s}${literalSuffix}`;
}

export interface FormatHole {
	index: number;
	align: number;
	format: string | null;
}

// parses a composite format string into literal text and argument holes
export function parseComposite(fmt: string): Array<string | FormatHole> {
	const out: Array<string | FormatHole> = [];
	let lit = '';
	let i = 0;
	while (i < fmt.length) {
		const c = fmt[i];
		if (c === '{') {
			if (fmt[i + 1] === '{') {
				lit += '{';
				i += 2;
				continue;
			}
			const end = fmt.indexOf('}', i);
			if (end < 0) throw new Error('Input string was not in a correct format.');
			const body = fmt.slice(i + 1, end);
			const m = /^\s*(\d+)\s*(?:,\s*(-?\d+)\s*)?(?::(.*))?$/s.exec(body);
			if (!m) throw new Error('Input string was not in a correct format.');
			if (lit) out.push(lit);
			lit = '';
			out.push({ index: Number(m[1]), align: m[2] ? Number(m[2]) : 0, format: m[3] ?? null });
			i = end + 1;
			continue;
		}
		if (c === '}') {
			if (fmt[i + 1] === '}') {
				lit += '}';
				i += 2;
				continue;
			}
			throw new Error('Input string was not in a correct format.');
		}
		lit += c;
		i++;
	}
	if (lit) out.push(lit);
	return out;
}

export function alignText(s: string, align: number): string {
	if (align > 0) return s.padStart(align, ' ');
	if (align < 0) return s.padEnd(-align, ' ');
	return s;
}

// DateTime custom/standard formatting for the common patterns
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function formatDate(d: Date, fmt: string | null): string {
	let f = fmt ?? 'G';
	const std: Record<string, string> = {
		d: 'M/d/yyyy',
		D: 'dddd, MMMM d, yyyy',
		t: 'h:mm tt',
		T: 'h:mm:ss tt',
		f: 'dddd, MMMM d, yyyy h:mm tt',
		F: 'dddd, MMMM d, yyyy h:mm:ss tt',
		g: 'M/d/yyyy h:mm tt',
		G: 'M/d/yyyy h:mm:ss tt',
		s: "yyyy'-'MM'-'dd'T'HH':'mm':'ss",
		u: "yyyy'-'MM'-'dd HH':'mm':'ss'Z'",
		M: 'MMMM d',
		m: 'MMMM d',
		Y: 'MMMM yyyy',
		y: 'MMMM yyyy',
		o: "yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fffffff",
	};
	if (f.length === 1 && std[f]) f = std[f];
	let out = '';
	let i = 0;
	while (i < f.length) {
		const c = f[i];
		if (c === "'" || c === '"') {
			const end = f.indexOf(c, i + 1);
			out += f.slice(i + 1, end < 0 ? undefined : end);
			i = end < 0 ? f.length : end + 1;
			continue;
		}
		if (c === '\\') {
			out += f[i + 1] ?? '';
			i += 2;
			continue;
		}
		let n = 1;
		while (f[i + n] === c) n++;
		const h12 = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12;
		switch (c) {
			case 'y':
				out += n <= 2 ? String(d.getFullYear() % 100).padStart(n, '0') : String(d.getFullYear()).padStart(n, '0');
				break;
			case 'M':
				out += n >= 4 ? MONTHS[d.getMonth()] : n === 3 ? MONTHS[d.getMonth()].slice(0, 3) : String(d.getMonth() + 1).padStart(n, '0');
				break;
			case 'd':
				out += n >= 4 ? DAYS[d.getDay()] : n === 3 ? DAYS[d.getDay()].slice(0, 3) : String(d.getDate()).padStart(n, '0');
				break;
			case 'h':
				out += String(h12).padStart(n, '0');
				break;
			case 'H':
				out += String(d.getHours()).padStart(n, '0');
				break;
			case 'm':
				out += String(d.getMinutes()).padStart(n, '0');
				break;
			case 's':
				out += String(d.getSeconds()).padStart(n, '0');
				break;
			case 'f':
			case 'F':
				out += String(d.getMilliseconds()).padStart(3, '0').padEnd(n, '0').slice(0, n);
				break;
			case 't':
				out += (d.getHours() < 12 ? 'AM' : 'PM').slice(0, n >= 2 ? 2 : 1);
				break;
			case ':':
			case '/':
				out += c.repeat(n);
				break;
			default:
				out += c.repeat(n);
		}
		i += n;
	}
	return out;
}

// Int32.Parse / Double.Parse with NumberStyles.Integer / Float semantics
export function parseIntStrict(s: string | null): bigint | null {
	if (s === null) return null;
	const t = s.trim();
	if (!/^[+-]?\d+$/.test(t)) return null;
	return BigInt(t);
}

export function parseFloatStrict(s: string | null): number | null {
	if (s === null) return null;
	const t = s.trim().replace(/,/g, '');
	if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return Number(t);
	if (t === 'NaN') return NaN;
	if (t === 'Infinity' || t === '+Infinity') return Infinity;
	if (t === '-Infinity') return -Infinity;
	return null;
}
