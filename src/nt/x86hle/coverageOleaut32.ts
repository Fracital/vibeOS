// oleaut32 exports without another handler in the Win32 HLE: the SAFEARRAY API, BSTR
// reallocation and wire marshaling, variant copies and type coercion with the
// VarXxxFromYyy family, variant dates, error objects, active objects, type library
// registration and the IDispatch helpers that run over a guest ITypeInfo.
//
// BSTRs use the layout of the SysAllocString handlers elsewhere in the HLE: a heap
// block holding the byte length, then the characters, the BSTR pointing past the
// length. SAFEARRAY descriptors created here carry the 16-byte prefix oleaut32 keeps
// in front of a descriptor (the IID, or the VARTYPE in its last DWORD). Descriptors
// made by the SafeArrayCreate handler have no prefix and no FADF_ type flags, so
// their elements are copied as plain bytes, as oleaut32 does for flagless arrays.

import {
	CoverageCall,
	ComClass,
	callComMethod,
	def,
	defConst,
	defForward,
	readGuid,
	writeGuid,
} from './apiCoverageCore';
import { RegValueType } from '../types';

const OA = 'oleaut32.dll';
const S_OK = 0;
const S_FALSE = 1;
const E_NOINTERFACE = 0x8000_4002;
const E_UNEXPECTED = 0x8000_ffff;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const DISP_E_PARAMNOTFOUND = 0x8002_0004;
const DISP_E_TYPEMISMATCH = 0x8002_0005;
const DISP_E_BADVARTYPE = 0x8002_0008;
const DISP_E_OVERFLOW = 0x8002_000a;
const DISP_E_BADINDEX = 0x8002_000b;
const DISP_E_ARRAYISLOCKED = 0x8002_000d;
const TYPE_E_REGISTRYACCESS = 0x8002_801c;
const TYPE_E_LIBNOTREGISTERED = 0x8002_801d;
const MK_E_UNAVAILABLE = 0x8004_01e3;
const MK_S_MONIKERALREADYREGISTERED = 0x0004_01e7;

export const VT = {
	EMPTY: 0,
	NULL: 1,
	I2: 2,
	I4: 3,
	R4: 4,
	R8: 5,
	CY: 6,
	DATE: 7,
	BSTR: 8,
	DISPATCH: 9,
	ERROR: 10,
	BOOL: 11,
	VARIANT: 12,
	UNKNOWN: 13,
	DECIMAL: 14,
	I1: 16,
	UI1: 17,
	UI2: 18,
	UI4: 19,
	I8: 20,
	UI8: 21,
	INT: 22,
	UINT: 23,
	VOID: 24,
	HRESULT: 25,
	RECORD: 36,
	ARRAY: 0x2000,
	BYREF: 0x4000,
} as const;

const IID_IUNKNOWN = '{00000000-0000-0000-C000-000000000046}';
const IID_IDISPATCH = '{00020400-0000-0000-C000-000000000046}';
const IID_IERRORINFO = '{1CF2B120-547D-101B-8E65-08002B2BD119}';
const IID_ICREATEERRORINFO = '{22F03340-547D-101B-8E65-08002B2BD119}';
const PSOAINTERFACE = '{00020424-0000-0000-C000-000000000046}';
const PSDISPATCH = '{00020420-0000-0000-C000-000000000046}';

const comRelease = (c: CoverageCall, p: number): Promise<number> =>
	p === 0 ? Promise.resolve(0) : callComMethod(c, p, 2, []);
const comAddRef = (c: CoverageCall, p: number): Promise<number> =>
	p === 0 ? Promise.resolve(0) : callComMethod(c, p, 1, []);
const comQi = async (c: CoverageCall, p: number, iid: string, ppv: number): Promise<number> => {
	const g = c.scratch(16);
	writeGuid(c.mem, g, iid);
	const r = await callComMethod(c, p, 0, [g, ppv]);
	c.mem.heapFree(g);
	return r;
};

// a guest callback that is declared stdcall may still be a cdecl function; the
// caller's stack pointer is put back either way
const safeComCall = async (c: CoverageCall, obj: number, slot: number, args: readonly number[]): Promise<number> => {
	const esp = c.cpu.esp;
	const r = await callComMethod(c, obj, slot, args);
	c.cpu.esp = esp;
	return r;
};

// ---------------------------------------------------------------------------
// raw value helpers

const dv = new DataView(new ArrayBuffer(8));
const bitsToF32 = (u: number): number => {
	dv.setUint32(0, u >>> 0, true);
	return dv.getFloat32(0, true);
};
const bitsToF64 = (lo: number, hi: number): number => {
	dv.setUint32(0, lo >>> 0, true);
	dv.setUint32(4, hi >>> 0, true);
	return dv.getFloat64(0, true);
};
const f64Bits = (x: number): [number, number] => {
	dv.setFloat64(0, x, true);
	return [dv.getUint32(0, true), dv.getUint32(4, true)];
};

// ---------------------------------------------------------------------------
// BSTR

export const bstrAlloc = (c: CoverageCall, src: number, byteLen: number): number => {
	const base = c.mem.heapAlloc(4 + byteLen + 2, true);
	if (base === 0) return 0;
	c.mem.writeU32(base, byteLen);
	if (src !== 0 && byteLen > 0) c.mem.copyBlock(base + 4, src, byteLen);
	c.mem.writeU16(base + 4 + byteLen, 0);
	return base + 4;
};
export const bstrFromText = (c: CoverageCall, s: string): number => {
	const b = bstrAlloc(c, 0, s.length * 2);
	if (b !== 0) for (let i = 0; i < s.length; i++) c.mem.writeU16(b + i * 2, s.charCodeAt(i));
	return b;
};
const bstrBytes = (c: CoverageCall, b: number): number => (b === 0 ? 0 : c.mem.readU32(b - 4));
export const bstrText = (c: CoverageCall, b: number): string => {
	const n = bstrBytes(c, b) >>> 1;
	let s = '';
	for (let i = 0; i < n; i++) s += String.fromCharCode(c.mem.readU16(b + i * 2));
	return s;
};
const bstrFree = (c: CoverageCall, b: number): void => {
	if (b >= 4) c.mem.heapFree(b - 4);
};
const bstrDup = (c: CoverageCall, b: number): number => (b === 0 ? 0 : bstrAlloc(c, b, bstrBytes(c, b)));

def(OA, 'SysReAllocString', 2, (c) => {
	const [pb, psz] = [c.arg(0), c.arg(1)];
	if (pb === 0) return c.ret(0);
	// psz may point into the old string, so it is read before the old one goes
	const next = psz !== 0 ? bstrFromText(c, c.mem.readWString(psz, 0x10_0000)) : 0;
	bstrFree(c, c.mem.readU32(pb));
	c.mem.writeU32(pb, next);
	c.ret(psz === 0 || next !== 0 ? 1 : 0);
});
def(OA, 'SysReAllocStringLen', 3, (c) => {
	const [pb, psz, len] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pb === 0 || len >= 0x7fff_ffff) return c.ret(0);
	const old = c.mem.readU32(pb);
	const next = bstrAlloc(c, 0, len * 2);
	if (next === 0) return c.ret(0);
	// with no source the old characters stay, as a reallocation keeps them
	if (psz !== 0) c.mem.copyBlock(next, psz, len * 2);
	else if (old !== 0) c.mem.copyBlock(next, old, Math.min(len * 2, bstrBytes(c, old)));
	bstrFree(c, old);
	c.mem.writeU32(pb, next);
	c.ret(1);
});

// BSTR wire form: [chars (rounded up), byte length or 0xffffffff for NULL, chars], then the characters
const align4 = (p: number): number => (p + 3) & ~3;
def(OA, 'BSTR_UserSize', 3, (c) => {
	const b = c.mem.readU32(c.arg(2));
	c.ret(align4(c.arg(1)) + 12 + ((bstrBytes(c, b) + 1) & ~1));
});
def(OA, 'BSTR_UserMarshal', 3, (c) => {
	const p = align4(c.arg(1));
	const b = c.mem.readU32(c.arg(2));
	const len = bstrBytes(c, b);
	const chars = (len + 1) >>> 1;
	c.mem.writeU32(p, chars);
	c.mem.writeU32(p + 4, b !== 0 ? len : 0xffff_ffff);
	c.mem.writeU32(p + 8, chars);
	if (b !== 0 && chars > 0) c.mem.copyBlock(p + 12, b, chars * 2);
	c.ret(p + 12 + chars * 2);
});
def(OA, 'BSTR_UserUnmarshal', 3, (c) => {
	const p = align4(c.arg(1));
	const pb = c.arg(2);
	const chars = c.mem.readU32(p);
	const len = c.mem.readU32(p + 4);
	bstrFree(c, c.mem.readU32(pb));
	c.mem.writeU32(pb, len === 0xffff_ffff ? 0 : bstrAlloc(c, p + 12, len));
	c.ret(p + 12 + chars * 2);
});
def(OA, 'BSTR_UserFree', 2, (c) => {
	const pb = c.arg(1);
	bstrFree(c, c.mem.readU32(pb));
	c.mem.writeU32(pb, 0);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// exact decimals and rounding

export interface Dec {
	neg: boolean;
	mant: bigint;
	scale: number;
	// digit count of a &H / &O literal, which wraps into signed targets
	radix?: number;
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);
const decSigned = (d: Dec): bigint => (d.neg ? -d.mant : d.mant);
const decFromBig = (v: bigint, scale = 0): Dec => ({ neg: v < 0n, mant: v < 0n ? -v : v, scale });
const decToNumber = (d: Dec): number => Number(decSigned(d)) / 10 ** d.scale;

// round half to even, the rounding every oleaut32 coercion uses
export const roundEven = (x: number): number => {
	const f = Math.floor(x);
	const diff = x - f;
	if (diff > 0.5) return f + 1;
	if (diff < 0.5) return f;
	return f % 2 === 0 ? f : f + 1;
};
const roundEvenBig = (m: bigint, scale: number): bigint => {
	if (scale <= 0) return m * pow10(-scale);
	const p = pow10(scale);
	let q = m / p;
	const r = m - q * p;
	const sign = m < 0n ? -1n : 1n;
	const twice = 2n * (r < 0n ? -r : r);
	if (twice > p || (twice === p && (q & 1n) !== 0n)) q += sign;
	return q;
};
const trimDec = (d: Dec): Dec => {
	let { mant, scale } = d;
	while (scale > 0 && mant % 10n === 0n) {
		mant /= 10n;
		scale--;
	}
	return { neg: d.neg && mant !== 0n, mant, scale };
};
const decToString = (d: Dec): string => {
	const t = trimDec(d);
	let s = t.mant.toString();
	if (t.scale > 0) {
		s = s.padStart(t.scale + 1, '0');
		s = `${s.slice(0, s.length - t.scale)}.${s.slice(s.length - t.scale)}`;
	}
	return t.neg ? `-${s}` : s;
};

// printf %.<p>G as oleaut32 formats R4 (7 digits) and R8 (15 digits)
export const formatG = (x: number, p: number): string => {
	if (x === 0) return '0';
	if (!Number.isFinite(x)) return Number.isNaN(x) ? 'NaN' : x > 0 ? 'INF' : '-INF';
	const e = x.toExponential(p - 1);
	const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(e)!;
	const exp = Number(m[4]);
	if (exp < -4 || exp >= p) {
		const frac = (m[3] ?? '').replace(/0+$/, '');
		const a = Math.abs(exp);
		return `${m[1]}${m[2]}${frac ? `.${frac}` : ''}E${exp < 0 ? '-' : '+'}${a < 10 ? `0${a}` : a}`;
	}
	const fixed = x.toFixed(Math.max(0, p - 1 - exp));
	return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
};

// number text in the en-US locale: spaces, sign, parentheses, '$', thousands
// separators, a decimal point, an exponent, and &H / &O literals
export const parseNumber = (text: string): { d: Dec } | { f: number } | null => {
	let s = text.replace(/[\s ]+/g, ' ').trim();
	if (s === '') return null;
	const lit = /^&([HO]?)([0-9A-F]+)$/i.exec(s);
	if (lit) {
		const hex = lit[1].toUpperCase() === 'H';
		if (!hex && !/^[0-7]+$/.test(lit[2])) return null;
		const v = BigInt(`${hex ? '0x' : '0o'}${lit[2]}`);
		return { d: { neg: false, mant: v, scale: 0, radix: hex ? 16 : 8 } };
	}
	let neg = false;
	if (s.startsWith('(') && s.endsWith(')')) {
		neg = true;
		s = s.slice(1, -1).trim();
	}
	if (s.startsWith('-') || s.startsWith('+')) {
		neg = neg !== (s[0] === '-');
		s = s.slice(1).trim();
	} else if (s.endsWith('-') || s.endsWith('+')) {
		neg = neg !== s.endsWith('-');
		s = s.slice(0, -1).trim();
	}
	if (s.startsWith('$')) s = s.slice(1).trim();
	const m = /^(\d[\d,]*)?(?:\.(\d*))?(?:[eEdD]([+-]?\d+))?$/.exec(s);
	if (!m || (m[1] === undefined && (m[2] === undefined || m[2] === ''))) return null;
	const intPart = (m[1] ?? '').replace(/,/g, '');
	const frac = m[2] ?? '';
	const exp = m[3] !== undefined ? Number(m[3]) : 0;
	const digits = `${intPart}${frac}`.replace(/^0+(?=\d)/, '') || '0';
	let scale = frac.length - exp;
	if (Math.abs(scale) > 350 || digits.length > 350) return { f: (neg ? -1 : 1) * Number(`${digits}e${-scale}`) };
	let mant = BigInt(digits);
	if (scale < 0) {
		mant *= pow10(-scale);
		scale = 0;
	}
	return { d: { neg: neg && mant !== 0n, mant, scale } };
};

// ---------------------------------------------------------------------------
// variant dates: days since 1899-12-30, the fraction is the time of day and keeps
// its sign away from zero for dates before the epoch

const DATE_MIN = -657434; // 0100-01-01
const DATE_MAX = 2958465; // 9999-12-31
const EPOCH_MS = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;

export interface DateParts {
	y: number;
	m: number;
	d: number;
	h: number;
	mi: number;
	s: number;
	dow: number;
	doy: number;
}

const daysInMonth = (y: number, m: number): number => {
	const t = new Date(0);
	t.setUTCFullYear(y, m, 0);
	return t.getUTCDate();
};
const dayNumber = (y: number, m: number, d: number): number => {
	const t = new Date(0);
	t.setUTCFullYear(y, m - 1, d);
	t.setUTCHours(0, 0, 0, 0);
	return Math.round((t.getTime() - EPOCH_MS) / DAY_MS);
};
export const dateFromParts = (y: number, m: number, d: number, h: number, mi: number, s: number): number => {
	const day = dayNumber(y, m, d);
	const t = (h * 3600 + mi * 60 + s) / 86400;
	return day >= 0 ? day + t : day - t;
};
// null outside the year 100..9999 range
export const dateToParts = (date: number): DateParts | null => {
	if (!Number.isFinite(date) || date <= DATE_MIN - 1 || date >= DATE_MAX + 1) return null;
	let day = Math.trunc(date);
	let secs = Math.round(Math.abs(date - day) * 86400);
	if (secs >= 86400) {
		secs -= 86400;
		day += date < 0 ? -1 : 1;
	}
	const t = new Date(EPOCH_MS + day * DAY_MS);
	const y = t.getUTCFullYear();
	const jan1 = dayNumber(y, 1, 1);
	return {
		y,
		m: t.getUTCMonth() + 1,
		d: t.getUTCDate(),
		h: Math.floor(secs / 3600),
		mi: Math.floor(secs / 60) % 60,
		s: secs % 60,
		dow: t.getUTCDay(),
		doy: day - jan1 + 1,
	};
};

// VAR_TIMEVALUEONLY 1, VAR_DATEVALUEONLY 2; en-US short date and long time
export const formatDate = (date: number, flags = 0): string | null => {
	const p = dateToParts(date);
	if (!p) return null;
	const dpart = `${p.m}/${p.d}/${p.y}`;
	const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
	const tpart = `${h12}:${String(p.mi).padStart(2, '0')}:${String(p.s).padStart(2, '0')} ${p.h < 12 ? 'AM' : 'PM'}`;
	if (flags & 2) return dpart;
	if (flags & 1) return tpart;
	// day 0 is shown as a time alone, midnight as a date alone
	if (Math.trunc(date) === 0) return tpart;
	return p.h !== 0 || p.mi !== 0 || p.s !== 0 ? `${dpart} ${tpart}` : dpart;
};

const MONTHS = [
	'january',
	'february',
	'march',
	'april',
	'may',
	'june',
	'july',
	'august',
	'september',
	'october',
	'november',
	'december',
];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const wordIn = (w: string, list: string[]): number =>
	w.length >= 3 ? list.findIndex((x) => x.startsWith(w) || (w.length > x.length && w.startsWith(x))) : -1;

// en-US date and time text (M/D/Y, Y-M-D, month names, h:mm[:ss] [AM|PM])
export const parseDate = (text: string, flags = 0): number | null => {
	let s = text.toLowerCase().trim();
	if (s === '') return null;
	let h = 0;
	let mi = 0;
	let sec = 0;
	let hasTime = false;
	const tm =
		/(\d{1,2})\s*:\s*(\d{1,2})(?:\s*:\s*(\d{1,2}))?(?:\.\d+)?\s*(am|pm|a|p)?\b/.exec(s) ??
		/\b(\d{1,2})()()\s*(am|pm|a|p)\b/.exec(s);
	if (tm) {
		h = Number(tm[1]);
		mi = tm[2] ? Number(tm[2]) : 0;
		sec = tm[3] ? Number(tm[3]) : 0;
		const ap = tm[4];
		if (ap) {
			if (h < 1 || h > 12) return null;
			if (ap.startsWith('p') && h !== 12) h += 12;
			if (ap.startsWith('a') && h === 12) h = 0;
		}
		if (h > 23 || mi > 59 || sec > 59) return null;
		hasTime = true;
		s = `${s.slice(0, tm.index)} ${s.slice(tm.index + tm[0].length)}`;
	}
	const nums: string[] = [];
	let month = -1;
	for (const tok of s.split(/[\s/\-.,]+/).filter(Boolean)) {
		if (/^\d+$/.test(tok)) nums.push(tok);
		else if (wordIn(tok, MONTHS) >= 0 && month < 0) month = wordIn(tok, MONTHS) + 1;
		else if (wordIn(tok, WEEKDAYS) < 0) return null;
	}
	const fixYear = (t: string): number => {
		const n = Number(t);
		return t.length <= 2 ? (n < 30 ? 2000 + n : 1900 + n) : n;
	};
	const curYear = new Date().getFullYear();
	let y = 0;
	let m = 0;
	let d = 0;
	if (month > 0) {
		m = month;
		if (nums.length === 2) {
			const firstIsYear = nums[0].length >= 3 || Number(nums[0]) > 31;
			y = fixYear(firstIsYear ? nums[0] : nums[1]);
			d = Number(firstIsYear ? nums[1] : nums[0]);
		} else if (nums.length === 1) {
			if (nums[0].length >= 3 || Number(nums[0]) > 31) [y, d] = [fixYear(nums[0]), 1];
			else [y, d] = [curYear, Number(nums[0])];
		} else return null;
	} else if (nums.length === 3) {
		if (nums[0].length >= 3) [y, m, d] = [Number(nums[0]), Number(nums[1]), Number(nums[2])];
		else {
			[m, d, y] = [Number(nums[0]), Number(nums[1]), fixYear(nums[2])];
			// a first field over 12 is the day: retry as D/M/Y
			if (m > 12 && d <= 12) [m, d] = [d, m];
		}
	} else if (nums.length === 2) {
		[m, d] = [Number(nums[0]), Number(nums[1])];
		y = curYear;
		if (nums[1].length >= 3 || d > 31) [y, d] = [fixYear(nums[1]), 1];
	} else if (nums.length === 0 && hasTime) {
		return (h * 3600 + mi * 60 + sec) / 86400;
	} else return null;
	if (y < 100 || y > 9999 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
	if (flags & 2) return dayNumber(y, m, d);
	if (flags & 1) return (h * 3600 + mi * 60 + sec) / 86400;
	return dateFromParts(y, m, d, h, mi, sec);
};

const readSystemTime = (c: CoverageCall, p: number): number[] =>
	[0, 2, 4, 6, 8, 10, 12, 14].map((o) => c.mem.readU16(p + o));
const writeSystemTime = (c: CoverageCall, p: number, t: DateParts): void => {
	[t.y, t.m, t.dow, t.d, t.h, t.mi, t.s, 0].forEach((v, i) => c.mem.writeU16(p + i * 2, v));
};

def(OA, 'SystemTimeToVariantTime', 2, (c) => {
	const [pst, pv] = [c.arg(0), c.arg(1)];
	if (pst === 0 || pv === 0) return c.ret(0);
	const [y, m, , d, h, mi, s] = readSystemTime(c, pst);
	if (y > 9999 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m) || h > 23 || mi > 59 || s > 59) return c.ret(0);
	c.mem.writeF64(pv, dateFromParts(y, m, d, h, mi, s));
	c.ret(1);
});
def(OA, 'VariantTimeToSystemTime', 3, (c) => {
	const p = dateToParts(bitsToF64(c.arg(0), c.arg(1)));
	if (!p || c.arg(2) === 0) return c.ret(0);
	writeSystemTime(c, c.arg(2), p);
	c.ret(1);
});
// DOS dates cover 1980..2107 in two-second steps
def(OA, 'VariantTimeToDosDateTime', 4, (c) => {
	const p = dateToParts(bitsToF64(c.arg(0), c.arg(1)));
	if (!p || p.y < 1980 || p.y > 2099) return c.ret(0);
	if (c.arg(2) !== 0) c.mem.writeU16(c.arg(2), ((p.y - 1980) << 9) | (p.m << 5) | p.d);
	if (c.arg(3) !== 0) c.mem.writeU16(c.arg(3), (p.h << 11) | (p.mi << 5) | (p.s >> 1));
	c.ret(1);
});
def(OA, 'DosDateTimeToVariantTime', 3, (c) => {
	const [dd, dt, pv] = [c.arg(0) & 0xffff, c.arg(1) & 0xffff, c.arg(2)];
	const y = 1980 + (dd >> 9);
	const m = (dd >> 5) & 15;
	const d = dd & 31;
	const h = dt >> 11;
	const mi = (dt >> 5) & 63;
	const s = (dt & 31) * 2;
	if (pv === 0 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m) || h > 23 || mi > 59 || s > 59) return c.ret(0);
	c.mem.writeF64(pv, dateFromParts(y, m, d, h, mi, s));
	c.ret(1);
});
// UDATE: a SYSTEMTIME then wDayOfYear
def(OA, 'VarUdateFromDate', 4, (c) => {
	const p = dateToParts(bitsToF64(c.arg(0), c.arg(1)));
	const pud = c.arg(3);
	if (!p) return c.ret(E_INVALIDARG);
	if (pud === 0) return c.ret(E_INVALIDARG);
	writeSystemTime(c, pud, p);
	c.mem.writeU16(pud + 16, p.doy);
	c.ret(S_OK);
});
const dateFromUdate = (c: CoverageCall, pud: number, pdate: number): number => {
	if (pud === 0 || pdate === 0) return E_INVALIDARG;
	let [y, m, , d, h, mi, s] = readSystemTime(c, pud);
	// out of range fields roll over into the next larger one, as oleaut32 does
	const base = new Date(0);
	base.setUTCFullYear(y, m - 1, d);
	base.setUTCHours(h, mi, s, 0);
	y = base.getUTCFullYear();
	if (y < 100 || y > 9999) return E_INVALIDARG;
	[m, d, h, mi, s] = [
		base.getUTCMonth() + 1,
		base.getUTCDate(),
		base.getUTCHours(),
		base.getUTCMinutes(),
		base.getUTCSeconds(),
	];
	c.mem.writeF64(pdate, dateFromParts(y, m, d, h, mi, s));
	return S_OK;
};
def(OA, 'VarDateFromUdate', 3, (c) => c.ret(dateFromUdate(c, c.arg(0), c.arg(2))));
def(OA, 'VarDateFromUdateEx', 4, (c) => c.ret(dateFromUdate(c, c.arg(0), c.arg(3))));

// ---------------------------------------------------------------------------
// variant values and coercion

export type Val =
	| { t: 'empty' }
	| { t: 'null' }
	// R4, R8, DATE
	| { t: 'f'; vt: number; x: number }
	// the integer types, BOOL (-1 or 0), CY (scale 4), DECIMAL, ERROR
	| { t: 'd'; vt: number; d: Dec }
	| { t: 's'; s: string }
	| { t: 'o'; vt: number; p: number };

const elemSize = (vt: number): number => {
	switch (vt) {
		case VT.I1:
		case VT.UI1:
			return 1;
		case VT.I2:
		case VT.UI2:
		case VT.BOOL:
			return 2;
		case VT.I4:
		case VT.UI4:
		case VT.R4:
		case VT.ERROR:
		case VT.INT:
		case VT.UINT:
		case VT.BSTR:
		case VT.UNKNOWN:
		case VT.DISPATCH:
			return 4;
		case VT.R8:
		case VT.DATE:
		case VT.CY:
		case VT.I8:
		case VT.UI8:
			return 8;
		case VT.DECIMAL:
		case VT.VARIANT:
			return 16;
		case VT.RECORD:
			return 32;
		default:
			return 0;
	}
};

const readDecimal = (c: CoverageCall, p: number): Dec => ({
	scale: c.mem.readU8(p + 2),
	neg: (c.mem.readU8(p + 3) & 0x80) !== 0,
	mant: (BigInt(c.mem.readU32(p + 4)) << 64n) | c.mem.readU64(p + 8),
});
const writeDecimal = (c: CoverageCall, p: number, d: Dec, keepVt = false): void => {
	if (!keepVt) c.mem.writeU16(p, 0);
	c.mem.writeU8(p + 2, d.scale);
	c.mem.writeU8(p + 3, d.neg && d.mant !== 0n ? 0x80 : 0);
	c.mem.writeU32(p + 4, Number((d.mant >> 64n) & 0xffff_ffffn));
	c.mem.writeU64(p + 8, d.mant & 0xffff_ffff_ffff_ffffn);
};

// a value of type vt stored at addr (for DECIMAL, the start of the DECIMAL)
const readScalar = (c: CoverageCall, vt: number, addr: number): Val | null => {
	const m = c.mem;
	const int = (n: number | bigint): Val => ({ t: 'd', vt, d: decFromBig(BigInt(n)) });
	switch (vt) {
		case VT.EMPTY:
			return { t: 'empty' };
		case VT.NULL:
			return { t: 'null' };
		case VT.I1:
			return int(m.readI8(addr));
		case VT.UI1:
			return int(m.readU8(addr));
		case VT.I2:
			return int(m.readI16(addr));
		case VT.UI2:
			return int(m.readU16(addr));
		case VT.I4:
		case VT.INT:
		case VT.ERROR:
		case VT.HRESULT:
			return int(m.readI32(addr));
		case VT.UI4:
		case VT.UINT:
			return int(m.readU32(addr));
		case VT.I8:
			return int(BigInt.asIntN(64, m.readU64(addr)));
		case VT.UI8:
			return int(m.readU64(addr));
		case VT.CY:
			return { t: 'd', vt, d: decFromBig(BigInt.asIntN(64, m.readU64(addr)), 4) };
		case VT.BOOL:
			return int(m.readI16(addr) !== 0 ? -1 : 0);
		case VT.R4:
			return { t: 'f', vt, x: m.readF32(addr) };
		case VT.R8:
		case VT.DATE:
			return { t: 'f', vt, x: m.readF64(addr) };
		case VT.BSTR:
			return { t: 's', s: bstrText(c, m.readU32(addr)) };
		case VT.DECIMAL:
			return { t: 'd', vt, d: readDecimal(c, addr) };
		case VT.UNKNOWN:
		case VT.DISPATCH:
			return { t: 'o', vt, p: m.readU32(addr) };
		default:
			return null;
	}
};
// the value a VARIANT holds, through one VT_BYREF level; null for arrays, records and bad types
export const readVariant = (c: CoverageCall, p: number): Val | null => {
	let vt = c.mem.readU16(p);
	if (vt & VT.ARRAY) return null;
	if (vt & VT.BYREF) {
		vt &= ~VT.BYREF;
		const ref = c.mem.readU32(p + 8);
		if (ref === 0) return null;
		if (vt === VT.VARIANT) return (c.mem.readU16(ref) & VT.BYREF) !== 0 ? null : readVariant(c, ref);
		return readScalar(c, vt, ref);
	}
	return readScalar(c, vt, vt === VT.DECIMAL ? p : p + 8);
};

// a coerced value ready to store: numbers, int64 bits, text, a DECIMAL or a pointer
export interface Out {
	vt: number;
	n?: number;
	b?: bigint;
	s?: string;
	d?: Dec;
	p?: number;
}
const writeScalar = (c: CoverageCall, o: Out, addr: number): void => {
	const m = c.mem;
	switch (o.vt) {
		case VT.I1:
		case VT.UI1:
			return m.writeU8(addr, o.n! & 0xff);
		case VT.I2:
		case VT.UI2:
		case VT.BOOL:
			return m.writeU16(addr, o.n! & 0xffff);
		case VT.R4:
			return m.writeF32(addr, o.n!);
		case VT.R8:
		case VT.DATE:
			return m.writeF64(addr, o.n!);
		case VT.I8:
		case VT.UI8:
		case VT.CY:
			return m.writeU64(addr, BigInt.asUintN(64, o.b!));
		case VT.BSTR:
			return m.writeU32(addr, o.s !== undefined ? bstrFromText(c, o.s) : (o.p ?? 0));
		case VT.DECIMAL:
			return writeDecimal(c, addr, o.d!);
		case VT.UNKNOWN:
		case VT.DISPATCH:
			return m.writeU32(addr, o.p ?? 0);
		default:
			return m.writeU32(addr, (o.n ?? 0) >>> 0);
	}
};
const writeVariantOut = (c: CoverageCall, p: number, o: Out): void => {
	c.mem.zero(p, 16);
	if (o.vt === VT.DECIMAL) writeDecimal(c, p, o.d!);
	else writeScalar(c, o, p + 8);
	c.mem.writeU16(p, o.vt);
};

type Conv = { hr: number; out?: Out };
const bad = (hr: number): Conv => ({ hr });

// numeric view of a value: an exact decimal, a double, or a failure code
const numOf = (v: Val, forDate = false): { d: Dec } | { f: number } | number => {
	switch (v.t) {
		case 'empty':
			return { d: decFromBig(0n) };
		case 'd':
			return v.vt === VT.ERROR ? DISP_E_TYPEMISMATCH : { d: v.d };
		case 'f':
			return { f: v.x };
		case 's': {
			if (forDate) {
				const x = parseDate(v.s);
				return x === null ? DISP_E_TYPEMISMATCH : { f: x };
			}
			const t = v.s.trim().toLowerCase();
			if (t === 'true' || t === '#true#') return { d: decFromBig(-1n) };
			if (t === 'false' || t === '#false#') return { d: decFromBig(0n) };
			return parseNumber(v.s) ?? DISP_E_TYPEMISMATCH;
		}
		default:
			return DISP_E_TYPEMISMATCH;
	}
};

const INT_RANGE: Record<number, [bigint, bigint]> = {
	[VT.I1]: [-128n, 127n],
	[VT.UI1]: [0n, 255n],
	[VT.I2]: [-32768n, 32767n],
	[VT.UI2]: [0n, 65535n],
	[VT.I4]: [-2147483648n, 2147483647n],
	[VT.INT]: [-2147483648n, 2147483647n],
	[VT.UI4]: [0n, 4294967295n],
	[VT.UINT]: [0n, 4294967295n],
	[VT.I8]: [-(2n ** 63n), 2n ** 63n - 1n],
	[VT.UI8]: [0n, 2n ** 64n - 1n],
};

// overflow at or beyond half a unit past the range, then round half to even
const toInt = (n: { d: Dec } | { f: number }, min: bigint, max: bigint): bigint | number => {
	if ('f' in n) {
		const x = n.f;
		if (Number.isNaN(x) || x <= Number(min) - 0.5 || x >= Number(max) + 0.5) return DISP_E_OVERFLOW;
		return BigInt(roundEven(x));
	}
	let d = n.d;
	// &HFFFF into a signed 16-bit target is -1
	if (d.radix && min < 0n && d.mant > max && d.mant <= 2n * max + 1n) d = decFromBig(d.mant - (2n * max + 2n));
	const v2 = 2n * decSigned(d);
	const p = pow10(d.scale);
	if (v2 <= (2n * min - 1n) * p || v2 >= (2n * max + 1n) * p) return DISP_E_OVERFLOW;
	return roundEvenBig(decSigned(d), d.scale);
};
const toFloat = (n: { d: Dec } | { f: number }): number => ('f' in n ? n.f : decToNumber(n.d));
const MAX_DEC = 2n ** 96n - 1n;
const decFromFloat = (x: number, digits: number): Dec | number => {
	if (!Number.isFinite(x)) return DISP_E_OVERFLOW;
	const p = parseNumber(x.toPrecision(digits));
	if (!p || 'f' in p) return DISP_E_OVERFLOW;
	return p.d;
};
const fitDec = (d: Dec): Dec | number => {
	let t = trimDec(d);
	if (t.scale > 28) t = { ...t, mant: roundEvenBig(t.mant, t.scale - 28), scale: 28 };
	while (t.mant > MAX_DEC && t.scale > 0) t = { ...t, mant: roundEvenBig(t.mant, 1), scale: t.scale - 1 };
	return t.mant > MAX_DEC ? DISP_E_OVERFLOW : t;
};

export interface CoerceOpts {
	// BOOL to text as True/False instead of -1/0
	alphaBool?: boolean;
	// VAR_TIMEVALUEONLY / VAR_DATEVALUEONLY for dates to text
	dateFlags?: number;
}

const toText = (v: Val, o: CoerceOpts): string | number => {
	switch (v.t) {
		case 'empty':
			return '';
		case 's':
			return v.s;
		case 'f':
			if (v.vt === VT.DATE) return formatDate(v.x, o.dateFlags ?? 0) ?? DISP_E_OVERFLOW;
			return formatG(v.x, v.vt === VT.R4 ? 7 : 15);
		case 'd':
			if (v.vt === VT.ERROR) return DISP_E_TYPEMISMATCH;
			if (v.vt === VT.BOOL)
				return o.alphaBool ? (v.d.mant !== 0n ? 'True' : 'False') : v.d.mant !== 0n ? '-1' : '0';
			return decToString(v.d);
		default:
			return DISP_E_TYPEMISMATCH;
	}
};

// scalar coercion; objects (dispatch values, QueryInterface) are handled by the callers
export const coerce = (v: Val, vt: number, o: CoerceOpts = {}): Conv => {
	if (v.t === 'null') return vt === VT.NULL ? { hr: S_OK, out: { vt } } : bad(DISP_E_TYPEMISMATCH);
	if (vt === VT.EMPTY) return { hr: S_OK, out: { vt } };
	if (vt === VT.NULL) return v.t === 'empty' ? { hr: S_OK, out: { vt } } : bad(DISP_E_TYPEMISMATCH);
	if (v.t === 'o') return bad(DISP_E_TYPEMISMATCH);
	if (vt === VT.BSTR) {
		const s = toText(v, o);
		return typeof s === 'number' ? bad(s) : { hr: S_OK, out: { vt, s } };
	}
	const n = numOf(v, vt === VT.DATE);
	if (typeof n === 'number') return bad(n);
	const range = INT_RANGE[vt];
	if (range) {
		const r = toInt(n, range[0], range[1]);
		if (typeof r === 'number') return bad(r);
		return vt === VT.I8 || vt === VT.UI8
			? { hr: S_OK, out: { vt, b: r } }
			: { hr: S_OK, out: { vt, n: Number(r) } };
	}
	switch (vt) {
		case VT.R4: {
			const x = toFloat(n);
			if (Math.abs(x) > 3.402823466e38) return bad(DISP_E_OVERFLOW);
			return { hr: S_OK, out: { vt, n: Math.fround(x) } };
		}
		case VT.R8:
			return { hr: S_OK, out: { vt, n: toFloat(n) } };
		case VT.DATE: {
			const x = toFloat(n);
			if (!(x > DATE_MIN - 1 && x < DATE_MAX + 1)) return bad(DISP_E_OVERFLOW);
			return { hr: S_OK, out: { vt, n: x } };
		}
		case VT.BOOL:
			return { hr: S_OK, out: { vt, n: ('f' in n ? n.f !== 0 : n.d.mant !== 0n) ? -1 : 0 } };
		case VT.CY: {
			let b: bigint;
			if ('f' in n) {
				const y = n.f * 10000;
				if (!(Math.abs(y) < 9.223372036854775807e18)) return bad(DISP_E_OVERFLOW);
				b = BigInt(roundEven(y));
			} else b = roundEvenBig(decSigned(n.d) * 10000n, n.d.scale);
			if (b < -(2n ** 63n) || b >= 2n ** 63n) return bad(DISP_E_OVERFLOW);
			return { hr: S_OK, out: { vt, b } };
		}
		case VT.DECIMAL: {
			const d = 'f' in n ? decFromFloat(n.f, v.t === 'f' && v.vt === VT.R4 ? 7 : 15) : n.d;
			if (typeof d === 'number') return bad(d);
			const f = fitDec(d);
			return typeof f === 'number' ? bad(f) : { hr: S_OK, out: { vt, d: f } };
		}
		case VT.ERROR:
			return v.t === 'd' && v.vt === VT.ERROR
				? { hr: S_OK, out: { vt, n: Number(decSigned(v.d)) } }
				: bad(DISP_E_TYPEMISMATCH);
		default:
			return bad(DISP_E_BADVARTYPE);
	}
};

// IDispatch::Invoke(DISPID_VALUE, DISPATCH_PROPERTYGET) for an object's value
const dispatchValue = async (c: CoverageCall, pdisp: number, lcid: number): Promise<Val | number> => {
	if (pdisp === 0) return DISP_E_TYPEMISMATCH;
	const buf = c.scratch(48);
	const params = buf;
	const res = buf + 16;
	const iid = buf + 32;
	const hr = await safeComCall(c, pdisp, 6, [0, iid, lcid, 2, params, res, 0, 0]);
	let out: Val | number = hr;
	if (hr === S_OK) {
		const v = readVariant(c, res);
		out = v === null || v.t === 'o' ? DISP_E_TYPEMISMATCH : v;
		await variantClear(c, res);
	}
	c.mem.heapFree(buf);
	return out;
};

// ---------------------------------------------------------------------------
// SAFEARRAY: cDims (u16), fFeatures (u16), cbElements, cLocks, pvData, then
// rgsabound[] {cElements, lLbound} with the last dimension first

const FADF_AUTO = 0x1;
const FADF_STATIC = 0x2;
const FADF_EMBEDDED = 0x4;
const FADF_FIXEDSIZE = 0x10;
const FADF_RECORD = 0x20;
const FADF_HAVEIID = 0x40;
const FADF_HAVEVARTYPE = 0x80;
const FADF_BSTR = 0x100;
const FADF_UNKNOWN = 0x200;
const FADF_DISPATCH = 0x400;
const FADF_VARIANT = 0x800;
const FADF_TYPEBITS =
	FADF_RECORD | FADF_HAVEIID | FADF_HAVEVARTYPE | FADF_BSTR | FADF_UNKNOWN | FADF_DISPATCH | FADF_VARIANT;
const IGNORED_COPY_FEATURES = FADF_AUTO | FADF_STATIC | FADF_EMBEDDED | FADF_FIXEDSIZE;

// descriptors allocated here, which own the 16 bytes in front of them
const prefixed = new Set<number>();

const saDims = (c: CoverageCall, psa: number): number => c.mem.readU16(psa);
const saFeatures = (c: CoverageCall, psa: number): number => c.mem.readU16(psa + 2);
const saCb = (c: CoverageCall, psa: number): number => c.mem.readU32(psa + 4);
const saLocks = (c: CoverageCall, psa: number): number => c.mem.readU32(psa + 8);
const saData = (c: CoverageCall, psa: number): number => c.mem.readU32(psa + 12);
const saCells = (c: CoverageCall, psa: number): number => {
	const n = saDims(c, psa);
	if (n === 0) return 0;
	let cells = 1;
	for (let i = 0; i < n; i++) cells *= c.mem.readU32(psa + 16 + i * 8);
	return cells;
};
const saRecordInfo = (c: CoverageCall, psa: number): number => (prefixed.has(psa) ? c.mem.readU32(psa - 4) : 0);

export function saAllocDescriptor(c: CoverageCall, cDims: number): number {
	const base = c.mem.heapAlloc(16 + 16 + cDims * 8, true);
	if (base === 0) return 0;
	const psa = base + 16;
	prefixed.add(psa);
	c.mem.writeU16(psa, cDims);
	return psa;
}
function saFreeDescriptor(c: CoverageCall, psa: number): void {
	if (prefixed.delete(psa)) c.mem.heapFree(psa - 16);
	else c.mem.heapFree(psa);
}

// the element kind flags and the hidden VARTYPE or IID for vt
function saSetType(c: CoverageCall, psa: number, vt: number): void {
	let f = saFeatures(c, psa) & ~FADF_TYPEBITS;
	if (vt === VT.BSTR) f |= FADF_BSTR;
	else if (vt === VT.UNKNOWN) f |= FADF_UNKNOWN;
	else if (vt === VT.DISPATCH) f |= FADF_DISPATCH;
	else if (vt === VT.VARIANT) f |= FADF_VARIANT;
	if (prefixed.has(psa)) {
		if (vt === VT.UNKNOWN || vt === VT.DISPATCH) {
			f |= FADF_HAVEIID;
			writeGuid(c.mem, psa - 16, vt === VT.DISPATCH ? IID_IDISPATCH : IID_IUNKNOWN);
		} else if (vt === VT.RECORD) f |= FADF_RECORD;
		else {
			f |= FADF_HAVEVARTYPE;
			c.mem.writeU32(psa - 4, vt);
		}
	}
	c.mem.writeU16(psa + 2, f);
}

type CellKind = 'bstr' | 'unk' | 'var' | 'rec' | 'raw';
const cellKind = (f: number): CellKind =>
	f & FADF_BSTR
		? 'bstr'
		: f & (FADF_UNKNOWN | FADF_DISPATCH)
			? 'unk'
			: f & FADF_VARIANT
				? 'var'
				: f & FADF_RECORD
					? 'rec'
					: 'raw';

// releases what cells [from, end) own and zeroes them
async function saReleaseCells(c: CoverageCall, psa: number, from = 0): Promise<void> {
	const data = saData(c, psa);
	if (data === 0) return;
	const cb = saCb(c, psa);
	const cells = saCells(c, psa);
	const kind = cellKind(saFeatures(c, psa));
	if (kind !== 'raw') {
		const rec = saRecordInfo(c, psa);
		for (let i = from; i < cells; i++) {
			const p = data + i * cb;
			if (kind === 'bstr') bstrFree(c, c.mem.readU32(p));
			else if (kind === 'unk') await comRelease(c, c.mem.readU32(p));
			else if (kind === 'var') await variantClear(c, p);
			else if (rec !== 0) await safeComCall(c, rec, 4, [p]); // IRecordInfo::RecordClear
		}
	}
	if (cells > from) c.mem.zero(data + from * cb, (cells - from) * cb);
}

// copies cells from one array's data into another's (same element layout)
async function saCopyCells(c: CoverageCall, src: number, dst: number): Promise<number> {
	const cb = saCb(c, src);
	const cells = saCells(c, src);
	const sd = saData(c, src);
	const dd = saData(c, dst);
	const kind = cellKind(saFeatures(c, src));
	if (kind === 'raw') {
		c.mem.copyBlock(dd, sd, cells * cb);
		return S_OK;
	}
	const rec = saRecordInfo(c, src);
	for (let i = 0; i < cells; i++) {
		const s = sd + i * cb;
		const d = dd + i * cb;
		if (kind === 'bstr') {
			const b = c.mem.readU32(s);
			const copy = bstrDup(c, b);
			if (b !== 0 && copy === 0) return E_OUTOFMEMORY;
			c.mem.writeU32(d, copy);
		} else if (kind === 'unk') {
			c.mem.writeU32(d, c.mem.readU32(s));
			await comAddRef(c, c.mem.readU32(s));
		} else if (kind === 'var') {
			c.mem.writeU16(d, VT.EMPTY);
			const hr = await variantCopy(c, d, s);
			if (hr !== S_OK) return hr;
		} else if (rec !== 0) await safeComCall(c, rec, 5, [s, d]); // IRecordInfo::RecordCopy
	}
	return S_OK;
}

async function saDestroyData(c: CoverageCall, psa: number): Promise<number> {
	if (psa === 0) return E_INVALIDARG;
	if (saLocks(c, psa) > 0) return DISP_E_ARRAYISLOCKED;
	await saReleaseCells(c, psa);
	// caller-owned storage stays where it is
	if (saData(c, psa) !== 0 && (saFeatures(c, psa) & (FADF_STATIC | FADF_AUTO | FADF_EMBEDDED)) === 0) {
		c.mem.heapFree(saData(c, psa));
		c.mem.writeU32(psa + 12, 0);
	}
	return S_OK;
}
async function saDestroyDescriptor(c: CoverageCall, psa: number): Promise<number> {
	if (psa === 0) return E_INVALIDARG;
	if (saLocks(c, psa) > 0) return DISP_E_ARRAYISLOCKED;
	if (saFeatures(c, psa) & FADF_RECORD) await comRelease(c, saRecordInfo(c, psa));
	if ((saFeatures(c, psa) & (FADF_STATIC | FADF_AUTO | FADF_EMBEDDED)) === 0) saFreeDescriptor(c, psa);
	return S_OK;
}
export async function saDestroy(c: CoverageCall, psa: number): Promise<number> {
	if (psa === 0) return S_OK;
	if (saLocks(c, psa) > 0) return DISP_E_ARRAYISLOCKED;
	const hr = await saDestroyData(c, psa);
	return hr !== S_OK ? hr : saDestroyDescriptor(c, psa);
}

function saAllocData(c: CoverageCall, psa: number): number {
	const p = c.mem.heapAlloc(Math.max(1, saCells(c, psa) * saCb(c, psa)), true);
	if (p === 0) return E_OUTOFMEMORY;
	c.mem.writeU32(psa + 12, p);
	return S_OK;
}

// rgsabound in the caller's order (first dimension first)
async function saCreate(c: CoverageCall, vt: number, bounds: Array<[number, number]>, extra: number): Promise<number> {
	let cb = elemSize(vt);
	if (cb === 0 || bounds.length === 0) return 0;
	if (vt === VT.RECORD) {
		if (extra === 0) return 0;
		const sz = c.scratch(4);
		await safeComCall(c, extra, 8, [sz]); // IRecordInfo::GetSize
		cb = c.mem.readU32(sz);
		c.mem.heapFree(sz);
	}
	const psa = saAllocDescriptor(c, bounds.length);
	if (psa === 0) return 0;
	c.mem.writeU32(psa + 4, cb);
	bounds.forEach(([n, lb], i) => {
		const p = psa + 16 + (bounds.length - 1 - i) * 8;
		c.mem.writeU32(p, n >>> 0);
		c.mem.writeU32(p + 4, lb >>> 0);
	});
	saSetType(c, psa, vt);
	if (vt === VT.RECORD) {
		await comAddRef(c, extra);
		c.mem.writeU32(psa - 4, extra);
	} else if (extra !== 0 && (vt === VT.UNKNOWN || vt === VT.DISPATCH)) c.mem.copyBlock(psa - 16, extra, 16);
	if (saAllocData(c, psa) !== S_OK) {
		saFreeDescriptor(c, psa);
		return 0;
	}
	return psa;
}

export async function saCopy(c: CoverageCall, psa: number): Promise<{ hr: number; psa: number }> {
	if (psa === 0) return { hr: S_OK, psa: 0 };
	const n = saDims(c, psa);
	const out = saAllocDescriptor(c, n);
	if (out === 0) return { hr: E_OUTOFMEMORY, psa: 0 };
	c.mem.writeU16(out + 2, saFeatures(c, psa) & ~IGNORED_COPY_FEATURES);
	c.mem.writeU32(out + 4, saCb(c, psa));
	c.mem.copyBlock(out + 16, psa + 16, n * 8);
	if (prefixed.has(psa)) c.mem.copyBlock(out - 16, psa - 16, 16);
	if (saFeatures(c, psa) & FADF_RECORD) await comAddRef(c, saRecordInfo(c, out));
	if (saData(c, psa) !== 0) {
		let hr = saAllocData(c, out);
		if (hr === S_OK) hr = await saCopyCells(c, psa, out);
		if (hr !== S_OK) {
			await saDestroy(c, out);
			return { hr, psa: 0 };
		}
	}
	return { hr: S_OK, psa: out };
}

// cell number of rgIndices (first dimension first, varying fastest), or -1
function saCellOf(c: CoverageCall, psa: number, rgIndices: number): number {
	const n = saDims(c, psa);
	let cell = 0;
	let mult = 1;
	for (let i = 0; i < n; i++) {
		const b = psa + 16 + (n - 1 - i) * 8;
		const cnt = c.mem.readU32(b);
		const lb = c.mem.readI32(b + 4);
		const idx = c.mem.readI32(rgIndices + i * 4);
		if (idx < lb || idx - lb >= cnt) return -1;
		cell += (idx - lb) * mult;
		mult *= cnt;
	}
	return cell;
}

// ---------------------------------------------------------------------------
// VARIANT clear and copy with ownership: BSTRs duplicated, interfaces AddRef'd,
// arrays copied, records through their IRecordInfo

export async function variantClear(c: CoverageCall, p: number): Promise<number> {
	if (p === 0) return E_INVALIDARG;
	const vt = c.mem.readU16(p);
	if ((vt & VT.BYREF) === 0) {
		if (vt & VT.ARRAY) await saDestroy(c, c.mem.readU32(p + 8));
		else if (vt === VT.BSTR) bstrFree(c, c.mem.readU32(p + 8));
		else if (vt === VT.UNKNOWN || vt === VT.DISPATCH) await comRelease(c, c.mem.readU32(p + 8));
		else if (vt === VT.RECORD) {
			const [rec, ri] = [c.mem.readU32(p + 8), c.mem.readU32(p + 12)];
			if (ri !== 0) {
				await safeComCall(c, ri, 18, [rec]); // IRecordInfo::RecordDestroy
				await comRelease(c, ri);
			}
		}
	}
	c.mem.writeU16(p, VT.EMPTY);
	return S_OK;
}

const validVt = (vt: number): boolean => {
	const base = vt & 0xfff;
	if (vt & 0x8000) return false;
	if (vt & VT.ARRAY && (base === VT.EMPTY || base === VT.NULL)) return false;
	return (base <= VT.DECIMAL && base !== 15) || (base >= VT.I1 && base <= VT.UINT) || base === VT.RECORD;
};

export async function variantCopy(c: CoverageCall, dst: number, src: number): Promise<number> {
	if (dst === 0 || src === 0) return E_INVALIDARG;
	const vt = c.mem.readU16(src);
	if (!validVt(vt)) return DISP_E_BADVARTYPE;
	if (dst === src) return S_OK;
	const tmp = c.mem.readBytes(src, 16).slice();
	const hr = await variantClear(c, dst);
	if (hr !== S_OK) return hr;
	c.mem.writeBytes(dst, tmp);
	if (vt & VT.BYREF) return S_OK;
	const v = c.mem.readU32(dst + 8);
	if (vt & VT.ARRAY) {
		const r = await saCopy(c, v);
		c.mem.writeU32(dst + 8, r.psa);
		if (r.hr !== S_OK) c.mem.writeU16(dst, VT.EMPTY);
		return r.hr;
	}
	if (vt === VT.BSTR) {
		const b = bstrDup(c, v);
		c.mem.writeU32(dst + 8, b);
		if (v !== 0 && b === 0) return E_OUTOFMEMORY;
	} else if (vt === VT.UNKNOWN || vt === VT.DISPATCH) await comAddRef(c, v);
	else if (vt === VT.RECORD) {
		const ri = c.mem.readU32(dst + 12);
		if (ri !== 0 && v !== 0) {
			const pp = c.scratch(4);
			await safeComCall(c, ri, 17, [v, pp]); // IRecordInfo::RecordCreateCopy
			c.mem.writeU32(dst + 8, c.mem.readU32(pp));
			c.mem.heapFree(pp);
			await comAddRef(c, ri);
		}
	}
	return S_OK;
}

// VariantCopyInd: the referenced value becomes the destination's own
async function variantCopyInd(c: CoverageCall, dst: number, src: number): Promise<number> {
	if (src === 0 || dst === 0) return E_INVALIDARG;
	const vt = c.mem.readU16(src);
	if ((vt & VT.BYREF) === 0) return variantCopy(c, dst, src);
	if (!validVt(vt & ~VT.BYREF) && (vt & ~VT.BYREF) !== VT.VARIANT) return DISP_E_BADVARTYPE;
	const ref = c.mem.readU32(src + 8);
	const base = vt & ~VT.BYREF;
	const tmp = c.scratch(16);
	let hr = S_OK;
	if (base === VT.VARIANT) {
		if (c.mem.readU16(ref) & VT.BYREF) hr = E_INVALIDARG;
		else hr = await variantCopy(c, tmp, ref);
	} else {
		c.mem.writeU16(tmp, base);
		if (base & VT.ARRAY) {
			const r = await saCopy(c, c.mem.readU32(ref));
			hr = r.hr;
			c.mem.writeU32(tmp + 8, r.psa);
		} else if (base === VT.DECIMAL) {
			c.mem.copyBlock(tmp, ref, 16);
			c.mem.writeU16(tmp, base);
		} else if (base === VT.BSTR) c.mem.writeU32(tmp + 8, bstrDup(c, c.mem.readU32(ref)));
		else if (base === VT.RECORD) hr = DISP_E_BADVARTYPE;
		else {
			c.mem.copyBlock(tmp + 8, ref, elemSize(base));
			if (base === VT.UNKNOWN || base === VT.DISPATCH) await comAddRef(c, c.mem.readU32(ref));
		}
	}
	if (hr === S_OK) {
		await variantClear(c, dst);
		c.mem.copyBlock(dst, tmp, 16);
	}
	c.mem.heapFree(tmp);
	return hr;
}
def(OA, 'VariantCopyInd', 2, async (c) => c.ret(await variantCopyInd(c, c.arg(0), c.arg(1))));

// ---------------------------------------------------------------------------
// SAFEARRAY exports

def(OA, 'SafeArrayGetDim', 1, (c) => c.ret(c.arg(0) !== 0 ? saDims(c, c.arg(0)) : 0));
def(OA, 'SafeArrayGetElemsize', 1, (c) => c.ret(c.arg(0) !== 0 ? saCb(c, c.arg(0)) : 0));
def(OA, ['SafeArrayGetLBound', 'SafeArrayGetUBound'], 3, (c) => {
	const [psa, nDim, pl] = [c.arg(0), c.arg(1), c.arg(2)];
	if (psa === 0 || pl === 0) return c.ret(E_INVALIDARG);
	const n = saDims(c, psa);
	if (nDim === 0 || nDim > n) return c.ret(DISP_E_BADINDEX);
	const b = psa + 16 + (n - nDim) * 8;
	const lb = c.mem.readI32(b + 4);
	c.mem.writeU32(pl, (c.fn === 'SafeArrayGetLBound' ? lb : lb + c.mem.readU32(b) - 1) >>> 0);
	c.ret(S_OK);
});
const saLock = (c: CoverageCall, psa: number): number => {
	if (psa === 0) return E_INVALIDARG;
	const n = saLocks(c, psa);
	if (n >= 0xffff) return E_UNEXPECTED;
	c.mem.writeU32(psa + 8, n + 1);
	return S_OK;
};
const saUnlock = (c: CoverageCall, psa: number): number => {
	if (psa === 0) return E_INVALIDARG;
	const n = saLocks(c, psa);
	if (n === 0) return E_UNEXPECTED;
	c.mem.writeU32(psa + 8, n - 1);
	return S_OK;
};
def(OA, ['SafeArrayLock', 'SafeArrayUnlock'], 1, (c) =>
	c.ret(c.fn === 'SafeArrayLock' ? saLock(c, c.arg(0)) : saUnlock(c, c.arg(0)))
);
def(OA, 'SafeArrayAccessData', 2, (c) => {
	const [psa, pp] = [c.arg(0), c.arg(1)];
	if (psa === 0 || pp === 0) return c.ret(E_INVALIDARG);
	const hr = saLock(c, psa);
	c.mem.writeU32(pp, hr === S_OK ? saData(c, psa) : 0);
	c.ret(hr);
});
def(OA, 'SafeArrayUnaccessData', 1, (c) => c.ret(saUnlock(c, c.arg(0))));

def(OA, 'SafeArrayPtrOfIndex', 3, (c) => {
	const [psa, idx, pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (psa === 0 || idx === 0 || pp === 0) return c.ret(E_INVALIDARG);
	if (saDims(c, psa) === 0) return c.ret(E_INVALIDARG);
	const cell = saCellOf(c, psa, idx);
	if (cell < 0) return c.ret(DISP_E_BADINDEX);
	c.mem.writeU32(pp, saData(c, psa) + cell * saCb(c, psa));
	c.ret(S_OK);
});

// BSTR, IUnknown and IDispatch elements are passed by value, everything else through a pointer
def(OA, 'SafeArrayPutElement', 3, async (c) => {
	const [psa, idx, pv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (psa === 0 || idx === 0) return c.ret(E_INVALIDARG);
	const cell = saCellOf(c, psa, idx);
	if (cell < 0) return c.ret(DISP_E_BADINDEX);
	if (saLock(c, psa) !== S_OK) return c.ret(E_UNEXPECTED);
	const p = saData(c, psa) + cell * saCb(c, psa);
	const kind = cellKind(saFeatures(c, psa));
	let hr = S_OK;
	if (kind === 'var') hr = await variantCopy(c, p, pv);
	else if (kind === 'bstr') {
		const b = bstrDup(c, pv);
		if (pv !== 0 && b === 0) hr = E_OUTOFMEMORY;
		else {
			bstrFree(c, c.mem.readU32(p));
			c.mem.writeU32(p, b);
		}
	} else if (kind === 'unk') {
		await comAddRef(c, pv);
		await comRelease(c, c.mem.readU32(p));
		c.mem.writeU32(p, pv);
	} else if (kind === 'rec') {
		const rec = saRecordInfo(c, psa);
		if (rec !== 0) hr = await safeComCall(c, rec, 5, [pv, p]);
	} else if (pv === 0) hr = E_INVALIDARG;
	else c.mem.copyBlock(p, pv, saCb(c, psa));
	saUnlock(c, psa);
	c.ret(hr);
});
def(OA, 'SafeArrayGetElement', 3, async (c) => {
	const [psa, idx, pv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (psa === 0 || idx === 0 || pv === 0) return c.ret(E_INVALIDARG);
	const cell = saCellOf(c, psa, idx);
	if (cell < 0) return c.ret(DISP_E_BADINDEX);
	if (saLock(c, psa) !== S_OK) return c.ret(E_UNEXPECTED);
	const p = saData(c, psa) + cell * saCb(c, psa);
	const kind = cellKind(saFeatures(c, psa));
	let hr = S_OK;
	if (kind === 'var') {
		c.mem.writeU16(pv, VT.EMPTY);
		hr = await variantCopy(c, pv, p);
	} else if (kind === 'bstr') {
		const b = c.mem.readU32(p);
		const copy = bstrDup(c, b);
		if (b !== 0 && copy === 0) hr = E_OUTOFMEMORY;
		c.mem.writeU32(pv, copy);
	} else if (kind === 'unk') {
		await comAddRef(c, c.mem.readU32(p));
		c.mem.writeU32(pv, c.mem.readU32(p));
	} else if (kind === 'rec') {
		const rec = saRecordInfo(c, psa);
		if (rec !== 0) hr = await safeComCall(c, rec, 5, [p, pv]);
	} else c.mem.copyBlock(pv, p, saCb(c, psa));
	saUnlock(c, psa);
	c.ret(hr);
});

def(OA, 'SafeArrayAllocDescriptor', 2, (c) => {
	const [n, pp] = [c.arg(0), c.arg(1)];
	if (pp === 0 || n === 0 || n > 0xffff) return c.ret(E_INVALIDARG);
	const psa = saAllocDescriptor(c, n);
	c.mem.writeU32(pp, psa);
	c.ret(psa !== 0 ? S_OK : E_OUTOFMEMORY);
});
def(OA, 'SafeArrayAllocDescriptorEx', 3, (c) => {
	const [vt, n, pp] = [c.arg(0) & 0xffff, c.arg(1), c.arg(2)];
	if (pp === 0 || n === 0 || n > 0xffff) return c.ret(E_INVALIDARG);
	const cb = elemSize(vt);
	if (cb === 0) return c.ret(E_INVALIDARG);
	const psa = saAllocDescriptor(c, n);
	if (psa === 0) return c.ret(E_OUTOFMEMORY);
	c.mem.writeU32(psa + 4, cb);
	saSetType(c, psa, vt);
	c.mem.writeU32(pp, psa);
	c.ret(S_OK);
});
def(OA, 'SafeArrayAllocData', 1, (c) => c.ret(c.arg(0) === 0 ? E_INVALIDARG : saAllocData(c, c.arg(0))));
def(OA, 'SafeArrayDestroyData', 1, async (c) => c.ret(await saDestroyData(c, c.arg(0))));
def(OA, 'SafeArrayDestroyDescriptor', 1, async (c) => c.ret(await saDestroyDescriptor(c, c.arg(0))));

const readBounds = (c: CoverageCall, p: number, n: number): Array<[number, number]> =>
	Array.from({ length: n }, (_, i) => [c.mem.readU32(p + i * 8), c.mem.readI32(p + i * 8 + 4)] as [number, number]);
def(OA, 'SafeArrayCreateEx', 4, async (c) => {
	const [vt, n, pb, extra] = [c.arg(0) & 0xffff, c.arg(1) & 0xffff, c.arg(2), c.arg(3)];
	if (pb === 0 || n === 0) return c.ret(0);
	c.ret(await saCreate(c, vt, readBounds(c, pb, n), extra));
});
def(OA, 'SafeArrayCreateVector', 3, async (c) => {
	const vt = c.arg(0) & 0xffff;
	// a record vector needs its IRecordInfo: SafeArrayCreateVectorEx
	if (vt === VT.RECORD) return c.ret(0);
	c.ret(await saCreate(c, vt, [[c.arg(2), c.argI(1)]], 0));
});
def(OA, 'SafeArrayCreateVectorEx', 4, async (c) =>
	c.ret(await saCreate(c, c.arg(0) & 0xffff, [[c.arg(2), c.argI(1)]], c.arg(3)))
);

def(OA, 'SafeArrayCopy', 2, async (c) => {
	const [psa, pp] = [c.arg(0), c.arg(1)];
	if (pp === 0) return c.ret(E_INVALIDARG);
	const r = await saCopy(c, psa);
	c.mem.writeU32(pp, r.psa);
	c.ret(r.hr);
});
def(OA, 'SafeArrayCopyData', 2, async (c) => {
	const [src, dst] = [c.arg(0), c.arg(1)];
	if (src === 0 || dst === 0) return c.ret(E_INVALIDARG);
	const n = saDims(c, src);
	if (n !== saDims(c, dst) || saCb(c, src) !== saCb(c, dst)) return c.ret(E_INVALIDARG);
	for (let i = 0; i < n; i++)
		if (c.mem.readU32(src + 16 + i * 8) !== c.mem.readU32(dst + 16 + i * 8)) return c.ret(E_INVALIDARG);
	if (saData(c, dst) === 0) {
		const hr = saAllocData(c, dst);
		if (hr !== S_OK) return c.ret(hr);
	} else await saReleaseCells(c, dst);
	c.ret(await saCopyCells(c, src, dst));
});

// changes the least significant (last) dimension; cells past a shorter bound are released
def(OA, 'SafeArrayRedim', 2, async (c) => {
	const [psa, pb] = [c.arg(0), c.arg(1)];
	if (psa === 0 || pb === 0 || saFeatures(c, psa) & FADF_FIXEDSIZE) return c.ret(E_INVALIDARG);
	if (saLocks(c, psa) > 0) return c.ret(DISP_E_ARRAYISLOCKED);
	const newCount = c.mem.readU32(pb);
	const oldCount = c.mem.readU32(psa + 16);
	c.mem.writeU32(psa + 20, c.mem.readU32(pb + 4));
	if (newCount !== oldCount) {
		const cb = saCb(c, psa);
		const cells = saCells(c, psa);
		const per = oldCount !== 0 ? cells / oldCount : saCellsWith(c, psa, 1);
		if (newCount < oldCount) await saReleaseCells(c, psa, newCount * per);
		const p = c.mem.heapAlloc(Math.max(1, per * newCount * cb), true);
		if (p === 0) return c.ret(E_OUTOFMEMORY);
		const old = saData(c, psa);
		if (old !== 0) c.mem.copyBlock(p, old, Math.min(cells, per * newCount) * cb);
		if ((saFeatures(c, psa) & (FADF_STATIC | FADF_AUTO | FADF_EMBEDDED)) === 0) c.mem.heapFree(old);
		c.mem.writeU32(psa + 12, p);
		c.mem.writeU32(psa + 16, newCount);
	}
	c.ret(S_OK);
});
// cell count with the last dimension's count replaced by n
function saCellsWith(c: CoverageCall, psa: number, n: number): number {
	let cells = n;
	for (let i = 1; i < saDims(c, psa); i++) cells *= c.mem.readU32(psa + 16 + i * 8);
	return cells;
}

def(OA, 'SafeArrayGetVartype', 2, (c) => {
	const [psa, pvt] = [c.arg(0), c.arg(1)];
	if (psa === 0 || pvt === 0) return c.ret(E_INVALIDARG);
	const f = saFeatures(c, psa);
	let vt: number;
	if (f & FADF_RECORD) vt = VT.RECORD;
	else if ((f & (FADF_HAVEIID | FADF_DISPATCH)) === (FADF_HAVEIID | FADF_DISPATCH)) vt = VT.DISPATCH;
	else if (f & FADF_HAVEIID) vt = VT.UNKNOWN;
	else if (f & FADF_HAVEVARTYPE && prefixed.has(psa)) vt = c.mem.readU32(psa - 4) & 0xffff;
	else return c.ret(E_INVALIDARG);
	c.mem.writeU16(pvt, vt);
	c.ret(S_OK);
});
def(OA, ['SafeArraySetIID', 'SafeArrayGetIID'], 2, (c) => {
	const [psa, p] = [c.arg(0), c.arg(1)];
	if (psa === 0 || p === 0 || !(saFeatures(c, psa) & FADF_HAVEIID) || !prefixed.has(psa)) return c.ret(E_INVALIDARG);
	if (c.fn === 'SafeArraySetIID') c.mem.copyBlock(psa - 16, p, 16);
	else c.mem.copyBlock(p, psa - 16, 16);
	c.ret(S_OK);
});
def(OA, 'SafeArrayGetRecordInfo', 2, async (c) => {
	const [psa, pp] = [c.arg(0), c.arg(1)];
	if (psa === 0 || pp === 0 || !(saFeatures(c, psa) & FADF_RECORD)) return c.ret(E_INVALIDARG);
	const ri = saRecordInfo(c, psa);
	await comAddRef(c, ri);
	c.mem.writeU32(pp, ri);
	c.ret(S_OK);
});
def(OA, 'SafeArraySetRecordInfo', 2, async (c) => {
	const [psa, ri] = [c.arg(0), c.arg(1)];
	if (psa === 0 || !(saFeatures(c, psa) & FADF_RECORD) || !prefixed.has(psa)) return c.ret(E_INVALIDARG);
	await comAddRef(c, ri);
	await comRelease(c, saRecordInfo(c, psa));
	c.mem.writeU32(psa - 4, ri);
	c.ret(S_OK);
});

// a VT_UI1 vector holding a BSTR's bytes, and back
def(OA, 'VectorFromBstr', 2, async (c) => {
	const [b, pp] = [c.arg(0), c.arg(1)];
	if (pp === 0) return c.ret(E_INVALIDARG);
	const n = bstrBytes(c, b);
	const psa = await saCreate(c, VT.UI1, [[n, 0]], 0);
	if (psa === 0) return c.ret(E_OUTOFMEMORY);
	if (n > 0) c.mem.copyBlock(saData(c, psa), b, n);
	c.mem.writeU32(pp, psa);
	c.ret(S_OK);
});
def(OA, 'BstrFromVector', 2, (c) => {
	const [psa, pb] = [c.arg(0), c.arg(1)];
	if (psa === 0 || pb === 0 || saDims(c, psa) !== 1) return c.ret(E_INVALIDARG);
	const b = bstrAlloc(c, saData(c, psa), saCells(c, psa) * saCb(c, psa));
	c.mem.writeU32(pb, b);
	c.ret(b !== 0 ? S_OK : E_OUTOFMEMORY);
});

// ---------------------------------------------------------------------------
// VariantChangeType(Ex)

// VARIANT_NOVALUEPROP 1, VARIANT_ALPHABOOL 2, VARIANT_LOCALBOOL 0x10
async function changeType(
	c: CoverageCall,
	dst: number,
	src: number,
	lcid: number,
	flags: number,
	vt: number
): Promise<number> {
	if (dst === 0 || src === 0) return E_INVALIDARG;
	const svt = c.mem.readU16(src);
	if (!validVt(svt & ~VT.BYREF) && (svt & ~VT.BYREF) !== VT.VARIANT) return DISP_E_BADVARTYPE;
	if (!validVt(vt) || vt & VT.BYREF) return DISP_E_BADVARTYPE;
	const tmp = c.scratch(16);
	let hr = S_OK;
	try {
		if (svt === vt) {
			hr = await variantCopy(c, tmp, src);
		} else if (svt & VT.ARRAY || vt & VT.ARRAY) {
			// arrays only change into themselves, apart from BSTR <-> byte vectors
			const base = svt & VT.BYREF ? c.mem.readU32(c.mem.readU32(src + 8)) : c.mem.readU32(src + 8);
			if ((svt & ~VT.BYREF) === (VT.ARRAY | VT.UI1) && vt === VT.BSTR) {
				const b = bstrAlloc(c, saData(c, base), saCells(c, base) * saCb(c, base));
				c.mem.writeU16(tmp, VT.BSTR);
				c.mem.writeU32(tmp + 8, b);
			} else if (svt === VT.BSTR && vt === (VT.ARRAY | VT.UI1)) {
				const n = bstrBytes(c, base);
				const psa = await saCreate(c, VT.UI1, [[n, 0]], 0);
				if (n > 0) c.mem.copyBlock(saData(c, psa), base, n);
				c.mem.writeU16(tmp, vt);
				c.mem.writeU32(tmp + 8, psa);
			} else if ((svt & ~VT.BYREF) === vt) {
				hr = await variantCopyInd(c, tmp, src);
			} else hr = DISP_E_TYPEMISMATCH;
		} else {
			let v = readVariant(c, src);
			if (v === null) hr = DISP_E_TYPEMISMATCH;
			else if (vt === VT.UNKNOWN || vt === VT.DISPATCH) {
				if (v.t === 'empty' || (v.t === 'o' && v.p === 0)) {
					c.mem.writeU16(tmp, vt);
				} else if (v.t === 'o') {
					hr = await comQi(c, v.p, vt === VT.DISPATCH ? IID_IDISPATCH : IID_IUNKNOWN, tmp + 8);
					if (hr === E_NOINTERFACE) hr = DISP_E_TYPEMISMATCH;
					if (hr === S_OK) c.mem.writeU16(tmp, vt);
				} else hr = DISP_E_TYPEMISMATCH;
			} else {
				if (v.t === 'o' && v.vt === VT.DISPATCH && (flags & 1) === 0 && vt !== VT.EMPTY && vt !== VT.NULL) {
					const r = await dispatchValue(c, v.p, lcid);
					if (typeof r === 'number') hr = r;
					else v = r;
				}
				if (hr === S_OK) {
					const conv = coerce(v, vt, { alphaBool: (flags & 0x12) !== 0 });
					hr = conv.hr;
					if (conv.out) writeVariantOut(c, tmp, conv.out);
				}
			}
		}
		if (hr === S_OK) {
			if (dst !== src || svt !== vt) await variantClear(c, dst);
			c.mem.copyBlock(dst, tmp, 16);
		}
	} finally {
		c.mem.heapFree(tmp);
	}
	return hr;
}
def(OA, 'VariantChangeType', 4, async (c) =>
	c.ret(await changeType(c, c.arg(0), c.arg(1), 0x400, c.arg(2), c.arg(3) & 0xffff))
);
def(OA, 'VariantChangeTypeEx', 5, async (c) =>
	c.ret(await changeType(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4) & 0xffff))
);

// ---------------------------------------------------------------------------
// VarXxxFromYyy: [ordinal, target + 'From' + source]

const VAR_TYPES: Record<string, number> = {
	I1: VT.I1,
	UI1: VT.UI1,
	I2: VT.I2,
	UI2: VT.UI2,
	I4: VT.I4,
	UI4: VT.UI4,
	I8: VT.I8,
	UI8: VT.UI8,
	R4: VT.R4,
	R8: VT.R8,
	Date: VT.DATE,
	Cy: VT.CY,
	Bstr: VT.BSTR,
	Str: VT.BSTR,
	Bool: VT.BOOL,
	Dec: VT.DECIMAL,
	Disp: VT.DISPATCH,
};
const VAR_CONVERSIONS =
	'48:I2FromUI1 49:I2FromI4 50:I2FromR4 51:I2FromR8 52:I2FromCy 53:I2FromDate 54:I2FromStr 55:I2FromDisp 56:I2FromBool ' +
	'58:I4FromUI1 59:I4FromI2 60:I4FromR4 61:I4FromR8 62:I4FromCy 63:I4FromDate 64:I4FromStr 65:I4FromDisp 66:I4FromBool ' +
	'68:R4FromUI1 69:R4FromI2 70:R4FromI4 71:R4FromR8 72:R4FromCy 73:R4FromDate 74:R4FromStr 75:R4FromDisp 76:R4FromBool ' +
	'78:R8FromUI1 79:R8FromI2 80:R8FromI4 81:R8FromR4 82:R8FromCy 83:R8FromDate 84:R8FromStr 85:R8FromDisp 86:R8FromBool ' +
	'88:DateFromUI1 89:DateFromI2 90:DateFromI4 91:DateFromR4 92:DateFromR8 93:DateFromCy 94:DateFromStr 95:DateFromDisp ' +
	'96:DateFromBool 98:CyFromUI1 99:CyFromI2 100:CyFromI4 101:CyFromR4 102:CyFromR8 103:CyFromDate 104:CyFromStr ' +
	'105:CyFromDisp 106:CyFromBool 108:BstrFromUI1 109:BstrFromI2 110:BstrFromI4 111:BstrFromR4 112:BstrFromR8 ' +
	'113:BstrFromCy 114:BstrFromDate 115:BstrFromDisp 116:BstrFromBool 118:BoolFromUI1 119:BoolFromI2 120:BoolFromI4 ' +
	'121:BoolFromR4 122:BoolFromR8 123:BoolFromDate 124:BoolFromCy 125:BoolFromStr 126:BoolFromDisp 130:UI1FromI2 ' +
	'131:UI1FromI4 132:UI1FromR4 133:UI1FromR8 134:UI1FromCy 135:UI1FromDate 136:UI1FromStr 137:UI1FromDisp ' +
	'138:UI1FromBool 190:DecFromUI1 191:DecFromI2 192:DecFromI4 193:DecFromR4 194:DecFromR8 195:DecFromDate ' +
	'196:DecFromCy 197:DecFromStr 198:DecFromDisp 199:DecFromBool 205:I2FromI1 206:I2FromUI2 207:I2FromUI4 ' +
	'208:I2FromDec 209:I4FromI1 210:I4FromUI2 211:I4FromUI4 212:I4FromDec 213:R4FromI1 214:R4FromUI2 215:R4FromUI4 ' +
	'216:R4FromDec 217:R8FromI1 218:R8FromUI2 219:R8FromUI4 220:R8FromDec 221:DateFromI1 222:DateFromUI2 ' +
	'223:DateFromUI4 224:DateFromDec 225:CyFromI1 226:CyFromUI2 227:CyFromUI4 228:CyFromDec 229:BstrFromI1 ' +
	'230:BstrFromUI2 231:BstrFromUI4 232:BstrFromDec 233:BoolFromI1 234:BoolFromUI2 235:BoolFromUI4 236:BoolFromDec ' +
	'237:UI1FromI1 238:UI1FromUI2 239:UI1FromUI4 240:UI1FromDec 241:DecFromI1 242:DecFromUI2 243:DecFromUI4 ' +
	'244:I1FromUI1 245:I1FromI2 246:I1FromI4 247:I1FromR4 248:I1FromR8 249:I1FromDate 250:I1FromCy 251:I1FromStr ' +
	'252:I1FromDisp 253:I1FromBool 254:I1FromUI2 255:I1FromUI4 256:I1FromDec 257:UI2FromUI1 258:UI2FromI2 ' +
	'259:UI2FromI4 260:UI2FromR4 261:UI2FromR8 262:UI2FromDate 263:UI2FromCy 264:UI2FromStr 265:UI2FromDisp ' +
	'266:UI2FromBool 267:UI2FromI1 268:UI2FromUI4 269:UI2FromDec 270:UI4FromUI1 271:UI4FromI2 272:UI4FromI4 ' +
	'273:UI4FromR4 274:UI4FromR8 275:UI4FromDate 276:UI4FromCy 277:UI4FromStr 278:UI4FromDisp 279:UI4FromBool ' +
	'280:UI4FromI1 281:UI4FromUI2 282:UI4FromDec 333:I8FromUI1 334:I8FromI2 335:I8FromR4 336:I8FromR8 337:I8FromCy ' +
	'338:I8FromDate 339:I8FromStr 340:I8FromDisp 341:I8FromBool 342:I8FromI1 343:I8FromUI2 344:I8FromUI4 ' +
	'345:I8FromDec 346:I2FromI8 347:I2FromUI8 348:I4FromI8 349:I4FromUI8 360:R4FromI8 361:R4FromUI8 362:R8FromI8 ' +
	'363:R8FromUI8 364:DateFromI8 365:DateFromUI8 366:CyFromI8 367:CyFromUI8 368:BstrFromI8 369:BstrFromUI8 ' +
	'370:BoolFromI8 371:BoolFromUI8 372:UI1FromI8 373:UI1FromUI8 374:DecFromI8 375:DecFromUI8 376:I1FromI8 ' +
	'377:I1FromUI8 378:UI2FromI8 379:UI2FromUI8 425:UI4FromI8 426:UI4FromUI8 427:I8FromUI8 428:UI8FromI8 ' +
	'429:UI8FromUI1 430:UI8FromI2 431:UI8FromR4 432:UI8FromR8 433:UI8FromCy 434:UI8FromDate 435:UI8FromStr ' +
	'436:UI8FromDisp 437:UI8FromBool 438:UI8FromI1 439:UI8FromUI2 440:UI8FromUI4 441:UI8FromDec';

// the ordinals above whose numbers another handler in the HLE answers already
const VAR_ORDINALS_TAKEN = new Set([248, 249, 250, 251, 252, 253, 254]);

const twoSlot = (vt: number): boolean =>
	vt === VT.R8 || vt === VT.DATE || vt === VT.CY || vt === VT.I8 || vt === VT.UI8;

// the source value from its stack slots
const readSource = (c: CoverageCall, vt: number): Val | null => {
	const a = c.arg(0);
	const int = (n: number | bigint): Val => ({ t: 'd', vt, d: decFromBig(BigInt(n)) });
	switch (vt) {
		case VT.I1:
			return int((a << 24) >> 24);
		case VT.UI1:
			return int(a & 0xff);
		case VT.I2:
			return int((a << 16) >> 16);
		case VT.UI2:
			return int(a & 0xffff);
		case VT.I4:
			return int(a | 0);
		case VT.UI4:
			return int(a >>> 0);
		case VT.BOOL:
			return int((a & 0xffff) !== 0 ? -1 : 0);
		case VT.R4:
			return { t: 'f', vt, x: bitsToF32(a) };
		case VT.R8:
		case VT.DATE:
			return { t: 'f', vt, x: bitsToF64(a, c.arg(1)) };
		case VT.CY:
			return { t: 'd', vt, d: decFromBig(BigInt.asIntN(64, c.arg64(0)), 4) };
		case VT.I8:
			return int(BigInt.asIntN(64, c.arg64(0)));
		case VT.UI8:
			return int(c.arg64(0));
		case VT.BSTR:
			return a === 0 ? null : { t: 's', s: c.mem.readWString(a, 0x10_0000) };
		case VT.DECIMAL:
			return a === 0 ? null : { t: 'd', vt, d: readDecimal(c, a) };
		default:
			return null;
	}
};

for (const entry of VAR_CONVERSIONS.split(' ')) {
	const [ordText, pair] = entry.split(':');
	const [to, from] = pair.split('From');
	const tv = VAR_TYPES[to];
	const fv = VAR_TYPES[from];
	const src = twoSlot(fv) ? 2 : 1;
	const withFlags = to === 'Bstr' || from === 'Str';
	const lcidSlot = withFlags || from === 'Disp' ? src : -1;
	const outSlot = src + (withFlags ? 2 : from === 'Disp' ? 1 : 0);
	const name = `Var${pair}`;
	def(OA, name, outSlot + 1, async (c) => {
		const out = c.arg(outSlot);
		if (out === 0) return c.ret(E_INVALIDARG);
		let v: Val | null;
		if (fv === VT.DISPATCH) {
			const r = await dispatchValue(c, c.arg(0), lcidSlot >= 0 ? c.arg(lcidSlot) : 0);
			if (typeof r === 'number')
				return c.ret(r === DISP_E_TYPEMISMATCH && c.arg(0) === 0 ? DISP_E_BADVARTYPE : r);
			v = r;
		} else v = readSource(c, fv);
		if (v === null) return c.ret(DISP_E_TYPEMISMATCH);
		const flags = withFlags ? c.arg(src + 1) : 0;
		let conv: Conv;
		if (tv === VT.DATE && v.t === 's') {
			// VAR_TIMEVALUEONLY / VAR_DATEVALUEONLY trim the parsed date
			const x = parseDate(v.s, flags & 3);
			conv = x === null ? bad(DISP_E_TYPEMISMATCH) : { hr: S_OK, out: { vt: VT.DATE, n: x } };
		} else conv = coerce(v, tv, { alphaBool: true, dateFlags: flags & 3 });
		if (conv.out) writeScalar(c, conv.out, out);
		c.ret(conv.hr);
	});
	const ord = Number(ordText);
	if (!VAR_ORDINALS_TAKEN.has(ord)) defForward(OA, `Ordinal#${ord}`, OA, name);
}

// ---------------------------------------------------------------------------
// comparisons and concatenation

const VARCMP_LT = 0;
const VARCMP_EQ = 1;
const VARCMP_GT = 2;
const VARCMP_NULL = 3;

// lcid 0 compares the bytes; otherwise CompareStringW with the given flags
const bstrCompare = async (c: CoverageCall, l: number, r: number, lcid: number, flags: number): Promise<number> => {
	const ln = bstrBytes(c, l);
	const rn = bstrBytes(c, r);
	if (ln === 0) return rn === 0 ? VARCMP_EQ : VARCMP_LT;
	if (rn === 0) return VARCMP_GT;
	if (lcid === 0) {
		const a = c.mem.readBytes(l, ln);
		const b = c.mem.readBytes(r, rn);
		for (let i = 0; i < Math.min(ln, rn); i++) if (a[i] !== b[i]) return a[i] < b[i] ? VARCMP_LT : VARCMP_GT;
		return ln === rn ? VARCMP_EQ : ln < rn ? VARCMP_LT : VARCMP_GT;
	}
	const res = await c.callHle('kernel32.dll', 'CompareStringW', [lcid, flags, l, ln >>> 1, r, rn >>> 1]);
	return res === 0 ? E_INVALIDARG : res - 1;
};
def(OA, 'VarBstrCmp', 4, async (c) => c.ret(await bstrCompare(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3))));
def(OA, 'VarBstrCat', 3, (c) => {
	const [l, r, pb] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pb === 0) return c.ret(E_INVALIDARG);
	const ln = bstrBytes(c, l);
	const rn = bstrBytes(c, r);
	const b = bstrAlloc(c, 0, ln + rn);
	if (b === 0) return c.ret(E_OUTOFMEMORY);
	if (ln > 0) c.mem.copyBlock(b, l, ln);
	if (rn > 0) c.mem.copyBlock(b + ln, r, rn);
	c.mem.writeU32(pb, b);
	c.ret(S_OK);
});

const cmpNumbers = (a: { d: Dec } | { f: number }, b: { d: Dec } | { f: number }): number => {
	if ('d' in a && 'd' in b) {
		const s = Math.max(a.d.scale, b.d.scale);
		const x = decSigned(a.d) * pow10(s - a.d.scale);
		const y = decSigned(b.d) * pow10(s - b.d.scale);
		return x < y ? VARCMP_LT : x > y ? VARCMP_GT : VARCMP_EQ;
	}
	const x = toFloat(a);
	const y = toFloat(b);
	return x < y ? VARCMP_LT : x > y ? VARCMP_GT : VARCMP_EQ;
};
def(OA, 'VarCmp', 4, async (c) => {
	const [pl, pr, lcid, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pl === 0 || pr === 0) return c.ret(E_INVALIDARG);
	const l = readVariant(c, pl);
	const r = readVariant(c, pr);
	if (l === null || r === null) return c.ret(DISP_E_BADVARTYPE);
	if (l.t === 'null' || r.t === 'null') return c.ret(VARCMP_NULL);
	if (l.t === 'o' || r.t === 'o') return c.ret(DISP_E_TYPEMISMATCH);
	if ((l.t === 's' || l.t === 'empty') && (r.t === 's' || r.t === 'empty') && (l.t === 's' || r.t === 's')) {
		const a = bstrFromText(c, l.t === 's' ? l.s : '');
		const b = bstrFromText(c, r.t === 's' ? r.s : '');
		const res = await bstrCompare(c, a, b, lcid, flags);
		bstrFree(c, a);
		bstrFree(c, b);
		return c.ret(res);
	}
	// text compares greater than any number
	if (l.t === 's') return c.ret(VARCMP_GT);
	if (r.t === 's') return c.ret(VARCMP_LT);
	const a = numOf(l);
	const b = numOf(r);
	if (typeof a === 'number' || typeof b === 'number') return c.ret(DISP_E_TYPEMISMATCH);
	c.ret(cmpNumbers(a, b));
});

def(OA, 'VarCat', 3, async (c) => {
	const [pl, pr, pout] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pl === 0 || pr === 0 || pout === 0) return c.ret(E_INVALIDARG);
	const l = readVariant(c, pl);
	const r = readVariant(c, pr);
	if (l === null || r === null) return c.ret(DISP_E_BADVARTYPE);
	if (l.t === 'null' && r.t === 'null') {
		await variantClear(c, pout);
		c.mem.writeU16(pout, VT.NULL);
		return c.ret(S_OK);
	}
	const text = (v: Val): string | number =>
		v.t === 'null' ? '' : v.t === 'o' ? DISP_E_TYPEMISMATCH : toText(v, { alphaBool: true });
	const a = text(l);
	const b = text(r);
	if (typeof a === 'number') return c.ret(a);
	if (typeof b === 'number') return c.ret(b);
	await variantClear(c, pout);
	c.mem.zero(pout, 16);
	c.mem.writeU16(pout, VT.BSTR);
	c.mem.writeU32(pout + 8, bstrFromText(c, a + b));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// IDispatch helpers over a guest ITypeInfo (GetIDsOfNames slot 10, Invoke slot 11)

// DISPPARAMS: rgvarg (last argument first), rgdispidNamedArgs, cArgs, cNamedArgs
def(OA, 'DispGetParam', 5, async (c) => {
	const [pdp, pos, vt, pres, puErr] = [c.arg(0), c.arg(1), c.arg(2) & 0xffff, c.arg(3), c.arg(4)];
	if (pdp === 0 || pres === 0) return c.ret(E_INVALIDARG);
	const rgvarg = c.mem.readU32(pdp);
	const named = c.mem.readU32(pdp + 4);
	const cArgs = c.mem.readU32(pdp + 8);
	const cNamed = c.mem.readU32(pdp + 12);
	let idx = -1;
	for (let i = 0; i < cNamed; i++) if (c.mem.readI32(named + i * 4) === (pos | 0)) idx = i;
	if (idx < 0 && pos < cArgs - cNamed) idx = cArgs - 1 - pos;
	if (idx < 0 || idx >= cArgs) return c.ret(DISP_E_PARAMNOTFOUND);
	c.mem.writeU16(pres, VT.EMPTY);
	const hr = await changeType(c, pres, rgvarg + idx * 16, 0x400, 0, vt);
	if (hr !== S_OK && puErr !== 0) c.mem.writeU32(puErr, idx);
	c.ret(hr);
});
def(OA, 'DispGetIDsOfNames', 4, async (c) => {
	if (c.arg(0) === 0) return c.ret(E_INVALIDARG);
	c.ret(await safeComCall(c, c.arg(0), 10, [c.arg(1), c.arg(2), c.arg(3)]));
});
def(OA, 'DispInvoke', 8, async (c) => {
	const ti = c.arg(1);
	if (ti === 0) return c.ret(E_INVALIDARG);
	c.ret(await safeComCall(c, ti, 11, [c.arg(0), c.arg(2), c.arg(3), c.arg(4), c.arg(5), c.arg(6), c.arg(7)]));
});

interface StdDispState {
	pvThis: number;
	ptinfo: number;
}
const stdDispatchClass = new ComClass<StdDispState>(
	'OaStdDispatch',
	[IID_IDISPATCH],
	[
		{
			name: 'GetTypeInfoCount',
			argc: 1,
			fn: (c) => {
				if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(c.arg(1), 1);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetTypeInfo',
			argc: 3,
			fn: async (c, _s, st) => {
				if (c.arg(3) === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(c.arg(3), 0);
				if (c.arg(1) !== 0) return c.ret(DISP_E_BADINDEX);
				await comAddRef(c, st.ptinfo);
				c.mem.writeU32(c.arg(3), st.ptinfo);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetIDsOfNames',
			argc: 5,
			fn: async (c, _s, st) => c.ret(await safeComCall(c, st.ptinfo, 10, [c.arg(2), c.arg(3), c.arg(5)])),
		},
		{
			name: 'Invoke',
			argc: 8,
			fn: async (c, _s, st) =>
				c.ret(
					await safeComCall(c, st.ptinfo, 11, [
						st.pvThis,
						c.arg(1),
						c.arg(4),
						c.arg(5),
						c.arg(6),
						c.arg(7),
						c.arg(8),
					])
				),
		},
	]
);
stdDispatchClass.onFinalRelease = async (c, _s, st) => {
	await comRelease(c, st.ptinfo);
};
def(OA, 'CreateStdDispatch', 4, async (c) => {
	const [, pvThis, ptinfo, pp] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pvThis === 0 || ptinfo === 0 || pp === 0) return c.ret(E_INVALIDARG);
	await comAddRef(c, ptinfo);
	c.mem.writeU32(pp, stdDispatchClass.create(c, { pvThis, ptinfo }));
	c.ret(S_OK);
});

// DispCallFunc(pvInstance, oVft, cc, vtReturn, cActuals, prgvt, prgpvarg, pvargResult)
// CC_CDECL 1, CC_STDCALL 4; R4/R8 results come back on the FPU stack
def(OA, 'DispCallFunc', 8, async (c) => {
	const [inst, oVft, cc, vtRet, n, prgvt, prgp, pres] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => c.arg(i));
	if (cc !== 1 && cc !== 4 && cc !== 2 && cc !== 3 && cc !== 5) return c.ret(E_INVALIDARG);
	const fn = inst !== 0 ? c.mem.readU32(c.mem.readU32(inst) + oVft) : oVft;
	const args: number[] = [];
	if (inst !== 0) args.push(inst);
	const retByRef = vtRet === VT.VARIANT || vtRet === VT.DECIMAL;
	if (retByRef) args.push(pres);
	for (let i = 0; i < n; i++) {
		const vt = c.mem.readU16(prgvt + i * 2);
		const p = c.mem.readU32(prgp + i * 4);
		if (vt === VT.VARIANT || vt === VT.DECIMAL) for (let k = 0; k < 4; k++) args.push(c.mem.readU32(p + k * 4));
		else if ((vt & VT.BYREF) === 0 && twoSlot(vt)) args.push(c.mem.readU32(p + 8), c.mem.readU32(p + 12));
		else args.push(c.mem.readU32(p + 8));
	}
	const esp = c.cpu.esp;
	const eax = await c.callGuest(fn, args, cc === 1);
	c.cpu.esp = esp;
	const edx = c.cpu.edx >>> 0;
	if (pres !== 0 && !retByRef) {
		c.mem.zero(pres, 16);
		if (vtRet === VT.R4 || vtRet === VT.R8 || vtRet === VT.DATE) {
			const x = c.cpu.fpuPop();
			if (vtRet === VT.R4) c.mem.writeF32(pres + 8, x);
			else c.mem.writeF64(pres + 8, x);
		} else if (twoSlot(vtRet)) {
			c.mem.writeU32(pres + 8, eax);
			c.mem.writeU32(pres + 12, edx);
		} else if (vtRet !== VT.EMPTY && vtRet !== VT.VOID) c.mem.writeU32(pres + 8, eax);
		c.mem.writeU16(pres, vtRet === VT.VOID ? VT.EMPTY : vtRet);
	}
	c.ret(S_OK);
});

// CUSTDATA: count, then {GUID, VARIANT} items in task memory
def(OA, 'ClearCustData', 1, async (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const n = c.mem.readU32(p);
	const items = c.mem.readU32(p + 4);
	for (let i = 0; i < n && items !== 0; i++) await variantClear(c, items + i * 32 + 16);
	if (items !== 0) await c.callHle('ole32.dll', 'CoTaskMemFree', [items]);
	c.mem.writeU32(p, 0);
	c.mem.writeU32(p + 4, 0);
	c.ret(0);
});
defConst(OA, 'SetOaNoCache', 0, 0);

// ---------------------------------------------------------------------------
// error objects: one state behind an ICreateErrorInfo and an IErrorInfo face

interface ErrState {
	guid: Uint8Array;
	source: string;
	description: string;
	helpFile: string;
	helpContext: number;
	faces: { create: number; info: number };
}
const putBstrOut = (c: CoverageCall, p: number, s: string): number => {
	if (p === 0) return E_INVALIDARG;
	c.mem.writeU32(p, bstrFromText(c, s));
	return S_OK;
};
const errInfoClass: ComClass<ErrState> = new ComClass<ErrState>(
	'OaErrorInfo',
	[IID_IERRORINFO],
	[
		{
			name: 'GetGUID',
			argc: 1,
			fn: (c, _s, st) => {
				if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
				c.mem.writeBytes(c.arg(1), st.guid);
				c.ret(S_OK);
			},
		},
		{ name: 'GetSource', argc: 1, fn: (c, _s, st) => c.ret(putBstrOut(c, c.arg(1), st.source)) },
		{ name: 'GetDescription', argc: 1, fn: (c, _s, st) => c.ret(putBstrOut(c, c.arg(1), st.description)) },
		{ name: 'GetHelpFile', argc: 1, fn: (c, _s, st) => c.ret(putBstrOut(c, c.arg(1), st.helpFile)) },
		{
			name: 'GetHelpContext',
			argc: 1,
			fn: (c, _s, st) => {
				if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(c.arg(1), st.helpContext);
				c.ret(S_OK);
			},
		},
	]
);
const createErrInfoClass: ComClass<ErrState> = new ComClass<ErrState>(
	'OaCreateErrorInfo',
	[IID_ICREATEERRORINFO],
	[
		{
			name: 'SetGUID',
			argc: 1,
			fn: (c, _s, st) => {
				st.guid = c.arg(1) !== 0 ? c.mem.readBytes(c.arg(1), 16).slice() : new Uint8Array(16);
				c.ret(S_OK);
			},
		},
		{ name: 'SetSource', argc: 1, fn: (c, _s, st) => c.ret(((st.source = c.str(c.arg(1), true)), S_OK)) },
		{ name: 'SetDescription', argc: 1, fn: (c, _s, st) => c.ret(((st.description = c.str(c.arg(1), true)), S_OK)) },
		{ name: 'SetHelpFile', argc: 1, fn: (c, _s, st) => c.ret(((st.helpFile = c.str(c.arg(1), true)), S_OK)) },
		{ name: 'SetHelpContext', argc: 1, fn: (c, _s, st) => c.ret(((st.helpContext = c.arg(1)), S_OK)) },
	]
);
// the other face of the same error object, created on first use and AddRef'd
const otherFace = (c: CoverageCall, st: ErrState, want: 'create' | 'info'): number => {
	const cls = want === 'info' ? errInfoClass : createErrInfoClass;
	let p = st.faces[want];
	if (p !== 0 && cls.stateOf(p) === st) c.mem.writeU32(p + 4, c.mem.readU32(p + 4) + 1);
	else st.faces[want] = p = cls.create(c, st);
	return p;
};
errInfoClass.onQueryInterface = (c, _s, st, iid) => (iid === IID_ICREATEERRORINFO ? otherFace(c, st, 'create') : 0);
createErrInfoClass.onQueryInterface = (c, _s, st, iid) => (iid === IID_IERRORINFO ? otherFace(c, st, 'info') : 0);

def(OA, 'CreateErrorInfo', 1, (c) => {
	if (c.arg(0) === 0) return c.ret(E_INVALIDARG);
	const st: ErrState = {
		guid: new Uint8Array(16),
		source: '',
		description: '',
		helpFile: '',
		helpContext: 0,
		faces: { create: 0, info: 0 },
	};
	st.faces.create = createErrInfoClass.create(c, st);
	c.mem.writeU32(c.arg(0), st.faces.create);
	c.ret(S_OK);
});
const threadErrors = new Map<number, number>();
const threadId = (c: CoverageCall): Promise<number> => c.callHle('kernel32.dll', 'GetCurrentThreadId', []);
def(OA, 'SetErrorInfo', 2, async (c) => {
	const tid = await threadId(c);
	const next = c.arg(1);
	await comAddRef(c, next);
	const old = threadErrors.get(tid) ?? 0;
	if (next !== 0) threadErrors.set(tid, next);
	else threadErrors.delete(tid);
	await comRelease(c, old);
	c.ret(S_OK);
});
// the caller takes over the thread's reference and the slot is emptied
def(OA, 'GetErrorInfo', 2, async (c) => {
	const pp = c.arg(1);
	if (pp === 0) return c.ret(E_INVALIDARG);
	const tid = await threadId(c);
	const cur = threadErrors.get(tid) ?? 0;
	threadErrors.delete(tid);
	c.mem.writeU32(pp, cur);
	c.ret(cur !== 0 ? S_OK : S_FALSE);
});

// ---------------------------------------------------------------------------
// active objects, keyed by CLSID; ACTIVEOBJECT_WEAK 1 keeps no reference

interface ActiveEntry {
	clsid: string;
	punk: number;
	strong: boolean;
}
const activeObjects = new Map<number, ActiveEntry>();
let nextActive = 1;
def(OA, 'RegisterActiveObject', 4, async (c) => {
	const [punk, rclsid, flags, pdw] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (punk === 0 || rclsid === 0 || pdw === 0) return c.ret(E_INVALIDARG);
	const clsid = readGuid(c.mem, rclsid);
	const dup = [...activeObjects.values()].some((e) => e.clsid === clsid);
	const strong = (flags & 1) === 0;
	if (strong) await comAddRef(c, punk);
	const id = nextActive++;
	activeObjects.set(id, { clsid, punk, strong });
	c.mem.writeU32(pdw, id);
	c.ret(dup ? MK_S_MONIKERALREADYREGISTERED : S_OK);
});
def(OA, 'RevokeActiveObject', 2, async (c) => {
	const e = activeObjects.get(c.arg(0));
	if (!e) return c.ret(E_INVALIDARG);
	activeObjects.delete(c.arg(0));
	if (e.strong) await comRelease(c, e.punk);
	c.ret(S_OK);
});
def(OA, 'GetActiveObject', 3, async (c) => {
	const [rclsid, , pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (rclsid === 0 || pp === 0) return c.ret(E_INVALIDARG);
	const clsid = readGuid(c.mem, rclsid);
	const e = [...activeObjects.values()].find((x) => x.clsid === clsid);
	c.mem.writeU32(pp, e ? e.punk : 0);
	if (!e) return c.ret(MK_E_UNAVAILABLE);
	await comAddRef(c, e.punk);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// type library registration: <root>\TypeLib\{libid}\<maj>.<min> (hex), with
// <lcid>\win32 = path, FLAGS and HELPDIR, and Interface\{iid} for automation interfaces

const HKCR = 'HKEY_CLASSES_ROOT';
const HKCU_CLASSES = 'HKEY_CURRENT_USER\\Software\\Classes';
const SYSKINDS = ['win16', 'win32', 'mac', 'win64'];
const sz = (data: string) => ({ type: RegValueType.REG_SZ, data }) as const;

async function registerTypeLib(
	c: CoverageCall,
	root: string,
	ptlib: number,
	path: string,
	helpDir: string
): Promise<number> {
	const reg = c.host.kernel.registry;
	const pp = c.scratch(16);
	try {
		let hr = await safeComCall(c, ptlib, 7, [pp]); // ITypeLib::GetLibAttr
		const attr = c.mem.readU32(pp);
		if (hr !== S_OK || attr === 0) return hr !== S_OK ? hr : E_UNEXPECTED;
		const libid = readGuid(c.mem, attr);
		const lcid = c.mem.readU32(attr + 16);
		const syskind = c.mem.readU32(attr + 20);
		const ver = `${c.mem.readU16(attr + 24).toString(16)}.${c.mem.readU16(attr + 26).toString(16)}`;
		const libFlags = c.mem.readU16(attr + 28);
		await safeComCall(c, ptlib, 12, [attr]); // ReleaseTLibAttr
		const key = `${root}\\TypeLib\\${libid}\\${ver}`;
		c.mem.zero(pp, 16);
		// GetDocumentation(-1, name, doc, context, helpfile)
		await safeComCall(c, ptlib, 9, [0xffff_ffff, pp, pp + 4, 0, pp + 8]);
		const [name, doc, help] = [0, 4, 8].map((o) => c.mem.readU32(pp + o));
		const title = doc !== 0 && bstrBytes(c, doc) > 0 ? bstrText(c, doc) : bstrText(c, name);
		const helpFile = bstrText(c, help);
		[name, doc, help].forEach((b) => bstrFree(c, b));
		if (!reg.setValue(key, '', sz(title))) return TYPE_E_REGISTRYACCESS;
		reg.setValue(`${key}\\${lcid.toString(16)}\\${SYSKINDS[syskind] ?? 'win32'}`, '', sz(path));
		reg.setValue(`${key}\\FLAGS`, '', sz(String(libFlags)));
		const dir = helpDir || helpFile.slice(0, Math.max(0, helpFile.lastIndexOf('\\')));
		if (dir !== '') reg.setValue(`${key}\\HELPDIR`, '', sz(dir));
		// dispinterfaces and oleautomation or dual interfaces get proxy registrations
		const count = await safeComCall(c, ptlib, 3, []);
		for (let i = 0; i < count; i++) {
			c.mem.writeU32(pp, 0xffff_ffff);
			await safeComCall(c, ptlib, 5, [i, pp]);
			const kind = c.mem.readU32(pp);
			if (kind !== 3 && kind !== 4) continue;
			c.mem.writeU32(pp, 0);
			hr = await safeComCall(c, ptlib, 4, [i, pp]);
			const ti = c.mem.readU32(pp);
			if (hr !== S_OK || ti === 0) continue;
			c.mem.writeU32(pp, 0);
			await safeComCall(c, ti, 3, [pp]); // GetTypeAttr
			const ta = c.mem.readU32(pp);
			if (ta !== 0) {
				const iid = readGuid(c.mem, ta);
				const flags = c.mem.readU16(ta + 54);
				await safeComCall(c, ti, 19, [ta]); // ReleaseTypeAttr
				if (kind === 4 || flags & 0x140) {
					c.mem.writeU32(pp, 0);
					await safeComCall(c, ti, 12, [0xffff_ffff, pp, 0, 0, 0]);
					const iname = bstrText(c, c.mem.readU32(pp));
					bstrFree(c, c.mem.readU32(pp));
					const ikey = `${root}\\Interface\\${iid}`;
					const ps = kind === 4 && (flags & 0x40) === 0 ? PSDISPATCH : PSOAINTERFACE;
					reg.setValue(ikey, '', sz(iname));
					reg.setValue(`${ikey}\\ProxyStubClsid`, '', sz(ps));
					reg.setValue(`${ikey}\\ProxyStubClsid32`, '', sz(ps));
					reg.setValue(`${ikey}\\TypeLib`, '', sz(libid));
					reg.setValue(`${ikey}\\TypeLib`, 'Version', sz(ver));
				}
			}
			await comRelease(c, ti);
		}
		return S_OK;
	} finally {
		c.mem.heapFree(pp);
	}
}
for (const [fn, root] of [
	['RegisterTypeLib', HKCR],
	['RegisterTypeLibForUser', HKCU_CLASSES],
] as const) {
	def(OA, fn, 3, async (c) => {
		if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(E_INVALIDARG);
		c.ret(await registerTypeLib(c, root, c.arg(0), c.argStr(1, true), c.argStr(2, true)));
	});
}

function unregisterTypeLib(
	c: CoverageCall,
	root: string,
	libid: string,
	ver: string,
	lcid: number,
	syskind: number
): number {
	const reg = c.host.kernel.registry;
	const libKey = `${root}\\TypeLib\\${libid}`;
	const key = `${libKey}\\${ver}`;
	if (!reg.hasKey(key)) return TYPE_E_REGISTRYACCESS;
	const lcidKey = `${key}\\${lcid.toString(16)}`;
	reg.deleteKey(`${lcidKey}\\${SYSKINDS[syskind] ?? 'win32'}`);
	if ((reg.enumSubKeys(lcidKey) ?? []).length === 0) reg.deleteKey(lcidKey);
	const rest = (reg.enumSubKeys(key) ?? []).filter((k) => !/^(flags|helpdir)$/i.test(k));
	if (rest.length === 0) {
		reg.deleteKey(key);
		for (const iid of reg.enumSubKeys(`${root}\\Interface`) ?? []) {
			const tl = `${root}\\Interface\\${iid}\\TypeLib`;
			if (reg.queryString(tl, '', '').toUpperCase() === libid && reg.queryString(tl, 'Version', '') === ver)
				reg.deleteKey(`${root}\\Interface\\${iid}`);
		}
	}
	if ((reg.enumSubKeys(libKey) ?? []).length === 0) reg.deleteKey(libKey);
	return S_OK;
}
for (const [fn, root] of [
	['UnRegisterTypeLib', HKCR],
	['UnRegisterTypeLibForUser', HKCU_CLASSES],
] as const) {
	def(OA, fn, 5, (c) => {
		if (c.arg(0) === 0) return c.ret(E_INVALIDARG);
		const ver = `${(c.arg(1) & 0xffff).toString(16)}.${(c.arg(2) & 0xffff).toString(16)}`;
		c.ret(unregisterTypeLib(c, root, readGuid(c.mem, c.arg(0)), ver, c.arg(3), c.arg(4)));
	});
}

// the exact version, or the highest minor at or above the request with the same major
export function typeLibPath(c: CoverageCall, libid: string, maj: number, min: number, lcid: number): string | null {
	const reg = c.host.kernel.registry;
	const libKey = `${HKCR}\\TypeLib\\${libid}`;
	if (!reg.hasKey(libKey)) return null;
	let ver = `${maj.toString(16)}.${min.toString(16)}`;
	if (!reg.hasKey(`${libKey}\\${ver}`)) {
		let best = -1;
		for (const k of reg.enumSubKeys(libKey) ?? []) {
			const m = /^([0-9a-f]+)\.([0-9a-f]+)$/i.exec(k);
			if (m && parseInt(m[1], 16) === maj && parseInt(m[2], 16) >= min && parseInt(m[2], 16) > best) {
				best = parseInt(m[2], 16);
				ver = k;
			}
		}
		if (best < 0) return null;
	}
	for (const l of [lcid, lcid & 0x3ff, 0]) {
		const p = reg.queryString(`${libKey}\\${ver}\\${l.toString(16)}\\win32`, '', '');
		if (p !== '') return p;
	}
	return null;
}
def(OA, 'QueryPathOfRegTypeLib', 5, (c) => {
	const [pguid, maj, min, lcid, pb] = [c.arg(0), c.arg(1) & 0xffff, c.arg(2) & 0xffff, c.arg(3), c.arg(4)];
	if (pguid === 0 || pb === 0) return c.ret(E_INVALIDARG);
	const p = typeLibPath(c, readGuid(c.mem, pguid), maj, min, lcid);
	if (p === null) return c.ret(TYPE_E_LIBNOTREGISTERED);
	c.mem.writeU32(pb, bstrFromText(c, p));
	c.ret(S_OK);
});
// REGKIND_REGISTER 1 registers what LoadTypeLib loaded
def(OA, 'LoadTypeLibEx', 3, async (c) => {
	const [file, kind, pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pp === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(pp, 0);
	const hr = await c.callHle(OA, 'LoadTypeLib', [file, pp]);
	if (hr === S_OK && kind === 1 && c.mem.readU32(pp) !== 0)
		await registerTypeLib(c, HKCR, c.mem.readU32(pp), c.str(file, true), '');
	c.ret(hr);
});

// ---------------------------------------------------------------------------
// ordinal imports of the named exports above

const ORDINALS: Array<[number, string]> = [
	[3, 'SysReAllocString'],
	[5, 'SysReAllocStringLen'],
	[11, 'VariantCopyInd'],
	[12, 'VariantChangeType'],
	[13, 'VariantTimeToDosDateTime'],
	[14, 'DosDateTimeToVariantTime'],
	[17, 'SafeArrayGetDim'],
	[18, 'SafeArrayGetElemsize'],
	[19, 'SafeArrayGetUBound'],
	[20, 'SafeArrayGetLBound'],
	[21, 'SafeArrayLock'],
	[22, 'SafeArrayUnlock'],
	[23, 'SafeArrayAccessData'],
	[24, 'SafeArrayUnaccessData'],
	[25, 'SafeArrayGetElement'],
	[26, 'SafeArrayPutElement'],
	[27, 'SafeArrayCopy'],
	[28, 'DispGetParam'],
	[29, 'DispGetIDsOfNames'],
	[30, 'DispInvoke'],
	[32, 'CreateStdDispatch'],
	[33, 'RegisterActiveObject'],
	[34, 'RevokeActiveObject'],
	[35, 'GetActiveObject'],
	[36, 'SafeArrayAllocDescriptor'],
	[37, 'SafeArrayAllocData'],
	[38, 'SafeArrayDestroyDescriptor'],
	[39, 'SafeArrayDestroyData'],
	[40, 'SafeArrayRedim'],
	[41, 'SafeArrayAllocDescriptorEx'],
	[42, 'SafeArrayCreateEx'],
	[43, 'SafeArrayCreateVectorEx'],
	[44, 'SafeArraySetRecordInfo'],
	[45, 'SafeArrayGetRecordInfo'],
	[57, 'SafeArraySetIID'],
	[67, 'SafeArrayGetIID'],
	[77, 'SafeArrayGetVartype'],
	[146, 'DispCallFunc'],
	[147, 'VariantChangeTypeEx'],
	[148, 'SafeArrayPtrOfIndex'],
	[163, 'RegisterTypeLib'],
	[164, 'QueryPathOfRegTypeLib'],
	[171, 'ClearCustData'],
	[176, 'VarCmp'],
	[183, 'LoadTypeLibEx'],
	[184, 'SystemTimeToVariantTime'],
	[185, 'VariantTimeToSystemTime'],
	[186, 'UnRegisterTypeLib'],
	[200, 'GetErrorInfo'],
	[201, 'SetErrorInfo'],
	[202, 'CreateErrorInfo'],
	[283, 'BSTR_UserSize'],
	[284, 'BSTR_UserMarshal'],
	[285, 'BSTR_UserUnmarshal'],
	[286, 'BSTR_UserFree'],
	[313, 'VarBstrCat'],
	[314, 'VarBstrCmp'],
	[318, 'VarCat'],
	[327, 'SetOaNoCache'],
	[319, 'VarDateFromUdateEx'],
	[330, 'VarDateFromUdate'],
	[331, 'VarUdateFromDate'],
	[411, 'SafeArrayCreateVector'],
	[412, 'SafeArrayCopyData'],
	[413, 'VectorFromBstr'],
	[414, 'BstrFromVector'],
	[442, 'RegisterTypeLibForUser'],
	[443, 'UnRegisterTypeLibForUser'],
];
for (const [ord, name] of ORDINALS) defForward(OA, `Ordinal#${ord}`, OA, name);
