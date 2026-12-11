// System.String, System.Text.StringBuilder, composite formatting, System.Console,
// System.Math, System.Convert and System.Environment.

import type { ClrRuntime } from '../runtime';
import type { NativeImpl, NativeTypeDef, RuntimeMethod, RuntimeType } from '../types';
import { Boxed, ManagedArray, ManagedObject, PENDING, Ref, StructValue } from '../values';
import { ClrExit } from '../interp';
import { alignText, formatDate, formatDouble, formatNumber, parseComposite, parseFloatStrict, parseIntStrict } from './format';
import { arr, argOutOfRange, bool, host, items, notNull, nt, stringHash, val } from './util';

// formats one argument of String.Format / Console.WriteLine
export async function formatArg(rt: ClrRuntime, v: any, format: string | null, declared?: RuntimeType): Promise<string> {
	if (v === null || v === undefined) return '';
	if (typeof v === 'string') return v;
	let t: RuntimeType | null = null;
	let raw = v;
	if (v instanceof Boxed) {
		t = v.type;
		raw = v.v;
	} else if (declared && (declared.prim || declared.kind === 'enum' || declared.kind === 'valuetype')) {
		t = declared;
	}
	if (t && t.kind === 'enum') return rt.enumToString(t, raw);
	if (t && t.prim) return formatNumber(raw, t.prim, format);
	if (raw instanceof StructValue && raw.type.defName === 'System.DateTime') return formatDate(dateOf(raw), format);
	if (format !== null && (v instanceof ManagedObject || v instanceof Boxed)) {
		const ft = rt.typeOf(v)!;
		const m = rt.findVirtualByName(ft, 'ToString', 2);
		if (m && !m.native) return String(await rt.invoke(m, [v instanceof Boxed ? new (await import('../values')).BoxRef(v) : v, format, null]));
	}
	return rt.toStr(v, declared);
}

export function dateOf(s: StructValue): Date {
	const ticks = s.f[0] as bigint;
	const ms = Number((ticks - 621355968000000000n) / 10000n);
	const d = new Date(ms);
	return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

export async function compositeFormat(rt: ClrRuntime, fmt: string | null, args: any[], declared?: RuntimeType[]): Promise<string> {
	notNull(rt, fmt, 'format');
	let parts;
	try {
		parts = parseComposite(fmt!);
	} catch {
		throw rt.exception('System.FormatException', 'Input string was not in a correct format.');
	}
	let out = '';
	for (const p of parts) {
		if (typeof p === 'string') {
			out += p;
			continue;
		}
		if (p.index >= args.length) throw rt.exception('System.FormatException', 'Index (zero based) must be greater than or equal to zero and less than the size of the argument list.');
		out += alignText(await formatArg(rt, args[p.index], p.format, declared?.[p.index]), p.align);
	}
	return out;
}

// arguments after the format string: either a params object[] or individual objects
function formatArgs(a: any[], from: number, m: RuntimeMethod): any[] {
	const params = m.paramTypes;
	if (a.length === from + 1 && params[from] && params[from].kind === 'array' && a[from] instanceof ManagedArray) {
		return items(a[from]);
	}
	return a.slice(from);
}

function strOf(rt: ClrRuntime, s: any): string {
	if (s === null || s === undefined) throw rt.exception('System.NullReferenceException', 'Object reference not set to an instance of an object.');
	return s instanceof Ref ? s.get() : s;
}

const cmpOrdinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function cultureCompare(a: string | null, b: string | null, ignoreCase = false): number {
	if (a === b) return 0;
	if (a === null) return -1;
	if (b === null) return 1;
	const r = a.localeCompare(b, 'en-US', { sensitivity: ignoreCase ? 'accent' : 'variant' });
	return r < 0 ? -1 : r > 0 ? 1 : 0;
}

function comparisonIgnoresCase(c: number): boolean {
	return c === 1 || c === 3 || c === 5;
}

function charsOf(v: any): string[] | null {
	if (v === null || v === undefined) return null;
	if (v instanceof ManagedArray) return items(v).map((c) => String.fromCharCode(c));
	return [String.fromCharCode(v)];
}

function trimChars(s: string, chars: string[] | null, start: boolean, end: boolean): string {
	if (!chars || chars.length === 0) {
		let r = s;
		if (start) r = r.replace(/^[\s\u0085\u00a0]+/, '');
		if (end) r = r.replace(/[\s\u0085\u00a0]+$/, '');
		return r;
	}
	let i = 0;
	let j = s.length;
	if (start) while (i < j && chars.includes(s[i])) i++;
	if (end) while (j > i && chars.includes(s[j - 1])) j--;
	return s.slice(i, j);
}

function split(rt: ClrRuntime, s: string, seps: string[] | null, count: number, removeEmpty: boolean): ManagedArray {
	let parts: string[];
	if (!seps || seps.length === 0) seps = [' ', '\t', '\n', '\r', '\v', '\f'];
	parts = [];
	let cur = '';
	for (let i = 0; i < s.length; i++) {
		const sep = seps.find((x) => x.length > 0 && s.startsWith(x, i));
		if (sep !== undefined && parts.length < count - 1) {
			if (!(removeEmpty && cur === '')) parts.push(cur);
			cur = '';
			i += sep.length - 1;
		} else cur += s[i];
	}
	if (!(removeEmpty && cur === '')) parts.push(cur);
	return rt.arrayFrom(rt.tString, parts);
}

async function concatValues(rt: ClrRuntime, values: any[], m: RuntimeMethod): Promise<string> {
	let out = '';
	const params = m.paramTypes;
	for (let i = 0; i < values.length; i++) out += await rt.toStr(values[i], params[i]);
	return out;
}

async function joinValues(rt: ClrRuntime, sep: string | null, values: any[]): Promise<string> {
	const parts: string[] = [];
	for (const v of values) parts.push(await rt.toStr(v));
	return parts.join(sep ?? '');
}

export async function enumerate(rt: ClrRuntime, e: any): Promise<any[]> {
	if (e === null || e === undefined) throw rt.exception('System.ArgumentNullException', 'Value cannot be null.\r\nParameter name: source');
	if (e instanceof ManagedArray) return items(e);
	if (typeof e === 'string') return [...e].map((c) => c.charCodeAt(0));
	if (e instanceof ManagedObject && e.h && Array.isArray(e.h.items) && e.h.__kind === 'host' && e.h.fastEnum !== false) return e.h.items.slice();
	const en = await rt.callVirtual(e, 'GetEnumerator');
	const out: any[] = [];
	const enObj = en instanceof StructValue ? rt.box(en, en.type) : en;
	for (;;) {
		const more = await rt.callVirtual(enObj, 'MoveNext');
		if (!more) break;
		out.push(await rt.callVirtual(enObj, 'get_Current'));
	}
	return out;
}

const stringMethods: Record<string, NativeImpl> = {
	'.ctor(char[])': (_rt, a) => (a[1] ? items(a[1]).map((c) => String.fromCharCode(c)).join('') : ''),
	'.ctor(char[],int,int)': (_rt, a) => items(a[1]).slice(a[2], a[2] + a[3]).map((c) => String.fromCharCode(c)).join(''),
	'.ctor(char,int)': (_rt, a) => String.fromCharCode(a[1]).repeat(Math.max(0, a[2])),
	'.ctor(char*)': (rt, a) => rt.services.mem?.readWString(a[1]) ?? '',
	'.ctor(sbyte*)': (rt, a) => rt.services.mem?.readCString(a[1]) ?? '',
	'get_Length()': (rt, a) => strOf(rt, a[0]).length,
	'get_Chars(int)': (rt, a) => {
		const s = strOf(rt, a[0]);
		if (a[1] < 0 || a[1] >= s.length) throw rt.exception('System.IndexOutOfRangeException', 'Index was outside the bounds of the array.');
		return s.charCodeAt(a[1]);
	},
	'virtual ToString()': (rt, a) => strOf(rt, a[0]),
	'ToString(System.IFormatProvider)': (rt, a) => strOf(rt, a[0]),
	'virtual GetHashCode()': (rt, a) => stringHash(strOf(rt, a[0])),
	'virtual Equals(object)': (rt, a) => bool(strOf(rt, a[0]) === a[1]),
	'Equals(string)': (rt, a) => bool(strOf(rt, a[0]) === a[1]),
	'Equals(string,System.StringComparison)': (rt, a) =>
		bool(a[1] !== null && (comparisonIgnoresCase(a[2]) ? strOf(rt, a[0]).toLowerCase() === a[1].toLowerCase() : strOf(rt, a[0]) === a[1])),
	'static Equals(string,string)': (_rt, a) => bool(a[0] === a[1]),
	'static Equals(string,string,System.StringComparison)': (_rt, a) =>
		bool(a[0] === a[1] || (a[0] !== null && a[1] !== null && comparisonIgnoresCase(a[2]) && a[0].toLowerCase() === a[1].toLowerCase())),
	'static op_Equality(string,string)': (_rt, a) => bool(a[0] === a[1]),
	'static op_Inequality(string,string)': (_rt, a) => bool(a[0] !== a[1]),
	'static IsNullOrEmpty(string)': (_rt, a) => bool(a[0] === null || a[0] === ''),
	'static IsNullOrWhiteSpace(string)': (_rt, a) => bool(a[0] === null || a[0].trim() === ''),
	'static Concat(object)': (rt, a, m) => concatValues(rt, a, m),
	'static Concat(object,object)': (rt, a, m) => concatValues(rt, a, m),
	'static Concat(object,object,object)': (rt, a, m) => concatValues(rt, a, m),
	'static Concat(object,object,object,object)': (rt, a, m) => concatValues(rt, a, m),
	'static Concat(string,string)': (_rt, a) => (a[0] ?? '') + (a[1] ?? ''),
	'static Concat(string,string,string)': (_rt, a) => (a[0] ?? '') + (a[1] ?? '') + (a[2] ?? ''),
	'static Concat(string,string,string,string)': (_rt, a) => (a[0] ?? '') + (a[1] ?? '') + (a[2] ?? '') + (a[3] ?? ''),
	'static Concat(string[])': (rt, a) => items(arr(rt, a[0], 'values')).map((s) => s ?? '').join(''),
	'static Concat(object[])': async (rt, a) => joinValues(rt, '', items(arr(rt, a[0], 'args'))),
	'static Concat(System.Collections.Generic.IEnumerable`1<string>)': async (rt, a) => (await enumerate(rt, a[0])).map((s) => s ?? '').join(''),
	'static Concat<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a) => joinValues(rt, '', await enumerate(rt, a[0])),
	'static Format(string,object)': (rt, a, m) => compositeFormat(rt, a[0], formatArgs(a, 1, m), m.paramTypes.slice(1)),
	'static Format(string,object,object)': (rt, a, m) => compositeFormat(rt, a[0], a.slice(1), m.paramTypes.slice(1)),
	'static Format(string,object,object,object)': (rt, a, m) => compositeFormat(rt, a[0], a.slice(1), m.paramTypes.slice(1)),
	'static Format(string,object[])': (rt, a) => compositeFormat(rt, a[0], a[1] ? items(a[1]) : []),
	'static Format(System.IFormatProvider,string,object[])': (rt, a) => compositeFormat(rt, a[1], a[2] ? items(a[2]) : []),
	'static Format(System.IFormatProvider,string,object)': (rt, a) => compositeFormat(rt, a[1], [a[2]]),
	'static Join(string,string[])': (rt, a) => items(arr(rt, a[1], 'value')).map((s) => s ?? '').join(a[0] ?? ''),
	'static Join(string,string[],int,int)': (rt, a) => items(arr(rt, a[1], 'value')).slice(a[2], a[2] + a[3]).map((s) => s ?? '').join(a[0] ?? ''),
	'static Join(string,object[])': (rt, a) => joinValues(rt, a[0], items(arr(rt, a[1], 'values'))),
	'static Join(string,System.Collections.Generic.IEnumerable`1<string>)': async (rt, a) => (await enumerate(rt, a[1])).map((s) => s ?? '').join(a[0] ?? ''),
	'static Join<1>(string,System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a) => joinValues(rt, a[0], await enumerate(rt, a[1])),
	'static Copy(string)': (_rt, a) => a[0],
	'static Compare(string,string)': (_rt, a) => cultureCompare(a[0], a[1]),
	'static Compare(string,string,bool)': (_rt, a) => cultureCompare(a[0], a[1], !!a[2]),
	'static Compare(string,string,System.StringComparison)': (_rt, a) =>
		a[2] === 4 ? cmpOrdinal(a[0] ?? '', a[1] ?? '') : a[2] === 5 ? cmpOrdinal((a[0] ?? '').toUpperCase(), (a[1] ?? '').toUpperCase()) : cultureCompare(a[0], a[1], comparisonIgnoresCase(a[2])),
	'static CompareOrdinal(string,string)': (_rt, a) => cmpOrdinal(a[0] ?? '', a[1] ?? ''),
	'CompareTo(string)': (rt, a) => cultureCompare(strOf(rt, a[0]), a[1]),
	'CompareTo(object)': (rt, a) => cultureCompare(strOf(rt, a[0]), a[1]),
	'Substring(int)': (rt, a) => {
		const s = strOf(rt, a[0]);
		if (a[1] < 0 || a[1] > s.length) throw argOutOfRange(rt, 'startIndex', 'startIndex cannot be larger than length of string.');
		return s.slice(a[1]);
	},
	'Substring(int,int)': (rt, a) => {
		const s = strOf(rt, a[0]);
		if (a[1] < 0 || a[2] < 0 || a[1] + a[2] > s.length) throw argOutOfRange(rt, 'length', 'Index and length must refer to a location within the string.');
		return s.substr(a[1], a[2]);
	},
	'IndexOf(char)': (rt, a) => strOf(rt, a[0]).indexOf(String.fromCharCode(a[1])),
	'IndexOf(char,int)': (rt, a) => strOf(rt, a[0]).indexOf(String.fromCharCode(a[1]), a[2]),
	'IndexOf(char,int,int)': (rt, a) => {
		const r = strOf(rt, a[0]).slice(0, a[2] + a[3]).indexOf(String.fromCharCode(a[1]), a[2]);
		return r;
	},
	'IndexOf(string)': (rt, a) => strOf(rt, a[0]).indexOf(notNull(rt, a[1])),
	'IndexOf(string,int)': (rt, a) => strOf(rt, a[0]).indexOf(notNull(rt, a[1]), a[2]),
	'IndexOf(string,System.StringComparison)': (rt, a) =>
		comparisonIgnoresCase(a[2]) ? strOf(rt, a[0]).toLowerCase().indexOf(String(a[1]).toLowerCase()) : strOf(rt, a[0]).indexOf(a[1]),
	'IndexOf(string,int,System.StringComparison)': (rt, a) =>
		comparisonIgnoresCase(a[3]) ? strOf(rt, a[0]).toLowerCase().indexOf(String(a[1]).toLowerCase(), a[2]) : strOf(rt, a[0]).indexOf(a[1], a[2]),
	'IndexOfAny(char[])': (rt, a) => {
		const s = strOf(rt, a[0]);
		const cs = charsOf(a[1]) ?? [];
		for (let i = 0; i < s.length; i++) if (cs.includes(s[i])) return i;
		return -1;
	},
	'LastIndexOf(char)': (rt, a) => strOf(rt, a[0]).lastIndexOf(String.fromCharCode(a[1])),
	'LastIndexOf(string)': (rt, a) => strOf(rt, a[0]).lastIndexOf(notNull(rt, a[1])),
	'LastIndexOf(char,int)': (rt, a) => strOf(rt, a[0]).lastIndexOf(String.fromCharCode(a[1]), a[2]),
	'LastIndexOfAny(char[])': (rt, a) => {
		const s = strOf(rt, a[0]);
		const cs = charsOf(a[1]) ?? [];
		for (let i = s.length - 1; i >= 0; i--) if (cs.includes(s[i])) return i;
		return -1;
	},
	'Contains(string)': (rt, a) => bool(strOf(rt, a[0]).includes(notNull(rt, a[1]))),
	'StartsWith(string)': (rt, a) => bool(strOf(rt, a[0]).startsWith(notNull(rt, a[1]))),
	'StartsWith(string,System.StringComparison)': (rt, a) =>
		bool(comparisonIgnoresCase(a[2]) ? strOf(rt, a[0]).toLowerCase().startsWith(a[1].toLowerCase()) : strOf(rt, a[0]).startsWith(a[1])),
	'EndsWith(string)': (rt, a) => bool(strOf(rt, a[0]).endsWith(notNull(rt, a[1]))),
	'EndsWith(string,System.StringComparison)': (rt, a) =>
		bool(comparisonIgnoresCase(a[2]) ? strOf(rt, a[0]).toLowerCase().endsWith(a[1].toLowerCase()) : strOf(rt, a[0]).endsWith(a[1])),
	'EndsWith(char)': (rt, a) => bool(strOf(rt, a[0]).endsWith(String.fromCharCode(a[1]))),
	'StartsWith(char)': (rt, a) => bool(strOf(rt, a[0]).startsWith(String.fromCharCode(a[1]))),
	'Replace(string,string)': (rt, a) => {
		const s = strOf(rt, a[0]);
		if (!a[1]) throw rt.exception('System.ArgumentException', 'String cannot be of zero length.\r\nParameter name: oldValue');
		return s.split(a[1]).join(a[2] ?? '');
	},
	'Replace(char,char)': (rt, a) => strOf(rt, a[0]).split(String.fromCharCode(a[1])).join(String.fromCharCode(a[2])),
	'ToUpper()': (rt, a) => strOf(rt, a[0]).toUpperCase(),
	'ToLower()': (rt, a) => strOf(rt, a[0]).toLowerCase(),
	'ToUpperInvariant()': (rt, a) => strOf(rt, a[0]).toUpperCase(),
	'ToLowerInvariant()': (rt, a) => strOf(rt, a[0]).toLowerCase(),
	'ToUpper(System.Globalization.CultureInfo)': (rt, a) => strOf(rt, a[0]).toUpperCase(),
	'ToLower(System.Globalization.CultureInfo)': (rt, a) => strOf(rt, a[0]).toLowerCase(),
	'Trim()': (rt, a) => trimChars(strOf(rt, a[0]), null, true, true),
	'Trim(char[])': (rt, a) => trimChars(strOf(rt, a[0]), charsOf(a[1]), true, true),
	'Trim(char)': (rt, a) => trimChars(strOf(rt, a[0]), charsOf(a[1]), true, true),
	'TrimStart(char[])': (rt, a) => trimChars(strOf(rt, a[0]), charsOf(a[1]), true, false),
	'TrimEnd(char[])': (rt, a) => trimChars(strOf(rt, a[0]), charsOf(a[1]), false, true),
	'TrimStart()': (rt, a) => trimChars(strOf(rt, a[0]), null, true, false),
	'TrimEnd()': (rt, a) => trimChars(strOf(rt, a[0]), null, false, true),
	'Split(char[])': (rt, a) => split(rt, strOf(rt, a[0]), charsOf(a[1]), Infinity, false),
	'Split(char)': (rt, a) => split(rt, strOf(rt, a[0]), charsOf(a[1]), Infinity, false),
	'Split(char[],int)': (rt, a) => split(rt, strOf(rt, a[0]), charsOf(a[1]), a[2], false),
	'Split(char[],System.StringSplitOptions)': (rt, a) => split(rt, strOf(rt, a[0]), charsOf(a[1]), Infinity, a[2] === 1),
	'Split(char[],int,System.StringSplitOptions)': (rt, a) => split(rt, strOf(rt, a[0]), charsOf(a[1]), a[2], a[3] === 1),
	'Split(string[],System.StringSplitOptions)': (rt, a) => split(rt, strOf(rt, a[0]), a[1] ? items(a[1]) : null, Infinity, a[2] === 1),
	'Split(string[],int,System.StringSplitOptions)': (rt, a) => split(rt, strOf(rt, a[0]), a[1] ? items(a[1]) : null, a[2], a[3] === 1),
	'Split(string,System.StringSplitOptions)': (rt, a) => split(rt, strOf(rt, a[0]), a[1] === null ? null : [a[1]], Infinity, a[2] === 1),
	'PadLeft(int)': (rt, a) => strOf(rt, a[0]).padStart(a[1], ' '),
	'PadLeft(int,char)': (rt, a) => strOf(rt, a[0]).padStart(a[1], String.fromCharCode(a[2])),
	'PadRight(int)': (rt, a) => strOf(rt, a[0]).padEnd(a[1], ' '),
	'PadRight(int,char)': (rt, a) => strOf(rt, a[0]).padEnd(a[1], String.fromCharCode(a[2])),
	'Insert(int,string)': (rt, a) => {
		const s = strOf(rt, a[0]);
		return s.slice(0, a[1]) + (a[2] ?? '') + s.slice(a[1]);
	},
	'Remove(int)': (rt, a) => strOf(rt, a[0]).slice(0, a[1]),
	'Remove(int,int)': (rt, a) => {
		const s = strOf(rt, a[0]);
		return s.slice(0, a[1]) + s.slice(a[1] + a[2]);
	},
	'ToCharArray()': (rt, a) => {
		const s = strOf(rt, a[0]);
		const out = rt.newArray(rt.type('System.Char'), s.length);
		for (let i = 0; i < s.length; i++) (out.data as Uint16Array)[i] = s.charCodeAt(i);
		return out;
	},
	'ToCharArray(int,int)': (rt, a) => {
		const s = strOf(rt, a[0]).substr(a[1], a[2]);
		const out = rt.newArray(rt.type('System.Char'), s.length);
		for (let i = 0; i < s.length; i++) (out.data as Uint16Array)[i] = s.charCodeAt(i);
		return out;
	},
	'CopyTo(int,char[],int,int)': (rt, a) => {
		const s = strOf(rt, a[0]);
		for (let i = 0; i < a[4]; i++) ((a[2] as ManagedArray).data as Uint16Array)[a[3] + i] = s.charCodeAt(a[1] + i);
	},
	'GetEnumerator()': (rt, a) => {
		const s = strOf(rt, a[0]);
		const e = rt.newObject(rt.type('System.CharEnumerator'));
		e.h = { s, i: -1 };
		return e;
	},
	'Clone()': (rt, a) => strOf(rt, a[0]),
	'Normalize()': (rt, a) => strOf(rt, a[0]).normalize(),
	'static Intern(string)': (_rt, a) => a[0],
	'static IsInterned(string)': (_rt, a) => a[0],
};

const charEnumerator = nt('System', 'CharEnumerator', {
	interfaces: ['System.Collections.Generic.IEnumerator`1<char>', 'System.IDisposable'],
	methods: {
		'MoveNext()': (_rt, a) => bool(++a[0].h.i < a[0].h.s.length),
		'get_Current()': (_rt, a) => a[0].h.s.charCodeAt(a[0].h.i),
		'Reset()': (_rt, a) => void (a[0].h.i = -1),
		'Dispose()': () => undefined,
	},
});

interface SbState {
	parts: string[];
	len: number;
}

function sb(o: ManagedObject): SbState {
	return host(o, () => ({ parts: [] as string[], len: 0 }));
}

function sbText(st: SbState): string {
	if (st.parts.length > 1) st.parts = [st.parts.join('')];
	return st.parts[0] ?? '';
}

function sbAppend(st: SbState, s: string): void {
	st.parts.push(s);
	st.len += s.length;
}

function sbSet(st: SbState, s: string): void {
	st.parts = [s];
	st.len = s.length;
}

const appendTyped = (fmt: (v: any) => string): NativeImpl => (_rt, a) => {
	sbAppend(sb(a[0]), fmt(a[1]));
	return a[0];
};

const stringBuilder = nt('System.Text', 'StringBuilder', {
	sealed: true,
	methods: {
		'.ctor()': (_rt, a) => void sb(a[0]),
		'.ctor(int)': (_rt, a) => void sb(a[0]),
		'.ctor(string)': (_rt, a) => sbSet(sb(a[0]), a[1] ?? ''),
		'.ctor(string,int)': (_rt, a) => sbSet(sb(a[0]), a[1] ?? ''),
		'.ctor(int,int)': (_rt, a) => void sb(a[0]),
		'Append(string)': appendTyped((v) => v ?? ''),
		'Append(char)': appendTyped((v) => String.fromCharCode(v)),
		'Append(char,int)': (_rt, a) => {
			sbAppend(sb(a[0]), String.fromCharCode(a[1]).repeat(a[2]));
			return a[0];
		},
		'Append(int)': appendTyped((v) => String(v)),
		'Append(uint)': appendTyped((v) => String(v >>> 0)),
		'Append(long)': appendTyped((v) => String(v)),
		'Append(ulong)': appendTyped((v) => BigInt.asUintN(64, v).toString()),
		'Append(short)': appendTyped((v) => String(v)),
		'Append(byte)': appendTyped((v) => String(v)),
		'Append(bool)': appendTyped((v) => (v ? 'True' : 'False')),
		'Append(double)': appendTyped((v) => formatDouble(v)),
		'Append(float)': appendTyped((v) => formatDouble(v, true)),
		'Append(char[])': appendTyped((v) => (v ? items(v).map((c) => String.fromCharCode(c)).join('') : '')),
		'Append(string,int,int)': (_rt, a) => {
			sbAppend(sb(a[0]), (a[1] ?? '').substr(a[2], a[3]));
			return a[0];
		},
		'Append(object)': async (rt, a) => {
			sbAppend(sb(a[0]), await rt.toStr(a[1]));
			return a[0];
		},
		'AppendLine()': (_rt, a) => {
			sbAppend(sb(a[0]), '\r\n');
			return a[0];
		},
		'AppendLine(string)': (_rt, a) => {
			sbAppend(sb(a[0]), `${a[1] ?? ''}\r\n`);
			return a[0];
		},
		'AppendFormat(string,object)': async (rt, a, m) => {
			sbAppend(sb(a[0]), await compositeFormat(rt, a[1], formatArgs(a, 2, m)));
			return a[0];
		},
		'AppendFormat(string,object,object)': async (rt, a) => {
			sbAppend(sb(a[0]), await compositeFormat(rt, a[1], a.slice(2)));
			return a[0];
		},
		'AppendFormat(string,object,object,object)': async (rt, a) => {
			sbAppend(sb(a[0]), await compositeFormat(rt, a[1], a.slice(2)));
			return a[0];
		},
		'AppendFormat(string,object[])': async (rt, a) => {
			sbAppend(sb(a[0]), await compositeFormat(rt, a[1], a[2] ? items(a[2]) : []));
			return a[0];
		},
		'Insert(int,string)': (_rt, a) => {
			const st = sb(a[0]);
			const t = sbText(st);
			sbSet(st, t.slice(0, a[1]) + (a[2] ?? '') + t.slice(a[1]));
			return a[0];
		},
		'Insert(int,char)': (_rt, a) => {
			const st = sb(a[0]);
			const t = sbText(st);
			sbSet(st, t.slice(0, a[1]) + String.fromCharCode(a[2]) + t.slice(a[1]));
			return a[0];
		},
		'Remove(int,int)': (_rt, a) => {
			const st = sb(a[0]);
			const t = sbText(st);
			sbSet(st, t.slice(0, a[1]) + t.slice(a[1] + a[2]));
			return a[0];
		},
		'Replace(string,string)': (_rt, a) => {
			const st = sb(a[0]);
			sbSet(st, sbText(st).split(a[1]).join(a[2] ?? ''));
			return a[0];
		},
		'Replace(char,char)': (_rt, a) => {
			const st = sb(a[0]);
			sbSet(st, sbText(st).split(String.fromCharCode(a[1])).join(String.fromCharCode(a[2])));
			return a[0];
		},
		'Clear()': (_rt, a) => {
			sbSet(sb(a[0]), '');
			return a[0];
		},
		'get_Length()': (_rt, a) => sb(a[0]).len,
		'set_Length(int)': (_rt, a) => {
			const st = sb(a[0]);
			const t = sbText(st);
			sbSet(st, a[1] <= t.length ? t.slice(0, a[1]) : t.padEnd(a[1], '\0'));
		},
		'get_Capacity()': (_rt, a) => Math.max(16, sb(a[0]).len),
		'set_Capacity(int)': () => undefined,
		'EnsureCapacity(int)': (_rt, a) => Math.max(16, a[1]),
		'get_Chars(int)': (rt, a) => {
			const t = sbText(sb(a[0]));
			if (a[1] < 0 || a[1] >= t.length) throw argOutOfRange(rt, 'index');
			return t.charCodeAt(a[1]);
		},
		'set_Chars(int,char)': (_rt, a) => {
			const st = sb(a[0]);
			const t = sbText(st);
			sbSet(st, t.slice(0, a[1]) + String.fromCharCode(a[2]) + t.slice(a[1] + 1));
		},
		'virtual ToString()': (_rt, a) => sbText(sb(a[0])),
		'ToString(int,int)': (_rt, a) => sbText(sb(a[0])).substr(a[1], a[2]),
	},
});

// Console: output goes through the host (kernel32 WriteFile on the std handles)
interface ConsoleState {
	pendingLine: string | null;
	fg: number;
	bg: number;
	title: string;
}

function consoleState(rt: ClrRuntime): ConsoleState {
	return ((rt.services.console as ConsoleState | undefined) ??= { pendingLine: null, fg: 7, bg: 0, title: '' });
}

type Sink = (text: string) => Promise<void> | void;

// Console.Write/WriteLine overloads; instance writers (TextWriter) take `this` first
function consoleWriters(newline: boolean, isStatic: boolean, sinkOf: (rt: ClrRuntime, self: any) => Sink): Record<string, NativeImpl> {
	const nl = newline ? '\r\n' : '';
	const name = newline ? 'WriteLine' : 'Write';
	const prefix = isStatic ? 'static ' : 'virtual ';
	const off = isStatic ? 0 : 1;
	const w = (fn: (rt: ClrRuntime, a: any[], m: RuntimeMethod) => Promise<string> | string): NativeImpl => async (rt, all, m) => {
		const sink = sinkOf(rt, isStatic ? null : all[0]);
		const a = all.slice(off);
		const mm = off === 0 ? m : ({ paramTypes: m.paramTypes } as RuntimeMethod);
		await sink(`${await fn(rt, a, mm)}${nl}`);
	};
	const out: Record<string, NativeImpl> = {
		[`${prefix}${name}(string)`]: w((_rt, a) => a[0] ?? ''),
		[`${prefix}${name}(object)`]: w((rt, a, m) => rt.toStr(a[0], m.paramTypes[0])),
		[`${prefix}${name}(bool)`]: w((_rt, a) => (a[0] ? 'True' : 'False')),
		[`${prefix}${name}(char)`]: w((_rt, a) => String.fromCharCode(a[0])),
		[`${prefix}${name}(int)`]: w((_rt, a) => String(a[0])),
		[`${prefix}${name}(uint)`]: w((_rt, a) => String(a[0] >>> 0)),
		[`${prefix}${name}(long)`]: w((_rt, a) => String(a[0])),
		[`${prefix}${name}(ulong)`]: w((_rt, a) => BigInt.asUintN(64, a[0]).toString()),
		[`${prefix}${name}(double)`]: w((_rt, a) => formatDouble(a[0])),
		[`${prefix}${name}(float)`]: w((_rt, a) => formatDouble(a[0], true)),
		[`${prefix}${name}(decimal)`]: w((rt, a) => rt.toStr(a[0], rt.type('System.Decimal'))),
		[`${prefix}${name}(char[])`]: w((_rt, a) => (a[0] ? items(a[0]).map((c) => String.fromCharCode(c)).join('') : '')),
		[`${prefix}${name}(char[],int,int)`]: w((_rt, a) => items(a[0]).slice(a[1], a[1] + a[2]).map((c) => String.fromCharCode(c)).join('')),
		[`${prefix}${name}(string,object)`]: w((rt, a, m) => compositeFormat(rt, a[0], formatArgsFrom(a, 1, m.paramTypes.slice(off)), m.paramTypes.slice(off + 1))),
		[`${prefix}${name}(string,object,object)`]: w((rt, a, m) => compositeFormat(rt, a[0], a.slice(1), m.paramTypes.slice(off + 1))),
		[`${prefix}${name}(string,object,object,object)`]: w((rt, a, m) => compositeFormat(rt, a[0], a.slice(1), m.paramTypes.slice(off + 1))),
		[`${prefix}${name}(string,object,object,object,object)`]: w((rt, a, m) => compositeFormat(rt, a[0], a.slice(1), m.paramTypes.slice(off + 1))),
		[`${prefix}${name}(string,object[])`]: w((rt, a) => compositeFormat(rt, a[0], a[1] ? items(a[1]) : [])),
	};
	if (newline) out[`${prefix}WriteLine()`] = w(() => '');
	return out;
}

function formatArgsFrom(a: any[], from: number, params: RuntimeType[]): any[] {
	if (a.length === from + 1 && params[from] && params[from].kind === 'array' && a[from] instanceof ManagedArray) return items(a[from]);
	return a.slice(from);
}

const stdoutSink = (stream: 1 | 2) => (rt: ClrRuntime): Sink => (t) => rt.host.write(stream, t);

const writerSink = (rt: ClrRuntime, self: any): Sink => {
	if (self && self.h && typeof self.h.write === 'function') return (t) => self.h.write(t);
	const stream = (self?.h?.stream ?? 1) as 1 | 2;
	return (t) => rt.host.write(stream, t);
};

// TextWriter instances for Console.Out / Console.Error share the Console writers
function textWriterFor(rt: ClrRuntime, stream: 1 | 2): ManagedObject {
	const o = rt.newObject(rt.type('System.IO.TextWriter'));
	o.h = { stream };
	return o;
}

function readLine(rt: ClrRuntime): string | null | typeof PENDING {
	const reader = rt.services.readLine as (() => string | null | typeof PENDING) | undefined;
	if (!reader) return null;
	return reader();
}

const consoleDef = nt('System', 'Console', {
	methods: {
		...consoleWriters(false, true, stdoutSink(1)),
		...consoleWriters(true, true, stdoutSink(1)),
		'static ReadLine()': (rt) => readLine(rt),
		'static Read()': (rt) => {
			const st = consoleState(rt);
			if (st.pendingLine === null) {
				const l = readLine(rt);
				if (l === PENDING) return PENDING;
				if (l === null) return -1;
				st.pendingLine = `${l}\r\n`;
			}
			const c = st.pendingLine.charCodeAt(0);
			st.pendingLine = st.pendingLine.length > 1 ? st.pendingLine.slice(1) : null;
			return c;
		},
		'static ReadKey()': (rt) => readKey(rt, false),
		'static ReadKey(bool)': (rt, a) => readKey(rt, !!a[0]),
		'static get_KeyAvailable()': () => 0,
		'static Clear()': (rt) => (rt.services.consoleClear ? rt.services.consoleClear() : undefined),
		'static Beep()': () => undefined,
		'static Beep(int,int)': () => undefined,
		'static get_Title()': (rt) => consoleState(rt).title,
		'static set_Title(string)': (rt, a) => {
			consoleState(rt).title = a[0] ?? '';
			rt.services.setConsoleTitle?.(a[0] ?? '');
		},
		'static get_ForegroundColor()': (rt) => consoleState(rt).fg,
		'static set_ForegroundColor(System.ConsoleColor)': (rt, a) => {
			consoleState(rt).fg = a[0];
			rt.services.setConsoleColor?.(consoleState(rt).fg, consoleState(rt).bg);
		},
		'static get_BackgroundColor()': (rt) => consoleState(rt).bg,
		'static set_BackgroundColor(System.ConsoleColor)': (rt, a) => {
			consoleState(rt).bg = a[0];
			rt.services.setConsoleColor?.(consoleState(rt).fg, consoleState(rt).bg);
		},
		'static ResetColor()': (rt) => {
			consoleState(rt).fg = 7;
			consoleState(rt).bg = 0;
			rt.services.setConsoleColor?.(7, 0);
		},
		'static get_Out()': (rt) => textWriterFor(rt, 1),
		'static get_Error()': (rt) => textWriterFor(rt, 2),
		'static get_In()': (rt) => {
			const o = rt.newObject(rt.type('System.IO.TextReader'));
			o.h = { console: true };
			return o;
		},
		'static get_WindowWidth()': () => 80,
		'static get_WindowHeight()': () => 25,
		'static get_BufferWidth()': () => 80,
		'static get_BufferHeight()': () => 300,
		'static set_WindowWidth(int)': () => undefined,
		'static set_WindowHeight(int)': () => undefined,
		'static set_BufferWidth(int)': () => undefined,
		'static set_BufferHeight(int)': () => undefined,
		'static SetWindowSize(int,int)': () => undefined,
		'static SetBufferSize(int,int)': () => undefined,
		'static get_CursorLeft()': () => 0,
		'static get_CursorTop()': () => 0,
		'static set_CursorLeft(int)': () => undefined,
		'static set_CursorTop(int)': () => undefined,
		'static SetCursorPosition(int,int)': (rt, a) => rt.services.setCursorPosition?.(a[0], a[1]),
		'static set_CursorVisible(bool)': () => undefined,
		'static get_CursorVisible()': () => 1,
		'static get_OutputEncoding()': (rt) => rt.newObject(rt.type('System.Text.Encoding')),
		'static set_OutputEncoding(System.Text.Encoding)': () => undefined,
		'static get_InputEncoding()': (rt) => rt.newObject(rt.type('System.Text.Encoding')),
		'static set_InputEncoding(System.Text.Encoding)': () => undefined,
		'static get_IsOutputRedirected()': () => 0,
		'static get_IsInputRedirected()': () => 0,
		'static SetOut(System.IO.TextWriter)': () => undefined,
	},
});

function readKey(rt: ClrRuntime, intercept: boolean): any {
	const st = consoleState(rt);
	if (st.pendingLine === null) {
		const l = readLine(rt);
		if (l === PENDING) return PENDING;
		st.pendingLine = `${l ?? ''}\r`;
	}
	const c = st.pendingLine.charCodeAt(0);
	st.pendingLine = st.pendingLine.length > 1 ? st.pendingLine.slice(1) : null;
	const info = rt.newStruct(rt.type('System.ConsoleKeyInfo'));
	info.h = { ch: c, key: c === 13 ? 13 : String.fromCharCode(c).toUpperCase().charCodeAt(0) };
	if (!intercept) void 0;
	return info;
}

const consoleKeyInfo = nt('System', 'ConsoleKeyInfo', {
	kind: 'valuetype',
	methods: {
		'get_KeyChar()': (_rt, a) => (val(a[0]) as StructValue).h?.ch ?? 0,
		'get_Key()': (_rt, a) => (val(a[0]) as StructValue).h?.key ?? 0,
		'get_Modifiers()': () => 0,
	},
});

const textWriter = nt('System.IO', 'TextWriter', {
	abstract: true,
	methods: {
		...consoleWriters(false, false, writerSink),
		...consoleWriters(true, false, writerSink),
		'virtual Flush()': () => undefined,
		'virtual Close()': () => undefined,
		'virtual Dispose()': () => undefined,
		'virtual get_NewLine()': () => '\r\n',
	},
});

const mathDef = nt('System', 'Math', {
	fields: [
		['PI', 'double', true, Math.PI],
		['E', 'double', true, Math.E],
	],
	methods: {
		'static Abs(int)': (rt, a) => {
			if (a[0] === -2147483648) throw rt.exception('System.OverflowException', 'Negating the minimum value of a twos complement number is invalid.');
			return Math.abs(a[0]);
		},
		'static Abs(long)': (_rt, a) => (a[0] < 0n ? -a[0] : a[0]),
		'static Abs(short)': (_rt, a) => Math.abs(a[0]),
		'static Abs(sbyte)': (_rt, a) => Math.abs(a[0]),
		'static Abs(double)': (_rt, a) => Math.abs(a[0]),
		'static Abs(float)': (_rt, a) => Math.abs(a[0]),
		'static Max(int,int)': (_rt, a) => Math.max(a[0], a[1]),
		'static Min(int,int)': (_rt, a) => Math.min(a[0], a[1]),
		'static Max(uint,uint)': (_rt, a) => ((a[0] >>> 0) > (a[1] >>> 0) ? a[0] : a[1]),
		'static Min(uint,uint)': (_rt, a) => ((a[0] >>> 0) < (a[1] >>> 0) ? a[0] : a[1]),
		'static Max(long,long)': (_rt, a) => (a[0] > a[1] ? a[0] : a[1]),
		'static Min(long,long)': (_rt, a) => (a[0] < a[1] ? a[0] : a[1]),
		'static Max(double,double)': (_rt, a) => (Number.isNaN(a[0]) || Number.isNaN(a[1]) ? NaN : Math.max(a[0], a[1])),
		'static Min(double,double)': (_rt, a) => (Number.isNaN(a[0]) || Number.isNaN(a[1]) ? NaN : Math.min(a[0], a[1])),
		'static Max(float,float)': (_rt, a) => Math.max(a[0], a[1]),
		'static Min(float,float)': (_rt, a) => Math.min(a[0], a[1]),
		'static Max(byte,byte)': (_rt, a) => Math.max(a[0], a[1]),
		'static Min(byte,byte)': (_rt, a) => Math.min(a[0], a[1]),
		'static Max(short,short)': (_rt, a) => Math.max(a[0], a[1]),
		'static Min(short,short)': (_rt, a) => Math.min(a[0], a[1]),
		'static Sqrt(double)': (_rt, a) => Math.sqrt(a[0]),
		'static Pow(double,double)': (_rt, a) => Math.pow(a[0], a[1]),
		'static Exp(double)': (_rt, a) => Math.exp(a[0]),
		'static Log(double)': (_rt, a) => Math.log(a[0]),
		'static Log(double,double)': (_rt, a) => Math.log(a[0]) / Math.log(a[1]),
		'static Log10(double)': (_rt, a) => Math.log10(a[0]),
		'static Sin(double)': (_rt, a) => Math.sin(a[0]),
		'static Cos(double)': (_rt, a) => Math.cos(a[0]),
		'static Tan(double)': (_rt, a) => Math.tan(a[0]),
		'static Asin(double)': (_rt, a) => Math.asin(a[0]),
		'static Acos(double)': (_rt, a) => Math.acos(a[0]),
		'static Atan(double)': (_rt, a) => Math.atan(a[0]),
		'static Atan2(double,double)': (_rt, a) => Math.atan2(a[0], a[1]),
		'static Sinh(double)': (_rt, a) => Math.sinh(a[0]),
		'static Cosh(double)': (_rt, a) => Math.cosh(a[0]),
		'static Tanh(double)': (_rt, a) => Math.tanh(a[0]),
		'static Floor(double)': (_rt, a) => Math.floor(a[0]),
		'static Ceiling(double)': (_rt, a) => Math.ceil(a[0]),
		'static Truncate(double)': (_rt, a) => Math.trunc(a[0]),
		'static Round(double)': (_rt, a) => roundEven(a[0]),
		'static Round(double,int)': (_rt, a) => {
			const f = Math.pow(10, a[1]);
			return roundEven(a[0] * f) / f;
		},
		'static Round(double,System.MidpointRounding)': (_rt, a) => (a[1] === 1 ? Math.sign(a[0]) * Math.round(Math.abs(a[0])) : roundEven(a[0])),
		'static Round(double,int,System.MidpointRounding)': (_rt, a) => {
			const f = Math.pow(10, a[1]);
			return (a[2] === 1 ? Math.sign(a[0]) * Math.round(Math.abs(a[0] * f)) : roundEven(a[0] * f)) / f;
		},
		'static Sign(int)': (_rt, a) => Math.sign(a[0]),
		'static Sign(double)': (rt, a) => {
			if (Number.isNaN(a[0])) throw rt.exception('System.ArithmeticException', 'Function does not accept floating point Not-a-Number values.');
			return Math.sign(a[0]);
		},
		'static Sign(long)': (_rt, a) => (a[0] > 0n ? 1 : a[0] < 0n ? -1 : 0),
		'static BigMul(int,int)': (_rt, a) => BigInt(a[0]) * BigInt(a[1]),
		'static IEEERemainder(double,double)': (_rt, a) => a[0] - a[1] * roundEven(a[0] / a[1]),
		'static DivRem(int,int,int&)': (rt, a) => {
			if (a[1] === 0) throw rt.exception('System.DivideByZeroException', 'Attempted to divide by zero.');
			(a[2] as Ref).set(a[0] % a[1]);
			return (a[0] / a[1]) | 0;
		},
	},
});

function roundEven(x: number): number {
	const r = Math.round(x);
	if (Math.abs(x % 1) === 0.5) return 2 * Math.round(x / 2);
	return r;
}

function toInt(rt: ClrRuntime, v: any, lo: number, hi: number, name: string): number {
	let n: number;
	if (typeof v === 'string') {
		const b = parseIntStrict(v);
		if (b === null) throw rt.exception('System.FormatException', 'Input string was not in a correct format.');
		n = Number(b);
	} else if (v === null || v === undefined) {
		return 0;
	} else {
		const raw = v instanceof Boxed ? v.v : v;
		if (v instanceof Boxed && (v.type.prim === 'r8' || v.type.prim === 'r4')) n = roundEven(raw);
		else if (v instanceof Boxed && v.type.prim === 'bool') n = raw ? 1 : 0;
		else if (v instanceof Boxed && v.type.prim === 'u4') n = raw >>> 0;
		else n = Number(raw);
	}
	if (!(n >= lo && n <= hi)) throw rt.exception('System.OverflowException', `Value was either too large or too small for ${name}.`);
	return n;
}

function convertNumeric(target: string, lo: number, hi: number): Record<string, NativeImpl> {
	const name = target === 'Int32' ? 'an Int32' : `a ${target}`;
	const out: Record<string, NativeImpl> = {};
	for (const src of ['string', 'object', 'int', 'uint', 'short', 'ushort', 'byte', 'sbyte', 'char', 'bool']) {
		out[`static To${target}(${src})`] = (rt, a, m) => {
			const declared = m.paramTypes[0];
			let v = a[0];
			if (declared && declared.prim && !(v instanceof Boxed)) {
				if (declared.prim === 'u4') v = v >>> 0;
				if (declared.prim === 'bool') v = v ? 1 : 0;
			}
			return toInt(rt, v, lo, hi, name) | (hi > 2147483647 ? 0 : 0);
		};
	}
	out[`static To${target}(double)`] = (rt, a) => toInt(rt, roundEven(a[0]), lo, hi, name);
	out[`static To${target}(float)`] = (rt, a) => toInt(rt, roundEven(a[0]), lo, hi, name);
	out[`static To${target}(long)`] = (rt, a) => toInt(rt, Number(a[0]), lo, hi, name);
	out[`static To${target}(decimal)`] = (rt, a) => toInt(rt, roundEven(Number(a[0]?.h?.value ?? 0)), lo, hi, name);
	out[`static To${target}(string,int)`] = (rt, a) => {
		if (a[0] === null) return 0;
		const n = parseInt(String(a[0]).replace(/^0x/i, ''), a[1]);
		if (Number.isNaN(n)) throw rt.exception('System.FormatException', 'Could not find any recognizable digits.');
		if (hi === 4294967295 || hi === 2147483647) return n | 0;
		if (hi === 255) return n & 0xff;
		if (hi === 65535) return n & 0xffff;
		return n;
	};
	out[`static To${target}(string,System.IFormatProvider)`] = (rt, a) => toInt(rt, a[0], lo, hi, name);
	return out;
}

const convertDef = nt('System', 'Convert', {
	fields: [['DBNull', 'object', true, null]],
	methods: {
		...convertNumeric('Int32', -2147483648, 2147483647),
		...convertNumeric('Int16', -32768, 32767),
		...convertNumeric('Byte', 0, 255),
		...convertNumeric('SByte', -128, 127),
		...convertNumeric('UInt16', 0, 65535),
		...Object.fromEntries(
			Object.entries(convertNumeric('UInt32', 0, 4294967295)).map(([k, f]) => [k, ((rt, a, m) => (f(rt, a, m) as number) | 0) as NativeImpl]),
		),
		'static ToInt64(string)': (rt, a) => {
			if (a[0] === null) return 0n;
			const b = parseIntStrict(a[0]);
			if (b === null) throw rt.exception('System.FormatException', 'Input string was not in a correct format.');
			return BigInt.asIntN(64, b);
		},
		'static ToInt64(int)': (_rt, a) => BigInt(a[0]),
		'static ToInt64(double)': (_rt, a) => BigInt(roundEven(a[0])),
		'static ToInt64(object)': (_rt, a) => {
			const v = a[0] instanceof Boxed ? a[0].v : a[0];
			return typeof v === 'bigint' ? v : BigInt(Math.trunc(Number(v)));
		},
		'static ToInt64(string,int)': (_rt, a) => BigInt.asIntN(64, BigInt(a[1] === 16 ? `0x${a[0]}` : a[1] === 2 ? `0b${a[0]}` : a[1] === 8 ? `0o${a[0]}` : a[0])),
		'static ToDouble(string)': (rt, a) => {
			if (a[0] === null) return 0;
			const f = parseFloatStrict(a[0]);
			if (f === null) throw rt.exception('System.FormatException', 'Input string was not in a correct format.');
			return f;
		},
		'static ToDouble(int)': (_rt, a) => a[0],
		'static ToDouble(long)': (_rt, a) => Number(a[0]),
		'static ToDouble(float)': (_rt, a) => a[0],
		'static ToDouble(object)': (_rt, a) => (a[0] === null ? 0 : Number(a[0] instanceof Boxed ? a[0].v : parseFloatStrict(String(a[0])))),
		'static ToSingle(string)': (_rt, a) => Math.fround(Number(a[0])),
		'static ToSingle(double)': (_rt, a) => Math.fround(a[0]),
		'static ToSingle(int)': (_rt, a) => Math.fround(a[0]),
		'static ToBoolean(string)': (rt, a) => {
			const t = String(a[0]).trim().toLowerCase();
			if (t === 'true') return 1;
			if (t === 'false') return 0;
			throw rt.exception('System.FormatException', 'String was not recognized as a valid Boolean.');
		},
		'static ToBoolean(int)': (_rt, a) => bool(a[0] !== 0),
		'static ToBoolean(object)': (_rt, a) => bool(!!(a[0] instanceof Boxed ? a[0].v : a[0])),
		'static ToChar(int)': (_rt, a) => a[0] & 0xffff,
		'static ToChar(string)': (rt, a) => {
			if (!a[0] || a[0].length !== 1) throw rt.exception('System.FormatException', 'String must be exactly one character long.');
			return a[0].charCodeAt(0);
		},
		'static ToString(int)': (_rt, a) => String(a[0]),
		'static ToString(long)': (_rt, a) => String(a[0]),
		'static ToString(double)': (_rt, a) => formatDouble(a[0]),
		'static ToString(bool)': (_rt, a) => (a[0] ? 'True' : 'False'),
		'static ToString(char)': (_rt, a) => String.fromCharCode(a[0]),
		'static ToString(object)': (rt, a) => rt.toStr(a[0]),
		'static ToString(int,int)': (_rt, a) => (a[1] === 10 ? String(a[0]) : (a[0] >>> 0).toString(a[1])),
		'static ToString(long,int)': (_rt, a) => (a[1] === 10 ? String(a[0]) : BigInt.asUintN(64, a[0]).toString(a[1])),
		'static ToString(byte,int)': (_rt, a) => a[0].toString(a[1]),
		'static ToBase64String(byte[])': (_rt, a) => {
			const bytes = (a[0] as ManagedArray).data as Uint8Array;
			let s = '';
			for (const b of bytes) s += String.fromCharCode(b);
			return btoa(s);
		},
		'static FromBase64String(string)': (rt, a) => {
			let bin: string;
			try {
				bin = atob(String(a[0]));
			} catch {
				throw rt.exception('System.FormatException', 'The input is not a valid Base-64 string.');
			}
			const out = rt.newArray(rt.type('System.Byte'), bin.length);
			for (let i = 0; i < bin.length; i++) (out.data as Uint8Array)[i] = bin.charCodeAt(i);
			return out;
		},
		'static ChangeType(object,System.Type)': (rt, a) => {
			const t = a[1].h.type as RuntimeType;
			const v = a[0] instanceof Boxed ? a[0].v : a[0];
			if (t.defName === 'System.String') return rt.toStr(a[0]);
			if (t.prim) {
				const n = typeof v === 'string' ? Number(v) : Number(v);
				if (t.prim === 'i8' || t.prim === 'u8') return rt.box(BigInt(Math.trunc(n)), t);
				return rt.box(t.prim === 'r8' || t.prim === 'r4' ? n : Math.trunc(n) | 0, t);
			}
			return a[0];
		},
	},
});

function envState(rt: ClrRuntime): { exitCode: number; start: number } {
	return ((rt.services.environment as { exitCode: number; start: number } | undefined) ??= { exitCode: 0, start: Date.now() });
}

const environmentDef = nt('System', 'Environment', {
	methods: {
		'static get_NewLine()': () => '\r\n',
		'static get_TickCount()': (rt) => (rt.services.tickCount ? rt.services.tickCount() : Date.now() - envState(rt).start) | 0,
		'static Exit(int)': (rt, a) => {
			rt.exitCode = a[0];
			throw new ClrExit(a[0]);
		},
		'static FailFast(string)': (rt, a) => {
			void rt.host.write(2, `${a[0] ?? ''}\r\n`);
			throw new ClrExit(-2146232797);
		},
		'static get_ExitCode()': (rt) => rt.exitCode,
		'static set_ExitCode(int)': (rt, a) => {
			rt.exitCode = a[0];
		},
		'static GetCommandLineArgs()': (rt) => rt.arrayFrom(rt.tString, rt.commandLineArgs),
		'static get_CommandLine()': (rt) => rt.commandLineArgs.map((s) => (s.includes(' ') ? `"${s}"` : s)).join(' '),
		'static get_CurrentDirectory()': (rt) => (rt.services.getCurrentDirectory ? rt.services.getCurrentDirectory() : rt.baseDirectory.replace(/\\$/, '')),
		'static set_CurrentDirectory(string)': (rt, a) => rt.services.setCurrentDirectory?.(a[0]),
		'static get_MachineName()': () => 'VIBEOS',
		'static get_UserName()': () => 'user',
		'static get_UserDomainName()': () => 'VIBEOS',
		'static get_UserInteractive()': () => 1,
		'static get_ProcessorCount()': () => 1,
		'static get_Is64BitProcess()': () => 0,
		'static get_Is64BitOperatingSystem()': () => 0,
		'static get_SystemDirectory()': () => 'C:\\Windows\\system32',
		'static get_StackTrace()': (rt) => rt.interp.stackTraceOf(rt.interp.currentThread),
		'static get_HasShutdownStarted()': () => 0,
		'static get_Version()': (rt) => {
			const v = rt.newObject(rt.type('System.Version'));
			v.h = { parts: [4, 0, 30319, 42000] };
			return v;
		},
		'static get_OSVersion()': (rt) => {
			const o = rt.newObject(rt.type('System.OperatingSystem'));
			o.h = { platform: 2, version: [5, 1, 2600, 0], sp: 'Service Pack 3' };
			return o;
		},
		'static get_WorkingSet()': () => 16n * 1024n * 1024n,
		'static GetEnvironmentVariable(string)': (rt, a) => (rt.services.getEnv ? rt.services.getEnv(a[0]) : null),
		'static GetEnvironmentVariable(string,System.EnvironmentVariableTarget)': (rt, a) => (rt.services.getEnv ? rt.services.getEnv(a[0]) : null),
		'static SetEnvironmentVariable(string,string)': (rt, a) => rt.services.setEnv?.(a[0], a[1]),
		'static ExpandEnvironmentVariables(string)': (rt, a) =>
			String(a[0]).replace(/%([^%]+)%/g, (all, n) => (rt.services.getEnv ? (rt.services.getEnv(n) ?? all) : all)),
		'static GetFolderPath(System.Environment+SpecialFolder)': (_rt, a) => specialFolder(a[0]),
		'static GetLogicalDrives()': (rt) => rt.arrayFrom(rt.tString, ['A:\\', 'C:\\']),
	},
});

function specialFolder(id: number): string {
	const map: Record<number, string> = {
		0: 'C:\\Documents and Settings\\user\\Desktop',
		2: 'C:\\Documents and Settings\\user\\Start Menu\\Programs',
		5: 'C:\\Documents and Settings\\user\\My Documents',
		6: 'C:\\Documents and Settings\\user\\Favorites',
		16: 'C:\\Documents and Settings\\user\\Desktop',
		26: 'C:\\Documents and Settings\\user\\Application Data',
		28: 'C:\\Documents and Settings\\user\\Local Settings\\Application Data',
		35: 'C:\\Documents and Settings\\All Users\\Application Data',
		36: 'C:\\WINDOWS',
		37: 'C:\\WINDOWS\\system32',
		38: 'C:\\Program Files',
		39: 'C:\\Documents and Settings\\user\\My Documents\\My Pictures',
		43: 'C:\\Program Files\\Common Files',
	};
	return map[id] ?? '';
}

const operatingSystem = nt('System', 'OperatingSystem', {
	methods: {
		'get_Platform()': (_rt, a) => a[0].h.platform,
		'get_Version()': (rt, a) => {
			const v = rt.newObject(rt.type('System.Version'));
			v.h = { parts: a[0].h.version.slice() };
			return v;
		},
		'get_ServicePack()': (_rt, a) => a[0].h.sp,
		'get_VersionString()': (_rt, a) => `Microsoft Windows NT ${a[0].h.version.join('.')} ${a[0].h.sp}`,
		'virtual ToString()': (_rt, a) => `Microsoft Windows NT ${a[0].h.version.join('.')} ${a[0].h.sp}`,
	},
});

export function textTypes(): NativeTypeDef[] {
	return [
		nt('System', 'String', {
			sealed: true,
			interfaces: ['System.IComparable', 'System.ICloneable', 'System.IConvertible', 'System.Collections.Generic.IEnumerable`1<char>', 'System.IEquatable`1<string>'],
			methods: stringMethods,
			fields: [['Empty', 'string', true, '']],
		}),
		nt('System', 'StringComparison', { kind: 'enum', enumValues: { CurrentCulture: 0, CurrentCultureIgnoreCase: 1, InvariantCulture: 2, InvariantCultureIgnoreCase: 3, Ordinal: 4, OrdinalIgnoreCase: 5 } }),
		nt('System', 'StringSplitOptions', { kind: 'enum', enumValues: { None: 0, RemoveEmptyEntries: 1 } }),
		nt('System', 'MidpointRounding', { kind: 'enum', enumValues: { ToEven: 0, AwayFromZero: 1 } }),
		nt('System', 'ConsoleColor', {
			kind: 'enum',
			enumValues: { Black: 0, DarkBlue: 1, DarkGreen: 2, DarkCyan: 3, DarkRed: 4, DarkMagenta: 5, DarkYellow: 6, Gray: 7, DarkGray: 8, Blue: 9, Green: 10, Cyan: 11, Red: 12, Magenta: 13, Yellow: 14, White: 15 },
		}),
		nt('System', 'ConsoleKey', { kind: 'enum', enumValues: { Enter: 13, Escape: 27, Spacebar: 32 } }),
		nt('System', 'Environment+SpecialFolder', {
			kind: 'enum',
			enumValues: { Desktop: 0, Programs: 2, Personal: 5, MyDocuments: 5, Favorites: 6, DesktopDirectory: 16, ApplicationData: 26, LocalApplicationData: 28, CommonApplicationData: 35, Windows: 36, System: 37, ProgramFiles: 38, MyPictures: 39, CommonProgramFiles: 43 },
		}),
		nt('System', 'EnvironmentVariableTarget', { kind: 'enum', enumValues: { Process: 0, User: 1, Machine: 2 } }),
		nt('System', 'PlatformID', { kind: 'enum', enumValues: { Win32S: 0, Win32Windows: 1, Win32NT: 2, WinCE: 3, Unix: 4 } }),
		nt('System.Globalization', 'NumberStyles', { kind: 'enum', flagsEnum: true, enumValues: { None: 0, Integer: 7, HexNumber: 0x203, Number: 111, Float: 167, Any: 511, AllowHexSpecifier: 0x200 } }),
		nt('System.Globalization', 'CultureInfo', {
			interfaces: ['System.IFormatProvider'],
			lenient: true,
			methods: {
				'static get_InvariantCulture()': (rt) => rt.newObject(rt.type('System.Globalization.CultureInfo')),
				'static get_CurrentCulture()': (rt) => rt.newObject(rt.type('System.Globalization.CultureInfo')),
				'static get_CurrentUICulture()': (rt) => rt.newObject(rt.type('System.Globalization.CultureInfo')),
				'virtual get_Name()': () => 'en-US',
				'virtual ToString()': () => 'en-US',
			},
		}),
		nt('System.Text', 'Encoding', {
			lenient: true,
			methods: {
				'static get_UTF8()': (rt) => encodingObj(rt, 'utf-8'),
				'static get_ASCII()': (rt) => encodingObj(rt, 'ascii'),
				'static get_Unicode()': (rt) => encodingObj(rt, 'utf-16le'),
				'static get_Default()': (rt) => encodingObj(rt, 'windows-1252'),
				'static GetEncoding(int)': (rt, a) => encodingObj(rt, a[0] === 65001 ? 'utf-8' : a[0] === 1200 ? 'utf-16le' : 'windows-1252'),
				'virtual GetBytes(string)': (rt, a) => {
					const bytes = encode(a[0]?.h?.enc ?? 'utf-8', notNull(rt, a[1], 's'));
					const out = rt.newArray(rt.type('System.Byte'), bytes.length);
					(out.data as Uint8Array).set(bytes);
					return out;
				},
				'virtual GetString(byte[])': (rt, a) => decode(a[0]?.h?.enc ?? 'utf-8', (arr(rt, a[1], 'bytes').data as Uint8Array)),
				'virtual GetString(byte[],int,int)': (rt, a) => decode(a[0]?.h?.enc ?? 'utf-8', (arr(rt, a[1], 'bytes').data as Uint8Array).subarray(a[2], a[2] + a[3])),
				'virtual GetByteCount(string)': (_rt, a) => encode(a[0]?.h?.enc ?? 'utf-8', a[1] ?? '').length,
				'virtual get_WebName()': (_rt, a) => a[0]?.h?.enc ?? 'utf-8',
				'virtual get_EncodingName()': (_rt, a) => a[0]?.h?.enc ?? 'utf-8',
			},
		}),
		charEnumerator,
		stringBuilder,
		consoleDef,
		consoleKeyInfo,
		textWriter,
		nt('System.IO', 'TextReader', {
			abstract: true,
			methods: {
				'virtual ReadLine()': (rt, a) => (a[0].h?.console ? readLine(rt) : null),
				'virtual ReadToEnd()': () => '',
				'virtual Dispose()': () => undefined,
				'virtual Close()': () => undefined,
			},
		}),
		mathDef,
		convertDef,
		environmentDef,
		operatingSystem,
	];
}

function encodingObj(rt: ClrRuntime, enc: string): ManagedObject {
	const o = rt.newObject(rt.type('System.Text.Encoding'));
	o.h = { enc };
	return o;
}

export function encode(enc: string, s: string): Uint8Array {
	if (enc === 'utf-16le') {
		const out = new Uint8Array(s.length * 2);
		for (let i = 0; i < s.length; i++) {
			out[i * 2] = s.charCodeAt(i) & 0xff;
			out[i * 2 + 1] = s.charCodeAt(i) >> 8;
		}
		return out;
	}
	if (enc === 'utf-8') return new TextEncoder().encode(s);
	const out = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		out[i] = c < 0x100 ? c : 0x3f;
	}
	return out;
}

export function decode(enc: string, b: Uint8Array): string {
	if (enc === 'ascii') return Array.from(b, (c) => String.fromCharCode(c & 0x7f)).join('');
	if (enc === 'windows-1252') return new TextDecoder('windows-1252').decode(b);
	return new TextDecoder(enc).decode(b);
}
