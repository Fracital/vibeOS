// System.Object, ValueType, Enum, the primitive types, Type and the runtime handles,
// delegates, the exception hierarchy, Nullable<T> and IntPtr.

import type { ClrRuntime } from '../runtime';
import type { NativeImpl, NativeTypeDef, PrimCode, RuntimeType } from '../types';
import { Boxed, BoxRef, ManagedArray, ManagedObject, Ref, StructValue } from '../values';
import type { DelegateState } from '../values';
import { formatNumber, parseFloatStrict, parseIntStrict } from './format';
import { bool, managedEquals, notNull, nt, stringHash, structEquals, val } from './util';

function objectToString(rt: ClrRuntime, self: any): string {
	const v = self instanceof Ref ? self.get() : self;
	if (v instanceof Boxed) {
		if (v.type.prim) return formatNumber(v.v, v.type.prim, null);
		if (v.type.kind === 'enum') return rt.enumToString(v.type, v.v);
	}
	const t = rt.typeOf(v);
	return t ? t.fullName : '';
}

function hashCodeOf(rt: ClrRuntime, v: any): number {
	v = v instanceof Ref ? v.get() : v;
	if (v === null || v === undefined) return 0;
	if (typeof v === 'string') return stringHash(v);
	if (typeof v === 'number') return v | 0;
	if (typeof v === 'bigint') return Number(BigInt.asIntN(32, v ^ (v >> 32n)));
	if (v instanceof Boxed) return hashCodeOf(rt, v.v);
	if (v instanceof StructValue) {
		let h = 17;
		for (const f of v.f) h = (Math.imul(h, 31) + hashCodeOf(rt, f)) | 0;
		return h;
	}
	return rt.hashOf(v);
}

const objectDef = nt('System', 'Object', {
	base: null,
	methods: {
		'.ctor()': () => undefined,
		'virtual ToString()': (rt, a) => objectToString(rt, a[0]),
		'virtual Equals(object)': (rt, a) => {
			const x = a[0] instanceof Ref ? a[0].get() : a[0];
			const y = a[1];
			if (x instanceof Boxed && y instanceof Boxed) {
				if (x.type !== y.type) return 0;
				return bool(x.v instanceof StructValue ? structEquals(x.v, y.v) : x.v === y.v);
			}
			if (x instanceof StructValue && y instanceof Boxed) return bool(y.v instanceof StructValue && structEquals(x, y.v));
			return bool(x === y);
		},
		'virtual GetHashCode()': (rt, a) => hashCodeOf(rt, a[0]),
		'GetType()': (rt, a) => {
			const v = a[0] instanceof Ref ? a[0].get() : a[0];
			return rt.typeObjectOf(rt.typeOf(v)!);
		},
		'virtual Finalize()': () => undefined,
		'MemberwiseClone()': (rt, a) => {
			const v = a[0];
			if (v instanceof ManagedObject) {
				const c = new ManagedObject(v.type, v.f.map((x) => (x instanceof StructValue ? x.clone() : x)));
				c.h = v.h && typeof v.h === 'object' ? { ...v.h } : v.h;
				return c;
			}
			return v;
		},
		'static ReferenceEquals(object,object)': (_rt, a) => bool(a[0] === a[1]),
		'static Equals(object,object)': async (rt, a) => bool(await managedEquals(rt, a[0], a[1])),
	},
});

const valueTypeDef = nt('System', 'ValueType', {
	base: 'System.Object',
	abstract: true,
	methods: {
		'virtual Equals(object)': (_rt, a) => {
			const x = val(a[0]);
			const y = val(a[1]);
			if (x instanceof StructValue && y instanceof StructValue) return bool(structEquals(x, y));
			return bool(x === y);
		},
		'virtual GetHashCode()': (rt, a) => hashCodeOf(rt, a[0]),
		'virtual ToString()': (rt, a) => objectToString(rt, a[0]),
	},
});

function enumTypeOfThis(rt: ClrRuntime, self: any): RuntimeType {
	const v = self instanceof Ref ? self.get() : self;
	if (v instanceof Boxed) return v.type;
	if (self instanceof BoxRef && (self.b as any) instanceof Boxed) return (self.b as any).type;
	return rt.type('System.Int32');
}

const enumDef = nt('System', 'Enum', {
	base: 'System.ValueType',
	abstract: true,
	methods: {
		'virtual ToString()': (rt, a) => {
			const t = enumTypeOfThis(rt, a[0]);
			return t.kind === 'enum' ? rt.enumToString(t, val(a[0])) : String(val(a[0]));
		},
		'ToString(string)': (rt, a) => {
			const t = enumTypeOfThis(rt, a[0]);
			const f = (a[1] ?? 'G') as string;
			const v = val(a[0]);
			if (f === 'D' || f === 'd') return String(v);
			if (f === 'X' || f === 'x') return formatNumber(v, 'u4', 'X8');
			return rt.enumToString(t, v);
		},
		'HasFlag(System.Enum)': (_rt, a) => {
			const f = val(a[1]);
			const v = val(a[0]);
			if (typeof v === 'bigint') return bool((v & BigInt(f)) === BigInt(f));
			return bool((v & f) === f);
		},
		'virtual GetHashCode()': (_rt, a) => Number(val(a[0])) | 0,
		'static Parse(System.Type,string)': (rt, a) => enumParse(rt, a[0], a[1], false),
		'static Parse(System.Type,string,bool)': (rt, a) => enumParse(rt, a[0], a[1], !!a[2]),
		'static GetName(System.Type,object)': (rt, a) => rt.enumToString(a[0].h.type, val(a[1])),
		'static GetNames(System.Type)': (rt, a) => {
			const t = a[0].h.type as RuntimeType;
			t.ensureLoaded();
			return rt.arrayFrom(rt.tString, t.fields.filter((f) => f.isLiteral || f.constant !== undefined).map((f) => f.name));
		},
		'static GetValues(System.Type)': (rt, a) => {
			const t = a[0].h.type as RuntimeType;
			t.ensureLoaded();
			const vals = t.fields.filter((f) => f.isStatic && f.constant !== undefined).map((f) => f.constant);
			const out = rt.newArray(t, vals.length);
			vals.forEach((v, i) => ((out.data as any)[i] = v));
			return out;
		},
		'static IsDefined(System.Type,object)': (rt, a) => {
			const t = a[0].h.type as RuntimeType;
			t.ensureLoaded();
			const v = val(a[1]);
			// eslint-disable-next-line eqeqeq
			return bool(t.fields.some((f) => f.constant !== undefined && (typeof v === 'string' ? f.name === v : f.constant == v)));
		},
		'static ToObject(System.Type,int)': (rt, a) => rt.box(a[1], a[0].h.type),
	},
});

function enumParse(rt: ClrRuntime, typeObj: any, s: string | null, ignoreCase: boolean): any {
	const t = typeObj.h.type as RuntimeType;
	notNull(rt, s, 'value');
	t.ensureLoaded();
	let total = 0;
	for (const part of s!.split(',').map((x) => x.trim())) {
		if (/^-?\d+$/.test(part)) {
			total |= Number(part);
			continue;
		}
		const f = t.fields.find((x) => x.constant !== undefined && (ignoreCase ? x.name.toLowerCase() === part.toLowerCase() : x.name === part));
		if (!f) throw rt.exception('System.ArgumentException', `Requested value '${part}' was not found.`);
		total |= Number(f.constant);
	}
	return rt.box(total, t);
}

// shared members of the integral and floating point primitives
function primitive(name: string, prim: PrimCode, extra: Record<string, NativeImpl> = {}): NativeTypeDef {
	const isFloat = prim === 'r4' || prim === 'r8';
	const full = `System.${name}`;
	const parse = (rt: ClrRuntime, s: string | null): any => {
		notNull(rt, s, 's');
		if (prim === 'bool') {
			const t = s!.trim().toLowerCase();
			if (t === 'true') return 1;
			if (t === 'false') return 0;
			throw rt.exception('System.FormatException', 'String was not recognized as a valid Boolean.');
		}
		if (prim === 'char') {
			if (s!.length !== 1) throw rt.exception('System.FormatException', 'String must be exactly one character long.');
			return s!.charCodeAt(0);
		}
		if (isFloat) {
			const f = parseFloatStrict(s);
			if (f === null) throw rt.exception('System.FormatException', 'Input string was not in a correct format.');
			return prim === 'r4' ? Math.fround(f) : f;
		}
		const b = parseIntStrict(s);
		if (b === null) throw rt.exception('System.FormatException', 'Input string was not in a correct format.');
		const [lo, hi] = intRange(prim);
		if (b < lo || b > hi) throw rt.exception('System.OverflowException', `Value was either too large or too small for ${prim === 'i4' ? 'an Int32' : `a ${name}`}.`);
		if (prim === 'i8' || prim === 'u8') return BigInt.asIntN(64, b);
		return Number(b) | 0;
	};
	const methods: Record<string, NativeImpl> = {
		'virtual ToString()': (_rt, a) => formatNumber(val(a[0]), prim, null),
		'ToString(string)': (_rt, a) => formatNumber(val(a[0]), prim, a[1]),
		'ToString(System.IFormatProvider)': (_rt, a) => formatNumber(val(a[0]), prim, null),
		'ToString(string,System.IFormatProvider)': (_rt, a) => formatNumber(val(a[0]), prim, a[1]),
		'virtual Equals(object)': (_rt, a) => {
			const o = a[1];
			return bool(o instanceof Boxed && o.type.prim === prim && (o.v === val(a[0]) || (isFloat && Number.isNaN(o.v) && Number.isNaN(val(a[0])))));
		},
		[`Equals(${full})`]: (_rt, a) => bool(val(a[0]) === a[1] || (isFloat && Number.isNaN(a[1]) && Number.isNaN(val(a[0])))),
		'virtual GetHashCode()': (rt, a) => hashCodeOf(rt, val(a[0])),
		[`CompareTo(${full})`]: (_rt, a) => cmp(val(a[0]), a[1], prim),
		'CompareTo(object)': (rt, a) => {
			if (a[1] === null) return 1;
			if (!(a[1] instanceof Boxed) || a[1].type.prim !== prim) throw rt.exception('System.ArgumentException', `Object must be of type ${name}.`);
			return cmp(val(a[0]), a[1].v, prim);
		},
		'static Parse(string)': (rt, a) => parse(rt, a[0]),
		'static Parse(string,System.IFormatProvider)': (rt, a) => parse(rt, a[0]),
		'static Parse(string,System.Globalization.NumberStyles)': (rt, a) => {
			if (((a[1] as number) & 0x200) !== 0 && !isFloat) {
				const t = (a[0] as string).trim();
				if (!/^[0-9a-fA-F]+$/.test(t)) throw rt.exception('System.FormatException', 'Input string was not in a correct format.');
				const b = BigInt(`0x${t}`);
				return prim === 'i8' || prim === 'u8' ? BigInt.asIntN(64, b) : Number(BigInt.asIntN(32, b));
			}
			return parse(rt, a[0]);
		},
		[`static TryParse(string,${full}&)`]: (rt, a) => {
			try {
				(a[1] as Ref).set(parse(rt, a[0]));
				return 1;
			} catch {
				(a[1] as Ref).set(prim === 'i8' || prim === 'u8' ? 0n : 0);
				return 0;
			}
		},
		[`static TryParse(string,System.Globalization.NumberStyles,System.IFormatProvider,${full}&)`]: (rt, a) => {
			try {
				(a[3] as Ref).set(parse(rt, a[0]));
				return 1;
			} catch {
				(a[3] as Ref).set(prim === 'i8' || prim === 'u8' ? 0n : 0);
				return 0;
			}
		},
		...extra,
	};
	return nt('System', name, { kind: 'valuetype', prim, methods, interfaces: ['System.IComparable', 'System.IFormattable', 'System.IConvertible'] });
}

function intRange(p: PrimCode): [bigint, bigint] {
	switch (p) {
		case 'i1':
			return [-128n, 127n];
		case 'u1':
			return [0n, 255n];
		case 'i2':
			return [-32768n, 32767n];
		case 'u2':
		case 'char':
			return [0n, 65535n];
		case 'i4':
		case 'i':
			return [-2147483648n, 2147483647n];
		case 'u4':
		case 'u':
			return [0n, 4294967295n];
		case 'i8':
			return [-(2n ** 63n), 2n ** 63n - 1n];
		case 'u8':
			return [0n, 2n ** 64n - 1n];
		default:
			return [-(2n ** 63n), 2n ** 63n - 1n];
	}
}

function cmp(x: any, y: any, p: PrimCode): number {
	if (p === 'u4' || p === 'u') {
		x >>>= 0;
		y >>>= 0;
	}
	if (p === 'u8') {
		x = BigInt.asUintN(64, x);
		y = BigInt.asUintN(64, y);
	}
	if (Number.isNaN(x)) return Number.isNaN(y) ? 0 : -1;
	if (Number.isNaN(y)) return 1;
	return x < y ? -1 : x > y ? 1 : 0;
}

const charExtra: Record<string, NativeImpl> = {
	'static IsDigit(char)': (_rt, a) => bool(/\p{Nd}/u.test(String.fromCharCode(a[0]))),
	'static IsLetter(char)': (_rt, a) => bool(/\p{L}/u.test(String.fromCharCode(a[0]))),
	'static IsLetterOrDigit(char)': (_rt, a) => bool(/[\p{L}\p{Nd}]/u.test(String.fromCharCode(a[0]))),
	'static IsWhiteSpace(char)': (_rt, a) => bool(/\s/.test(String.fromCharCode(a[0]))),
	'static IsUpper(char)': (_rt, a) => bool(/\p{Lu}/u.test(String.fromCharCode(a[0]))),
	'static IsLower(char)': (_rt, a) => bool(/\p{Ll}/u.test(String.fromCharCode(a[0]))),
	'static IsPunctuation(char)': (_rt, a) => bool(/\p{P}/u.test(String.fromCharCode(a[0]))),
	'static IsControl(char)': (_rt, a) => bool(a[0] < 0x20 || (a[0] >= 0x7f && a[0] < 0xa0)),
	'static IsNumber(char)': (_rt, a) => bool(/\p{N}/u.test(String.fromCharCode(a[0]))),
	'static IsSymbol(char)': (_rt, a) => bool(/\p{S}/u.test(String.fromCharCode(a[0]))),
	'static IsSeparator(char)': (_rt, a) => bool(/\p{Z}/u.test(String.fromCharCode(a[0]))),
	'static IsDigit(string,int)': (_rt, a) => bool(/\p{Nd}/u.test(a[0][a[1]])),
	'static IsLetter(string,int)': (_rt, a) => bool(/\p{L}/u.test(a[0][a[1]])),
	'static IsWhiteSpace(string,int)': (_rt, a) => bool(/\s/.test(a[0][a[1]])),
	'static ToUpper(char)': (_rt, a) => String.fromCharCode(a[0]).toUpperCase().charCodeAt(0),
	'static ToLower(char)': (_rt, a) => String.fromCharCode(a[0]).toLowerCase().charCodeAt(0),
	'static ToUpperInvariant(char)': (_rt, a) => String.fromCharCode(a[0]).toUpperCase().charCodeAt(0),
	'static ToLowerInvariant(char)': (_rt, a) => String.fromCharCode(a[0]).toLowerCase().charCodeAt(0),
	'static ToString(char)': (_rt, a) => String.fromCharCode(a[0]),
	'static GetNumericValue(char)': (_rt, a) => {
		const c = String.fromCharCode(a[0]);
		return /[0-9]/.test(c) ? Number(c) : -1;
	},
	'static IsSurrogate(char)': (_rt, a) => bool(a[0] >= 0xd800 && a[0] <= 0xdfff),
	'static IsHighSurrogate(char)': (_rt, a) => bool(a[0] >= 0xd800 && a[0] <= 0xdbff),
	'static IsLowSurrogate(char)': (_rt, a) => bool(a[0] >= 0xdc00 && a[0] <= 0xdfff),
	'static ConvertFromUtf32(int)': (_rt, a) => String.fromCodePoint(a[0]),
};

const floatExtra = (single: boolean): Record<string, NativeImpl> => ({
	[`static IsNaN(${single ? 'float' : 'double'})`]: (_rt, a) => bool(Number.isNaN(a[0])),
	[`static IsInfinity(${single ? 'float' : 'double'})`]: (_rt, a) => bool(a[0] === Infinity || a[0] === -Infinity),
	[`static IsPositiveInfinity(${single ? 'float' : 'double'})`]: (_rt, a) => bool(a[0] === Infinity),
	[`static IsNegativeInfinity(${single ? 'float' : 'double'})`]: (_rt, a) => bool(a[0] === -Infinity),
});

const typeDef = nt('System', 'Type', {
	abstract: true,
	methods: {
		'static GetTypeFromHandle(System.RuntimeTypeHandle)': (rt, a) => {
			const h = val(a[0]) as StructValue;
			return h && h.h ? rt.typeObjectOf(h.h.type) : null;
		},
		'static GetType(string)': (rt, a) => {
			const t = rt.findType(String(a[0]).split(',')[0].trim());
			return t ? rt.typeObjectOf(t) : null;
		},
		'static GetType(string,bool)': (rt, a) => {
			const t = rt.findType(String(a[0]).split(',')[0].trim());
			if (!t && a[1]) throw rt.exception('System.TypeLoadException', `Could not load type '${a[0]}'.`);
			return t ? rt.typeObjectOf(t) : null;
		},
		'get_TypeHandle()': (rt, a) => {
			const s = rt.newStruct(rt.type('System.RuntimeTypeHandle'));
			s.h = { type: a[0].h.type };
			return s;
		},
		'virtual get_Name()': (_rt, a) => typeName(a[0].h.type),
		'virtual get_FullName()': (_rt, a) => a[0].h.type.fullName,
		'virtual get_Namespace()': (_rt, a) => a[0].h.type.namespace || null,
		'virtual get_AssemblyQualifiedName()': (_rt, a) => `${a[0].h.type.fullName}, ${a[0].h.type.assembly?.name ?? 'mscorlib'}`,
		'virtual get_BaseType()': (rt, a) => {
			const b = (a[0].h.type as RuntimeType).ensureLoaded().baseType;
			return b ? rt.typeObjectOf(b) : null;
		},
		'virtual get_IsValueType()': (_rt, a) => bool(a[0].h.type.isValueType),
		'virtual get_IsClass()': (_rt, a) => bool(!a[0].h.type.isValueType && !a[0].h.type.isInterface),
		'virtual get_IsInterface()': (_rt, a) => bool(a[0].h.type.isInterface),
		'virtual get_IsEnum()': (_rt, a) => bool(a[0].h.type.kind === 'enum'),
		'virtual get_IsArray()': (_rt, a) => bool(a[0].h.type.kind === 'array'),
		'virtual get_IsPrimitive()': (_rt, a) => bool(!!a[0].h.type.prim && a[0].h.type.kind !== 'enum'),
		'virtual get_IsGenericType()': (_rt, a) => bool(a[0].h.type.genericParamCount > 0),
		'virtual get_IsAbstract()': (_rt, a) => bool((a[0].h.type.flags & 0x80) !== 0),
		'virtual get_IsSealed()': (_rt, a) => bool((a[0].h.type.flags & 0x100) !== 0),
		'virtual GetElementType()': (rt, a) => (a[0].h.type.elem ? rt.typeObjectOf(a[0].h.type.elem) : null),
		'virtual GetGenericArguments()': (rt, a) => rt.arrayFrom(rt.type('System.Type'), a[0].h.type.typeArgs.map((t: RuntimeType) => rt.typeObjectOf(t))),
		'virtual GetGenericTypeDefinition()': (rt, a) => rt.typeObjectOf(a[0].h.type.genericDef ?? a[0].h.type),
		'virtual IsAssignableFrom(System.Type)': (rt, a) => bool(!!a[1] && rt.isAssignable(a[1].h.type, a[0].h.type)),
		'virtual IsInstanceOfType(object)': (rt, a) => bool(rt.isInstance(a[1], a[0].h.type)),
		'virtual IsSubclassOf(System.Type)': (_rt, a) => bool((a[0].h.type as RuntimeType).isSubclassOf(a[1].h.type)),
		'virtual GetEnumUnderlyingType()': (rt, a) => rt.typeObjectOf(a[0].h.type.enumUnderlying ?? rt.tInt32),
		'virtual ToString()': (_rt, a) => a[0].h.type.fullName,
		'virtual GetHashCode()': (_rt, a) => a[0].h.type.id,
		'virtual Equals(object)': (_rt, a) => bool(a[0] === a[1]),
		'static op_Equality(System.Type,System.Type)': (_rt, a) => bool(a[0] === a[1]),
		'static op_Inequality(System.Type,System.Type)': (_rt, a) => bool(a[0] !== a[1]),
		'get_Assembly()': (rt, a) => assemblyObject(rt, a[0].h.type),
		'get_Module()': (rt, a) => assemblyObject(rt, a[0].h.type),
	},
});

function typeName(t: RuntimeType): string {
	if (t.kind === 'array') return `${typeName(t.elem!)}[]`;
	return t.name;
}

export function assemblyObject(rt: ClrRuntime, t: RuntimeType | null): ManagedObject {
	const asm = t?.assembly ?? rt.nativeAssembly;
	const cache = asm as any;
	if (!cache.managedObject) {
		const o = rt.newObject(rt.type('System.Reflection.Assembly'));
		o.h = { asm };
		cache.managedObject = o;
	}
	return cache.managedObject;
}

function handle(name: string, key: string): NativeTypeDef {
	return nt('System', name, {
		kind: 'valuetype',
		methods: {
			'get_Value()': (_rt, a) => {
				const h = val(a[0]) as StructValue;
				return h.h ? (h.h[key]?.id ?? 0) : 0;
			},
			'virtual Equals(object)': (_rt, a) => bool(val(a[1]) instanceof StructValue && (val(a[1]) as StructValue).h?.[key] === (val(a[0]) as StructValue).h?.[key]),
		},
	});
}

// System.Delegate / MulticastDelegate: the runtime keeps target and method in host state
const delegateMethods: Record<string, NativeImpl> = {
	'static Combine(System.Delegate,System.Delegate)': (rt, a) => rt.combineDelegates(a[0], a[1]),
	'static Combine(System.Delegate[])': (rt, a) => {
		let r: ManagedObject | null = null;
		for (const d of Array.from((a[0] as ManagedArray).data as any[])) r = rt.combineDelegates(r, d);
		return r;
	},
	'static Remove(System.Delegate,System.Delegate)': (rt, a) => rt.removeDelegate(a[0], a[1]),
	'static RemoveAll(System.Delegate,System.Delegate)': (rt, a) => {
		let cur = a[0];
		for (;;) {
			const next = rt.removeDelegate(cur, a[1]);
			if (next === cur) return cur;
			cur = next;
		}
	},
	'DynamicInvoke(object[])': (rt, a) => rt.invokeDelegate(a[0], a[1] ? Array.from((a[1] as ManagedArray).data as any[]) : []),
	'get_Target()': (_rt, a) => (a[0].h as DelegateState).target,
	'get_Method()': (rt, a) => {
		const o = rt.newObject(rt.type('System.Reflection.MethodInfo'));
		o.h = { method: (a[0].h as DelegateState).method };
		return o;
	},
	'virtual GetInvocationList()': (rt, a) => {
		const list = rt.delegateEntries(a[0]).map((e) => rt.makeDelegate(a[0].type, e.target, e.method));
		return rt.arrayFrom(rt.type('System.Delegate'), list);
	},
	'virtual Equals(object)': (rt, a) => {
		const x = rt.delegateEntries(a[0]);
		const y = a[1] instanceof ManagedObject && a[1].h && 'method' in a[1].h ? rt.delegateEntries(a[1]) : [];
		return bool(x.length === y.length && x.every((e, i) => e.target === y[i].target && e.method.def === y[i].method.def));
	},
	'virtual GetHashCode()': (rt, a) => rt.hashOf((a[0].h as DelegateState).method),
	'static op_Equality(System.Delegate,System.Delegate)': (rt, a) => {
		if (a[0] === a[1]) return 1;
		if (!a[0] || !a[1]) return 0;
		const x = rt.delegateEntries(a[0]);
		const y = rt.delegateEntries(a[1]);
		return bool(x.length === y.length && x.every((e, i) => e.target === y[i].target && e.method.def === y[i].method.def));
	},
	'static op_Inequality(System.Delegate,System.Delegate)': (rt, a) => {
		if (a[0] === a[1]) return 0;
		if (!a[0] || !a[1]) return 1;
		const x = rt.delegateEntries(a[0]);
		const y = rt.delegateEntries(a[1]);
		return bool(!(x.length === y.length && x.every((e, i) => e.target === y[i].target && e.method.def === y[i].method.def)));
	},
	'static CreateDelegate(System.Type,object,string)': (rt, a) => {
		const t = a[0].h.type as RuntimeType;
		const target = a[1];
		const m = rt.findVirtualByName(rt.typeOf(target)!, a[2], -1) ?? rt.typeOf(target)!.findMethods(a[2])[0];
		if (!m) throw rt.exception('System.ArgumentException', 'Error binding to target method.');
		return rt.makeDelegate(t, target, m);
	},
};

// exception hierarchy: [name, base, default message, hresult]
const EXCEPTIONS: Array<[string, string, string | null]> = [
	['System.SystemException', 'System.Exception', 'System error.'],
	['System.ApplicationException', 'System.Exception', 'Error in the application.'],
	['System.ArgumentException', 'System.SystemException', 'Value does not fall within the expected range.'],
	['System.ArgumentNullException', 'System.ArgumentException', 'Value cannot be null.'],
	['System.ArgumentOutOfRangeException', 'System.ArgumentException', 'Specified argument was out of the range of valid values.'],
	['System.ArithmeticException', 'System.SystemException', 'Overflow or underflow in the arithmetic operation.'],
	['System.DivideByZeroException', 'System.ArithmeticException', 'Attempted to divide by zero.'],
	['System.OverflowException', 'System.ArithmeticException', 'Arithmetic operation resulted in an overflow.'],
	['System.NotFiniteNumberException', 'System.ArithmeticException', 'Number encountered was not a finite quantity.'],
	['System.FormatException', 'System.SystemException', 'One of the identified items was in an invalid format.'],
	['System.IndexOutOfRangeException', 'System.SystemException', 'Index was outside the bounds of the array.'],
	['System.InvalidCastException', 'System.SystemException', 'Specified cast is not valid.'],
	['System.InvalidOperationException', 'System.SystemException', 'Operation is not valid due to the current state of the object.'],
	['System.ObjectDisposedException', 'System.InvalidOperationException', 'Cannot access a disposed object.'],
	['System.NotSupportedException', 'System.SystemException', 'Specified method is not supported.'],
	['System.PlatformNotSupportedException', 'System.NotSupportedException', 'Operation is not supported on this platform.'],
	['System.NotImplementedException', 'System.SystemException', 'The method or operation is not implemented.'],
	['System.NullReferenceException', 'System.SystemException', 'Object reference not set to an instance of an object.'],
	['System.OutOfMemoryException', 'System.SystemException', 'Insufficient memory to continue the execution of the program.'],
	['System.StackOverflowException', 'System.SystemException', 'Operation caused a stack overflow.'],
	['System.ArrayTypeMismatchException', 'System.SystemException', 'Attempted to access an element as a type incompatible with the array.'],
	['System.RankException', 'System.SystemException', 'Attempted to operate on an array with the incorrect number of dimensions.'],
	['System.TypeLoadException', 'System.SystemException', 'Failure has occurred while loading a type.'],
	['System.TypeInitializationException', 'System.SystemException', null],
	['System.MissingMemberException', 'System.MemberAccessException', 'Attempted to access a missing member.'],
	['System.MemberAccessException', 'System.SystemException', 'Cannot access member.'],
	['System.MissingMethodException', 'System.MissingMemberException', 'Attempted to access a missing method.'],
	['System.MissingFieldException', 'System.MissingMemberException', 'Attempted to access a non-existing field.'],
	['System.EntryPointNotFoundException', 'System.TypeLoadException', 'Entry point was not found.'],
	['System.DllNotFoundException', 'System.TypeLoadException', 'Dll was not found.'],
	['System.BadImageFormatException', 'System.SystemException', 'Format of the executable (.exe) or library (.dll) is invalid.'],
	['System.InvalidProgramException', 'System.SystemException', 'Common Language Runtime detected an invalid program.'],
	['System.ExecutionEngineException', 'System.SystemException', 'Internal error in the runtime.'],
	['System.TimeoutException', 'System.SystemException', 'The operation has timed out.'],
	['System.UnauthorizedAccessException', 'System.SystemException', 'Attempted to perform an unauthorized operation.'],
	['System.OperationCanceledException', 'System.SystemException', 'The operation was canceled.'],
	['System.AccessViolationException', 'System.SystemException', 'Attempted to read or write protected memory.'],
	['System.Collections.Generic.KeyNotFoundException', 'System.SystemException', 'The given key was not present in the dictionary.'],
	['System.IO.IOException', 'System.SystemException', 'I/O error occurred.'],
	['System.IO.FileNotFoundException', 'System.IO.IOException', 'Unable to find the specified file.'],
	['System.IO.DirectoryNotFoundException', 'System.IO.IOException', 'Attempted to access a path that is not on the disk.'],
	['System.IO.EndOfStreamException', 'System.IO.IOException', 'Attempted to read past the end of the stream.'],
	['System.IO.PathTooLongException', 'System.IO.IOException', 'The specified path, file name, or both are too long.'],
	['System.Threading.ThreadAbortException', 'System.SystemException', 'Thread was being aborted.'],
	['System.Threading.ThreadInterruptedException', 'System.SystemException', 'Thread was interrupted from a waiting state.'],
	['System.Threading.SynchronizationLockException', 'System.SystemException', 'Object synchronization method was called from an unsynchronized block of code.'],
	['System.ComponentModel.Win32Exception', 'System.Runtime.InteropServices.ExternalException', 'The operation completed successfully'],
	['System.Runtime.InteropServices.ExternalException', 'System.SystemException', 'External component has thrown an exception.'],
	['System.Runtime.InteropServices.COMException', 'System.Runtime.InteropServices.ExternalException', 'Error HRESULT E_FAIL has been returned from a call to a COM component.'],
	['System.Security.SecurityException', 'System.SystemException', 'Security error.'],
	['System.AggregateException', 'System.Exception', 'One or more errors occurred.'],
];

async function exceptionToString(rt: ClrRuntime, ex: ManagedObject): Promise<string> {
	const msg = (await rt.callVirtual(ex, 'get_Message')) as string | null;
	let s = ex.type.fullName;
	if (msg) s += `: ${msg}`;
	const st = rt.exState(ex);
	if (st.inner) {
		const inner = await rt.callVirtual(st.inner, 'ToString');
		s += ` ---> ${inner}\r\n   --- End of inner exception stack trace ---`;
	}
	if (st.stackTrace) s += `\r\n${st.stackTrace}`;
	return s;
}

const exceptionDef = nt('System', 'Exception', {
	interfaces: ['System.Runtime.Serialization.ISerializable'],
	methods: {
		'.ctor()': (rt, a) => void rt.exState(a[0]),
		'.ctor(string)': (rt, a) => {
			rt.exState(a[0]).message = a[1];
		},
		'.ctor(string,System.Exception)': (rt, a) => {
			const h = rt.exState(a[0]);
			h.message = a[1];
			h.inner = a[2];
		},
		'virtual get_Message()': (rt, a) => rt.exceptionMessage(a[0]),
		'get_InnerException()': (rt, a) => rt.exState(a[0]).inner,
		'virtual get_StackTrace()': (rt, a) => rt.exState(a[0]).stackTrace,
		'virtual get_Source()': (rt, a) => a[0].type.assembly?.name ?? 'mscorlib',
		'virtual set_Source(string)': () => undefined,
		'get_HResult()': (rt, a) => rt.exState(a[0]).hresult,
		'set_HResult(int)': (rt, a) => {
			rt.exState(a[0]).hresult = a[1];
		},
		'virtual get_Data()': (rt, a) => {
			const h = rt.exState(a[0]);
			if (!h.data) h.data = rt.newObject(rt.type('System.Collections.Hashtable'));
			return h.data;
		},
		'virtual get_HelpLink()': () => null,
		'virtual set_HelpLink(string)': () => undefined,
		'get_TargetSite()': () => null,
		'virtual GetBaseException()': (rt, a) => {
			let e = a[0];
			while (rt.exState(e).inner) e = rt.exState(e).inner;
			return e;
		},
		'virtual ToString()': (rt, a) => exceptionToString(rt, a[0]),
		'GetType()': (rt, a) => rt.typeObjectOf(a[0].type),
	},
});

function exceptionDefs(): NativeTypeDef[] {
	const out: NativeTypeDef[] = [exceptionDef];
	for (const [full, base, defMsg] of EXCEPTIONS) {
		const dot = full.lastIndexOf('.');
		const methods: Record<string, NativeImpl> = {
			'.ctor()': (rt, a) => {
				const h = rt.exState(a[0]);
				if (defMsg !== null && h.message === null) h.message = defMsg;
			},
			'.ctor(string)': (rt, a) => {
				rt.exState(a[0]).message = a[1];
			},
			'.ctor(string,System.Exception)': (rt, a) => {
				const h = rt.exState(a[0]);
				h.message = a[1];
				h.inner = a[2];
			},
		};
		if (full === 'System.ArgumentNullException' || full === 'System.ArgumentOutOfRangeException' || full === 'System.ArgumentException') {
			const paramCtor: NativeImpl = (rt, a) => {
				const h = rt.exState(a[0]);
				if (full === 'System.ArgumentException') {
					h.message = a[1];
					h.paramName = a[2] ?? null;
				} else {
					h.paramName = a[1];
					h.message = a.length > 2 ? a[2] : defMsg;
				}
			};
			methods['.ctor(string,string)'] = paramCtor;
			if (full !== 'System.ArgumentException') methods['.ctor(string)'] = (rt, a) => {
				const h = rt.exState(a[0]);
				h.paramName = a[1];
				h.message = defMsg;
			};
			methods['virtual get_ParamName()'] = (rt, a) => rt.exState(a[0]).paramName ?? null;
			methods['virtual get_Message()'] = (rt, a) => {
				const h = rt.exState(a[0]);
				const base = h.message ?? defMsg ?? '';
				return h.paramName ? `${base}\r\nParameter name: ${h.paramName}` : base;
			};
			if (full === 'System.ArgumentOutOfRangeException') {
				methods['.ctor(string,object,string)'] = (rt, a) => {
					const h = rt.exState(a[0]);
					h.paramName = a[1];
					h.message = a[3];
				};
			}
		}
		if (full === 'System.ObjectDisposedException') {
			methods['.ctor(string)'] = (rt, a) => {
				const h = rt.exState(a[0]);
				h.message = `Cannot access a disposed object.\r\nObject name: '${a[1]}'.`;
			};
		}
		if (full === 'System.IO.FileNotFoundException') {
			methods['.ctor(string,string)'] = (rt, a) => {
				const h = rt.exState(a[0]);
				h.message = a[1];
				(h as any).fileName = a[2];
			};
			methods['get_FileName()'] = (rt, a) => (rt.exState(a[0]) as any).fileName ?? null;
		}
		if (full === 'System.ComponentModel.Win32Exception') {
			methods['.ctor(int)'] = (rt, a) => {
				const h = rt.exState(a[0]);
				h.message = `Win32 error ${a[1]}`;
				(h as any).nativeErrorCode = a[1];
			};
			methods['get_NativeErrorCode()'] = (rt, a) => (rt.exState(a[0]) as any).nativeErrorCode ?? 0;
		}
		out.push(nt(full.slice(0, dot), full.slice(dot + 1), { base, methods }));
	}
	return out;
}

const nullableDef = nt('System', 'Nullable`1', {
	kind: 'valuetype',
	generic: 1,
	fields: [
		['hasValue', 'bool'],
		['value', '!0'],
	],
	methods: {
		'.ctor(!0)': (_rt, a) => {
			const s = val(a[0]) as StructValue;
			s.f[0] = 1;
			s.f[1] = a[1] instanceof StructValue ? a[1].clone() : a[1];
		},
		'get_HasValue()': (_rt, a) => (val(a[0]) as StructValue).f[0],
		'get_Value()': (rt, a) => {
			const s = val(a[0]) as StructValue;
			if (!s.f[0]) throw rt.exception('System.InvalidOperationException', 'Nullable object must have a value.');
			return s.f[1];
		},
		'GetValueOrDefault()': (rt, a, m) => {
			const s = val(a[0]) as StructValue;
			return s.f[0] ? s.f[1] : rt.defaultValue(m.declType.typeArgs[0]);
		},
		'GetValueOrDefault(!0)': (_rt, a) => {
			const s = val(a[0]) as StructValue;
			return s.f[0] ? s.f[1] : a[1];
		},
		'virtual ToString()': async (rt, a, m) => {
			const s = val(a[0]) as StructValue;
			return s.f[0] ? rt.toStr(s.f[1], m.declType.typeArgs[0]) : '';
		},
		'virtual Equals(object)': async (rt, a) => {
			const s = val(a[0]) as StructValue;
			if (!s.f[0]) return bool(a[1] === null);
			return bool(await managedEquals(rt, rt.box(s.f[1], s.type.typeArgs[0]), a[1]));
		},
		'virtual GetHashCode()': (rt, a) => {
			const s = val(a[0]) as StructValue;
			return s.f[0] ? hashCodeOf(rt, s.f[1]) : 0;
		},
		'static op_Implicit(!0)': (rt, a, m) => {
			const s = rt.newStruct(m.declType);
			s.f[0] = 1;
			s.f[1] = a[0];
			return s;
		},
		'static op_Explicit(System.Nullable`1<!0>)': (rt, a) => {
			const s = a[0] as StructValue;
			if (!s.f[0]) throw rt.exception('System.InvalidOperationException', 'Nullable object must have a value.');
			return s.f[1];
		},
	},
});

const intPtrMethods = (unsigned: boolean): Record<string, NativeImpl> => {
	const self = unsigned ? 'UIntPtr' : 'IntPtr';
	return {
		'.ctor(int)': (_rt, a) => (a[0] as Ref).set(a[1] | 0),
		'.ctor(long)': (_rt, a) => (a[0] as Ref).set(Number(BigInt.asIntN(32, a[1]))),
		'ToInt32()': (_rt, a) => val(a[0]) | 0,
		'ToInt64()': (_rt, a) => BigInt(unsigned ? val(a[0]) >>> 0 : val(a[0]) | 0),
		'ToUInt32()': (_rt, a) => val(a[0]) | 0,
		'ToPointer()': (_rt, a) => val(a[0]),
		'virtual ToString()': (_rt, a) => String(unsigned ? val(a[0]) >>> 0 : val(a[0]) | 0),
		'ToString(string)': (_rt, a) => formatNumber(val(a[0]), unsigned ? 'u4' : 'i4', a[1]),
		'virtual Equals(object)': (_rt, a) => bool(a[1] instanceof Boxed && a[1].v === val(a[0])),
		'virtual GetHashCode()': (_rt, a) => val(a[0]) | 0,
		'static get_Size()': () => 4,
		[`static op_Explicit(int)`]: (_rt, a) => a[0] | 0,
		[`static op_Explicit(long)`]: (_rt, a) => Number(BigInt.asIntN(32, a[0])),
		[`static op_Explicit(uint)`]: (_rt, a) => a[0] | 0,
		[`static op_Explicit(ulong)`]: (_rt, a) => Number(BigInt.asIntN(32, a[0])),
		[`static op_Explicit(void*)`]: (_rt, a) => a[0],
		[`static op_Explicit(System.${self})`]: (_rt, a) => a[0],
		[`static op_Equality(System.${self},System.${self})`]: (_rt, a) => bool((a[0] | 0) === (a[1] | 0)),
		[`static op_Inequality(System.${self},System.${self})`]: (_rt, a) => bool((a[0] | 0) !== (a[1] | 0)),
		[`static op_Addition(System.${self},int)`]: (_rt, a) => (a[0] + a[1]) | 0,
		[`static op_Subtraction(System.${self},int)`]: (_rt, a) => (a[0] - a[1]) | 0,
		[`static Add(System.${self},int)`]: (_rt, a) => (a[0] + a[1]) | 0,
	};
};

const attributeDef = nt('System', 'Attribute', { abstract: true, methods: { '.ctor()': () => undefined } });

function attr(ns: string, name: string): NativeTypeDef {
	return nt(ns, name, { base: 'System.Attribute', lenient: true, methods: { '.ctor()': () => undefined, '.ctor(...)': () => undefined } });
}

export function coreTypes(): NativeTypeDef[] {
	return [
		objectDef,
		valueTypeDef,
		enumDef,
		nt('System', 'Void', { kind: 'valuetype' }),
		primitive('Boolean', 'bool', {
			'virtual ToString()': (_rt, a) => (val(a[0]) ? 'True' : 'False'),
		}),
		primitive('Char', 'char', charExtra),
		primitive('SByte', 'i1'),
		primitive('Byte', 'u1'),
		primitive('Int16', 'i2'),
		primitive('UInt16', 'u2'),
		primitive('Int32', 'i4'),
		primitive('UInt32', 'u4'),
		primitive('Int64', 'i8'),
		primitive('UInt64', 'u8'),
		primitive('Single', 'r4', floatExtra(true)),
		primitive('Double', 'r8', floatExtra(false)),
		nt('System', 'IntPtr', { kind: 'valuetype', prim: 'i', methods: intPtrMethods(false), fields: [['Zero', 'IntPtr', true, 0]] }),
		nt('System', 'UIntPtr', { kind: 'valuetype', prim: 'u', methods: intPtrMethods(true), fields: [['Zero', 'UIntPtr', true, 0]] }),
		nt('System', 'TypedReference', { kind: 'valuetype' }),
		typeDef,
		nt('System', 'RuntimeType', { base: 'System.Type' }),
		nt('System.Reflection', 'MemberInfo', { abstract: true, lenient: true }),
		nt('System.Reflection', 'MethodBase', { base: 'System.Reflection.MemberInfo', lenient: true }),
		nt('System.Reflection', 'MethodInfo', {
			base: 'System.Reflection.MethodBase',
			lenient: true,
			methods: {
				'virtual get_Name()': (_rt, a) => a[0].h.method.name,
				'virtual ToString()': (_rt, a) => a[0].h.method.name,
			},
		}),
		nt('System.Reflection', 'Assembly', {
			lenient: true,
			methods: {
				'static GetExecutingAssembly()': (rt) => assemblyObject(rt, rt.interp.currentThread.frames.at(-1)?.m.declType ?? null),
				'static GetEntryAssembly()': (rt) => {
					const asm = [...rt.assemblies.values()][0];
					return asm ? assemblyObject(rt, asm.typeDefs.get(1) ?? rt.typeDef(asm, 1)) : null;
				},
				'static GetCallingAssembly()': (rt) => assemblyObject(rt, rt.interp.currentThread.frames.at(-2)?.m.declType ?? null),
				'virtual get_Location()': (rt, a) => a[0].h.asm.location || rt.baseDirectory + a[0].h.asm.name + '.exe',
				'virtual get_FullName()': (_rt, a) => `${a[0].h.asm.name}, Version=${a[0].h.asm.version.join('.')}, Culture=neutral, PublicKeyToken=null`,
				'virtual GetName()': (rt, a) => {
					const o = rt.newObject(rt.type('System.Reflection.AssemblyName'));
					o.h = { asm: a[0].h.asm };
					return o;
				},
				'virtual ToString()': (_rt, a) => `${a[0].h.asm.name}, Version=${a[0].h.asm.version.join('.')}, Culture=neutral, PublicKeyToken=null`,
			},
		}),
		nt('System.Reflection', 'AssemblyName', {
			lenient: true,
			methods: {
				'get_Name()': (_rt, a) => a[0].h.asm.name,
				'get_Version()': (rt, a) => {
					const v = rt.newObject(rt.type('System.Version'));
					v.h = { parts: a[0].h.asm.version.slice() };
					return v;
				},
			},
		}),
		nt('System', 'Version', {
			methods: {
				'.ctor(int,int)': (_rt, a) => void (a[0].h = { parts: [a[1], a[2], -1, -1] }),
				'.ctor(int,int,int)': (_rt, a) => void (a[0].h = { parts: [a[1], a[2], a[3], -1] }),
				'.ctor(int,int,int,int)': (_rt, a) => void (a[0].h = { parts: [a[1], a[2], a[3], a[4]] }),
				'.ctor(string)': (_rt, a) => void (a[0].h = { parts: String(a[1]).split('.').map(Number).concat([-1, -1]).slice(0, 4) }),
				'get_Major()': (_rt, a) => a[0].h.parts[0],
				'get_Minor()': (_rt, a) => a[0].h.parts[1],
				'get_Build()': (_rt, a) => a[0].h.parts[2],
				'get_Revision()': (_rt, a) => a[0].h.parts[3],
				'virtual ToString()': (_rt, a) => (a[0].h.parts as number[]).filter((p) => p >= 0).join('.'),
			},
		}),
		handle('RuntimeTypeHandle', 'type'),
		handle('RuntimeFieldHandle', 'field'),
		handle('RuntimeMethodHandle', 'method'),
		nt('System', 'Delegate', { abstract: true, methods: delegateMethods }),
		nt('System', 'MulticastDelegate', { base: 'System.Delegate', abstract: true }),
		...exceptionDefs(),
		nullableDef,
		attributeDef,
		attr('System', 'FlagsAttribute'),
		attr('System', 'SerializableAttribute'),
		attr('System', 'STAThreadAttribute'),
		attr('System', 'MTAThreadAttribute'),
		attr('System', 'ObsoleteAttribute'),
		attr('System', 'AttributeUsageAttribute'),
		attr('System', 'ParamArrayAttribute'),
		attr('System', 'CLSCompliantAttribute'),
		attr('System.Diagnostics', 'DebuggerStepThroughAttribute'),
		attr('System.Diagnostics', 'DebuggableAttribute'),
		attr('System.Diagnostics', 'DebuggerBrowsableAttribute'),
		attr('System.Diagnostics', 'DebuggerHiddenAttribute'),
		attr('System.Diagnostics', 'DebuggerDisplayAttribute'),
		attr('System.Diagnostics', 'ConditionalAttribute'),
		attr('System.Runtime.CompilerServices', 'CompilerGeneratedAttribute'),
		attr('System.Runtime.CompilerServices', 'CompilationRelaxationsAttribute'),
		attr('System.Runtime.CompilerServices', 'RuntimeCompatibilityAttribute'),
		attr('System.Runtime.CompilerServices', 'ExtensionAttribute'),
		attr('System.Runtime.CompilerServices', 'IteratorStateMachineAttribute'),
		attr('System.Runtime.CompilerServices', 'AsyncStateMachineAttribute'),
		attr('System.Runtime.InteropServices', 'DllImportAttribute'),
		attr('System.Runtime.InteropServices', 'StructLayoutAttribute'),
		attr('System.Runtime.InteropServices', 'MarshalAsAttribute'),
		attr('System.Runtime.InteropServices', 'ComVisibleAttribute'),
		attr('System.Runtime.InteropServices', 'GuidAttribute'),
		attr('System.Runtime.Versioning', 'TargetFrameworkAttribute'),
		attr('System.Reflection', 'AssemblyTitleAttribute'),
		attr('System.Reflection', 'AssemblyDescriptionAttribute'),
		attr('System.Reflection', 'AssemblyConfigurationAttribute'),
		attr('System.Reflection', 'AssemblyCompanyAttribute'),
		attr('System.Reflection', 'AssemblyProductAttribute'),
		attr('System.Reflection', 'AssemblyCopyrightAttribute'),
		attr('System.Reflection', 'AssemblyTrademarkAttribute'),
		attr('System.Reflection', 'AssemblyCultureAttribute'),
		attr('System.Reflection', 'AssemblyVersionAttribute'),
		attr('System.Reflection', 'AssemblyFileVersionAttribute'),
		attr('System.Reflection', 'DefaultMemberAttribute'),
		nt('System', 'IDisposable', { kind: 'interface', methods: { 'virtual Dispose()': () => undefined } }),
		nt('System', 'ICloneable', { kind: 'interface' }),
		nt('System', 'IComparable', { kind: 'interface' }),
		nt('System', 'IComparable`1', { kind: 'interface', generic: 1 }),
		nt('System', 'IEquatable`1', { kind: 'interface', generic: 1 }),
		nt('System', 'IFormattable', { kind: 'interface' }),
		nt('System', 'IConvertible', { kind: 'interface' }),
		nt('System', 'IFormatProvider', { kind: 'interface' }),
		nt('System', 'IServiceProvider', { kind: 'interface' }),
		nt('System.Runtime.Serialization', 'ISerializable', { kind: 'interface' }),
		nt('System', 'EventArgs', {
			methods: { '.ctor()': () => undefined },
			fields: [['Empty', 'System.EventArgs', true, (rt: ClrRuntime) => rt.newObject(rt.type('System.EventArgs'))]],
		}),
		nt('System', 'EventHandler', { delegate: true }),
		nt('System', 'EventHandler`1', { delegate: true, generic: 1 }),
		nt('System', 'Action', { delegate: true }),
		...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => nt('System', `Action\`${n}`, { delegate: true, generic: n })),
		...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => nt('System', `Func\`${n}`, { delegate: true, generic: n })),
		nt('System', 'Predicate`1', { delegate: true, generic: 1 }),
		nt('System', 'Comparison`1', { delegate: true, generic: 1 }),
		nt('System', 'Converter`2', { delegate: true, generic: 2 }),
		nt('System', 'AsyncCallback', { delegate: true }),
		nt('System', 'IAsyncResult', { kind: 'interface' }),
		nt('System', 'UnhandledExceptionEventHandler', { delegate: true }),
		nt('System', 'UnhandledExceptionEventArgs', {
			base: 'System.EventArgs',
			methods: {
				'get_ExceptionObject()': (_rt, a) => a[0].h?.ex ?? null,
				'get_IsTerminating()': () => 1,
			},
		}),
	];
}

export { hashCodeOf, objectToString };
