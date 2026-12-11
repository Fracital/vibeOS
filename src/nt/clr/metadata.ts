// ECMA-335 partition II metadata reader: CLI header, metadata root, the #~ / #- table
// stream with every table defined in II.22, the #Strings, #US, #GUID and #Blob heaps,
// and the compressed signature encoding from II.23.2. Works on an "image view" where a
// byte offset equals an RVA, so the same code reads a file mapped by the PE loader and a
// file laid out by imageFromFile().

export const TABLE = {
	Module: 0x00,
	TypeRef: 0x01,
	TypeDef: 0x02,
	FieldPtr: 0x03,
	Field: 0x04,
	MethodPtr: 0x05,
	MethodDef: 0x06,
	ParamPtr: 0x07,
	Param: 0x08,
	InterfaceImpl: 0x09,
	MemberRef: 0x0a,
	Constant: 0x0b,
	CustomAttribute: 0x0c,
	FieldMarshal: 0x0d,
	DeclSecurity: 0x0e,
	ClassLayout: 0x0f,
	FieldLayout: 0x10,
	StandAloneSig: 0x11,
	EventMap: 0x12,
	EventPtr: 0x13,
	Event: 0x14,
	PropertyMap: 0x15,
	PropertyPtr: 0x16,
	Property: 0x17,
	MethodSemantics: 0x18,
	MethodImpl: 0x19,
	ModuleRef: 0x1a,
	TypeSpec: 0x1b,
	ImplMap: 0x1c,
	FieldRVA: 0x1d,
	EncLog: 0x1e,
	EncMap: 0x1f,
	Assembly: 0x20,
	AssemblyProcessor: 0x21,
	AssemblyOS: 0x22,
	AssemblyRef: 0x23,
	AssemblyRefProcessor: 0x24,
	AssemblyRefOS: 0x25,
	File: 0x26,
	ExportedType: 0x27,
	ManifestResource: 0x28,
	NestedClass: 0x29,
	GenericParam: 0x2a,
	MethodSpec: 0x2b,
	GenericParamConstraint: 0x2c,
} as const;

// pseudo table ids used only in tokens
export const TOKEN_STRING = 0x70;

export interface CodedIndexDef {
	bits: number;
	tables: number[];
}

// -1 marks tag values that the spec leaves unused
export const CODED: Record<string, CodedIndexDef> = {
	TypeDefOrRef: { bits: 2, tables: [TABLE.TypeDef, TABLE.TypeRef, TABLE.TypeSpec] },
	HasConstant: { bits: 2, tables: [TABLE.Field, TABLE.Param, TABLE.Property] },
	HasCustomAttribute: {
		bits: 5,
		tables: [
			TABLE.MethodDef, TABLE.Field, TABLE.TypeRef, TABLE.TypeDef, TABLE.Param, TABLE.InterfaceImpl,
			TABLE.MemberRef, TABLE.Module, TABLE.DeclSecurity, TABLE.Property, TABLE.Event, TABLE.StandAloneSig,
			TABLE.ModuleRef, TABLE.TypeSpec, TABLE.Assembly, TABLE.AssemblyRef, TABLE.File, TABLE.ExportedType,
			TABLE.ManifestResource, TABLE.GenericParam, TABLE.GenericParamConstraint, TABLE.MethodSpec,
		],
	},
	HasFieldMarshal: { bits: 1, tables: [TABLE.Field, TABLE.Param] },
	HasDeclSecurity: { bits: 2, tables: [TABLE.TypeDef, TABLE.MethodDef, TABLE.Assembly] },
	MemberRefParent: { bits: 3, tables: [TABLE.TypeDef, TABLE.TypeRef, TABLE.ModuleRef, TABLE.MethodDef, TABLE.TypeSpec] },
	HasSemantics: { bits: 1, tables: [TABLE.Event, TABLE.Property] },
	MethodDefOrRef: { bits: 1, tables: [TABLE.MethodDef, TABLE.MemberRef] },
	MemberForwarded: { bits: 1, tables: [TABLE.Field, TABLE.MethodDef] },
	Implementation: { bits: 2, tables: [TABLE.File, TABLE.AssemblyRef, TABLE.ExportedType] },
	CustomAttributeType: { bits: 3, tables: [-1, -1, TABLE.MethodDef, TABLE.MemberRef, -1] },
	ResolutionScope: { bits: 2, tables: [TABLE.Module, TABLE.ModuleRef, TABLE.AssemblyRef, TABLE.TypeRef] },
	TypeOrMethodDef: { bits: 1, tables: [TABLE.TypeDef, TABLE.MethodDef] },
};

// column kinds: 'u8' (stored as u16), 'u16', 'u32', 'str', 'guid', 'blob', a table id, or a coded index name
export type ColKind = 'u16' | 'u32' | 'str' | 'guid' | 'blob' | number | string;
export type Schema = Array<[string, ColKind]>;

export const SCHEMAS: Record<number, Schema> = {
	[TABLE.Module]: [['generation', 'u16'], ['name', 'str'], ['mvid', 'guid'], ['encId', 'guid'], ['encBaseId', 'guid']],
	[TABLE.TypeRef]: [['scope', 'ResolutionScope'], ['name', 'str'], ['namespace', 'str']],
	[TABLE.TypeDef]: [
		['flags', 'u32'], ['name', 'str'], ['namespace', 'str'], ['extends', 'TypeDefOrRef'],
		['fieldList', TABLE.Field], ['methodList', TABLE.MethodDef],
	],
	[TABLE.FieldPtr]: [['field', TABLE.Field]],
	[TABLE.Field]: [['flags', 'u16'], ['name', 'str'], ['signature', 'blob']],
	[TABLE.MethodPtr]: [['method', TABLE.MethodDef]],
	[TABLE.MethodDef]: [
		['rva', 'u32'], ['implFlags', 'u16'], ['flags', 'u16'], ['name', 'str'], ['signature', 'blob'],
		['paramList', TABLE.Param],
	],
	[TABLE.ParamPtr]: [['param', TABLE.Param]],
	[TABLE.Param]: [['flags', 'u16'], ['sequence', 'u16'], ['name', 'str']],
	[TABLE.InterfaceImpl]: [['class', TABLE.TypeDef], ['interface', 'TypeDefOrRef']],
	[TABLE.MemberRef]: [['parent', 'MemberRefParent'], ['name', 'str'], ['signature', 'blob']],
	[TABLE.Constant]: [['type', 'u16'], ['parent', 'HasConstant'], ['value', 'blob']],
	[TABLE.CustomAttribute]: [['parent', 'HasCustomAttribute'], ['type', 'CustomAttributeType'], ['value', 'blob']],
	[TABLE.FieldMarshal]: [['parent', 'HasFieldMarshal'], ['nativeType', 'blob']],
	[TABLE.DeclSecurity]: [['action', 'u16'], ['parent', 'HasDeclSecurity'], ['permissionSet', 'blob']],
	[TABLE.ClassLayout]: [['packingSize', 'u16'], ['classSize', 'u32'], ['parent', TABLE.TypeDef]],
	[TABLE.FieldLayout]: [['offset', 'u32'], ['field', TABLE.Field]],
	[TABLE.StandAloneSig]: [['signature', 'blob']],
	[TABLE.EventMap]: [['parent', TABLE.TypeDef], ['eventList', TABLE.Event]],
	[TABLE.EventPtr]: [['event', TABLE.Event]],
	[TABLE.Event]: [['flags', 'u16'], ['name', 'str'], ['eventType', 'TypeDefOrRef']],
	[TABLE.PropertyMap]: [['parent', TABLE.TypeDef], ['propertyList', TABLE.Property]],
	[TABLE.PropertyPtr]: [['property', TABLE.Property]],
	[TABLE.Property]: [['flags', 'u16'], ['name', 'str'], ['type', 'blob']],
	[TABLE.MethodSemantics]: [['semantics', 'u16'], ['method', TABLE.MethodDef], ['association', 'HasSemantics']],
	[TABLE.MethodImpl]: [['class', TABLE.TypeDef], ['body', 'MethodDefOrRef'], ['declaration', 'MethodDefOrRef']],
	[TABLE.ModuleRef]: [['name', 'str']],
	[TABLE.TypeSpec]: [['signature', 'blob']],
	[TABLE.ImplMap]: [['flags', 'u16'], ['member', 'MemberForwarded'], ['importName', 'str'], ['scope', TABLE.ModuleRef]],
	[TABLE.FieldRVA]: [['rva', 'u32'], ['field', TABLE.Field]],
	[TABLE.EncLog]: [['token', 'u32'], ['funcCode', 'u32']],
	[TABLE.EncMap]: [['token', 'u32']],
	[TABLE.Assembly]: [
		['hashAlgId', 'u32'], ['major', 'u16'], ['minor', 'u16'], ['build', 'u16'], ['revision', 'u16'],
		['flags', 'u32'], ['publicKey', 'blob'], ['name', 'str'], ['culture', 'str'],
	],
	[TABLE.AssemblyProcessor]: [['processor', 'u32']],
	[TABLE.AssemblyOS]: [['platformId', 'u32'], ['major', 'u32'], ['minor', 'u32']],
	[TABLE.AssemblyRef]: [
		['major', 'u16'], ['minor', 'u16'], ['build', 'u16'], ['revision', 'u16'], ['flags', 'u32'],
		['publicKeyOrToken', 'blob'], ['name', 'str'], ['culture', 'str'], ['hashValue', 'blob'],
	],
	[TABLE.AssemblyRefProcessor]: [['processor', 'u32'], ['assemblyRef', TABLE.AssemblyRef]],
	[TABLE.AssemblyRefOS]: [['platformId', 'u32'], ['major', 'u32'], ['minor', 'u32'], ['assemblyRef', TABLE.AssemblyRef]],
	[TABLE.File]: [['flags', 'u32'], ['name', 'str'], ['hashValue', 'blob']],
	[TABLE.ExportedType]: [
		['flags', 'u32'], ['typeDefId', 'u32'], ['name', 'str'], ['namespace', 'str'], ['implementation', 'Implementation'],
	],
	[TABLE.ManifestResource]: [['offset', 'u32'], ['flags', 'u32'], ['name', 'str'], ['implementation', 'Implementation']],
	[TABLE.NestedClass]: [['nested', TABLE.TypeDef], ['enclosing', TABLE.TypeDef]],
	[TABLE.GenericParam]: [['number', 'u16'], ['flags', 'u16'], ['owner', 'TypeOrMethodDef'], ['name', 'str']],
	[TABLE.MethodSpec]: [['method', 'MethodDefOrRef'], ['instantiation', 'blob']],
	[TABLE.GenericParamConstraint]: [['owner', TABLE.GenericParam], ['constraint', 'TypeDefOrRef']],
};

export type Row = Record<string, number>;

export interface CliHeader {
	majorRuntimeVersion: number;
	minorRuntimeVersion: number;
	metadataRva: number;
	metadataSize: number;
	flags: number;
	entryPointToken: number;
	resourcesRva: number;
	resourcesSize: number;
	strongNameRva: number;
	strongNameSize: number;
}

export const COMIMAGE_FLAGS_ILONLY = 0x1;
export const COMIMAGE_FLAGS_32BITREQUIRED = 0x2;
export const COMIMAGE_FLAGS_NATIVE_ENTRYPOINT = 0x10;

export class MetadataError extends Error {}

// image view: offset == RVA. Built from a mapped guest image or from raw file bytes.
export interface PeImageView {
	bytes: Uint8Array;
	isPe32Plus: boolean;
	dataDirectory(index: number): { rva: number; size: number };
}

function peHeaderOffsets(bytes: Uint8Array): { pe: number; opt: number; isPe32Plus: boolean; numSections: number; optSize: number } | null {
	if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return null;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const pe = dv.getUint32(0x3c, true);
	if (pe + 0x18 > bytes.length || dv.getUint32(pe, true) !== 0x4550) return null;
	const numSections = dv.getUint16(pe + 6, true);
	const optSize = dv.getUint16(pe + 20, true);
	const opt = pe + 24;
	const magic = dv.getUint16(opt, true);
	return { pe, opt, isPe32Plus: magic === 0x20b, numSections, optSize };
}

function makeView(bytes: Uint8Array, opt: number, isPe32Plus: boolean): PeImageView {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const ddBase = opt + (isPe32Plus ? 112 : 96);
	const count = dv.getUint32(opt + (isPe32Plus ? 108 : 92), true);
	return {
		bytes,
		isPe32Plus,
		dataDirectory(index: number) {
			if (index >= count) return { rva: 0, size: 0 };
			const off = ddBase + index * 8;
			if (off + 8 > bytes.length) return { rva: 0, size: 0 };
			return { rva: dv.getUint32(off, true), size: dv.getUint32(off + 4, true) };
		},
	};
}

// true when a PE file (raw bytes) or mapped image carries a CLI header (data directory 14)
export function isManagedPe(bytes: Uint8Array): boolean {
	const h = peHeaderOffsets(bytes);
	if (!h) return false;
	const view = makeView(bytes, h.opt, h.isPe32Plus);
	const dd = view.dataDirectory(14);
	return dd.rva !== 0 && dd.size >= 72;
}

// lays the sections of a PE file out at their RVAs
export function imageFromFile(file: Uint8Array): PeImageView {
	const h = peHeaderOffsets(file);
	if (!h) throw new MetadataError('not a PE image');
	const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
	const sizeOfImage = dv.getUint32(h.opt + 56, true);
	const sizeOfHeaders = dv.getUint32(h.opt + 60, true);
	const img = new Uint8Array(Math.max(sizeOfImage, sizeOfHeaders, 0x1000));
	img.set(file.subarray(0, Math.min(sizeOfHeaders, file.length)));
	const secBase = h.opt + h.optSize;
	for (let i = 0; i < h.numSections; i++) {
		const s = secBase + i * 40;
		const vsize = dv.getUint32(s + 8, true);
		const va = dv.getUint32(s + 12, true);
		const rawSize = dv.getUint32(s + 16, true);
		const rawPtr = dv.getUint32(s + 20, true);
		const n = Math.min(rawSize, vsize || rawSize, img.length - va, file.length - rawPtr);
		if (n > 0) img.set(file.subarray(rawPtr, rawPtr + n), va);
	}
	return makeView(img, h.opt, h.isPe32Plus);
}

// wraps an already mapped image (guest memory copy starting at the load base)
export function imageFromMapped(img: Uint8Array): PeImageView {
	const h = peHeaderOffsets(img);
	if (!h) throw new MetadataError('not a mapped PE image');
	return makeView(img, h.opt, h.isPe32Plus);
}

export function readCliHeader(view: PeImageView): CliHeader | null {
	const dd = view.dataDirectory(14);
	if (dd.rva === 0 || dd.rva + 72 > view.bytes.length) return null;
	const dv = new DataView(view.bytes.buffer, view.bytes.byteOffset, view.bytes.byteLength);
	const o = dd.rva;
	return {
		majorRuntimeVersion: dv.getUint16(o + 4, true),
		minorRuntimeVersion: dv.getUint16(o + 6, true),
		metadataRva: dv.getUint32(o + 8, true),
		metadataSize: dv.getUint32(o + 12, true),
		flags: dv.getUint32(o + 16, true),
		entryPointToken: dv.getUint32(o + 20, true),
		resourcesRva: dv.getUint32(o + 24, true),
		resourcesSize: dv.getUint32(o + 28, true),
		strongNameRva: dv.getUint32(o + 32, true),
		strongNameSize: dv.getUint32(o + 36, true),
	};
}

const utf8 = new TextDecoder('utf-8');
const utf16 = new TextDecoder('utf-16le');

// compressed unsigned integer reader over a byte array (II.23.2)
export class BlobReader {
	readonly b: Uint8Array;
	pos: number;
	readonly end: number;

	constructor(b: Uint8Array, pos = 0, end = b.length) {
		this.b = b;
		this.pos = pos;
		this.end = end;
	}

	get done(): boolean {
		return this.pos >= this.end;
	}

	u8(): number {
		if (this.pos >= this.end) throw new MetadataError('blob overrun');
		return this.b[this.pos++];
	}

	peek(): number {
		return this.pos < this.end ? this.b[this.pos] : -1;
	}

	u16(): number {
		const v = this.b[this.pos] | (this.b[this.pos + 1] << 8);
		this.pos += 2;
		return v;
	}

	u32(): number {
		const v = (this.b[this.pos] | (this.b[this.pos + 1] << 8) | (this.b[this.pos + 2] << 16) | (this.b[this.pos + 3] << 24)) >>> 0;
		this.pos += 4;
		return v;
	}

	i32(): number {
		return this.u32() | 0;
	}

	u64(): bigint {
		const lo = BigInt(this.u32());
		const hi = BigInt(this.u32());
		return (hi << 32n) | lo;
	}

	f32(): number {
		const dv = new DataView(this.b.buffer, this.b.byteOffset + this.pos, 4);
		this.pos += 4;
		return dv.getFloat32(0, true);
	}

	f64(): number {
		const dv = new DataView(this.b.buffer, this.b.byteOffset + this.pos, 8);
		this.pos += 8;
		return dv.getFloat64(0, true);
	}

	compressed(): number {
		const b0 = this.u8();
		if ((b0 & 0x80) === 0) return b0;
		if ((b0 & 0xc0) === 0x80) return ((b0 & 0x3f) << 8) | this.u8();
		const b1 = this.u8();
		const b2 = this.u8();
		const b3 = this.u8();
		return (((b0 & 0x1f) << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
	}

	compressedSigned(): number {
		const b0 = this.peek();
		const raw = this.compressed();
		let bits: number;
		if ((b0 & 0x80) === 0) bits = 7;
		else if ((b0 & 0xc0) === 0x80) bits = 14;
		else bits = 29;
		const negative = (raw & 1) !== 0;
		const value = raw >>> 1;
		if (!negative) return value;
		return value - (1 << (bits - 1));
	}

	// SerString used by custom attribute blobs: 0xFF is null
	serString(): string | null {
		if (this.peek() === 0xff) {
			this.pos++;
			return null;
		}
		const len = this.compressed();
		const s = utf8.decode(this.b.subarray(this.pos, this.pos + len));
		this.pos += len;
		return s;
	}

	bytes(n: number): Uint8Array {
		const out = this.b.subarray(this.pos, this.pos + n);
		this.pos += n;
		return out;
	}
}

// element types (II.23.1.16)
export const ET = {
	END: 0x00,
	VOID: 0x01,
	BOOLEAN: 0x02,
	CHAR: 0x03,
	I1: 0x04,
	U1: 0x05,
	I2: 0x06,
	U2: 0x07,
	I4: 0x08,
	U4: 0x09,
	I8: 0x0a,
	U8: 0x0b,
	R4: 0x0c,
	R8: 0x0d,
	STRING: 0x0e,
	PTR: 0x0f,
	BYREF: 0x10,
	VALUETYPE: 0x11,
	CLASS: 0x12,
	VAR: 0x13,
	ARRAY: 0x14,
	GENERICINST: 0x15,
	TYPEDBYREF: 0x16,
	I: 0x18,
	U: 0x19,
	FNPTR: 0x1b,
	OBJECT: 0x1c,
	SZARRAY: 0x1d,
	MVAR: 0x1e,
	CMOD_REQD: 0x1f,
	CMOD_OPT: 0x20,
	INTERNAL: 0x21,
	SENTINEL: 0x41,
	PINNED: 0x45,
	// custom attribute only
	TYPE: 0x50,
	BOXED: 0x51,
	ENUM: 0x55,
} as const;

export type TypeSig =
	| { k: 'prim'; et: number }
	| { k: 'class'; tok: number }
	| { k: 'valuetype'; tok: number }
	| { k: 'var'; n: number }
	| { k: 'mvar'; n: number }
	| { k: 'szarray'; elem: TypeSig }
	| { k: 'array'; elem: TypeSig; rank: number; sizes: number[]; lobounds: number[] }
	| { k: 'ptr'; elem: TypeSig }
	| { k: 'byref'; elem: TypeSig }
	| { k: 'ginst'; valueType: boolean; tok: number; args: TypeSig[] }
	| { k: 'fnptr'; sig: MethodSig };

export interface MethodSig {
	hasThis: boolean;
	explicitThis: boolean;
	callConv: number;
	genericParamCount: number;
	ret: TypeSig;
	params: TypeSig[];
	// params after the vararg sentinel
	varargStart: number;
}

export const CALLCONV = {
	DEFAULT: 0x0,
	C: 0x1,
	STDCALL: 0x2,
	THISCALL: 0x3,
	FASTCALL: 0x4,
	VARARG: 0x5,
	FIELD: 0x6,
	LOCAL_SIG: 0x7,
	PROPERTY: 0x8,
	GENERICINST: 0xa,
	GENERIC: 0x10,
	HASTHIS: 0x20,
	EXPLICITTHIS: 0x40,
} as const;

// decodes a TypeDefOrRefOrSpecEncoded value into a full metadata token
export function decodeTypeDefOrRefEncoded(v: number): number {
	const tag = v & 3;
	const idx = v >>> 2;
	const table = tag === 0 ? TABLE.TypeDef : tag === 1 ? TABLE.TypeRef : TABLE.TypeSpec;
	return ((table << 24) | idx) >>> 0;
}

export function readTypeSig(r: BlobReader): TypeSig {
	for (;;) {
		const et = r.u8();
		switch (et) {
			case ET.CMOD_OPT:
			case ET.CMOD_REQD:
				r.compressed();
				continue;
			case ET.PINNED:
				continue;
			case ET.SENTINEL:
				continue;
			case ET.VOID:
			case ET.BOOLEAN:
			case ET.CHAR:
			case ET.I1:
			case ET.U1:
			case ET.I2:
			case ET.U2:
			case ET.I4:
			case ET.U4:
			case ET.I8:
			case ET.U8:
			case ET.R4:
			case ET.R8:
			case ET.STRING:
			case ET.I:
			case ET.U:
			case ET.OBJECT:
			case ET.TYPEDBYREF:
				return { k: 'prim', et };
			case ET.PTR:
				return { k: 'ptr', elem: readTypeSig(r) };
			case ET.BYREF:
				return { k: 'byref', elem: readTypeSig(r) };
			case ET.VALUETYPE:
				return { k: 'valuetype', tok: decodeTypeDefOrRefEncoded(r.compressed()) };
			case ET.CLASS:
				return { k: 'class', tok: decodeTypeDefOrRefEncoded(r.compressed()) };
			case ET.VAR:
				return { k: 'var', n: r.compressed() };
			case ET.MVAR:
				return { k: 'mvar', n: r.compressed() };
			case ET.SZARRAY:
				return { k: 'szarray', elem: readTypeSig(r) };
			case ET.ARRAY: {
				const elem = readTypeSig(r);
				const rank = r.compressed();
				const nsizes = r.compressed();
				const sizes: number[] = [];
				for (let i = 0; i < nsizes; i++) sizes.push(r.compressed());
				const nlo = r.compressed();
				const lobounds: number[] = [];
				for (let i = 0; i < nlo; i++) lobounds.push(r.compressedSigned());
				return { k: 'array', elem, rank, sizes, lobounds };
			}
			case ET.GENERICINST: {
				const kind = r.u8();
				const tok = decodeTypeDefOrRefEncoded(r.compressed());
				const n = r.compressed();
				const args: TypeSig[] = [];
				for (let i = 0; i < n; i++) args.push(readTypeSig(r));
				return { k: 'ginst', valueType: kind === ET.VALUETYPE, tok, args };
			}
			case ET.FNPTR:
				return { k: 'fnptr', sig: readMethodSigFrom(r) };
			case ET.INTERNAL:
				r.u32();
				return { k: 'prim', et: ET.I };
			default:
				throw new MetadataError(`bad element type 0x${et.toString(16)} in signature`);
		}
	}
}

function readMethodSigFrom(r: BlobReader): MethodSig {
	const conv = r.u8();
	const hasThis = (conv & CALLCONV.HASTHIS) !== 0;
	const explicitThis = (conv & CALLCONV.EXPLICITTHIS) !== 0;
	let genericParamCount = 0;
	if ((conv & CALLCONV.GENERIC) !== 0) genericParamCount = r.compressed();
	const count = r.compressed();
	const ret = readTypeSig(r);
	const params: TypeSig[] = [];
	let varargStart = -1;
	for (let i = 0; i < count; i++) {
		if (r.peek() === ET.SENTINEL) {
			r.u8();
			varargStart = i;
		}
		params.push(readTypeSig(r));
	}
	return { hasThis, explicitThis, callConv: conv & 0x0f, genericParamCount, ret, params, varargStart };
}

export function readMethodSig(blob: Uint8Array): MethodSig {
	return readMethodSigFrom(new BlobReader(blob));
}

export function readFieldSig(blob: Uint8Array): TypeSig {
	const r = new BlobReader(blob);
	const conv = r.u8();
	if ((conv & 0x0f) !== CALLCONV.FIELD) throw new MetadataError('not a field signature');
	return readTypeSig(r);
}

export function readPropertySig(blob: Uint8Array): { hasThis: boolean; type: TypeSig; params: TypeSig[] } {
	const r = new BlobReader(blob);
	const conv = r.u8();
	const count = r.compressed();
	const type = readTypeSig(r);
	const params: TypeSig[] = [];
	for (let i = 0; i < count; i++) params.push(readTypeSig(r));
	return { hasThis: (conv & CALLCONV.HASTHIS) !== 0, type, params };
}

export function readLocalsSig(blob: Uint8Array): TypeSig[] {
	const r = new BlobReader(blob);
	const conv = r.u8();
	if (conv !== CALLCONV.LOCAL_SIG) throw new MetadataError('not a locals signature');
	const n = r.compressed();
	const out: TypeSig[] = [];
	for (let i = 0; i < n; i++) out.push(readTypeSig(r));
	return out;
}

export function readMethodSpecSig(blob: Uint8Array): TypeSig[] {
	const r = new BlobReader(blob);
	const conv = r.u8();
	if (conv !== CALLCONV.GENERICINST) throw new MetadataError('not a method spec signature');
	const n = r.compressed();
	const out: TypeSig[] = [];
	for (let i = 0; i < n; i++) out.push(readTypeSig(r));
	return out;
}

export interface ExceptionClause {
	flags: number;
	tryOffset: number;
	tryLength: number;
	handlerOffset: number;
	handlerLength: number;
	classToken: number;
	filterOffset: number;
}

export const EH_CLAUSE = { EXCEPTION: 0, FILTER: 1, FINALLY: 2, FAULT: 4 } as const;

export interface MethodBody {
	maxStack: number;
	initLocals: boolean;
	localVarSigTok: number;
	code: Uint8Array;
	clauses: ExceptionClause[];
}

export interface StreamHeader {
	offset: number;
	size: number;
	name: string;
}

export class Metadata {
	readonly view: PeImageView;
	readonly cli: CliHeader;
	readonly version: string;
	readonly streams: Map<string, StreamHeader>;
	private readonly root: number;
	private readonly strings: Uint8Array;
	private readonly blobs: Uint8Array;
	private readonly us: Uint8Array;
	private readonly guids: Uint8Array;
	readonly tables: Row[][] = [];
	readonly rowCounts: number[] = new Array(64).fill(0);
	private readonly stringCache = new Map<number, string>();
	private sortedIndex = new Map<string, Map<number, number[]>>();

	constructor(view: PeImageView) {
		this.view = view;
		const cli = readCliHeader(view);
		if (!cli) throw new MetadataError('image has no CLI header');
		this.cli = cli;
		const b = view.bytes;
		const root = cli.metadataRva;
		this.root = root;
		const r = new BlobReader(b, root);
		if (r.u32() !== 0x424a5342) throw new MetadataError('bad metadata signature');
		r.u16();
		r.u16();
		r.u32();
		const verLen = r.u32();
		this.version = utf8.decode(b.subarray(r.pos, r.pos + verLen)).replace(/\0+$/, '');
		r.pos += verLen;
		r.u16();
		const nStreams = r.u16();
		this.streams = new Map();
		for (let i = 0; i < nStreams; i++) {
			const offset = r.u32();
			const size = r.u32();
			let name = '';
			while (b[r.pos] !== 0) name += String.fromCharCode(b[r.pos++]);
			r.pos++;
			r.pos = (r.pos + 3) & ~3;
			this.streams.set(name, { offset: root + offset, size, name });
		}
		const sub = (name: string): Uint8Array => {
			const s = this.streams.get(name);
			return s ? b.subarray(s.offset, s.offset + s.size) : new Uint8Array(0);
		};
		this.strings = sub('#Strings');
		this.blobs = sub('#Blob');
		this.us = sub('#US');
		this.guids = sub('#GUID');
		const tableStream = this.streams.get('#~') ?? this.streams.get('#-');
		if (!tableStream) throw new MetadataError('metadata has no table stream');
		this.readTables(b.subarray(tableStream.offset, tableStream.offset + tableStream.size));
	}

	private readTables(t: Uint8Array): void {
		const r = new BlobReader(t);
		r.u32();
		r.u8();
		r.u8();
		const heapSizes = r.u8();
		r.u8();
		const valid = r.u64();
		r.u64();
		const present: number[] = [];
		for (let i = 0; i < 64; i++) {
			if ((valid >> BigInt(i)) & 1n) {
				present.push(i);
			}
		}
		for (const i of present) this.rowCounts[i] = r.u32();
		// EnC "extra data" dword in uncompressed streams
		if ((heapSizes & 0x40) !== 0) r.u32();
		const strSize = (heapSizes & 1) !== 0 ? 4 : 2;
		const guidSize = (heapSizes & 2) !== 0 ? 4 : 2;
		const blobSize = (heapSizes & 4) !== 0 ? 4 : 2;
		const codedSize = (name: string): number => {
			const def = CODED[name];
			let max = 0;
			for (const tid of def.tables) if (tid >= 0) max = Math.max(max, this.rowCounts[tid]);
			return max < 1 << (16 - def.bits) ? 2 : 4;
		};
		const colSize = (kind: ColKind): number => {
			if (kind === 'u16') return 2;
			if (kind === 'u32') return 4;
			if (kind === 'str') return strSize;
			if (kind === 'guid') return guidSize;
			if (kind === 'blob') return blobSize;
			if (typeof kind === 'number') return this.rowCounts[kind] < 0x10000 ? 2 : 4;
			return codedSize(kind);
		};
		for (const tid of present) {
			const schema = SCHEMAS[tid];
			const count = this.rowCounts[tid];
			if (!schema) throw new MetadataError(`unknown metadata table 0x${tid.toString(16)}`);
			const sizes = schema.map(([, k]) => colSize(k));
			const rows: Row[] = new Array(count);
			for (let i = 0; i < count; i++) {
				const row: Row = {};
				for (let c = 0; c < schema.length; c++) {
					const v = sizes[c] === 2 ? r.u16() : r.u32();
					const kind = schema[c][1];
					if (typeof kind === 'string' && CODED[kind]) {
						row[schema[c][0]] = this.decodeCoded(kind, v);
					} else if (typeof kind === 'number') {
						row[schema[c][0]] = v;
					} else {
						row[schema[c][0]] = v;
					}
				}
				rows[i] = row;
			}
			this.tables[tid] = rows;
		}
		for (let i = 0; i < 64; i++) if (!this.tables[i]) this.tables[i] = [];
	}

	// coded index value to full token (table << 24 | row)
	private decodeCoded(name: string, v: number): number {
		const def = CODED[name];
		const tag = v & ((1 << def.bits) - 1);
		const idx = v >>> def.bits;
		const tid = def.tables[tag];
		if (tid === undefined || tid < 0) return 0;
		return ((tid << 24) | idx) >>> 0;
	}

	str(idx: number): string {
		if (idx === 0) return '';
		const cached = this.stringCache.get(idx);
		if (cached !== undefined) return cached;
		let end = idx;
		while (end < this.strings.length && this.strings[end] !== 0) end++;
		const s = utf8.decode(this.strings.subarray(idx, end));
		this.stringCache.set(idx, s);
		return s;
	}

	blob(idx: number): Uint8Array {
		if (idx === 0 || idx >= this.blobs.length) return new Uint8Array(0);
		const r = new BlobReader(this.blobs, idx);
		const len = r.compressed();
		return this.blobs.subarray(r.pos, r.pos + len);
	}

	userString(idx: number): string {
		if (idx >= this.us.length) return '';
		const r = new BlobReader(this.us, idx);
		const len = r.compressed();
		const n = len > 0 ? len - 1 : 0;
		return utf16.decode(this.us.subarray(r.pos, r.pos + (n & ~1)));
	}

	guid(idx: number): Uint8Array {
		if (idx === 0) return new Uint8Array(16);
		return this.guids.subarray((idx - 1) * 16, idx * 16);
	}

	row(table: number, rid: number): Row {
		const rows = this.tables[table];
		const row = rows[rid - 1];
		if (!row) throw new MetadataError(`row ${rid} out of range for table 0x${table.toString(16)}`);
		return row;
	}

	rowOfToken(token: number): Row {
		return this.row(token >>> 24, token & 0xffffff);
	}

	count(table: number): number {
		return this.rowCounts[table];
	}

	// a list column ([start, next start) range) in TypeDef / MethodDef / EventMap / PropertyMap
	listRange(table: number, rid: number, col: string, target: number): [number, number] {
		const rows = this.tables[table];
		const start = rows[rid - 1][col];
		const end = rid < rows.length ? rows[rid][col] : this.rowCounts[target] + 1;
		return [start, Math.max(start, end)];
	}

	// rows of a table whose column refers to a value, for sorted lookup tables
	rowsWhere(table: number, col: string, value: number): number[] {
		const key = `${table}:${col}`;
		let idx = this.sortedIndex.get(key);
		if (!idx) {
			idx = new Map();
			const rows = this.tables[table];
			for (let i = 0; i < rows.length; i++) {
				const v = rows[i][col];
				let list = idx.get(v);
				if (!list) {
					list = [];
					idx.set(v, list);
				}
				list.push(i + 1);
			}
			this.sortedIndex.set(key, idx);
		}
		return idx.get(value) ?? [];
	}

	methodBody(rva: number): MethodBody {
		const b = this.view.bytes;
		const first = b[rva];
		if ((first & 3) === 2) {
			const size = first >>> 2;
			return { maxStack: 8, initLocals: false, localVarSigTok: 0, code: b.subarray(rva + 1, rva + 1 + size), clauses: [] };
		}
		const r = new BlobReader(b, rva);
		const flagsSize = r.u16();
		const flags = flagsSize & 0x0fff;
		const headerSize = (flagsSize >>> 12) * 4;
		const maxStack = r.u16();
		const codeSize = r.u32();
		const localVarSigTok = r.u32();
		const codeStart = rva + headerSize;
		const code = b.subarray(codeStart, codeStart + codeSize);
		const clauses: ExceptionClause[] = [];
		if ((flags & 0x8) !== 0) {
			let p = (codeStart + codeSize + 3) & ~3;
			for (;;) {
				const kind = b[p];
				const fat = (kind & 0x40) !== 0;
				const sr = new BlobReader(b, p + 1);
				let dataSize: number;
				if (fat) {
					dataSize = b[p + 1] | (b[p + 2] << 8) | (b[p + 3] << 16);
				} else {
					dataSize = b[p + 1];
				}
				if ((kind & 0x1) !== 0) {
					const n = fat ? Math.floor((dataSize - 4) / 24) : Math.floor((dataSize - 4) / 12);
					sr.pos = p + 4;
					for (let i = 0; i < n; i++) {
						if (fat) {
							const cflags = sr.u32();
							const tryOffset = sr.u32();
							const tryLength = sr.u32();
							const handlerOffset = sr.u32();
							const handlerLength = sr.u32();
							const extra = sr.u32();
							clauses.push({
								flags: cflags,
								tryOffset,
								tryLength,
								handlerOffset,
								handlerLength,
								classToken: cflags === EH_CLAUSE.FILTER ? 0 : extra,
								filterOffset: cflags === EH_CLAUSE.FILTER ? extra : 0,
							});
						} else {
							const cflags = sr.u16();
							const tryOffset = sr.u16();
							const tryLength = sr.u8();
							const handlerOffset = sr.u16();
							const handlerLength = sr.u8();
							const extra = sr.u32();
							clauses.push({
								flags: cflags,
								tryOffset,
								tryLength,
								handlerOffset,
								handlerLength,
								classToken: cflags === EH_CLAUSE.FILTER ? 0 : extra,
								filterOffset: cflags === EH_CLAUSE.FILTER ? extra : 0,
							});
						}
					}
				}
				if ((kind & 0x80) === 0) break;
				p = (p + dataSize + 3) & ~3;
			}
		}
		return { maxStack, initLocals: (flags & 0x10) !== 0, localVarSigTok, code, clauses };
	}

	// raw bytes at an RVA, for FieldRVA initial data (RuntimeHelpers.InitializeArray)
	rvaBytes(rva: number, size: number): Uint8Array {
		return this.view.bytes.subarray(rva, rva + size);
	}

	// managed resource blob by offset into the CLI resources directory
	resourceData(offset: number): Uint8Array | null {
		const base = this.cli.resourcesRva + offset;
		if (this.cli.resourcesRva === 0 || base + 4 > this.view.bytes.length) return null;
		const dv = new DataView(this.view.bytes.buffer, this.view.bytes.byteOffset, this.view.bytes.byteLength);
		const len = dv.getUint32(base, true);
		return this.view.bytes.subarray(base + 4, base + 4 + len);
	}

	get rootOffset(): number {
		return this.root;
	}
}

export function tokenTable(tok: number): number {
	return tok >>> 24;
}

export function tokenRid(tok: number): number {
	return tok & 0xffffff;
}
