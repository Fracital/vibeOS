// JVM ClassFile binary parser supporting Java 1.1 through Java 8 (class versions 45..52).

export const CLASS_MAGIC = 0xcafebabe;

export const ACC_PUBLIC = 0x0001;
export const ACC_PRIVATE = 0x0002;
export const ACC_PROTECTED = 0x0004;
export const ACC_STATIC = 0x0008;
export const ACC_FINAL = 0x0010;
export const ACC_SUPER = 0x0020;
export const ACC_SYNCHRONIZED = 0x0020;
export const ACC_VOLATILE = 0x0040;
export const ACC_BRIDGE = 0x0040;
export const ACC_TRANSIENT = 0x0080;
export const ACC_VARARGS = 0x0080;
export const ACC_NATIVE = 0x0100;
export const ACC_INTERFACE = 0x0200;
export const ACC_ABSTRACT = 0x0400;
export const ACC_STRICT = 0x0800;
export const ACC_SYNTHETIC = 0x1000;
export const ACC_ANNOTATION = 0x2000;
export const ACC_ENUM = 0x4000;

export const ConstantTag = {
	Utf8: 1,
	Integer: 3,
	Float: 4,
	Long: 5,
	Double: 6,
	Class: 7,
	String: 8,
	Fieldref: 9,
	Methodref: 10,
	InterfaceMethodref: 11,
	NameAndType: 12,
	MethodHandle: 15,
	MethodType: 16,
	InvokeDynamic: 18,
} as const;
export type ConstantTag = (typeof ConstantTag)[keyof typeof ConstantTag];

export const MethodHandleKind = {
	GetField: 1,
	GetStatic: 2,
	PutField: 3,
	PutStatic: 4,
	InvokeVirtual: 5,
	InvokeStatic: 6,
	InvokeSpecial: 7,
	NewInvokeSpecial: 8,
	InvokeInterface: 9,
} as const;
export type MethodHandleKind = (typeof MethodHandleKind)[keyof typeof MethodHandleKind];

export type ConstantPoolEntry =
	| { tag: typeof ConstantTag.Utf8; value: string }
	| { tag: typeof ConstantTag.Integer; value: number }
	| { tag: typeof ConstantTag.Float; value: number }
	| { tag: typeof ConstantTag.Long; value: bigint }
	| { tag: typeof ConstantTag.Double; value: number }
	| { tag: typeof ConstantTag.Class; nameIndex: number }
	| { tag: typeof ConstantTag.String; stringIndex: number }
	| { tag: typeof ConstantTag.Fieldref; classIndex: number; nameAndTypeIndex: number }
	| { tag: typeof ConstantTag.Methodref; classIndex: number; nameAndTypeIndex: number }
	| { tag: typeof ConstantTag.InterfaceMethodref; classIndex: number; nameAndTypeIndex: number }
	| { tag: typeof ConstantTag.NameAndType; nameIndex: number; descriptorIndex: number }
	| { tag: typeof ConstantTag.MethodHandle; referenceKind: MethodHandleKind; referenceIndex: number }
	| { tag: typeof ConstantTag.MethodType; descriptorIndex: number }
	| { tag: typeof ConstantTag.InvokeDynamic; bootstrapMethodAttrIndex: number; nameAndTypeIndex: number };

export interface ExceptionTableEntry {
	startPc: number;
	endPc: number;
	handlerPc: number;
	catchTypeIndex: number;
	catchType: string | null;
}

export interface LineNumberEntry {
	startPc: number;
	lineNumber: number;
}

export interface CodeAttribute {
	maxStack: number;
	maxLocals: number;
	code: Uint8Array;
	exceptionTable: ExceptionTableEntry[];
	lineNumbers: LineNumberEntry[];
}

export interface BootstrapMethodEntry {
	bootstrapMethodRef: number;
	bootstrapArguments: number[];
}

export interface InnerClassEntry {
	innerClass: string | null;
	outerClass: string | null;
	innerName: string | null;
	accessFlags: number;
}

export interface AnnotationEntry {
	type: string;
	elements: Record<string, unknown>;
}

export interface RawAttribute {
	name: string;
	data: Uint8Array;
}

export interface FieldInfo {
	accessFlags: number;
	name: string;
	descriptor: string;
	signature: string | null;
	constantValueIndex: number;
	annotations: AnnotationEntry[];
}

export interface MethodInfo {
	accessFlags: number;
	name: string;
	descriptor: string;
	signature: string | null;
	code: CodeAttribute | null;
	exceptions: string[];
	annotations: AnnotationEntry[];
}

export interface ClassFile {
	minorVersion: number;
	majorVersion: number;
	constantPool: Array<ConstantPoolEntry | null>;
	accessFlags: number;
	thisClass: string;
	superClass: string | null;
	interfaces: string[];
	fields: FieldInfo[];
	methods: MethodInfo[];
	sourceFile: string | null;
	signature: string | null;
	bootstrapMethods: BootstrapMethodEntry[];
	innerClasses: InnerClassEntry[];
	annotations: AnnotationEntry[];
	enclosingMethod: { className: string; methodName: string | null; methodDescriptor: string | null } | null;
}

export interface ParsedMethodDescriptor {
	params: string[];
	returnType: string;
	paramSlots: number;
}

// decodes JVM modified UTF-8 (CESU-8 with 2-byte NUL 0xC0 0x80)
export function decodeModifiedUtf8(bytes: Uint8Array, offset: number, length: number): string {
	const end = offset + length;
	let out = '';
	let i = offset;
	while (i < end) {
		const b1 = bytes[i++];
		if ((b1 & 0x80) === 0) {
			out += String.fromCharCode(b1);
		} else if ((b1 & 0xe0) === 0xc0) {
			const b2 = bytes[i++];
			out += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
		} else if ((b1 & 0xf0) === 0xe0) {
			const b2 = bytes[i++];
			const b3 = bytes[i++];
			out += String.fromCharCode(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
		} else {
			out += String.fromCharCode(b1);
		}
	}
	return out;
}

export function cpUtf8(cp: Array<ConstantPoolEntry | null>, index: number): string {
	const entry = cp[index];
	if (!entry || entry.tag !== ConstantTag.Utf8) {
		throw new Error(`Invalid UTF8 constant pool index ${index}`);
	}
	return entry.value;
}

export function cpClassName(cp: Array<ConstantPoolEntry | null>, index: number): string {
	const entry = cp[index];
	if (!entry || entry.tag !== ConstantTag.Class) {
		throw new Error(`Invalid Class constant pool index ${index}`);
	}
	return cpUtf8(cp, entry.nameIndex);
}

export function cpNameAndType(
	cp: Array<ConstantPoolEntry | null>,
	index: number
): { name: string; descriptor: string } {
	const entry = cp[index];
	if (!entry || entry.tag !== ConstantTag.NameAndType) {
		throw new Error(`Invalid NameAndType constant pool index ${index}`);
	}
	return {
		name: cpUtf8(cp, entry.nameIndex),
		descriptor: cpUtf8(cp, entry.descriptorIndex),
	};
}

export function cpMemberRef(
	cp: Array<ConstantPoolEntry | null>,
	index: number
): { tag: ConstantTag; className: string; name: string; descriptor: string } {
	const entry = cp[index];
	if (
		!entry ||
		(entry.tag !== ConstantTag.Fieldref &&
			entry.tag !== ConstantTag.Methodref &&
			entry.tag !== ConstantTag.InterfaceMethodref)
	) {
		throw new Error(`Invalid MemberRef constant pool index ${index}`);
	}
	const nat = cpNameAndType(cp, entry.nameAndTypeIndex);
	return {
		tag: entry.tag,
		className: cpClassName(cp, entry.classIndex),
		name: nat.name,
		descriptor: nat.descriptor,
	};
}

class BinaryReader {
	readonly view: DataView;
	readonly bytes: Uint8Array;
	pos: number;

	constructor(bytes: Uint8Array, offset = 0) {
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.pos = offset;
	}

	u1(): number {
		return this.bytes[this.pos++];
	}

	u2(): number {
		const v = this.view.getUint16(this.pos, false);
		this.pos += 2;
		return v;
	}

	u4(): number {
		const v = this.view.getUint32(this.pos, false);
		this.pos += 4;
		return v;
	}

	i4(): number {
		const v = this.view.getInt32(this.pos, false);
		this.pos += 4;
		return v;
	}

	i8(): bigint {
		const v = this.view.getBigInt64(this.pos, false);
		this.pos += 8;
		return v;
	}

	f4(): number {
		const v = this.view.getFloat32(this.pos, false);
		this.pos += 4;
		return v;
	}

	f8(): number {
		const v = this.view.getFloat64(this.pos, false);
		this.pos += 8;
		return v;
	}

	slice(len: number): Uint8Array {
		const out = this.bytes.subarray(this.pos, this.pos + len);
		this.pos += len;
		return out;
	}
}

function readElementValue(r: BinaryReader, cp: Array<ConstantPoolEntry | null>): unknown {
	const tag = String.fromCharCode(r.u1());
	switch (tag) {
		case 'B':
		case 'C':
		case 'D':
		case 'F':
		case 'I':
		case 'J':
		case 'S':
		case 'Z':
		case 's': {
			const idx = r.u2();
			const entry = cp[idx];
			if (!entry) return null;
			if (
				entry.tag === ConstantTag.Utf8 ||
				entry.tag === ConstantTag.Integer ||
				entry.tag === ConstantTag.Float ||
				entry.tag === ConstantTag.Long ||
				entry.tag === ConstantTag.Double
			) {
				return entry.value;
			}
			return idx;
		}
		case 'e': {
			const typeName = cpUtf8(cp, r.u2());
			const constName = cpUtf8(cp, r.u2());
			return { enumType: typeName, constName };
		}
		case 'c':
			return cpUtf8(cp, r.u2());
		case '@':
			return readAnnotation(r, cp);
		case '[': {
			const count = r.u2();
			const values: unknown[] = [];
			for (let i = 0; i < count; i++) values.push(readElementValue(r, cp));
			return values;
		}
		default:
			return null;
	}
}

function readAnnotation(r: BinaryReader, cp: Array<ConstantPoolEntry | null>): AnnotationEntry {
	const type = cpUtf8(cp, r.u2());
	const numPairs = r.u2();
	const elements: Record<string, unknown> = {};
	for (let i = 0; i < numPairs; i++) {
		const key = cpUtf8(cp, r.u2());
		elements[key] = readElementValue(r, cp);
	}
	return { type, elements };
}

function parseAnnotationsAttr(data: Uint8Array, cp: Array<ConstantPoolEntry | null>): AnnotationEntry[] {
	const r = new BinaryReader(data);
	const count = r.u2();
	const result: AnnotationEntry[] = [];
	for (let i = 0; i < count; i++) {
		result.push(readAnnotation(r, cp));
	}
	return result;
}

function readRawAttributes(r: BinaryReader, cp: Array<ConstantPoolEntry | null>): RawAttribute[] {
	const count = r.u2();
	const attrs: RawAttribute[] = [];
	for (let i = 0; i < count; i++) {
		const nameIndex = r.u2();
		const len = r.u4();
		const data = r.slice(len);
		attrs.push({ name: cpUtf8(cp, nameIndex), data });
	}
	return attrs;
}

function parseCodeAttribute(data: Uint8Array, cp: Array<ConstantPoolEntry | null>): CodeAttribute {
	const r = new BinaryReader(data);
	const maxStack = r.u2();
	const maxLocals = r.u2();
	const codeLen = r.u4();
	const code = new Uint8Array(r.slice(codeLen));
	const exLen = r.u2();
	const exceptionTable: ExceptionTableEntry[] = [];
	for (let i = 0; i < exLen; i++) {
		const startPc = r.u2();
		const endPc = r.u2();
		const handlerPc = r.u2();
		const catchTypeIndex = r.u2();
		exceptionTable.push({
			startPc,
			endPc,
			handlerPc,
			catchTypeIndex,
			catchType: catchTypeIndex === 0 ? null : cpClassName(cp, catchTypeIndex),
		});
	}
	const subAttrs = readRawAttributes(r, cp);
	const lineNumbers: LineNumberEntry[] = [];
	for (const attr of subAttrs) {
		if (attr.name === 'LineNumberTable') {
			const lr = new BinaryReader(attr.data);
			const n = lr.u2();
			for (let i = 0; i < n; i++) {
				lineNumbers.push({ startPc: lr.u2(), lineNumber: lr.u2() });
			}
		}
	}
	return { maxStack, maxLocals, code, exceptionTable, lineNumbers };
}

export function parseClassFile(bytes: Uint8Array): ClassFile {
	const r = new BinaryReader(bytes);
	const magic = r.u4();
	if (magic !== CLASS_MAGIC) {
		throw new Error(`Invalid class file magic: 0x${magic.toString(16)}`);
	}
	const minorVersion = r.u2();
	const majorVersion = r.u2();
	if (majorVersion < 45 || majorVersion > 52) {
		throw new Error(`Unsupported class file version ${majorVersion}.${minorVersion} (expected 45..52 / Java 1.1..8)`);
	}

	const cpCount = r.u2();
	const cp: Array<ConstantPoolEntry | null> = new Array(cpCount).fill(null);
	for (let i = 1; i < cpCount; i++) {
		const tag = r.u1() as ConstantTag;
		switch (tag) {
			case ConstantTag.Utf8: {
				const len = r.u2();
				const str = decodeModifiedUtf8(r.bytes, r.pos, len);
				r.pos += len;
				cp[i] = { tag, value: str };
				break;
			}
			case ConstantTag.Integer:
				cp[i] = { tag, value: r.i4() };
				break;
			case ConstantTag.Float:
				cp[i] = { tag, value: r.f4() };
				break;
			case ConstantTag.Long:
				cp[i] = { tag, value: r.i8() };
				i++;
				break;
			case ConstantTag.Double:
				cp[i] = { tag, value: r.f8() };
				i++;
				break;
			case ConstantTag.Class:
				cp[i] = { tag, nameIndex: r.u2() };
				break;
			case ConstantTag.String:
				cp[i] = { tag, stringIndex: r.u2() };
				break;
			case ConstantTag.Fieldref:
			case ConstantTag.Methodref:
			case ConstantTag.InterfaceMethodref:
				cp[i] = { tag, classIndex: r.u2(), nameAndTypeIndex: r.u2() };
				break;
			case ConstantTag.NameAndType:
				cp[i] = { tag, nameIndex: r.u2(), descriptorIndex: r.u2() };
				break;
			case ConstantTag.MethodHandle:
				cp[i] = { tag, referenceKind: r.u1() as MethodHandleKind, referenceIndex: r.u2() };
				break;
			case ConstantTag.MethodType:
				cp[i] = { tag, descriptorIndex: r.u2() };
				break;
			case ConstantTag.InvokeDynamic:
				cp[i] = { tag, bootstrapMethodAttrIndex: r.u2(), nameAndTypeIndex: r.u2() };
				break;
			default:
				throw new Error(`Unknown constant pool tag ${tag} at index ${i}`);
		}
	}

	const accessFlags = r.u2();
	const thisClass = cpClassName(cp, r.u2());
	const superClassIdx = r.u2();
	const superClass = superClassIdx === 0 ? null : cpClassName(cp, superClassIdx);

	const ifaceCount = r.u2();
	const interfaces: string[] = [];
	for (let i = 0; i < ifaceCount; i++) {
		interfaces.push(cpClassName(cp, r.u2()));
	}

	const fieldCount = r.u2();
	const fields: FieldInfo[] = [];
	for (let i = 0; i < fieldCount; i++) {
		const fFlags = r.u2();
		const name = cpUtf8(cp, r.u2());
		const descriptor = cpUtf8(cp, r.u2());
		const attrs = readRawAttributes(r, cp);
		let signature: string | null = null;
		let constantValueIndex = 0;
		let annotations: AnnotationEntry[] = [];
		for (const attr of attrs) {
			if (attr.name === 'ConstantValue') {
				constantValueIndex = new BinaryReader(attr.data).u2();
			} else if (attr.name === 'Signature') {
				signature = cpUtf8(cp, new BinaryReader(attr.data).u2());
			} else if (attr.name === 'RuntimeVisibleAnnotations') {
				annotations = parseAnnotationsAttr(attr.data, cp);
			}
		}
		fields.push({ accessFlags: fFlags, name, descriptor, signature, constantValueIndex, annotations });
	}

	const methodCount = r.u2();
	const methods: MethodInfo[] = [];
	for (let i = 0; i < methodCount; i++) {
		const mFlags = r.u2();
		const name = cpUtf8(cp, r.u2());
		const descriptor = cpUtf8(cp, r.u2());
		const attrs = readRawAttributes(r, cp);
		let code: CodeAttribute | null = null;
		let signature: string | null = null;
		const exceptions: string[] = [];
		let annotations: AnnotationEntry[] = [];
		for (const attr of attrs) {
			if (attr.name === 'Code') {
				code = parseCodeAttribute(attr.data, cp);
			} else if (attr.name === 'Signature') {
				signature = cpUtf8(cp, new BinaryReader(attr.data).u2());
			} else if (attr.name === 'Exceptions') {
				const er = new BinaryReader(attr.data);
				const exCount = er.u2();
				for (let j = 0; j < exCount; j++) {
					exceptions.push(cpClassName(cp, er.u2()));
				}
			} else if (attr.name === 'RuntimeVisibleAnnotations') {
				annotations = parseAnnotationsAttr(attr.data, cp);
			}
		}
		methods.push({ accessFlags: mFlags, name, descriptor, signature, code, exceptions, annotations });
	}

	const classAttrs = readRawAttributes(r, cp);
	let sourceFile: string | null = null;
	let signature: string | null = null;
	const bootstrapMethods: BootstrapMethodEntry[] = [];
	const innerClasses: InnerClassEntry[] = [];
	let annotations: AnnotationEntry[] = [];
	let enclosingMethod: ClassFile['enclosingMethod'] = null;

	for (const attr of classAttrs) {
		if (attr.name === 'SourceFile') {
			sourceFile = cpUtf8(cp, new BinaryReader(attr.data).u2());
		} else if (attr.name === 'Signature') {
			signature = cpUtf8(cp, new BinaryReader(attr.data).u2());
		} else if (attr.name === 'BootstrapMethods') {
			const br = new BinaryReader(attr.data);
			const n = br.u2();
			for (let i = 0; i < n; i++) {
				const bootstrapMethodRef = br.u2();
				const argCount = br.u2();
				const bootstrapArguments: number[] = [];
				for (let j = 0; j < argCount; j++) {
					bootstrapArguments.push(br.u2());
				}
				bootstrapMethods.push({ bootstrapMethodRef, bootstrapArguments });
			}
		} else if (attr.name === 'InnerClasses') {
			const ir = new BinaryReader(attr.data);
			const n = ir.u2();
			for (let i = 0; i < n; i++) {
				const innerIdx = ir.u2();
				const outerIdx = ir.u2();
				const nameIdx = ir.u2();
				const innerFlags = ir.u2();
				innerClasses.push({
					innerClass: innerIdx === 0 ? null : cpClassName(cp, innerIdx),
					outerClass: outerIdx === 0 ? null : cpClassName(cp, outerIdx),
					innerName: nameIdx === 0 ? null : cpUtf8(cp, nameIdx),
					accessFlags: innerFlags,
				});
			}
		} else if (attr.name === 'RuntimeVisibleAnnotations') {
			annotations = parseAnnotationsAttr(attr.data, cp);
		} else if (attr.name === 'EnclosingMethod') {
			const er = new BinaryReader(attr.data);
			const className = cpClassName(cp, er.u2());
			const methodIdx = er.u2();
			if (methodIdx === 0) {
				enclosingMethod = { className, methodName: null, methodDescriptor: null };
			} else {
				const nat = cpNameAndType(cp, methodIdx);
				enclosingMethod = { className, methodName: nat.name, methodDescriptor: nat.descriptor };
			}
		}
	}

	return {
		minorVersion,
		majorVersion,
		constantPool: cp,
		accessFlags,
		thisClass,
		superClass,
		interfaces,
		fields,
		methods,
		sourceFile,
		signature,
		bootstrapMethods,
		innerClasses,
		annotations,
		enclosingMethod,
	};
}

const descriptorCache = new Map<string, ParsedMethodDescriptor>();

export function parseMethodDescriptor(descriptor: string): ParsedMethodDescriptor {
	const cached = descriptorCache.get(descriptor);
	if (cached) return cached;
	if (!descriptor.startsWith('(')) {
		throw new Error(`Invalid method descriptor: ${descriptor}`);
	}
	const params: string[] = [];
	let paramSlots = 0;
	let i = 1;
	while (i < descriptor.length && descriptor[i] !== ')') {
		const start = i;
		while (descriptor[i] === '[') i++;
		if (descriptor[i] === 'L') {
			const semi = descriptor.indexOf(';', i);
			if (semi === -1) throw new Error(`Unterminated class type in descriptor: ${descriptor}`);
			i = semi + 1;
			paramSlots += 1;
		} else {
			const ch = descriptor[i++];
			paramSlots += start === i - 1 && (ch === 'J' || ch === 'D') ? 2 : 1;
		}
		params.push(descriptor.slice(start, i));
	}
	const returnType = descriptor.slice(i + 1);
	const parsed: ParsedMethodDescriptor = { params, returnType, paramSlots };
	descriptorCache.set(descriptor, parsed);
	return parsed;
}

export function isCategory2Type(descriptor: string): boolean {
	return descriptor === 'J' || descriptor === 'D';
}
