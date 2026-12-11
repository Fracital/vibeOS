// ClrRuntime: assembly loading, type resolution, generic instantiation, member binding,
// virtual and interface dispatch, and the helpers the interpreter and the TypeScript BCL
// share (boxing, defaults, exceptions, delegates, string conversion).

import {
	BlobReader,
	ET,
	Metadata,
	TABLE,
	imageFromFile,
	readFieldSig,
	readMethodSig,
	readMethodSpecSig,
	readTypeSig,
	tokenRid,
	tokenTable,
} from './metadata';
import type { MethodSig, PeImageView, TypeSig } from './metadata';
import { RuntimeAssembly, RuntimeField, RuntimeMethod, RuntimeType } from './types';
import type { NativeImpl, NativeTypeDef, PrimCode, TypeKind } from './types';
import { Boxed, BoxRef, ManagedArray, ManagedException, ManagedObject, Ref, StructValue } from './values';
import type { ArrayStore, DelegateState } from './values';
import { Interpreter } from './interp';
import type { ClrThread } from './interp';

export interface GenericContext {
	typeArgs: RuntimeType[];
	methodArgs: RuntimeType[];
}

const NO_CTX: GenericContext = { typeArgs: [], methodArgs: [] };

export interface ClrHostServices {
	// write to the process stdout / stderr (UTF-16 text)
	write(stream: 1 | 2, text: string): Promise<void> | void;
	log?(msg: string): void;
}

const PRIM_NAMES: Record<number, string> = {
	[ET.VOID]: 'System.Void',
	[ET.BOOLEAN]: 'System.Boolean',
	[ET.CHAR]: 'System.Char',
	[ET.I1]: 'System.SByte',
	[ET.U1]: 'System.Byte',
	[ET.I2]: 'System.Int16',
	[ET.U2]: 'System.UInt16',
	[ET.I4]: 'System.Int32',
	[ET.U4]: 'System.UInt32',
	[ET.I8]: 'System.Int64',
	[ET.U8]: 'System.UInt64',
	[ET.R4]: 'System.Single',
	[ET.R8]: 'System.Double',
	[ET.STRING]: 'System.String',
	[ET.OBJECT]: 'System.Object',
	[ET.I]: 'System.IntPtr',
	[ET.U]: 'System.UIntPtr',
	[ET.TYPEDBYREF]: 'System.TypedReference',
};

export const ALIASES: Record<string, string> = {
	void: 'System.Void',
	bool: 'System.Boolean',
	char: 'System.Char',
	sbyte: 'System.SByte',
	byte: 'System.Byte',
	short: 'System.Int16',
	ushort: 'System.UInt16',
	int: 'System.Int32',
	uint: 'System.UInt32',
	long: 'System.Int64',
	ulong: 'System.UInt64',
	float: 'System.Single',
	double: 'System.Double',
	string: 'System.String',
	object: 'System.Object',
	decimal: 'System.Decimal',
	IntPtr: 'System.IntPtr',
	UIntPtr: 'System.UIntPtr',
};

const PRIM_CODES: Record<string, PrimCode> = {
	'System.Boolean': 'bool',
	'System.Char': 'char',
	'System.SByte': 'i1',
	'System.Byte': 'u1',
	'System.Int16': 'i2',
	'System.UInt16': 'u2',
	'System.Int32': 'i4',
	'System.UInt32': 'u4',
	'System.Int64': 'i8',
	'System.UInt64': 'u8',
	'System.Single': 'r4',
	'System.Double': 'r8',
	'System.IntPtr': 'i',
	'System.UIntPtr': 'u',
};

// assemblies whose missing types become lenient stubs instead of load failures
const FRAMEWORK_ASSEMBLY = /^(mscorlib|netstandard|System(\..*)?|Microsoft\..*|WindowsBase|PresentationCore|PresentationFramework|Accessibility)$/i;

export function canonTypeName(name: string): string {
	let suffix = '';
	let base = name.trim();
	while (base.endsWith('[]') || base.endsWith('&') || base.endsWith('*')) {
		if (base.endsWith('[]')) {
			suffix = `[]${suffix}`;
			base = base.slice(0, -2);
		} else {
			suffix = `${base.slice(-1)}${suffix}`;
			base = base.slice(0, -1);
		}
	}
	const lt = base.indexOf('<');
	if (lt > 0 && base.endsWith('>')) {
		const head = base.slice(0, lt);
		const args = splitTopLevel(base.slice(lt + 1, -1)).map(canonTypeName);
		return `${ALIASES[head] ?? head}<${args.join(',')}>${suffix}`;
	}
	return `${ALIASES[base] ?? base}${suffix}`;
}

function splitTopLevel(s: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let cur = '';
	for (const c of s) {
		if (c === '<') depth++;
		if (c === '>') depth--;
		if (c === ',' && depth === 0) {
			out.push(cur);
			cur = '';
			continue;
		}
		cur += c;
	}
	if (cur.trim() !== '' || out.length > 0) out.push(cur);
	return out;
}

export interface ParsedNativeKey {
	name: string;
	isStatic: boolean;
	isVirtual: boolean;
	params: string[] | null;
	generic: number;
}

export function parseNativeKey(key: string): ParsedNativeKey {
	let k = key.trim();
	let isStatic = false;
	let isVirtual = false;
	for (;;) {
		if (k.startsWith('static ')) {
			isStatic = true;
			k = k.slice(7).trim();
		} else if (k.startsWith('virtual ')) {
			isVirtual = true;
			k = k.slice(8).trim();
		} else break;
	}
	const open = k.indexOf('(');
	let name = open >= 0 ? k.slice(0, open) : k;
	let generic = 0;
	const gm = /^(.*)<(\d+)>$/.exec(name);
	if (gm) {
		name = gm[1];
		generic = Number(gm[2]);
	}
	let params: string[] | null = [];
	if (open >= 0) {
		const inner = k.slice(open + 1, k.lastIndexOf(')')).trim();
		if (inner === '...') params = null;
		else if (inner !== '') params = splitTopLevel(inner).map(canonTypeName);
	}
	return { name, isStatic, isVirtual, params, generic };
}

export class ClrRuntime {
	readonly assemblies = new Map<string, RuntimeAssembly>();
	readonly nativeDefs = new Map<string, NativeTypeDef>();
	readonly nativeTypes = new Map<string, RuntimeType>();
	readonly nativeAssembly: RuntimeAssembly;
	readonly interp: Interpreter;
	host: ClrHostServices;
	// extra services installed by the Win32 bridge (P/Invoke, windowing)
	services: Record<string, any> = {};
	private readonly stubWarnings = new Set<string>();
	readonly hashIds = new WeakMap<object, number>();
	private nextHash = 0x2b0f;
	exitCode = 0;
	commandLineArgs: string[] = [];
	baseDirectory = 'C:\\';
	assemblyResolver: ((name: string) => Uint8Array | null) | null = null;
	private cachedTypes: Record<string, RuntimeType> = {};
	lastWin32Error = 0;

	constructor(host: ClrHostServices) {
		this.host = host;
		this.nativeAssembly = new RuntimeAssembly('mscorlib', null);
		this.nativeAssembly.version = [4, 0, 0, 0];
		this.interp = new Interpreter(this);
	}

	// ---------------------------------------------------------------- natives

	registerNatives(defs: NativeTypeDef[]): void {
		for (const d of defs) {
			const full = d.ns ? `${d.ns}.${d.name}` : d.name;
			this.nativeDefs.set(full, d);
		}
	}

	nativeType(fullName: string): RuntimeType | null {
		const hit = this.nativeTypes.get(fullName);
		if (hit) return hit;
		const def = this.nativeDefs.get(fullName);
		if (!def) return null;
		let kind: TypeKind = def.kind ?? 'class';
		if (def.delegate) kind = 'class';
		const plus = def.name.lastIndexOf('+');
		const t = new RuntimeType(this, def.ns, plus >= 0 ? def.name.slice(plus + 1) : def.name, kind, this.nativeAssembly);
		if (plus >= 0) {
			const outer = this.nativeType(`${def.ns ? `${def.ns}.` : ''}${def.name.slice(0, plus)}`);
			if (outer) {
				t.declaringType = outer;
				t.namespace = '';
			}
		}
		t.native = def;
		t.genericParamCount = def.generic ?? 0;
		t.prim = def.prim ?? PRIM_CODES[fullName] ?? null;
		t.isDelegate = !!def.delegate;
		t.lenient = !!def.lenient;
		if (def.abstract) t.flags |= 0x80;
		if (kind === 'interface') t.flags |= 0xa0;
		this.nativeTypes.set(fullName, t);
		return t;
	}

	// System.Int32 etc. by full name: native, then loaded assemblies
	type(fullName: string): RuntimeType {
		const cached = this.cachedTypes[fullName];
		if (cached) return cached;
		const t = this.findType(canonTypeName(fullName));
		if (!t) throw this.exception('System.TypeLoadException', `Could not load type '${fullName}'.`);
		this.cachedTypes[fullName] = t;
		return t;
	}

	findType(name: string): RuntimeType | null {
		if (name.endsWith('[]')) {
			const e = this.findType(name.slice(0, -2));
			return e ? this.arrayOf(e) : null;
		}
		if (name.endsWith('&')) {
			const e = this.findType(name.slice(0, -1));
			return e ? this.byRefOf(e) : null;
		}
		const lt = name.indexOf('<');
		if (lt > 0 && name.endsWith('>')) {
			const def = this.findType(name.slice(0, lt));
			if (!def) return null;
			const args = splitTopLevel(name.slice(lt + 1, -1)).map((a) => this.findType(a.trim()));
			if (args.some((a) => !a)) return null;
			return this.instantiate(def, args as RuntimeType[]);
		}
		const n = this.nativeType(name);
		if (n) return n;
		for (const asm of this.assemblies.values()) {
			const t = this.findTypeInAssembly(asm, name);
			if (t) return t;
		}
		return null;
	}

	get tObject(): RuntimeType {
		return this.type('System.Object');
	}

	get tString(): RuntimeType {
		return this.type('System.String');
	}

	get tInt32(): RuntimeType {
		return this.type('System.Int32');
	}

	// ------------------------------------------------------------- assemblies

	loadAssembly(bytes: Uint8Array | PeImageView, location = ''): RuntimeAssembly {
		const view = bytes instanceof Uint8Array ? imageFromFile(bytes) : bytes;
		const md = new Metadata(view);
		const asmRows = md.tables[TABLE.Assembly];
		const name = asmRows.length > 0 ? md.str(asmRows[0].name) : md.str(md.tables[TABLE.Module][0]?.name ?? 0).replace(/\.(exe|dll)$/i, '');
		const existing = this.assemblies.get(name.toLowerCase());
		if (existing) return existing;
		const asm = new RuntimeAssembly(name, md, location);
		if (asmRows.length > 0) {
			const r = asmRows[0];
			asm.version = [r.major, r.minor, r.build, r.revision];
		}
		this.assemblies.set(name.toLowerCase(), asm);
		// index type names (nested types use Outer+Inner)
		const nestedOf = new Map<number, number>();
		for (const n of md.tables[TABLE.NestedClass]) nestedOf.set(n.nested, n.enclosing);
		const nameOf = (rid: number): string => {
			const row = md.row(TABLE.TypeDef, rid);
			const enc = nestedOf.get(rid);
			if (enc) return `${nameOf(enc)}+${md.str(row.name)}`;
			const ns = md.str(row.namespace);
			return ns ? `${ns}.${md.str(row.name)}` : md.str(row.name);
		};
		for (let rid = 1; rid <= md.count(TABLE.TypeDef); rid++) {
			asm.byName.set(nameOf(rid), null as unknown as RuntimeType);
		}
		(asm as any).nestedOf = nestedOf;
		(asm as any).typeNameOf = nameOf;
		return asm;
	}

	findTypeInAssembly(asm: RuntimeAssembly, name: string): RuntimeType | null {
		if (!asm.byName.has(name)) return null;
		const t = asm.byName.get(name);
		if (t) return t;
		const md = asm.md!;
		const nameOf = (asm as any).typeNameOf as (rid: number) => string;
		for (let rid = 1; rid <= md.count(TABLE.TypeDef); rid++) {
			if (nameOf(rid) === name) return this.typeDef(asm, rid);
		}
		return null;
	}

	typeDef(asm: RuntimeAssembly, rid: number): RuntimeType {
		const hit = asm.typeDefs.get(rid);
		if (hit) return hit;
		const md = asm.md!;
		const row = md.row(TABLE.TypeDef, rid);
		const flags = row.flags;
		let kind: TypeKind = (flags & 0x20) !== 0 ? 'interface' : 'class';
		const t = new RuntimeType(this, md.str(row.namespace), md.str(row.name), kind, asm);
		t.flags = flags;
		t.rid = rid;
		asm.typeDefs.set(rid, t);
		const nestedOf = (asm as any).nestedOf as Map<number, number>;
		const enc = nestedOf.get(rid);
		if (enc) t.declaringType = this.typeDef(asm, enc);
		const fullName = ((asm as any).typeNameOf as (rid: number) => string)(rid);
		asm.byName.set(fullName, t);
		const gps = md.rowsWhere(TABLE.GenericParam, 'owner', ((TABLE.TypeDef << 24) | rid) >>> 0);
		t.genericParamCount = gps.length;
		// classify by base type without loading members
		if (kind !== 'interface' && row.extends !== 0 && tokenRid(row.extends) !== 0) {
			const baseName = this.typeTokenName(asm, row.extends);
			if (baseName === 'System.Enum') kind = 'enum';
			else if (baseName === 'System.ValueType' && fullName !== 'System.Enum') kind = 'valuetype';
			else if (baseName === 'System.MulticastDelegate' || baseName === 'System.Delegate') t.isDelegate = true;
		}
		t.kind = kind;
		if (kind === 'enum') {
			// underlying type is the first instance field
			const [fs, fe] = md.listRange(TABLE.TypeDef, rid, 'fieldList', TABLE.Field);
			for (let f = fs; f < fe; f++) {
				const fr = md.row(TABLE.Field, f);
				if ((fr.flags & 0x10) === 0) {
					const sig = readFieldSig(md.blob(fr.signature));
					t.enumUnderlying = this.resolveSig(sig, asm, NO_CTX);
					t.prim = t.enumUnderlying.prim;
					break;
				}
			}
		}
		return t;
	}

	// full name of a TypeDef / TypeRef / TypeSpec token without loading anything
	typeTokenName(asm: RuntimeAssembly, tok: number): string {
		const md = asm.md!;
		const table = tokenTable(tok);
		const rid = tokenRid(tok);
		if (table === TABLE.TypeDef) return ((asm as any).typeNameOf as (rid: number) => string)(rid);
		if (table === TABLE.TypeRef) {
			const row = md.row(TABLE.TypeRef, rid);
			const scope = row.scope;
			if (tokenTable(scope) === TABLE.TypeRef && tokenRid(scope) !== 0) {
				return `${this.typeTokenName(asm, scope)}+${md.str(row.name)}`;
			}
			const ns = md.str(row.namespace);
			return ns ? `${ns}.${md.str(row.name)}` : md.str(row.name);
		}
		if (table === TABLE.TypeSpec) {
			const sig = new BlobReader(md.blob(md.row(TABLE.TypeSpec, rid).signature));
			
			return this.sigName(readTypeSig(sig), asm, null);
		}
		return `<token 0x${tok.toString(16)}>`;
	}

	// canonical name of a signature type; ctx substitutes VAR / MVAR when given
	sigName(sig: TypeSig, asm: RuntimeAssembly, ctx: GenericContext | null): string {
		switch (sig.k) {
			case 'prim':
				return PRIM_NAMES[sig.et] ?? `et${sig.et}`;
			case 'class':
			case 'valuetype':
				return this.typeTokenName(asm, sig.tok);
			case 'var':
				return ctx && ctx.typeArgs[sig.n] ? this.canonName(ctx.typeArgs[sig.n]) : `!${sig.n}`;
			case 'mvar':
				return ctx && ctx.methodArgs[sig.n] ? this.canonName(ctx.methodArgs[sig.n]) : `!!${sig.n}`;
			case 'szarray':
				return `${this.sigName(sig.elem, asm, ctx)}[]`;
			case 'array':
				return `${this.sigName(sig.elem, asm, ctx)}[${','.repeat(sig.rank - 1)}]`;
			case 'byref':
				return `${this.sigName(sig.elem, asm, ctx)}&`;
			case 'ptr':
				return `${this.sigName(sig.elem, asm, ctx)}*`;
			case 'ginst':
				return `${this.typeTokenName(asm, sig.tok)}<${sig.args.map((a) => this.sigName(a, asm, ctx)).join(',')}>`;
			case 'fnptr':
				return 'System.IntPtr';
		}
	}

	canonName(t: RuntimeType): string {
		switch (t.kind) {
			case 'array':
				return `${this.canonName(t.elem!)}[${t.szArray ? '' : ','.repeat(t.rank - 1)}]`;
			case 'byref':
				return `${this.canonName(t.elem!)}&`;
			case 'ptr':
				return `${this.canonName(t.elem!)}*`;
			case 'genericParam':
				return t.genericParamIsMethod ? `!!${t.genericParamIndex}` : `!${t.genericParamIndex}`;
		}
		if (t.genericDef) return `${t.genericDef.defName}<${t.typeArgs.map((a) => this.canonName(a)).join(',')}>`;
		return t.defName;
	}

	// -------------------------------------------------------- type resolution

	resolveTypeToken(asm: RuntimeAssembly, tok: number, ctx: GenericContext = NO_CTX, valueTypeHint = false): RuntimeType {
		const table = tokenTable(tok);
		const rid = tokenRid(tok);
		const md = asm.md!;
		if (table === TABLE.TypeDef) return this.typeDef(asm, rid);
		if (table === TABLE.TypeRef) {
			const key = tok;
			const cached = asm.memberCache.get(key);
			if (cached) return cached;
			const row = md.row(TABLE.TypeRef, rid);
			const name = this.typeTokenName(asm, tok);
			const scope = row.scope;
			const st = tokenTable(scope);
			let asmName = 'mscorlib';
			if (st === TABLE.AssemblyRef) asmName = md.str(md.row(TABLE.AssemblyRef, tokenRid(scope)).name);
			else if (st === TABLE.TypeRef) {
				const outer = this.resolveTypeToken(asm, scope, ctx);
				asmName = outer.assembly && outer.assembly.md ? outer.assembly.name : 'mscorlib';
			} else if (st === TABLE.Module || st === TABLE.ModuleRef) asmName = asm.name;
			const t = this.resolveTypeByName(asmName, name, valueTypeHint);
			asm.memberCache.set(key, t);
			return t;
		}
		if (table === TABLE.TypeSpec) {
			const sigBlob = md.blob(md.row(TABLE.TypeSpec, rid).signature);
			return this.resolveSig(readTypeSig(new BlobReader(sigBlob)), asm, ctx);
		}
		throw this.exception('System.BadImageFormatException', `bad type token 0x${tok.toString(16)}`);
	}

	resolveTypeByName(asmName: string, name: string, valueTypeHint = false): RuntimeType {
		const lower = asmName.toLowerCase();
		const asm = this.assemblies.get(lower);
		if (asm) {
			const t = this.findTypeInAssembly(asm, name);
			if (t) return t;
		}
		const n = this.nativeType(name);
		if (n) return n;
		for (const a of this.assemblies.values()) {
			const t = this.findTypeInAssembly(a, name);
			if (t) return t;
		}
		if (!asm && !FRAMEWORK_ASSEMBLY.test(asmName) && this.assemblyResolver) {
			const bytes = this.assemblyResolver(asmName);
			if (bytes) {
				const loaded = this.loadAssembly(bytes, asmName);
				const t = this.findTypeInAssembly(loaded, name);
				if (t) return t;
			}
		}
		if (FRAMEWORK_ASSEMBLY.test(asmName)) return this.stubType(name, valueTypeHint);
		throw this.exception('System.TypeLoadException', `Could not load type '${name}' from assembly '${asmName}'.`);
	}

	// lenient placeholder for a framework type the TypeScript BCL does not define yet
	stubType(name: string, valueType: boolean): RuntimeType {
		const existing = this.nativeTypes.get(name);
		if (existing) return existing;
		const dot = name.lastIndexOf('.');
		const def: NativeTypeDef = {
			ns: dot >= 0 ? name.slice(0, dot) : '',
			name: dot >= 0 ? name.slice(dot + 1) : name,
			kind: valueType ? 'valuetype' : 'class',
			lenient: true,
			methods: {},
		};
		if (/EventHandler(`\d+)?$/.test(def.name) || /Callback$|Delegate$/.test(def.name)) def.delegate = true;
		const gm = /`(\d+)$/.exec(def.name);
		if (gm) def.generic = Number(gm[1]);
		this.nativeDefs.set(name, def);
		this.warnOnce(`stub type ${name}`);
		return this.nativeType(name)!;
	}

	warnOnce(msg: string): void {
		if (this.stubWarnings.has(msg)) return;
		this.stubWarnings.add(msg);
		this.host.log?.(`[clr] ${msg}`);
	}

	resolveSig(sig: TypeSig, asm: RuntimeAssembly, ctx: GenericContext): RuntimeType {
		switch (sig.k) {
			case 'prim':
				return this.type(PRIM_NAMES[sig.et]);
			case 'class':
				return this.resolveTypeToken(asm, sig.tok, ctx, false);
			case 'valuetype':
				return this.resolveTypeToken(asm, sig.tok, ctx, true);
			case 'var': {
				const t = ctx.typeArgs[sig.n];
				return t ?? this.genericParam(sig.n, false);
			}
			case 'mvar': {
				const t = ctx.methodArgs[sig.n];
				return t ?? this.genericParam(sig.n, true);
			}
			case 'szarray':
				return this.arrayOf(this.resolveSig(sig.elem, asm, ctx));
			case 'array':
				return this.arrayOf(this.resolveSig(sig.elem, asm, ctx), sig.rank);
			case 'byref':
				return this.byRefOf(this.resolveSig(sig.elem, asm, ctx));
			case 'ptr':
				return this.ptrOf(this.resolveSig(sig.elem, asm, ctx));
			case 'ginst': {
				const def = this.resolveTypeToken(asm, sig.tok, ctx, sig.valueType);
				return this.instantiate(
					def,
					sig.args.map((a) => this.resolveSig(a, asm, ctx)),
				);
			}
			case 'fnptr':
				return this.type('System.IntPtr');
		}
	}

	private readonly genericParams = new Map<string, RuntimeType>();

	genericParam(n: number, isMethod: boolean): RuntimeType {
		const key = `${isMethod ? '!!' : '!'}${n}`;
		let t = this.genericParams.get(key);
		if (!t) {
			t = new RuntimeType(this, '', key, 'genericParam', null);
			t.genericParamIndex = n;
			t.genericParamIsMethod = isMethod;
			t.loaded = true;
			this.genericParams.set(key, t);
		}
		return t;
	}

	instantiate(def: RuntimeType, args: RuntimeType[]): RuntimeType {
		if (args.length === 0) return def;
		if (def.genericDef) def = def.genericDef;
		const key = args.map((a) => a.id).join(',');
		const hit = def.instances.get(key);
		if (hit) return hit;
		const t = new RuntimeType(this, def.namespace, def.name, def.kind, def.assembly);
		t.flags = def.flags;
		t.rid = def.rid;
		t.native = def.native;
		t.genericDef = def;
		t.typeArgs = args;
		t.genericParamCount = def.genericParamCount;
		t.declaringType = def.declaringType;
		t.isDelegate = def.isDelegate;
		t.lenient = def.lenient;
		t.prim = def.prim;
		t.enumUnderlying = def.enumUnderlying;
		def.instances.set(key, t);
		return t;
	}

	arrayOf(elem: RuntimeType, rank = 1): RuntimeType {
		if (rank === 1 && elem.arrayTypeCache) return elem.arrayTypeCache;
		const key = `[${rank}]`;
		if (rank !== 1) {
			const hit = elem.instances.get(key);
			if (hit) return hit;
		}
		const t = new RuntimeType(this, '', '', 'array', elem.assembly);
		t.elem = elem;
		t.rank = rank;
		t.szArray = rank === 1;
		if (rank === 1) elem.arrayTypeCache = t;
		else elem.instances.set(key, t);
		return t;
	}

	byRefOf(elem: RuntimeType): RuntimeType {
		if (!elem.byRefCache) {
			const t = new RuntimeType(this, '', '', 'byref', elem.assembly);
			t.elem = elem;
			t.loaded = true;
			elem.byRefCache = t;
		}
		return elem.byRefCache;
	}

	ptrOf(elem: RuntimeType): RuntimeType {
		if (!elem.ptrCache) {
			const t = new RuntimeType(this, '', '', 'ptr', elem.assembly);
			t.elem = elem;
			t.loaded = true;
			t.prim = 'i';
			elem.ptrCache = t;
		}
		return elem.ptrCache;
	}

	ctxOf(t: RuntimeType, m: RuntimeMethod | null = null): GenericContext {
		return { typeArgs: t.typeArgs, methodArgs: m ? m.methodArgs : [] };
	}

	// --------------------------------------------------------- member loading

	loadTypeMembers(t: RuntimeType): void {
		if (t.loaded) return;
		t.loaded = true;
		if (t.kind === 'array') {
			t.baseType = this.type('System.Array');
			t.interfaces = [];
			t.instanceSlots = 0;
			return;
		}
		if (t.native) {
			this.loadNativeMembers(t);
		} else if (t.assembly && t.assembly.md) {
			this.loadMetadataMembers(t);
		}
		for (const m of t.methods) {
			let list = t.methodsByName.get(m.name);
			if (!list) {
				list = [];
				t.methodsByName.set(m.name, list);
			}
			list.push(m);
		}
	}

	private loadNativeMembers(t: RuntimeType): void {
		const def = t.native!;
		const full = def.ns ? `${def.ns}.${def.name}` : def.name;
		let baseName: string | null | undefined = def.base;
		if (baseName === undefined) {
			if (full === 'System.Object' || t.kind === 'interface') baseName = null;
			else if (def.delegate) baseName = 'System.MulticastDelegate';
			else if (t.kind === 'enum') baseName = 'System.Enum';
			else if (t.kind === 'valuetype') baseName = 'System.ValueType';
			else baseName = 'System.Object';
		}
		const ctx = this.ctxOf(t);
		t.baseType = baseName ? this.typeFromNativeName(baseName, ctx) : null;
		if (t.baseType) t.baseType.ensureLoaded();
		t.interfaces = (def.interfaces ?? []).map((n) => this.typeFromNativeName(n, ctx));
		if (t.kind === 'enum' && !t.enumUnderlying) {
			t.enumUnderlying = this.type('System.Int32');
			t.prim = 'i4';
		}
		let slot = t.baseType ? t.baseType.instanceSlots : 0;
		let staticSlot = 0;
		const statics: any[] = [];
		for (const [name, typeName, isStatic, init] of def.fields ?? []) {
			const f = new RuntimeField(t, name, 0x6 | (isStatic ? 0x10 : 0), 0, null);
			f.nativeTypeName = typeName;
			if (isStatic) {
				f.slot = staticSlot++;
				statics.push({ f, init });
			} else {
				f.slot = slot++;
			}
			t.fields.push(f);
		}
		if (t.kind === 'enum' && def.enumValues) {
			for (const [name, value] of Object.entries(def.enumValues)) {
				const f = new RuntimeField(t, name, 0x6 | 0x10 | 0x40, 0, null);
				f.nativeTypeName = full;
				f.constant = value;
				f.slot = staticSlot++;
				statics.push({ f, init: value });
				t.fields.push(f);
			}
		}
		t.instanceSlots = slot;
		t.statics = new Array(staticSlot).fill(null);
		for (const { f, init } of statics) {
			t.statics[f.slot] = typeof init === 'function' ? null : init !== undefined ? init : this.defaultValue(f.type);
			if (typeof init === 'function') (f as any).lazyInit = init;
		}
		for (const [key, impl] of Object.entries(def.methods ?? {})) {
			t.methods.push(this.makeNativeMethod(t, key, impl));
		}
		if (def.delegate) {
			if (!t.methods.some((m) => m.name === '.ctor')) {
				t.methods.push(this.makeNativeMethod(t, '.ctor(object,IntPtr)', (rt, a) => rt.initDelegate(a[0], a[1], a[2])));
			}
			if (!t.methods.some((m) => m.name === 'Invoke')) {
				t.methods.push(this.makeNativeMethod(t, 'virtual Invoke(...)', (rt, a) => rt.invokeDelegate(a[0], a.slice(1))));
			}
		}
	}

	// static native fields whose initial value is computed on first use
	initLazyStatics(t: RuntimeType): void {
		for (const f of t.fields) {
			const init = (f as any).lazyInit as ((rt: ClrRuntime) => any) | undefined;
			if (init && f.isStatic) {
				(f as any).lazyInit = undefined;
				t.statics[f.slot] = init(this);
			}
		}
	}

	makeNativeMethod(t: RuntimeType, key: string, impl: NativeImpl): RuntimeMethod {
		const p = parseNativeKey(key);
		let flags = 0x6 | 0x80;
		if (p.isStatic) flags |= 0x10;
		if (p.isVirtual) flags |= 0x40;
		if (p.name === '.ctor' || p.name === '.cctor') flags |= 0x1800;
		const m = new RuntimeMethod(t, p.name, flags, 0, 0, null);
		m.native = impl;
		m.nativeKey = key;
		m.hasThis = !p.isStatic;
		m.genericParamCount = p.generic;
		if (p.params) {
			m.paramCount = p.params.length;
			m.rawKey = `${p.generic ? `<${p.generic}>` : ''}(${p.params.join(',')})`;
			m.sigKey = `(${p.params.map((n) => this.substituteName(n, t.typeArgs)).join(',')})`;
		} else {
			m.paramCount = -1;
			m.rawKey = '(...)';
			m.sigKey = '(...)';
		}
		(m as any).nativeParams = p.params;
		return m;
	}

	private substituteName(name: string, args: RuntimeType[]): string {
		if (args.length === 0) return name;
		return name.replace(/(?<!!)!(\d+)/g, (_, n) => (args[Number(n)] ? this.canonName(args[Number(n)]) : `!${n}`));
	}

	// parses "System.Collections.Generic.IEnumerable`1<!0>" style names used by native defs
	typeFromNativeName(name: string, ctx: GenericContext): RuntimeType {
		const c = canonTypeName(name);
		const m = /^(!!?)(\d+)(.*)$/.exec(c);
		if (m) {
			const isMethod = m[1] === '!!';
			const n = Number(m[2]);
			let t = (isMethod ? ctx.methodArgs[n] : ctx.typeArgs[n]) ?? this.genericParam(n, isMethod);
			let rest = m[3];
			while (rest.length > 0) {
				if (rest.startsWith('[]')) {
					t = this.arrayOf(t);
					rest = rest.slice(2);
				} else if (rest.startsWith('&')) {
					t = this.byRefOf(t);
					rest = rest.slice(1);
				} else break;
			}
			return t;
		}
		if (c.endsWith('[]')) return this.arrayOf(this.typeFromNativeName(c.slice(0, -2), ctx));
		if (c.endsWith('&')) return this.byRefOf(this.typeFromNativeName(c.slice(0, -1), ctx));
		const lt = c.indexOf('<');
		if (lt > 0 && c.endsWith('>')) {
			const def = this.typeFromNativeName(c.slice(0, lt), ctx);
			const args = splitTopLevel(c.slice(lt + 1, -1)).map((a) => this.typeFromNativeName(a, ctx));
			return this.instantiate(def, args);
		}
		const t = this.findType(c);
		if (t) return t;
		return this.stubType(c, false);
	}

	private loadMetadataMembers(t: RuntimeType): void {
		const def = t.genericDef ?? t;
		const asm = t.assembly!;
		const md = asm.md!;
		const row = md.row(TABLE.TypeDef, t.rid);
		const ctx = this.ctxOf(t);
		if (row.extends !== 0 && tokenRid(row.extends) !== 0) {
			t.baseType = this.resolveTypeToken(asm, row.extends, ctx);
			t.baseType.ensureLoaded();
		} else if (t.kind !== 'interface' && t.defName !== 'System.Object') {
			t.baseType = t.defName === '<Module>' ? null : this.tObject;
		}
		t.interfaces = md
			.rowsWhere(TABLE.InterfaceImpl, 'class', t.rid)
			.map((r) => this.resolveTypeToken(asm, md.row(TABLE.InterfaceImpl, r).interface, ctx));
		let slot = t.baseType ? t.baseType.instanceSlots : 0;
		let staticSlot = 0;
		const [fs, fe] = md.listRange(TABLE.TypeDef, t.rid, 'fieldList', TABLE.Field);
		for (let fr = fs; fr < fe; fr++) {
			const r = md.row(TABLE.Field, fr);
			const f = new RuntimeField(t, md.str(r.name), r.flags, fr, readFieldSig(md.blob(r.signature)));
			if (f.isLiteral) {
				f.constant = this.readConstant(asm, ((TABLE.Field << 24) | fr) >>> 0);
				f.slot = staticSlot++;
			} else if (f.isStatic) {
				f.slot = staticSlot++;
			} else {
				f.slot = slot++;
			}
			const rvaRows = md.rowsWhere(TABLE.FieldRVA, 'field', fr);
			if (rvaRows.length > 0) f.rva = md.row(TABLE.FieldRVA, rvaRows[0]).rva;
			t.fields.push(f);
		}
		t.instanceSlots = slot;
		t.statics = new Array(staticSlot).fill(null);
		if (!t.isGenericDefinition || def !== t) {
			for (const f of t.fields) {
				if (f.isStatic) t.statics[f.slot] = f.isLiteral ? f.constant : this.defaultValue(f.type);
			}
		}
		const [ms, me] = md.listRange(TABLE.TypeDef, t.rid, 'methodList', TABLE.MethodDef);
		for (let mr = ms; mr < me; mr++) {
			const r = md.row(TABLE.MethodDef, mr);
			const sig = readMethodSig(md.blob(r.signature));
			const m = new RuntimeMethod(t, md.str(r.name), r.flags, r.implFlags, mr, sig);
			m.rawKey = this.sigKeyOf(sig, asm, null);
			m.sigKey = this.sigKeyOf(sig, asm, { typeArgs: t.typeArgs, methodArgs: [] });
			if ((r.flags & 0x2000) !== 0) {
				const im = md.rowsWhere(TABLE.ImplMap, 'member', ((TABLE.MethodDef << 24) | mr) >>> 0);
				if (im.length > 0) {
					const imr = md.row(TABLE.ImplMap, im[0]);
					m.pinvoke = {
						dll: md.str(md.row(TABLE.ModuleRef, imr.scope).name),
						entry: md.str(imr.importName) || m.name,
						flags: imr.flags,
					};
				}
			}
			t.methods.push(m);
		}
		// explicit overrides (MethodImpl), resolved lazily by findInterfaceImpl
		(t as any).methodImpls = md.rowsWhere(TABLE.MethodImpl, 'class', t.rid).map((r) => md.row(TABLE.MethodImpl, r));
	}

	sigKeyOf(sig: MethodSig, asm: RuntimeAssembly, ctx: GenericContext | null): string {
		const g = sig.genericParamCount ? `<${sig.genericParamCount}>` : '';
		return `${g}(${sig.params.map((p) => this.sigName(p, asm, ctx && { typeArgs: ctx.typeArgs, methodArgs: [] })).join(',')})`;
	}

	readConstant(asm: RuntimeAssembly, parentTok: number): any {
		const md = asm.md!;
		const rows = md.rowsWhere(TABLE.Constant, 'parent', parentTok);
		if (rows.length === 0) return undefined;
		const c = md.row(TABLE.Constant, rows[0]);
		const b = md.blob(c.value);
		const r = new BlobReader(b);
		switch (c.type & 0xff) {
			case ET.BOOLEAN:
				return b[0] ? 1 : 0;
			case ET.CHAR:
			case ET.U2:
				return r.u16();
			case ET.I1:
				return (b[0] << 24) >> 24;
			case ET.U1:
				return b[0];
			case ET.I2:
				return (r.u16() << 16) >> 16;
			case ET.I4:
			case ET.U4:
				return r.i32();
			case ET.I8:
			case ET.U8:
				return BigInt.asIntN(64, r.u64());
			case ET.R4:
				return r.f32();
			case ET.R8:
				return r.f64();
			case ET.STRING:
				return new TextDecoder('utf-16le').decode(b);
			default:
				return null;
		}
	}

	fieldType(f: RuntimeField): RuntimeType {
		if (f.nativeTypeName) return this.typeFromNativeName(f.nativeTypeName, this.ctxOf(f.declType));
		return this.resolveSig(f.sig!, f.declType.assembly!, this.ctxOf(f.declType));
	}

	methodParamTypes(m: RuntimeMethod): RuntimeType[] {
		if (m.native || !m.sig) {
			const np = (m as any).nativeParams as string[] | null | undefined;
			if (!np) return [];
			const ctx = this.ctxOf(m.declType, m);
			return np.map((n) => this.typeFromNativeName(n, ctx));
		}
		const ctx = this.ctxOf(m.declType, m);
		return m.sig.params.map((p) => this.resolveSig(p, m.declType.assembly!, ctx));
	}

	methodRetType(m: RuntimeMethod): RuntimeType {
		if (m.native || !m.sig) return this.tObject;
		return this.resolveSig(m.sig.ret, m.declType.assembly!, this.ctxOf(m.declType, m));
	}

	instantiateMethod(m: RuntimeMethod, args: RuntimeType[]): RuntimeMethod {
		const def = m.def;
		if (args.length === 0) return m;
		const key = args.map((a) => a.id).join(',');
		const hit = def.instCache.get(key);
		if (hit) return hit;
		const im = new RuntimeMethod(m.declType, m.name, m.flags, m.implFlags, m.rid, m.sig);
		im.def = def;
		im.methodArgs = args;
		im.native = m.native;
		im.nativeKey = m.nativeKey;
		im.rawKey = m.rawKey;
		im.sigKey = m.sigKey;
		im.paramCount = m.paramCount;
		im.hasThis = m.hasThis;
		im.pinvoke = m.pinvoke;
		(im as any).nativeParams = (m as any).nativeParams;
		def.instCache.set(key, im);
		return im;
	}

	// ----------------------------------------------------- token resolution

	resolveMethodToken(asm: RuntimeAssembly, tok: number, ctx: GenericContext): RuntimeMethod {
		const table = tokenTable(tok);
		const rid = tokenRid(tok);
		const md = asm.md!;
		if (table === TABLE.MethodDef) {
			const owner = this.methodDefOwner(asm, rid);
			owner.ensureLoaded();
			const m = owner.methods.find((x) => x.rid === rid);
			if (!m) throw this.exception('System.MissingMethodException', `method 0x${tok.toString(16)}`);
			return m;
		}
		if (table === TABLE.MemberRef) {
			const row = md.row(TABLE.MemberRef, rid);
			const parentTok = row.parent;
			const name = md.str(row.name);
			const sig = readMethodSig(md.blob(row.signature));
			const pt = tokenTable(parentTok);
			if (pt === TABLE.MethodDef) return this.resolveMethodToken(asm, parentTok, ctx);
			let parent: RuntimeType;
			if (pt === TABLE.ModuleRef) parent = this.typeDef(asm, 1);
			else parent = this.resolveTypeToken(asm, parentTok, ctx);
			return this.bindMethod(parent, name, sig, asm);
		}
		if (table === TABLE.MethodSpec) {
			const row = md.row(TABLE.MethodSpec, rid);
			const gm = this.resolveMethodToken(asm, row.method, ctx);
			const args = readMethodSpecSig(md.blob(row.instantiation)).map((s) => this.resolveSig(s, asm, ctx));
			return this.instantiateMethod(gm, args);
		}
		throw this.exception('System.BadImageFormatException', `bad method token 0x${tok.toString(16)}`);
	}

	methodDefOwner(asm: RuntimeAssembly, methodRid: number): RuntimeType {
		const md = asm.md!;
		let owners = (asm as any).methodOwners as Int32Array | undefined;
		if (!owners) {
			owners = new Int32Array(md.count(TABLE.MethodDef) + 2);
			for (let t = 1; t <= md.count(TABLE.TypeDef); t++) {
				const [s, e] = md.listRange(TABLE.TypeDef, t, 'methodList', TABLE.MethodDef);
				for (let m = s; m < e; m++) owners[m] = t;
			}
			(asm as any).methodOwners = owners;
		}
		return this.typeDef(asm, owners[methodRid]);
	}

	fieldDefOwner(asm: RuntimeAssembly, fieldRid: number): RuntimeType {
		const md = asm.md!;
		let owners = (asm as any).fieldOwners as Int32Array | undefined;
		if (!owners) {
			owners = new Int32Array(md.count(TABLE.Field) + 2);
			for (let t = 1; t <= md.count(TABLE.TypeDef); t++) {
				const [s, e] = md.listRange(TABLE.TypeDef, t, 'fieldList', TABLE.Field);
				for (let f = s; f < e; f++) owners[f] = t;
			}
			(asm as any).fieldOwners = owners;
		}
		return this.typeDef(asm, owners[fieldRid]);
	}

	// binds a call-site signature (member reference) to a method of parent or its bases
	bindMethod(parent: RuntimeType, name: string, sig: MethodSig, siteAsm: RuntimeAssembly): RuntimeMethod {
		const rawKey = this.sigKeyOf(sig, siteAsm, null);
		const count = sig.params.length;
		for (let t: RuntimeType | null = parent; t; t = t.ensureLoaded().baseType) {
			const list = t.findMethods(name);
			for (const m of list) {
				if (m.rawKey === rawKey && m.hasThis === sig.hasThis) return m;
			}
			if (t.native) {
				const loose = list.filter((m) => m.hasThis === sig.hasThis && (m.paramCount === count || m.paramCount === -1));
				const exactCount = loose.filter((m) => m.paramCount === count);
				const pick = exactCount.length >= 1 ? exactCount : loose;
				if (pick.length >= 1) {
					// several natives with the same arity: choose by parameter names, else the first
					const best = pick.find((m) => m.rawKey === rawKey) ?? this.closestOverload(pick, sig, siteAsm) ?? pick[0];
					return this.siteBound(best, sig, siteAsm, parent);
				}
			}
			if (t.native && t.lenient) break;
		}
		if (parent.lenient || (parent.native && this.isLenientName(name))) {
			return this.lenientMethod(parent, name, sig, siteAsm);
		}
		for (let t: RuntimeType | null = parent; t; t = t.ensureLoaded().baseType) {
			if (t.lenient) return this.lenientMethod(parent, name, sig, siteAsm);
		}
		throw this.exception('System.MissingMethodException', `Method not found: '${parent.fullName}.${name}${rawKey}'.`);
	}

	private isLenientName(name: string): boolean {
		return /^(get_|set_|add_|remove_)/.test(name);
	}

	private closestOverload(cands: RuntimeMethod[], sig: MethodSig, asm: RuntimeAssembly): RuntimeMethod | null {
		const want = sig.params.map((p) => this.sigName(p, asm, null));
		let best: RuntimeMethod | null = null;
		let bestScore = -1;
		for (const m of cands) {
			const np = (m as any).nativeParams as string[] | null;
			if (!np) continue;
			let score = 0;
			for (let i = 0; i < want.length && i < np.length; i++) {
				if (np[i] === want[i]) score += 3;
				else if (np[i] === 'System.Object') score += 1;
			}
			if (score > bestScore) {
				bestScore = score;
				best = m;
			}
		}
		return best;
	}

	// a native method bound by arity keeps the call site's parameter types so it can format arguments
	private siteBound(m: RuntimeMethod, sig: MethodSig, asm: RuntimeAssembly, parent: RuntimeType): RuntimeMethod {
		const rawKey = this.sigKeyOf(sig, asm, null);
		if (m.rawKey === rawKey) return m;
		const key = `site:${rawKey}`;
		const hit = m.instCache.get(key);
		if (hit) return hit;
		const b = new RuntimeMethod(m.declType, m.name, m.flags, m.implFlags, 0, null);
		b.def = m.def;
		b.native = m.native;
		b.nativeKey = m.nativeKey;
		b.rawKey = rawKey;
		b.sigKey = m.sigKey;
		b.hasThis = m.hasThis;
		b.paramCount = sig.params.length;
		b.genericParamCount = sig.genericParamCount;
		const ctx = this.ctxOf(parent);
		b.siteParams = sig.params.map((p) => this.resolveSig(p, asm, ctx));
		b.siteRet = this.resolveSig(sig.ret, asm, ctx);
		(b as any).siteSig = sig;
		m.instCache.set(key, b);
		return b;
	}

	// property bag behaviour for framework members the BCL does not implement yet
	lenientMethod(parent: RuntimeType, name: string, sig: MethodSig, asm: RuntimeAssembly): RuntimeMethod {
		const rawKey = this.sigKeyOf(sig, asm, null);
		const cacheKey = `lenient:${name}${rawKey}:${sig.hasThis}`;
		const store = (parent as any).lenientMethods ?? ((parent as any).lenientMethods = new Map<string, RuntimeMethod>());
		const hit = store.get(cacheKey);
		if (hit) return hit;
		const ctx = this.ctxOf(parent);
		const params = sig.params.map((p) => this.resolveSig(p, asm, ctx));
		const ret = this.resolveSig(sig.ret, asm, ctx);
		let flags = 0x6;
		if (!sig.hasThis) flags |= 0x10;
		if (name === '.ctor') flags |= 0x1800;
		const m = new RuntimeMethod(parent, name, flags, 0, 0, sig);
		m.rawKey = rawKey;
		m.sigKey = rawKey;
		m.siteParams = params;
		m.siteRet = ret;
		m.native = (rt, args) => rt.lenientCall(parent, name, args, ret, sig.hasThis);
		this.warnOnce(`lenient member ${parent.fullName}.${name}${rawKey}`);
		store.set(cacheKey, m);
		return m;
	}

	lenientCall(parent: RuntimeType, name: string, args: any[], ret: RuntimeType, hasThis: boolean): any {
		const self = hasThis ? args[0] : null;
		const holder = self == null ? parent : self instanceof Ref ? self.get() : self;
		const bag = this.bagOf(holder);
		if (name === '.ctor') return undefined;
		const prop = name.replace(/^(get_|set_|add_|remove_)/, '');
		if (name.startsWith('set_')) {
			bag[prop] = args[args.length - 1];
			return undefined;
		}
		if (name.startsWith('get_')) {
			if (prop in bag) return bag[prop];
			const v = this.defaultValue(ret);
			if (ret.kind === 'class' && ret.lenient && !ret.isDelegate) {
				const obj = this.newObject(ret);
				bag[prop] = obj;
				return obj;
			}
			return v;
		}
		if (name.startsWith('add_')) {
			bag[prop] = this.combineDelegates(bag[prop] ?? null, args[args.length - 1]);
			return undefined;
		}
		if (name.startsWith('remove_')) {
			bag[prop] = this.removeDelegate(bag[prop] ?? null, args[args.length - 1]);
			return undefined;
		}
		return ret.kind === 'class' && ret.lenient && !ret.isDelegate && ret.defName !== 'System.Void' ? this.newObject(ret) : this.defaultValue(ret);
	}

	bagOf(holder: any): Record<string, any> {
		if (holder instanceof ManagedObject || holder instanceof StructValue) {
			if (!holder.h) holder.h = {};
			if (!holder.h.bag) holder.h.bag = {};
			return holder.h.bag;
		}
		if (holder instanceof RuntimeType) {
			return ((holder as any).staticBag ??= {});
		}
		return {};
	}

	resolveFieldToken(asm: RuntimeAssembly, tok: number, ctx: GenericContext): RuntimeField {
		const table = tokenTable(tok);
		const rid = tokenRid(tok);
		const md = asm.md!;
		if (table === TABLE.Field) {
			const owner = this.fieldDefOwner(asm, rid).ensureLoaded();
			const f = owner.fields.find((x) => x.rid === rid);
			if (!f) throw this.exception('System.MissingFieldException', `field 0x${tok.toString(16)}`);
			return f;
		}
		if (table === TABLE.MemberRef) {
			const row = md.row(TABLE.MemberRef, rid);
			const parent = this.resolveTypeToken(asm, row.parent, ctx);
			const name = md.str(row.name);
			const f = parent.findField(name);
			if (f) return f;
			if (parent.native) {
				// native types expose their constants and statics lazily; synthesize a slot
				parent.ensureLoaded();
				const sig = readFieldSig(md.blob(row.signature));
				const nf = new RuntimeField(parent, name, 0x16, 0, sig);
				(nf as any).siteAsm = asm;
				nf.nativeTypeName = this.sigName(sig, asm, null);
				nf.slot = parent.statics.length;
				parent.statics.push(this.defaultValue(nf.type));
				parent.fields.push(nf);
				this.warnOnce(`lenient field ${parent.fullName}.${name}`);
				return nf;
			}
			throw this.exception('System.MissingFieldException', `Field not found: '${parent.fullName}.${name}'.`);
		}
		throw this.exception('System.BadImageFormatException', `bad field token 0x${tok.toString(16)}`);
	}

	// ----------------------------------------------------------- dispatching

	resolveVirtual(objType: RuntimeType, m: RuntimeMethod): RuntimeMethod {
		if (!m.isVirtual && !m.declType.isInterface) return m;
		const cached = objType.vcache.get(m);
		if (cached) return cached;
		let impl: RuntimeMethod | null = null;
		if (m.declType.isInterface) impl = this.findInterfaceImpl(objType, m);
		else impl = this.findOverride(objType, m);
		impl ??= m;
		if (m.methodArgs.length > 0 && impl.methodArgs.length === 0 && impl.genericParamCount > 0) {
			impl = this.instantiateMethod(impl, m.methodArgs);
		}
		objType.vcache.set(m, impl);
		return impl;
	}

	private findOverride(objType: RuntimeType, m: RuntimeMethod): RuntimeMethod | null {
		for (let t: RuntimeType | null = objType; t; t = t.ensureLoaded().baseType) {
			if (t === m.declType || (t.genericDef && t.genericDef === (m.declType.genericDef ?? m.declType) && t === m.declType)) return m;
			const impls = this.methodImplsOf(t);
			for (const [body, decl] of impls) if (decl === m || decl.def === m.def) return body;
			for (const c of t.findMethods(m.name)) {
				if (!c.isVirtual || c.isStatic) continue;
				if (c.sigKey === m.sigKey || ((c.native || m.native) && (c.paramCount === m.paramCount || c.paramCount === -1))) {
					if (c.isAbstract && c.declType !== objType) continue;
					return c;
				}
			}
		}
		return null;
	}

	private methodImplsOf(t: RuntimeType): Array<[RuntimeMethod, RuntimeMethod]> {
		const cached = (t as any).methodImplPairs as Array<[RuntimeMethod, RuntimeMethod]> | undefined;
		if (cached) return cached;
		const pairs: Array<[RuntimeMethod, RuntimeMethod]> = [];
		const rows = (t as any).methodImpls as Array<{ body: number; declaration: number }> | undefined;
		if (rows && t.assembly) {
			const ctx = this.ctxOf(t);
			for (const r of rows) {
				try {
					const body = this.resolveMethodToken(t.assembly, r.body, ctx);
					const decl = this.resolveMethodToken(t.assembly, r.declaration, ctx);
					const bodyHere = t.methods.find((x) => x.rid === body.rid) ?? body;
					pairs.push([bodyHere, decl]);
				} catch {
					// unresolvable explicit implementation: ignore
				}
			}
		}
		(t as any).methodImplPairs = pairs;
		return pairs;
	}

	findInterfaceImpl(objType: RuntimeType, im: RuntimeMethod): RuntimeMethod | null {
		const sameDecl = (d: RuntimeMethod) =>
			d === im ||
			(d.name === im.name &&
				(d.declType === im.declType || (d.declType.genericDef ?? d.declType) === (im.declType.genericDef ?? im.declType)) &&
				d.rawKey === im.rawKey);
		for (let t: RuntimeType | null = objType; t; t = t.ensureLoaded().baseType) {
			for (const [body, decl] of this.methodImplsOf(t)) if (sameDecl(decl)) return body;
		}
		for (let t: RuntimeType | null = objType; t; t = t.ensureLoaded().baseType) {
			for (const c of t.findMethods(im.name)) {
				if (c.isStatic) continue;
				if (c.sigKey === im.sigKey || c.rawKey === im.rawKey) return c;
			}
			for (const c of t.findMethods(im.name)) {
				if (c.isStatic) continue;
				if ((c.native || t.lenient) && (c.paramCount === im.paramCount || c.paramCount === -1)) return c;
			}
		}
		// explicit implementations in natives are registered under "Interface.Method" names
		const qualified = `${im.declType.genericDef?.defName ?? im.declType.defName}.${im.name}`;
		for (let t: RuntimeType | null = objType; t; t = t.ensureLoaded().baseType) {
			const list = t.findMethods(qualified);
			if (list.length > 0) return list[0];
		}
		for (let t: RuntimeType | null = objType; t; t = t.ensureLoaded().baseType) {
			if (t.lenient) return this.lenientMethod(objType, im.name, im.sig ?? { hasThis: true, explicitThis: false, callConv: 0, genericParamCount: 0, ret: { k: 'prim', et: ET.VOID }, params: [], varargStart: -1 }, objType.assembly ?? this.nativeAssembly);
		}
		return null;
	}

	// ------------------------------------------------------------ type tests

	typeOf(v: any): RuntimeType | null {
		if (v === null || v === undefined) return null;
		if (typeof v === 'string') return this.tString;
		if (v instanceof ManagedObject || v instanceof Boxed || v instanceof ManagedArray || v instanceof StructValue) return v.type;
		if (typeof v === 'number') return this.tInt32;
		if (typeof v === 'bigint') return this.type('System.Int64');
		if (typeof v === 'boolean') return this.type('System.Boolean');
		return this.tObject;
	}

	interfacesOf(t: RuntimeType): Set<RuntimeType> {
		const cached = (t as any).allInterfaces as Set<RuntimeType> | undefined;
		if (cached) return cached;
		const out = new Set<RuntimeType>();
		const visit = (x: RuntimeType) => {
			x.ensureLoaded();
			for (const i of x.interfaces) {
				if (!out.has(i)) {
					out.add(i);
					visit(i);
				}
			}
		};
		for (let b: RuntimeType | null = t; b; b = b.ensureLoaded().baseType) visit(b);
		(t as any).allInterfaces = out;
		return out;
	}

	isAssignable(from: RuntimeType, to: RuntimeType): boolean {
		if (from === to) return true;
		if (to.defName === 'System.Object' && to.typeArgs.length === 0) return from.kind !== 'byref' && from.kind !== 'ptr';
		if (from.kind === 'array') {
			if (to.kind === 'array') {
				if (from.rank !== to.rank) return false;
				const fe = from.elem!;
				const te = to.elem!;
				if (fe === te) return true;
				if (fe.isValueType || te.isValueType) {
					return (fe.isValueType && te.isValueType && fe.prim !== null && fe.prim === te.prim && fe.kind === 'enum' !== (te.kind === 'enum'));
				}
				return this.isAssignable(fe, te);
			}
			if (to.isInterface) {
				const base = to.genericDef?.defName ?? to.defName;
				if (/^System\.Collections\.(IList|ICollection|IEnumerable|IStructuralEquatable|IStructuralComparable)$/.test(base)) return true;
				if (/^System\.Collections\.Generic\.(IList|ICollection|IEnumerable|IReadOnlyList|IReadOnlyCollection)`1$/.test(base)) {
					const te = to.typeArgs[0];
					return te === from.elem || (!from.elem!.isValueType && !te.isValueType && this.isAssignable(from.elem!, te));
				}
				return false;
			}
			return to.defName === 'System.Array' || to.defName === 'System.ICloneable';
		}
		if (to.isInterface) {
			for (const i of this.interfacesOf(from)) {
				if (i === to) return true;
				if (i.genericDef && i.genericDef === to.genericDef && this.variantCompatible(i, to)) return true;
			}
			if (from.lenient) return true;
			return false;
		}
		for (let t = from.ensureLoaded().baseType; t; t = t.ensureLoaded().baseType) {
			if (t === to) return true;
		}
		if (from.isDelegate && to.isDelegate && from.genericDef && from.genericDef === to.genericDef) return this.variantCompatible(from, to);
		return false;
	}

	private variantCompatible(a: RuntimeType, b: RuntimeType): boolean {
		for (let i = 0; i < a.typeArgs.length; i++) {
			const x = a.typeArgs[i];
			const y = b.typeArgs[i];
			if (x === y) continue;
			if (x.isValueType || y.isValueType) return false;
			if (!this.isAssignable(x, y) && !this.isAssignable(y, x)) return false;
		}
		return true;
	}

	isInstance(v: any, t: RuntimeType): boolean {
		const vt = this.typeOf(v);
		if (!vt) return false;
		if (t.genericDef && t.genericDef.defName === 'System.Nullable`1') return vt === t.typeArgs[0];
		return this.isAssignable(vt, t);
	}

	// --------------------------------------------------------------- values

	defaultValue(t: RuntimeType): any {
		if (t.prim) return t.prim === 'i8' || t.prim === 'u8' ? 0n : 0;
		if (t.kind === 'enum') return t.enumUnderlying && (t.enumUnderlying.prim === 'i8' || t.enumUnderlying.prim === 'u8') ? 0n : 0;
		if (t.kind === 'valuetype') return this.newStruct(t);
		return null;
	}

	newStruct(t: RuntimeType): StructValue {
		t.ensureLoaded();
		let tmpl = (t as any).structTemplate as any[] | undefined;
		if (!tmpl) {
			tmpl = new Array(t.instanceSlots).fill(null);
			for (let b: RuntimeType | null = t; b; b = b.baseType) {
				b.ensureLoaded();
				for (const f of b.fields) {
					if (!f.isStatic && f.slot >= 0) {
						const ft = f.type;
						tmpl[f.slot] = ft === t ? null : ft.kind === 'valuetype' && !ft.prim ? 'struct' : this.defaultValue(ft);
					}
				}
			}
			(t as any).structTemplate = tmpl;
			(t as any).structFieldTypes = t.fields.filter((f) => !f.isStatic).map((f) => f);
		}
		const f = tmpl.slice();
		for (let i = 0; i < f.length; i++) {
			if (f[i] === 'struct') {
				const field = (t as any).structFieldTypes.find((x: RuntimeField) => x.slot === i) as RuntimeField | undefined;
				f[i] = field ? this.newStruct(field.type) : null;
			}
		}
		const s = new StructValue(t, f);
		const init = t.native?.init ?? t.genericDef?.native?.init;
		if (init) init(this, s);
		return s;
	}

	newObject(t: RuntimeType): ManagedObject {
		t.ensureLoaded();
		let tmpl = (t as any).objTemplate as any[] | undefined;
		if (!tmpl) {
			tmpl = new Array(t.instanceSlots).fill(null);
			const structSlots: Array<[number, RuntimeType]> = [];
			for (let b: RuntimeType | null = t; b; b = b.baseType) {
				b.ensureLoaded();
				for (const f of b.fields) {
					if (!f.isStatic && f.slot >= 0) {
						const ft = f.type;
						if (ft.kind === 'valuetype' && !ft.prim) structSlots.push([f.slot, ft]);
						else tmpl[f.slot] = this.defaultValue(ft);
					}
				}
			}
			(t as any).objTemplate = tmpl;
			(t as any).objStructSlots = structSlots;
		}
		const fields = tmpl.slice();
		for (const [slot, ft] of (t as any).objStructSlots as Array<[number, RuntimeType]>) fields[slot] = this.newStruct(ft);
		const o = new ManagedObject(t, fields);
		for (let b: RuntimeType | null = t; b; b = b.baseType) {
			const init = b.native?.init ?? b.genericDef?.native?.init;
			if (init) {
				init(this, o);
				break;
			}
		}
		return o;
	}

	arrayStore(elem: RuntimeType, n: number): ArrayStore {
		const p = elem.prim ?? (elem.kind === 'enum' ? elem.enumUnderlying?.prim : null);
		switch (p) {
			case 'bool':
			case 'u1':
				return new Uint8Array(n);
			case 'i1':
				return new Int8Array(n);
			case 'i2':
				return new Int16Array(n);
			case 'u2':
			case 'char':
				return new Uint16Array(n);
			case 'i4':
			case 'u4':
			case 'i':
			case 'u':
				return new Int32Array(n);
			case 'r4':
				return new Float32Array(n);
			case 'r8':
				return new Float64Array(n);
			case 'i8':
			case 'u8':
				return new BigInt64Array(n);
		}
		const a = new Array(n);
		if (elem.kind === 'valuetype') {
			for (let i = 0; i < n; i++) a[i] = this.newStruct(elem);
		} else a.fill(null);
		return a;
	}

	newArray(elem: RuntimeType, n: number): ManagedArray {
		if (n < 0) throw this.exception('System.OverflowException', 'Arithmetic operation resulted in an overflow.');
		return new ManagedArray(this.arrayOf(elem), elem, this.arrayStore(elem, n));
	}

	newMultiArray(elem: RuntimeType, lengths: number[], lowerBounds?: number[]): ManagedArray {
		const total = lengths.reduce((a, b) => a * b, 1);
		return new ManagedArray(this.arrayOf(elem, lengths.length), elem, this.arrayStore(elem, total), lengths.length, lengths, lowerBounds);
	}

	arrayFrom(elem: RuntimeType, items: any[]): ManagedArray {
		const a = this.newArray(elem, items.length);
		for (let i = 0; i < items.length; i++) (a.data as any[])[i] = items[i];
		return a;
	}

	box(v: any, t: RuntimeType): any {
		if (!t.isValueType) return v;
		if (t.genericDef && t.genericDef.defName === 'System.Nullable`1') {
			const s = v as StructValue;
			if (!s || !s.f[0]) return null;
			return this.box(s.f[1], t.typeArgs[0]);
		}
		if (v instanceof StructValue) return new Boxed(t, v.clone());
		return new Boxed(t, v);
	}

	unboxValue(v: any, t: RuntimeType): any {
		if (t.genericDef && t.genericDef.defName === 'System.Nullable`1') {
			const s = this.newStruct(t);
			if (v !== null && v !== undefined) {
				s.f[0] = 1;
				s.f[1] = v instanceof Boxed ? (v.v instanceof StructValue ? v.v.clone() : v.v) : v;
			}
			return s;
		}
		if (!t.isValueType) {
			if (v !== null && !this.isInstance(v, t)) throw this.invalidCast(v, t);
			return v;
		}
		if (v === null || v === undefined) throw this.exception('System.NullReferenceException', 'Object reference not set to an instance of an object.');
		if (v instanceof Boxed) {
			if (v.type !== t && !this.sameUnderlying(v.type, t)) throw this.invalidCast(v, t);
			return v.v instanceof StructValue ? v.v.clone() : v.v;
		}
		if (v instanceof StructValue) return v.clone();
		return v;
	}

	private sameUnderlying(a: RuntimeType, b: RuntimeType): boolean {
		const pa = a.kind === 'enum' ? a.enumUnderlying?.prim : a.prim;
		const pb = b.kind === 'enum' ? b.enumUnderlying?.prim : b.prim;
		return !!pa && pa === pb;
	}

	unboxRef(v: any, t: RuntimeType): Ref {
		if (v === null || v === undefined) throw this.exception('System.NullReferenceException', 'Object reference not set to an instance of an object.');
		if (v instanceof Boxed) {
			if (v.type !== t && !this.sameUnderlying(v.type, t) && !(t.genericDef && t.genericDef.defName === 'System.Nullable`1')) throw this.invalidCast(v, t);
			return new BoxRef(v);
		}
		return new BoxRef({ v });
	}

	invalidCast(v: any, t: RuntimeType): ManagedException {
		const from = this.typeOf(v);
		return this.exception('System.InvalidCastException', `Unable to cast object of type '${from ? from.fullName : 'null'}' to type '${t.fullName}'.`);
	}

	hashOf(o: object): number {
		let h = this.hashIds.get(o);
		if (h === undefined) {
			h = this.nextHash = (Math.imul(this.nextHash, 1103515245) + 12345) & 0x3fffffff;
			this.hashIds.set(o, h);
		}
		return h;
	}

	// ------------------------------------------------------------ exceptions

	exception(typeName: string, message?: string, inner: any = null): ManagedException {
		let t: RuntimeType | null = this.nativeType(typeName);
		if (!t) t = this.findType(typeName) ?? this.nativeType('System.Exception')!;
		const obj = this.newObject(t);
		const h = this.exState(obj);
		if (message !== undefined) h.message = message;
		h.inner = inner;
		return new ManagedException(obj, `${t.fullName}: ${message ?? ''}`);
	}

	exState(obj: ManagedObject): { message: string | null; inner: any; stackTrace: string | null; data: any; hresult: number; paramName?: string | null } {
		if (!obj.h) obj.h = {};
		if (!('message' in obj.h)) {
			obj.h.message = null;
			obj.h.inner = null;
			obj.h.stackTrace = null;
			obj.h.hresult = -2146233088;
		}
		return obj.h;
	}

	exceptionMessage(obj: ManagedObject): string {
		const h = this.exState(obj);
		if (h.message !== null && h.message !== undefined) return h.message;
		const n = obj.type.fullName;
		return `Exception of type '${n}' was thrown.`;
	}

	// ------------------------------------------------------------- delegates

	initDelegate(self: ManagedObject, target: any, fn: any): void {
		const st: DelegateState = { target, method: fn.m, list: null };
		self.h = st;
	}

	makeDelegate(t: RuntimeType, target: any, m: RuntimeMethod): ManagedObject {
		const d = this.newObject(t);
		d.h = { target, method: m, list: null } as DelegateState;
		return d;
	}

	// a delegate whose body is TypeScript (for BCL callbacks such as Comparison<T>)
	makeNativeDelegate(t: RuntimeType, fn: (args: any[]) => any): ManagedObject {
		const m = new RuntimeMethod(t, 'Invoke', 0x16, 0, 0, null);
		m.native = (_rt, args) => fn(args);
		m.hasThis = false;
		return this.makeDelegate(t, null, m);
	}

	delegateEntries(d: ManagedObject): Array<{ target: any; method: RuntimeMethod }> {
		const st = d.h as DelegateState;
		if (!st) return [];
		return st.list ?? [{ target: st.target, method: st.method }];
	}

	combineDelegates(a: ManagedObject | null, b: ManagedObject | null): ManagedObject | null {
		if (!a) return b;
		if (!b) return a;
		const d = this.newObject(a.type);
		const list = [...this.delegateEntries(a), ...this.delegateEntries(b)];
		d.h = { target: list[list.length - 1].target, method: list[list.length - 1].method, list } as DelegateState;
		return d;
	}

	removeDelegate(a: ManagedObject | null, b: ManagedObject | null): ManagedObject | null {
		if (!a || !b) return a;
		const la = this.delegateEntries(a);
		const lb = this.delegateEntries(b);
		for (let i = la.length - lb.length; i >= 0; i--) {
			let match = true;
			for (let j = 0; j < lb.length; j++) {
				if (la[i + j].target !== lb[j].target || la[i + j].method.def !== lb[j].method.def) {
					match = false;
					break;
				}
			}
			if (match) {
				const rest = [...la.slice(0, i), ...la.slice(i + lb.length)];
				if (rest.length === 0) return null;
				const d = this.newObject(a.type);
				d.h = { target: rest[rest.length - 1].target, method: rest[rest.length - 1].method, list: rest.length > 1 ? rest : null } as DelegateState;
				return d;
			}
		}
		return a;
	}

	async invokeDelegate(d: ManagedObject | null, args: any[]): Promise<any> {
		if (!d) throw this.exception('System.NullReferenceException', 'Object reference not set to an instance of an object.');
		let result: any = undefined;
		for (const e of this.delegateEntries(d)) {
			let m = e.method;
			if (m.isStatic || !m.hasThis) {
				result = await this.invoke(m, args);
			} else {
				let target = e.target;
				if (m.isVirtual && target !== null) {
					const tt = this.typeOf(target);
					if (tt) m = this.resolveVirtual(tt, m);
				}
				if (m.declType.isValueType && !(target instanceof Ref)) target = new BoxRef(target instanceof Boxed ? target : { v: target });
				result = await this.invoke(m, [target, ...args]);
			}
		}
		return result;
	}

	// ----------------------------------------------------------- execution

	invoke(m: RuntimeMethod, args: any[]): Promise<any> {
		return this.interp.invoke(m, args);
	}

	async callVirtual(obj: any, name: string, args: any[] = []): Promise<any> {
		const t = this.typeOf(obj);
		if (!t) throw this.exception('System.NullReferenceException', 'Object reference not set to an instance of an object.');
		const m = this.findVirtualByName(t, name, args.length);
		if (!m) throw this.exception('System.MissingMethodException', `${t.fullName}.${name}`);
		let self = obj;
		if (m.declType.isValueType && obj instanceof Boxed) self = new BoxRef(obj);
		return this.invoke(m, [self, ...args]);
	}

	findVirtualByName(t: RuntimeType, name: string, argc: number): RuntimeMethod | null {
		for (let b: RuntimeType | null = t; b; b = b.ensureLoaded().baseType) {
			for (const m of b.findMethods(name)) {
				if (!m.isStatic && (m.paramCount === argc || m.paramCount === -1)) return m;
			}
		}
		return null;
	}

	// String conversion used by Console.WriteLine(object), String.Concat(object) and friends
	async toStr(v: any, declared?: RuntimeType): Promise<string> {
		if (v === null || v === undefined) return '';
		if (typeof v === 'string') return v;
		if (declared && declared.prim && !(v instanceof Boxed)) return this.primToString(v, declared.prim);
		if (declared && declared.kind === 'enum' && !(v instanceof Boxed)) return this.enumToString(declared, v);
		if (typeof v === 'number') return String(v);
		if (typeof v === 'bigint') return v.toString();
		if (v instanceof Boxed) {
			const t = v.type;
			const ov = this.findVirtualByName(t, 'ToString', 0);
			if (ov && !ov.declType.native) return String(await this.invoke(ov, [new BoxRef(v)]));
			if (t.prim) return this.primToString(v.v, t.prim);
			if (t.kind === 'enum') return this.enumToString(t, v.v);
		}
		if (declared && declared.kind === 'valuetype' && v instanceof StructValue) {
			const ov = this.findVirtualByName(v.type, 'ToString', 0);
			if (ov) return String(await this.invoke(ov, [new BoxRef({ v })]));
		}
		const r = await this.callVirtual(v instanceof StructValue ? this.box(v, v.type) : v, 'ToString');
		return r === null || r === undefined ? '' : String(r);
	}

	primToString(v: any, p: PrimCode): string {
		const fmt = this.services.formatPrimitive as ((v: any, p: PrimCode, format: string | null) => string) | undefined;
		if (fmt) return fmt(v, p, null);
		switch (p) {
			case 'bool':
				return v ? 'True' : 'False';
			case 'char':
				return String.fromCharCode(v);
			case 'u4':
			case 'u':
				return String(v >>> 0);
			case 'u8':
				return BigInt.asUintN(64, BigInt(v)).toString();
			default:
				return String(v);
		}
	}

	enumToString(t: RuntimeType, v: any): string {
		t.ensureLoaded();
		const val = typeof v === 'bigint' ? v : Number(v);
		const consts = t.fields.filter((f) => f.isLiteral || (f.isStatic && t.native && f.constant !== undefined));
		for (const f of consts) {
			// eslint-disable-next-line eqeqeq
			if (f.constant == val) return f.name;
		}
		const flags = t.native ? !!t.native.flagsEnum : this.hasFlagsAttribute(t);
		if (flags && typeof val === 'number' && val !== 0) {
			const names: string[] = [];
			let rest = val;
			for (const f of [...consts].sort((a, b) => Number(b.constant) - Number(a.constant))) {
				const c = Number(f.constant);
				if (c !== 0 && (rest & c) === c) {
					names.unshift(f.name);
					rest &= ~c;
				}
			}
			if (rest === 0 && names.length > 0) return names.join(', ');
		}
		return String(typeof val === 'number' && t.enumUnderlying?.prim === 'u4' ? val >>> 0 : val);
	}

	hasFlagsAttribute(t: RuntimeType): boolean {
		if (!t.assembly?.md) return false;
		const md = t.assembly.md;
		for (const r of md.rowsWhere(TABLE.CustomAttribute, 'parent', ((TABLE.TypeDef << 24) | t.rid) >>> 0)) {
			const ca = md.row(TABLE.CustomAttribute, r);
			try {
				const ctor = this.resolveMethodToken(t.assembly, ca.type, NO_CTX);
				if (ctor.declType.defName === 'System.FlagsAttribute') return true;
			} catch {
				// unresolvable attribute
			}
		}
		return false;
	}

	get currentThread(): ClrThread {
		return this.interp.currentThread;
	}

	// System.Type object for a runtime type
	typeObjectOf(t: RuntimeType): ManagedObject {
		if (!t.typeObject) {
			const o = this.newObject(this.type('System.RuntimeType'));
			o.h = { type: t };
			t.typeObject = o;
		}
		return t.typeObject;
	}
}



