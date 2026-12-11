// Runtime type system objects: types, fields and methods, whether they come from
// assembly metadata or from the TypeScript BCL. Closed generic instantiations are
// separate RuntimeType / RuntimeMethod objects that share the definition's metadata.

import type { MethodSig, TypeSig } from './metadata';
import type { Metadata } from './metadata';
import type { ClrRuntime } from './runtime';
import type { CompiledBody } from './compiler';

export type TypeKind = 'class' | 'valuetype' | 'interface' | 'enum' | 'array' | 'byref' | 'ptr' | 'genericParam';

// primitive storage codes, used to normalise stores and pick array backing stores
export type PrimCode = 'bool' | 'char' | 'i1' | 'u1' | 'i2' | 'u2' | 'i4' | 'u4' | 'i8' | 'u8' | 'r4' | 'r8' | 'i' | 'u';

export type NativeImpl = (rt: ClrRuntime, args: any[], m: RuntimeMethod) => any;

export interface NativeTypeDef {
	ns: string;
	name: string;
	// assembly the type lives in (mscorlib by default)
	assembly?: string;
	kind?: TypeKind;
	base?: string | null;
	interfaces?: string[];
	generic?: number;
	abstract?: boolean;
	sealed?: boolean;
	// instance and static fields visible to IL ([name, type, static?, initial value])
	fields?: Array<[string, string, boolean?, any?]>;
	// key: "[static ][virtual ]Name(paramType,...)" with types as C# keywords or full names
	methods?: Record<string, NativeImpl>;
	// called when a new instance or default struct value is created
	init?: (rt: ClrRuntime, obj: any) => void;
	enumValues?: Record<string, number>;
	flagsEnum?: boolean;
	prim?: PrimCode;
	// members missing from the definition become property bags instead of errors
	lenient?: boolean;
	// delegate type: Invoke is generated
	delegate?: boolean;
}

export class RuntimeAssembly {
	name: string;
	md: Metadata | null;
	version: number[];
	location: string;
	// TypeDef rid -> type
	readonly typeDefs = new Map<number, RuntimeType>();
	readonly byName = new Map<string, RuntimeType>();
	readonly memberCache = new Map<number, any>();
	entryPoint: number;

	constructor(name: string, md: Metadata | null, location = '') {
		this.name = name;
		this.md = md;
		this.version = [0, 0, 0, 0];
		this.location = location;
		this.entryPoint = md ? md.cli.entryPointToken : 0;
	}
}

let nextTypeId = 1;

export class RuntimeType {
	readonly id = nextTypeId++;
	readonly rt: ClrRuntime;
	name: string;
	namespace: string;
	kind: TypeKind;
	flags = 0;
	assembly: RuntimeAssembly | null;
	declaringType: RuntimeType | null = null;
	// metadata TypeDef row when the type comes from an assembly
	rid = 0;
	native: NativeTypeDef | null = null;
	// generics
	genericDef: RuntimeType | null = null;
	typeArgs: RuntimeType[] = [];
	genericParamCount = 0;
	// arrays, pointers, byrefs, generic params
	elem: RuntimeType | null = null;
	rank = 0;
	szArray = true;
	genericParamIndex = -1;
	genericParamIsMethod = false;
	prim: PrimCode | null = null;
	enumUnderlying: RuntimeType | null = null;
	isDelegate = false;

	baseType: RuntimeType | null = null;
	interfaces: RuntimeType[] = [];
	fields: RuntimeField[] = [];
	methods: RuntimeMethod[] = [];
	instanceSlots = 0;
	statics: any[] = [];
	cctorState = 0;
	loaded = false;
	lenient = false;

	readonly instances = new Map<string, RuntimeType>();
	arrayTypeCache: RuntimeType | null = null;
	byRefCache: RuntimeType | null = null;
	ptrCache: RuntimeType | null = null;
	readonly vcache = new Map<RuntimeMethod, RuntimeMethod>();
	readonly methodsByName = new Map<string, RuntimeMethod[]>();
	// lazily created System.Type object
	typeObject: any = null;

	constructor(rt: ClrRuntime, ns: string, name: string, kind: TypeKind, assembly: RuntimeAssembly | null) {
		this.rt = rt;
		this.namespace = ns;
		this.name = name;
		this.kind = kind;
		this.assembly = assembly;
	}

	get isValueType(): boolean {
		return this.kind === 'valuetype' || this.kind === 'enum';
	}

	get isInterface(): boolean {
		return this.kind === 'interface';
	}

	get isArray(): boolean {
		return this.kind === 'array';
	}

	get isGenericDefinition(): boolean {
		return this.genericParamCount > 0 && this.genericDef === null;
	}

	// "Namespace.Outer+Inner`1" without type arguments
	get defName(): string {
		if (this.declaringType) return `${this.declaringType.defName}+${this.name}`;
		return this.namespace ? `${this.namespace}.${this.name}` : this.name;
	}

	// Type.ToString() style: System.Collections.Generic.List`1[System.Int32]
	get fullName(): string {
		switch (this.kind) {
			case 'array':
				return `${this.elem!.fullName}[${this.szArray ? '' : ','.repeat(this.rank - 1)}]`;
			case 'byref':
				return `${this.elem!.fullName}&`;
			case 'ptr':
				return `${this.elem!.fullName}*`;
			case 'genericParam':
				return this.name;
		}
		const base = (this.genericDef ?? this).defName;
		if (this.typeArgs.length > 0) return `${base}[${this.typeArgs.map((t) => t.fullName).join(',')}]`;
		return base;
	}

	toString(): string {
		return this.fullName;
	}

	ensureLoaded(): this {
		if (!this.loaded) this.rt.loadTypeMembers(this);
		return this;
	}

	findMethods(name: string): RuntimeMethod[] {
		this.ensureLoaded();
		return this.methodsByName.get(name) ?? [];
	}

	findField(name: string): RuntimeField | null {
		this.ensureLoaded();
		for (let t: RuntimeType | null = this; t; t = t.baseType) {
			t.ensureLoaded();
			for (const f of t.fields) if (f.name === name) return f;
		}
		return null;
	}

	isSubclassOf(other: RuntimeType): boolean {
		for (let t = this.ensureLoaded().baseType; t; t = t.ensureLoaded().baseType) {
			if (t === other) return true;
		}
		return false;
	}
}

export class RuntimeField {
	declType: RuntimeType;
	name: string;
	flags: number;
	rid: number;
	sig: TypeSig | null;
	nativeTypeName: string | null = null;
	slot = -1;
	private resolvedType: RuntimeType | null = null;
	constant: any = undefined;
	rva = 0;

	constructor(declType: RuntimeType, name: string, flags: number, rid: number, sig: TypeSig | null) {
		this.declType = declType;
		this.name = name;
		this.flags = flags;
		this.rid = rid;
		this.sig = sig;
	}

	get isStatic(): boolean {
		return (this.flags & 0x10) !== 0;
	}

	get isLiteral(): boolean {
		return (this.flags & 0x40) !== 0;
	}

	get type(): RuntimeType {
		if (!this.resolvedType) this.resolvedType = this.declType.rt.fieldType(this);
		return this.resolvedType;
	}
}

export interface PInvokeInfo {
	dll: string;
	entry: string;
	flags: number;
}

let nextMethodId = 1;

export class RuntimeMethod {
	readonly id = nextMethodId++;
	declType: RuntimeType;
	name: string;
	flags: number;
	implFlags: number;
	rid: number;
	sig: MethodSig | null;
	// generic method definition this instantiation came from (itself when not instantiated)
	def: RuntimeMethod;
	methodArgs: RuntimeType[] = [];
	genericParamCount = 0;
	native: NativeImpl | null = null;
	nativeKey = '';
	// canonical parameter list used to match overrides and member references
	sigKey = '';
	// parameter list with generic parameters left as !n / !!n, used to bind member references
	rawKey = '';
	paramCount = 0;
	hasThis = true;
	pinvoke: PInvokeInfo | null = null;
	compiled: CompiledBody | null = null;
	private resolvedParams: RuntimeType[] | null = null;
	private resolvedRet: RuntimeType | null = null;
	readonly instCache = new Map<string, RuntimeMethod>();
	// explicit interface implementations (MethodImpl) this method provides
	overrides: RuntimeMethod[] = [];
	// call-site signature when a member reference bound by name only to a native method
	siteParams: RuntimeType[] | null = null;
	siteRet: RuntimeType | null = null;
	callCount = 0;

	constructor(declType: RuntimeType, name: string, flags: number, implFlags: number, rid: number, sig: MethodSig | null) {
		this.declType = declType;
		this.name = name;
		this.flags = flags;
		this.implFlags = implFlags;
		this.rid = rid;
		this.sig = sig;
		this.def = this;
		if (sig) {
			this.hasThis = sig.hasThis;
			this.paramCount = sig.params.length;
			this.genericParamCount = sig.genericParamCount;
		} else {
			this.hasThis = (flags & 0x10) === 0;
		}
	}

	get isStatic(): boolean {
		return (this.flags & 0x10) !== 0;
	}

	get isVirtual(): boolean {
		return (this.flags & 0x40) !== 0;
	}

	get isAbstract(): boolean {
		return (this.flags & 0x400) !== 0;
	}

	get isNewSlot(): boolean {
		return (this.flags & 0x100) !== 0;
	}

	get isCtor(): boolean {
		return this.name === '.ctor';
	}

	// runtime-implemented (delegate Invoke / ctor)
	get isRuntimeImpl(): boolean {
		return (this.implFlags & 0x3) === 0x3;
	}

	get paramTypes(): RuntimeType[] {
		if (this.siteParams) return this.siteParams;
		if (!this.resolvedParams) this.resolvedParams = this.declType.rt.methodParamTypes(this);
		return this.resolvedParams;
	}

	get retType(): RuntimeType {
		if (this.siteRet) return this.siteRet;
		if (!this.resolvedRet) this.resolvedRet = this.declType.rt.methodRetType(this);
		return this.resolvedRet;
	}

	get fullName(): string {
		const ga = this.methodArgs.length > 0 ? `[${this.methodArgs.map((t) => t.fullName).join(',')}]` : '';
		return `${this.declType.fullName}.${this.name}${ga}`;
	}

	toString(): string {
		return `${this.fullName}(${this.sigKey})`;
	}
}
