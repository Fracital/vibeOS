// Full Java 8 bytecode interpreter + V8 Hot-Method JS JIT compiler + JDK 8 native intrinsics for vibeDOS.

import {
	ACC_INTERFACE,
	ACC_NATIVE,
	ACC_STATIC,
	ConstantTag,
	MethodHandleKind,
	cpClassName,
	cpMemberRef,
	cpNameAndType,
	cpUtf8,
	isCategory2Type,
	parseMethodDescriptor,
	type ClassFile,
	type ConstantPoolEntry,
	type MethodInfo,
	type ParsedMethodDescriptor,
} from './classFile';
import { JarClassPath, inflateRawSync } from './jarLoader';
import type { LwjglBridge, LwjglNativeTarget } from './lwjglBridge';

export type JArrayStorage =
	| Int8Array
	| Uint16Array
	| Int16Array
	| Int32Array
	| BigInt64Array
	| Float32Array
	| Float64Array
	| JValue[];

export type JValue = number | bigint | JObject | null | undefined;

export interface JObject {
	readonly id: number;
	readonly cls: RuntimeClass;
	readonly fields: Map<string, JValue>;
	array?: JArrayStorage;
	nativeData?: unknown;
}

export interface RuntimeMethod {
	readonly cls: RuntimeClass;
	readonly info: MethodInfo;
	readonly key: string;
	readonly parsedDesc: ParsedMethodDescriptor;
	invocationCount: number;
	jitFn: ((vm: JavaVm, cls: RuntimeClass, cp: Array<ConstantPoolEntry | null>, args: JValue[]) => JValue) | null;
	jitFailed: boolean;
}

export interface RuntimeClass {
	readonly name: string;
	readonly superClass: RuntimeClass | null;
	readonly interfaces: RuntimeClass[];
	readonly classFile: ClassFile | null;
	readonly accessFlags: number;
	readonly isArray: boolean;
	readonly isPrimitive: boolean;
	readonly componentType: string | null;
	readonly staticFields: Map<string, JValue>;
	readonly methods: Map<string, RuntimeMethod>;
	initialized: boolean;
	initializing: boolean;
	classObject: JObject | null;
}

export class JavaThrowable extends Error {
	readonly throwable: JObject;
	constructor(throwable: JObject, message?: string) {
		super(message ?? throwable.cls.name);
		this.name = 'JavaThrowable';
		this.throwable = throwable;
	}
}

export interface JvmOptions {
	jitThreshold?: number;
	maxInstructions?: number;
	stdout?: (text: string) => void;
	stderr?: (text: string) => void;
	systemProperties?: Record<string, string>;
}

export interface JvmStats {
	classesLoaded: number;
	compiledMethods: number;
	jitInvocations: number;
	interpreterInvocations: number;
	instructionsExecuted: number;
}

type NativeMethodFn = (args: JValue[], vm: JavaVm) => JValue | void;

const I64_MASK = 0xffffffffffffffffn;
const f32Buf = new ArrayBuffer(8);
const f32View = new DataView(f32Buf);

function floatToIntBits(f: number): number {
	f32View.setFloat32(0, f, false);
	return f32View.getInt32(0, false);
}

function intBitsToFloat(i: number): number {
	f32View.setInt32(0, i, false);
	return f32View.getFloat32(0, false);
}

function doubleToLongBits(d: number): bigint {
	f32View.setFloat64(0, d, false);
	return f32View.getBigInt64(0, false);
}

function longBitsToDouble(l: bigint): number {
	f32View.setBigInt64(0, l, false);
	return f32View.getFloat64(0, false);
}

function defaultFieldValue(descriptor: string): JValue {
	if (descriptor === 'J') return 0n;
	if (descriptor === 'L' || descriptor.startsWith('L') || descriptor.startsWith('[')) return null;
	return 0;
}

function isWideStackValue(desc: string): boolean {
	return desc === 'J' || desc === 'D';
}

function readI16(code: Uint8Array, pos: number): number {
	const v = (code[pos] << 8) | code[pos + 1];
	return v >= 0x8000 ? v - 0x10000 : v;
}

function readU16(code: Uint8Array, pos: number): number {
	return (code[pos] << 8) | code[pos + 1];
}

function readI32(code: Uint8Array, pos: number): number {
	return (code[pos] << 24) | (code[pos + 1] << 16) | (code[pos + 2] << 8) | code[pos + 3];
}

function readS8(code: Uint8Array, pos: number): number {
	const v = code[pos];
	return v >= 128 ? v - 256 : v;
}

function i32Div(a: number, b: number, vm: JavaVm): number {
	const ia = a | 0;
	const ib = b | 0;
	if (ib === 0) throw vm.createThrowable('java/lang/ArithmeticException', '/ by zero');
	if (ia === -2147483648 && ib === -1) return -2147483648;
	return (ia / ib) | 0;
}

function i32Rem(a: number, b: number, vm: JavaVm): number {
	const ia = a | 0;
	const ib = b | 0;
	if (ib === 0) throw vm.createThrowable('java/lang/ArithmeticException', '/ by zero');
	if (ia === -2147483648 && ib === -1) return 0;
	return (ia % ib) | 0;
}

function i64Div(a: bigint, b: bigint, vm: JavaVm): bigint {
	if (b === 0n) throw vm.createThrowable('java/lang/ArithmeticException', '/ by zero');
	return BigInt.asIntN(64, a / b);
}

function i64Rem(a: bigint, b: bigint, vm: JavaVm): bigint {
	if (b === 0n) throw vm.createThrowable('java/lang/ArithmeticException', '/ by zero');
	return BigInt.asIntN(64, a % b);
}

function i64Ushr(a: bigint, shift: number): bigint {
	const s = BigInt(shift & 63);
	return BigInt.asIntN(64, (a & I64_MASK) >> s);
}

// Compute instruction length at pc for JIT CFG decoding
function decodeInsnLength(code: Uint8Array, pc: number): number {
	const op = code[pc];
	if (op === 0xc4) {
		// wide
		const sub = code[pc + 1];
		return sub === 0x84 ? 6 : 4;
	}
	if (op === 0xaa) {
		// tableswitch
		const pad = (4 - ((pc + 1) & 3)) & 3;
		const base = pc + 1 + pad;
		const low = readI32(code, base + 4);
		const high = readI32(code, base + 8);
		return base + 12 + (high - low + 1) * 4 - pc;
	}
	if (op === 0xab) {
		// lookupswitch
		const pad = (4 - ((pc + 1) & 3)) & 3;
		const base = pc + 1 + pad;
		const npairs = readI32(code, base + 4);
		return base + 8 + npairs * 8 - pc;
	}
	switch (op) {
		case 0x10: // bipush
		case 0x12: // ldc
		case 0x15:
		case 0x16:
		case 0x17:
		case 0x18:
		case 0x19:
		case 0x36:
		case 0x37:
		case 0x38:
		case 0x39:
		case 0x3a:
		case 0xa9: // ret
		case 0xbc: // newarray
			return 2;
		case 0x11: // sipush
		case 0x13: // ldc_w
		case 0x14: // ldc2_w
		case 0x84: // iinc
		case 0x99:
		case 0x9a:
		case 0x9b:
		case 0x9c:
		case 0x9d:
		case 0x9e:
		case 0x9f:
		case 0xa0:
		case 0xa1:
		case 0xa2:
		case 0xa3:
		case 0xa4:
		case 0xa5:
		case 0xa6:
		case 0xa7:
		case 0xa8:
		case 0xb2:
		case 0xb3:
		case 0xb4:
		case 0xb5:
		case 0xb6:
		case 0xb7:
		case 0xb8:
		case 0xbb:
		case 0xbd:
		case 0xc0:
		case 0xc1:
		case 0xc6:
		case 0xc7:
			return 3;
		case 0xc5: // multianewarray
			return 4;
		case 0xb9: // invokeinterface
		case 0xba: // invokedynamic
		case 0xc8: // goto_w
		case 0xc9: // jsr_w
			return 5;
		default:
			return 1;
	}
}

export class JavaVm implements LwjglNativeTarget {
	readonly classPath: JarClassPath;
	readonly classes = new Map<string, RuntimeClass>();
	readonly natives = new Map<string, NativeMethodFn>();
	readonly systemProps = new Map<string, string>();
	readonly internedStrings = new Map<string, JObject>();
	readonly stats: JvmStats = {
		classesLoaded: 0,
		compiledMethods: 0,
		jitInvocations: 0,
		interpreterInvocations: 0,
		instructionsExecuted: 0,
	};

	readonly jitThreshold: number;
	readonly maxInstructions: number;
	readonly stdout: (text: string) => void;
	readonly stderr: (text: string) => void;

	private nextObjectId = 1;
	private nextUnsafeAddr = 0x10000;
	private readonly unsafeHeap = new Map<number, Uint8Array>();
	private readonly fieldOffsetMap = new Map<number, { cls: string; field: string }>();
	private readonly fieldOffsetReverse = new Map<string, number>();
	private nextFieldOffset = 16;

	constructor(classPath: JarClassPath, options: JvmOptions = {}) {
		this.classPath = classPath;
		this.jitThreshold = options.jitThreshold ?? 16;
		this.maxInstructions = options.maxInstructions ?? 50_000_000;
		this.stdout = options.stdout ?? ((t) => console.log(t));
		this.stderr = options.stderr ?? ((t) => console.error(t));

		const defaultProps: Record<string, string> = {
			'java.version': '1.8.0_472-vibeDOS',
			'java.vendor': 'vibeDOS Temurin 8',
			'java.home': 'C:\\jre',
			'os.name': 'Windows 10',
			'os.arch': 'x86',
			'os.version': '10.0',
			'file.separator': '\\',
			'path.separator': ';',
			'line.separator': '\r\n',
			'user.name': 'Player',
			'user.home': 'C:\\Users\\Player',
			'user.dir': 'C:\\Users\\Player\\.minecraft',
			'java.io.tmpdir': 'C:\\Temp',
			...options.systemProperties,
		};
		for (const [k, v] of Object.entries(defaultProps)) {
			this.systemProps.set(k, v);
		}

		this.registerCoreNatives();
	}

	attachLwjgl(bridge: LwjglBridge): void {
		bridge.registerNatives(this);
	}

	registerNative(
		className: string,
		methodName: string,
		descriptor: string | '*',
		fn: (args: JValue[], vm: JavaVm) => JValue | void
	): void {
		const norm = className.replace(/\./g, '/');
		this.natives.set(`${norm}.${methodName}${descriptor}`, fn);
	}

	findNative(className: string, methodName: string, descriptor: string): NativeMethodFn | null {
		const exact = this.natives.get(`${className}.${methodName}${descriptor}`);
		if (exact) return exact;
		const wild = this.natives.get(`${className}.${methodName}*`);
		return wild ?? null;
	}

	loadClass(name: string): RuntimeClass {
		const norm = name.replace(/\./g, '/');
		const existing = this.classes.get(norm);
		if (existing) return existing;

		// Primitive pseudo-classes
		if (norm.length === 1 && 'BCDFIJSZV'.includes(norm)) {
			const cls: RuntimeClass = {
				name: norm,
				superClass: null,
				interfaces: [],
				classFile: null,
				accessFlags: 0x0411,
				isArray: false,
				isPrimitive: true,
				componentType: null,
				staticFields: new Map(),
				methods: new Map(),
				initialized: true,
				initializing: false,
				classObject: null,
			};
			this.classes.set(norm, cls);
			return cls;
		}

		// Array classes
		if (norm.startsWith('[')) {
			const objCls = this.loadClass('java/lang/Object');
			const cls: RuntimeClass = {
				name: norm,
				superClass: objCls,
				interfaces: [],
				classFile: null,
				accessFlags: 0x0411,
				isArray: true,
				isPrimitive: false,
				componentType: norm.slice(1),
				staticFields: new Map(),
				methods: new Map(),
				initialized: true,
				initializing: false,
				classObject: null,
			};
			this.classes.set(norm, cls);
			this.stats.classesLoaded++;
			return cls;
		}

		const cf = this.classPath.loadClassSync(norm);
		if (!cf) {
			// Synthesize a lightweight stub class for built-in JDK / native-bridged / optional library classes
			const superCls = norm === 'java/lang/Object' ? null : this.loadClass('java/lang/Object');
			const stub: RuntimeClass = {
				name: norm,
				superClass: superCls,
				interfaces: [],
				classFile: null,
				accessFlags: 0x0001,
				isArray: false,
				isPrimitive: false,
				componentType: null,
				staticFields: new Map(),
				methods: new Map(),
				initialized: false,
				initializing: false,
				classObject: null,
			};
			this.classes.set(norm, stub);
			this.stats.classesLoaded++;
			this.initStubStatics(stub);
			return stub;
		}

		const superCls = cf.superClass ? this.loadClass(cf.superClass) : null;
		const interfaces = cf.interfaces.map((iface) => this.loadClass(iface));
		const cls: RuntimeClass = {
			name: norm,
			superClass: superCls,
			interfaces,
			classFile: cf,
			accessFlags: cf.accessFlags,
			isArray: false,
			isPrimitive: false,
			componentType: null,
			staticFields: new Map(),
			methods: new Map(),
			initialized: false,
			initializing: false,
			classObject: null,
		};

		// Register in map before resolving fields/methods to handle cyclic class references
		this.classes.set(norm, cls);
		this.stats.classesLoaded++;

		for (const f of cf.fields) {
			if ((f.accessFlags & ACC_STATIC) !== 0) {
				let val = defaultFieldValue(f.descriptor);
				if (f.constantValueIndex > 0) {
					const cpe = cf.constantPool[f.constantValueIndex];
					if (cpe) {
						if (
							cpe.tag === ConstantTag.Integer ||
							cpe.tag === ConstantTag.Float ||
							cpe.tag === ConstantTag.Long ||
							cpe.tag === ConstantTag.Double
						) {
							val = cpe.value;
						} else if (cpe.tag === ConstantTag.String) {
							val = this.createString(cpUtf8(cf.constantPool, cpe.stringIndex));
						}
					}
				}
				cls.staticFields.set(`${f.name}:${f.descriptor}`, val);
			}
		}

		for (const m of cf.methods) {
			const key = `${m.name}${m.descriptor}`;
			cls.methods.set(key, {
				cls,
				info: m,
				key,
				parsedDesc: parseMethodDescriptor(m.descriptor),
				invocationCount: 0,
				jitFn: null,
				jitFailed: false,
			});
		}

		return cls;
	}

	private initStubStatics(cls: RuntimeClass): void {
		if (cls.name === 'java/lang/System') {
			cls.staticFields.set('out:Ljava/io/PrintStream;', this.createObject('java/io/PrintStream', { err: false }));
			cls.staticFields.set('err:Ljava/io/PrintStream;', this.createObject('java/io/PrintStream', { err: true }));
			cls.staticFields.set('in:Ljava/io/InputStream;', this.createObject('java/io/InputStream'));
		} else if (cls.name === 'java/nio/ByteOrder') {
			cls.staticFields.set('BIG_ENDIAN:Ljava/nio/ByteOrder;', this.createObject('java/nio/ByteOrder', 'BIG'));
			cls.staticFields.set('LITTLE_ENDIAN:Ljava/nio/ByteOrder;', this.createObject('java/nio/ByteOrder', 'LITTLE'));
		} else if (cls.name === 'java/net/Proxy') {
			cls.staticFields.set('NO_PROXY:Ljava/net/Proxy;', this.createObject('java/net/Proxy', 'DIRECT'));
		} else if (cls.name === 'java/lang/Boolean') {
			cls.staticFields.set('TRUE:Ljava/lang/Boolean;', this.createObject('java/lang/Boolean', 1));
			cls.staticFields.set('FALSE:Ljava/lang/Boolean;', this.createObject('java/lang/Boolean', 0));
		}
		cls.initialized = true;
	}

	ensureInitialized(cls: RuntimeClass): void {
		if (cls.initialized || cls.initializing) return;
		cls.initializing = true;
		if (cls.superClass && !cls.superClass.initialized) {
			this.ensureInitialized(cls.superClass);
		}
		const clinit = cls.methods.get('<clinit>()V');
		if (clinit) {
			this.executeMethod(clinit, []);
		}
		cls.initialized = true;
		cls.initializing = false;
	}

	createObject(className: string, nativeData?: unknown): JObject {
		const cls = this.loadClass(className);
		this.ensureInitialized(cls);
		const fields = new Map<string, JValue>();
		let cur: RuntimeClass | null = cls;
		while (cur) {
			if (cur.classFile) {
				for (const f of cur.classFile.fields) {
					if ((f.accessFlags & ACC_STATIC) === 0) {
						const k = `${f.name}:${f.descriptor}`;
						if (!fields.has(k)) fields.set(k, defaultFieldValue(f.descriptor));
					}
				}
			}
			cur = cur.superClass;
		}
		return { id: this.nextObjectId++, cls, fields, nativeData };
	}

	createPrimitiveArray(atype: number, length: number): JObject {
		if (length < 0) throw this.createThrowable('java/lang/NegativeArraySizeException', String(length));
		let desc: string;
		let array: JArrayStorage;
		switch (atype) {
			case 4:
				desc = '[Z';
				array = new Int8Array(length);
				break;
			case 5:
				desc = '[C';
				array = new Uint16Array(length);
				break;
			case 6:
				desc = '[F';
				array = new Float32Array(length);
				break;
			case 7:
				desc = '[D';
				array = new Float64Array(length);
				break;
			case 8:
				desc = '[B';
				array = new Int8Array(length);
				break;
			case 9:
				desc = '[S';
				array = new Int16Array(length);
				break;
			case 10:
				desc = '[I';
				array = new Int32Array(length);
				break;
			case 11:
				desc = '[J';
				array = new BigInt64Array(length);
				break;
			default:
				throw new Error(`Invalid primitive array type ${atype}`);
		}
		const cls = this.loadClass(desc);
		return { id: this.nextObjectId++, cls, fields: new Map(), array };
	}

	createObjectArray(elementClassName: string, length: number): JObject {
		if (length < 0) throw this.createThrowable('java/lang/NegativeArraySizeException', String(length));
		const desc = elementClassName.startsWith('[') ? `[${elementClassName}` : `[L${elementClassName};`;
		const cls = this.loadClass(desc);
		const array: JValue[] = new Array(length).fill(null);
		return { id: this.nextObjectId++, cls, fields: new Map(), array };
	}

	createMultiArray(desc: string, dims: number[], dimIndex = 0): JObject {
		const len = dims[dimIndex];
		if (dimIndex === dims.length - 1) {
			const elem = desc.slice(1);
			if (elem === 'Z') return this.createPrimitiveArray(4, len);
			if (elem === 'C') return this.createPrimitiveArray(5, len);
			if (elem === 'F') return this.createPrimitiveArray(6, len);
			if (elem === 'D') return this.createPrimitiveArray(7, len);
			if (elem === 'B') return this.createPrimitiveArray(8, len);
			if (elem === 'S') return this.createPrimitiveArray(9, len);
			if (elem === 'I') return this.createPrimitiveArray(10, len);
			if (elem === 'J') return this.createPrimitiveArray(11, len);
			const clsName = elem.startsWith('L') && elem.endsWith(';') ? elem.slice(1, -1) : elem;
			return this.createObjectArray(clsName, len);
		}
		const subDesc = desc.slice(1);
		const arrObj = this.createObjectArray(subDesc, len);
		const storage = arrObj.array as JValue[];
		for (let i = 0; i < len; i++) {
			storage[i] = this.createMultiArray(subDesc, dims, dimIndex + 1);
		}
		return arrObj;
	}

	createString(value: string): JObject {
		const obj = this.createObject('java/lang/String', value);
		const chars = new Uint16Array(value.length);
		for (let i = 0; i < value.length; i++) chars[i] = value.charCodeAt(i);
		const charArr: JObject = {
			id: this.nextObjectId++,
			cls: this.loadClass('[C'),
			fields: new Map(),
			array: chars,
		};
		obj.fields.set('value:[C', charArr);
		return obj;
	}

	internString(value: string): JObject {
		const existing = this.internedStrings.get(value);
		if (existing) return existing;
		const str = this.createString(value);
		this.internedStrings.set(value, str);
		return str;
	}

	extractString(obj: unknown): string {
		if (obj == null) return 'null';
		if (typeof obj === 'string') return obj;
		if (typeof obj === 'number' || typeof obj === 'bigint') return String(obj);
		const jo = obj as JObject;
		if (typeof jo.nativeData === 'string') return jo.nativeData;
		const valArr = jo.fields?.get('value:[C') as JObject | undefined;
		if (valArr?.array instanceof Uint16Array) {
			let s = '';
			for (let i = 0; i < valArr.array.length; i++) s += String.fromCharCode(valArr.array[i]);
			return s;
		}
		return `${jo.cls?.name ?? 'Object'}@${jo.id ?? 0}`;
	}

	extractByteBuffer(obj: unknown): Uint8Array | null {
		if (!obj || typeof obj !== 'object') return null;
		const nd = (obj as JObject).nativeData as { bytes?: Uint8Array; view?: ArrayBufferView } | undefined;
		if (nd?.bytes instanceof Uint8Array) return nd.bytes;
		if (nd?.view) return new Uint8Array(nd.view.buffer, nd.view.byteOffset, nd.view.byteLength);
		if ((obj as JObject).array instanceof Int8Array) {
			const a = (obj as JObject).array as Int8Array;
			return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
		}
		return null;
	}

	extractFloatBuffer(obj: unknown): Float32Array | null {
		if (!obj || typeof obj !== 'object') return null;
		const nd = (obj as JObject).nativeData as { floats?: Float32Array; bytes?: Uint8Array } | undefined;
		if (nd?.floats instanceof Float32Array) return nd.floats;
		if (nd?.bytes instanceof Uint8Array) {
			return new Float32Array(nd.bytes.buffer, nd.bytes.byteOffset, Math.floor(nd.bytes.byteLength / 4));
		}
		if ((obj as JObject).array instanceof Float32Array) return (obj as JObject).array as Float32Array;
		return null;
	}

	extractIntBuffer(obj: unknown): Int32Array | null {
		if (!obj || typeof obj !== 'object') return null;
		const nd = (obj as JObject).nativeData as { ints?: Int32Array; bytes?: Uint8Array } | undefined;
		if (nd?.ints instanceof Int32Array) return nd.ints;
		if (nd?.bytes instanceof Uint8Array) {
			return new Int32Array(nd.bytes.buffer, nd.bytes.byteOffset, Math.floor(nd.bytes.byteLength / 4));
		}
		if ((obj as JObject).array instanceof Int32Array) return (obj as JObject).array as Int32Array;
		return null;
	}

	getClassObject(cls: RuntimeClass): JObject {
		if (cls.classObject) return cls.classObject;
		const co = this.createObject('java/lang/Class', cls);
		cls.classObject = co;
		return co;
	}

	createThrowable(className: string, message?: string): JavaThrowable {
		const obj = this.createObject(className, { message: message ?? '' });
		if (message !== undefined) {
			obj.fields.set('detailMessage:Ljava/lang/String;', this.createString(message));
		}
		return new JavaThrowable(obj, `${className}: ${message ?? ''}`);
	}

	isAssignableFrom(targetName: string, sourceCls: RuntimeClass): boolean {
		if (targetName === 'java/lang/Object') return true;
		if (sourceCls.name === targetName) return true;
		if (sourceCls.isArray && targetName.startsWith('[')) {
			const tComp = targetName.slice(1);
			const sComp = sourceCls.componentType ?? '';
			if (tComp === sComp) return true;
			if (tComp.startsWith('L') && sComp.startsWith('L')) {
				return this.isAssignableFrom(tComp.slice(1, -1), this.loadClass(sComp.slice(1, -1)));
			}
		}
		let cur: RuntimeClass | null = sourceCls;
		while (cur) {
			if (cur.name === targetName) return true;
			for (const iface of cur.interfaces) {
				if (this.isAssignableFrom(targetName, iface)) return true;
			}
			cur = cur.superClass;
		}
		return false;
	}

	resolveMethod(cls: RuntimeClass, name: string, descriptor: string): RuntimeMethod | null {
		const key = `${name}${descriptor}`;
		let cur: RuntimeClass | null = cls;
		while (cur) {
			const m = cur.methods.get(key);
			if (m) return m;
			cur = cur.superClass;
		}
		// Search interfaces (Java 8 default methods)
		const visited = new Set<string>();
		const queue: RuntimeClass[] = [...cls.interfaces];
		while (queue.length > 0) {
			const iface = queue.shift()!;
			if (visited.has(iface.name)) continue;
			visited.add(iface.name);
			const m = iface.methods.get(key);
			if (m) return m;
			for (const parent of iface.interfaces) queue.push(parent);
		}
		return null;
	}

	getStaticField(className: string, name: string, descriptor: string): JValue {
		const cls = this.loadClass(className);
		this.ensureInitialized(cls);
		const key = `${name}:${descriptor}`;
		let cur: RuntimeClass | null = cls;
		while (cur) {
			if (cur.staticFields.has(key)) return cur.staticFields.get(key);
			cur = cur.superClass;
		}
		return defaultFieldValue(descriptor);
	}

	putStaticField(className: string, name: string, descriptor: string, value: JValue): void {
		const cls = this.loadClass(className);
		this.ensureInitialized(cls);
		cls.staticFields.set(`${name}:${descriptor}`, value);
	}

	getInstanceField(obj: JValue, name: string, descriptor: string): JValue {
		if (!obj || typeof obj !== 'object') {
			throw this.createThrowable('java/lang/NullPointerException', `getfield ${name}`);
		}
		const jo = obj as JObject;
		const key = `${name}:${descriptor}`;
		if (jo.fields.has(key)) return jo.fields.get(key);
		return defaultFieldValue(descriptor);
	}

	putInstanceField(obj: JValue, name: string, descriptor: string, value: JValue): void {
		if (!obj || typeof obj !== 'object') {
			throw this.createThrowable('java/lang/NullPointerException', `putfield ${name}`);
		}
		(obj as JObject).fields.set(`${name}:${descriptor}`, value);
	}

	invokeStatic(className: string, name: string, descriptor: string, args: JValue[]): JValue {
		const cls = this.loadClass(className);
		this.ensureInitialized(cls);
		const nativeFn = this.findNative(cls.name, name, descriptor);
		if (nativeFn) return nativeFn(args, this) as JValue;
		const method = this.resolveMethod(cls, name, descriptor);
		if (method) return this.executeMethod(method, args);
		// Fallback stub for missing optional library static methods
		return defaultFieldValue(parseMethodDescriptor(descriptor).returnType);
	}

	invokeSpecial(className: string, name: string, descriptor: string, args: JValue[]): JValue {
		const receiver = args[0];
		if (!receiver || typeof receiver !== 'object') {
			throw this.createThrowable('java/lang/NullPointerException', `invokespecial ${className}.${name}`);
		}
		const cls = this.loadClass(className);
		const nativeFn = this.findNative(cls.name, name, descriptor);
		if (nativeFn) return nativeFn(args, this) as JValue;
		const method = this.resolveMethod(cls, name, descriptor);
		if (method) return this.executeMethod(method, args);
		if (name === '<init>') return undefined;
		return defaultFieldValue(parseMethodDescriptor(descriptor).returnType);
	}

	invokeVirtual(className: string, name: string, descriptor: string, args: JValue[]): JValue {
		const receiver = args[0];
		if (!receiver || typeof receiver !== 'object') {
			throw this.createThrowable('java/lang/NullPointerException', `invokevirtual ${className}.${name}`);
		}
		const jo = receiver as JObject;

		// Handle synthetic lambda objects created by invokedynamic / LambdaMetafactory
		if (jo.nativeData && typeof (jo.nativeData as { __lambdaInvoke?: unknown }).__lambdaInvoke === 'function') {
			const lambdaData = jo.nativeData as {
				samName: string;
				__lambdaInvoke: (callArgs: JValue[]) => JValue;
			};
			if (name === lambdaData.samName) {
				return lambdaData.__lambdaInvoke(args.slice(1));
			}
		}

		// Walk receiver class hierarchy for native override or bytecode method
		let cur: RuntimeClass | null = jo.cls;
		while (cur) {
			const nat = this.findNative(cur.name, name, descriptor);
			if (nat) return nat(args, this) as JValue;
			const m = cur.methods.get(`${name}${descriptor}`);
			if (m) return this.executeMethod(m, args);
			cur = cur.superClass;
		}
		// Check interfaces for Java 8 default methods
		const ifaceMethod = this.resolveMethod(jo.cls, name, descriptor);
		if (ifaceMethod) return this.executeMethod(ifaceMethod, args);

		// Check declared target class native fallback
		const fallbackNat = this.findNative(className, name, descriptor);
		if (fallbackNat) return fallbackNat(args, this) as JValue;

		return defaultFieldValue(parseMethodDescriptor(descriptor).returnType);
	}

	invokeDynamic(callerCls: RuntimeClass, cpIndex: number, args: JValue[]): JValue {
		const cf = callerCls.classFile;
		if (!cf) throw new Error('invokedynamic in class without ClassFile');
		const cp = cf.constantPool;
		const indy = cp[cpIndex];
		if (!indy || indy.tag !== ConstantTag.InvokeDynamic) {
			throw new Error(`Invalid InvokeDynamic constant pool entry ${cpIndex}`);
		}
		const bsm = cf.bootstrapMethods[indy.bootstrapMethodAttrIndex];
		const nat = cpNameAndType(cp, indy.nameAndTypeIndex);
		const bsmHandle = cp[bsm.bootstrapMethodRef];
		if (!bsmHandle || bsmHandle.tag !== ConstantTag.MethodHandle) {
			throw new Error('Invalid bootstrap method handle');
		}
		const bsmRef = cpMemberRef(cp, bsmHandle.referenceIndex);

		// Java 8 LambdaMetafactory.metafactory / altMetafactory
		if (
			bsmRef.className === 'java/lang/invoke/LambdaMetafactory' &&
			(bsmRef.name === 'metafactory' || bsmRef.name === 'altMetafactory')
		) {
			const implHandleEntry = cp[bsm.bootstrapArguments[1]];
			if (!implHandleEntry || implHandleEntry.tag !== ConstantTag.MethodHandle) {
				throw new Error('Invalid LambdaMetafactory implMethod handle');
			}
			const implRef = cpMemberRef(cp, implHandleEntry.referenceIndex);
			const implKind = implHandleEntry.referenceKind;
			const callSiteDesc = parseMethodDescriptor(nat.descriptor);
			const targetInterfaceName = callSiteDesc.returnType.startsWith('L')
				? callSiteDesc.returnType.slice(1, -1)
				: 'java/lang/Object';
			const captured = args.slice();
			const samName = nat.name;

			return this.createObject(targetInterfaceName, {
				samName,
				__lambdaInvoke: (callArgs: JValue[]): JValue => {
					const fullArgs = [...captured, ...callArgs];
					switch (implKind) {
						case MethodHandleKind.InvokeStatic:
							return this.invokeStatic(implRef.className, implRef.name, implRef.descriptor, fullArgs);
						case MethodHandleKind.InvokeVirtual:
						case MethodHandleKind.InvokeInterface:
							return this.invokeVirtual(implRef.className, implRef.name, implRef.descriptor, fullArgs);
						case MethodHandleKind.InvokeSpecial:
							return this.invokeSpecial(implRef.className, implRef.name, implRef.descriptor, fullArgs);
						case MethodHandleKind.NewInvokeSpecial: {
							const inst = this.createObject(implRef.className);
							this.invokeSpecial(implRef.className, '<init>', implRef.descriptor, [inst, ...fullArgs]);
							return inst;
						}
						default:
							throw new Error(`Unsupported lambda MethodHandle kind ${implKind}`);
					}
				},
			});
		}

		// Java 9+ StringConcatFactory (just in case)
		if (bsmRef.className === 'java/lang/invoke/StringConcatFactory') {
			return this.createString(args.map((a) => this.extractString(a)).join(''));
		}

		throw new Error(`Unsupported invokedynamic bootstrap: ${bsmRef.className}.${bsmRef.name}`);
	}

	resolveLdc(cp: Array<ConstantPoolEntry | null>, index: number): JValue {
		const entry = cp[index];
		if (!entry) throw new Error(`Invalid LDC index ${index}`);
		switch (entry.tag) {
			case ConstantTag.Integer:
			case ConstantTag.Float:
			case ConstantTag.Long:
			case ConstantTag.Double:
				return entry.value;
			case ConstantTag.String:
				return this.internString(cpUtf8(cp, entry.stringIndex));
			case ConstantTag.Class:
				return this.getClassObject(this.loadClass(cpUtf8(cp, entry.nameIndex)));
			case ConstantTag.MethodType:
				return this.createObject('java/lang/invoke/MethodType', cpUtf8(cp, entry.descriptorIndex));
			case ConstantTag.MethodHandle:
				return this.createObject('java/lang/invoke/MethodHandle', entry);
			default:
				throw new Error(`Unsupported LDC constant tag ${entry.tag}`);
		}
	}

	executeMethod(method: RuntimeMethod, args: JValue[]): JValue {
		if ((method.info.accessFlags & ACC_NATIVE) !== 0) {
			const nat = this.findNative(method.cls.name, method.info.name, method.info.descriptor);
			if (nat) return nat(args, this) as JValue;
			return defaultFieldValue(method.parsedDesc.returnType);
		}
		if (!method.info.code) {
			return defaultFieldValue(method.parsedDesc.returnType);
		}

		method.invocationCount++;
		if (!method.jitFn && !method.jitFailed && method.invocationCount >= this.jitThreshold) {
			this.tryCompileMethod(method);
		}

		const cp = method.cls.classFile!.constantPool;
		if (method.jitFn) {
			this.stats.jitInvocations++;
			return method.jitFn(this, method.cls, cp, args);
		}

		this.stats.interpreterInvocations++;
		return this.interpretMethod(method, cp, args);
	}

	// V8 Hot-Method JS JIT Compiler: compiles JVM bytecode to a native JS function for V8 TurboFan
	private tryCompileMethod(method: RuntimeMethod): void {
		const codeAttr = method.info.code;
		const cf = method.cls.classFile;
		if (!codeAttr || !cf) {
			method.jitFailed = true;
			return;
		}
		const code = codeAttr.code;
		const cp = cf.constantPool;
		const isStatic = (method.info.accessFlags & ACC_STATIC) !== 0;

		// Pre-scan all instruction offsets; bail out on jsr/ret
		const pcs: number[] = [];
		let scan = 0;
		while (scan < code.length) {
			const op = code[scan];
			if (op === 0xa8 || op === 0xa9 || op === 0xc9) {
				method.jitFailed = true;
				return;
			}
			pcs.push(scan);
			scan += decodeInsnLength(code, scan);
		}

		const lines: string[] = [];
		lines.push(`const l = new Array(${Math.max(codeAttr.maxLocals, 1)});`);
		// Map incoming JS args[] to JVM local variable slots (accounting for 2-slot long/double)
		let slot = 0;
		let argIdx = 0;
		if (!isStatic) {
			lines.push(`l[0] = args[0];`);
			slot = 1;
			argIdx = 1;
		}
		for (const p of method.parsedDesc.params) {
			lines.push(`l[${slot}] = args[${argIdx}];`);
			slot += isCategory2Type(p) ? 2 : 1;
			argIdx++;
		}
		lines.push(`const s = new Array(${Math.max(codeAttr.maxStack + 4, 8)});`);
		lines.push(`let sp = 0, pc = 0, a, b, c, d, arr, idx, val;`);

		const hasEx = codeAttr.exceptionTable.length > 0;
		lines.push(`for (;;) {`);
		if (hasEx) lines.push(`try {`);
		lines.push(`switch (pc) {`);

		const emitInvoke = (op: number, pc: number, nextPc: number) => {
			const refIdx = readU16(code, pc + 1);
			if (op === 0xba) {
				// invokedynamic
				const indy = cp[refIdx];
				if (!indy || indy.tag !== ConstantTag.InvokeDynamic) {
					throw new Error('bad indy');
				}
				const nat = cpNameAndType(cp, indy.nameAndTypeIndex);
				const pd = parseMethodDescriptor(nat.descriptor);
				const nArgs = pd.params.length;
				lines.push(`{ const ia = new Array(${nArgs}); for (let i = ${nArgs - 1}; i >= 0; i--) ia[i] = s[--sp];`);
				lines.push(`const rv = vm.invokeDynamic(cls, ${refIdx}, ia);`);
				if (pd.returnType !== 'V') lines.push(`s[sp++] = rv;`);
				lines.push(`} pc = ${nextPc}; break;`);
				return;
			}
			const ref = cpMemberRef(cp, refIdx);
			const pd = parseMethodDescriptor(ref.descriptor);
			const totalArgs = pd.params.length + (op === 0xb8 ? 0 : 1);
			const fnName = op === 0xb8 ? 'invokeStatic' : op === 0xb7 ? 'invokeSpecial' : 'invokeVirtual';
			lines.push(`{ const ia = new Array(${totalArgs}); for (let i = ${totalArgs - 1}; i >= 0; i--) ia[i] = s[--sp];`);
			lines.push(
				`const rv = vm.${fnName}(${JSON.stringify(ref.className)}, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)}, ia);`
			);
			if (pd.returnType !== 'V') lines.push(`s[sp++] = rv;`);
			lines.push(`} pc = ${nextPc}; break;`);
		};

		for (let i = 0; i < pcs.length; i++) {
			const pc = pcs[i];
			const nextPc = i + 1 < pcs.length ? pcs[i + 1] : code.length;
			const op = code[pc];
			lines.push(`case ${pc}:`);

			switch (op) {
				case 0x00:
					lines.push(`pc = ${nextPc}; break;`);
					break;
				case 0x01:
					lines.push(`s[sp++] = null; pc = ${nextPc}; break;`);
					break;
				case 0x02:
				case 0x03:
				case 0x04:
				case 0x05:
				case 0x06:
				case 0x07:
				case 0x08:
					lines.push(`s[sp++] = ${op - 3}; pc = ${nextPc}; break;`);
					break;
				case 0x09:
					lines.push(`s[sp++] = 0n; pc = ${nextPc}; break;`);
					break;
				case 0x0a:
					lines.push(`s[sp++] = 1n; pc = ${nextPc}; break;`);
					break;
				case 0x0b:
				case 0x0c:
				case 0x0d:
					lines.push(`s[sp++] = ${op - 0x0b}; pc = ${nextPc}; break;`);
					break;
				case 0x0e:
				case 0x0f:
					lines.push(`s[sp++] = ${op - 0x0e}; pc = ${nextPc}; break;`);
					break;
				case 0x10:
					lines.push(`s[sp++] = ${readS8(code, pc + 1)}; pc = ${nextPc}; break;`);
					break;
				case 0x11:
					lines.push(`s[sp++] = ${readI16(code, pc + 1)}; pc = ${nextPc}; break;`);
					break;
				case 0x12:
					lines.push(`s[sp++] = vm.resolveLdc(cp, ${code[pc + 1]}); pc = ${nextPc}; break;`);
					break;
				case 0x13:
				case 0x14:
					lines.push(`s[sp++] = vm.resolveLdc(cp, ${readU16(code, pc + 1)}); pc = ${nextPc}; break;`);
					break;
				case 0x15:
				case 0x16:
				case 0x17:
				case 0x18:
				case 0x19:
					lines.push(`s[sp++] = l[${code[pc + 1]}]; pc = ${nextPc}; break;`);
					break;
				case 0x1a:
				case 0x1b:
				case 0x1c:
				case 0x1d:
					lines.push(`s[sp++] = l[${op - 0x1a}]; pc = ${nextPc}; break;`);
					break;
				case 0x1e:
				case 0x1f:
				case 0x20:
				case 0x21:
					lines.push(`s[sp++] = l[${op - 0x1e}]; pc = ${nextPc}; break;`);
					break;
				case 0x22:
				case 0x23:
				case 0x24:
				case 0x25:
					lines.push(`s[sp++] = l[${op - 0x22}]; pc = ${nextPc}; break;`);
					break;
				case 0x26:
				case 0x27:
				case 0x28:
				case 0x29:
					lines.push(`s[sp++] = l[${op - 0x26}]; pc = ${nextPc}; break;`);
					break;
				case 0x2a:
				case 0x2b:
				case 0x2c:
				case 0x2d:
					lines.push(`s[sp++] = l[${op - 0x2a}]; pc = ${nextPc}; break;`);
					break;
				case 0x2e:
				case 0x2f:
				case 0x30:
				case 0x31:
				case 0x32:
				case 0x33:
				case 0x34:
				case 0x35:
					lines.push(`idx = s[--sp]; arr = s[--sp]; s[sp++] = vm.arrayGet(arr, idx); pc = ${nextPc}; break;`);
					break;
				case 0x36:
				case 0x37:
				case 0x38:
				case 0x39:
				case 0x3a:
					lines.push(`l[${code[pc + 1]}] = s[--sp]; pc = ${nextPc}; break;`);
					break;
				case 0x3b:
				case 0x3c:
				case 0x3d:
				case 0x3e:
					lines.push(`l[${op - 0x3b}] = s[--sp]; pc = ${nextPc}; break;`);
					break;
				case 0x3f:
				case 0x40:
				case 0x41:
				case 0x42:
					lines.push(`l[${op - 0x3f}] = s[--sp]; pc = ${nextPc}; break;`);
					break;
				case 0x43:
				case 0x44:
				case 0x45:
				case 0x46:
					lines.push(`l[${op - 0x43}] = s[--sp]; pc = ${nextPc}; break;`);
					break;
				case 0x47:
				case 0x48:
				case 0x49:
				case 0x4a:
					lines.push(`l[${op - 0x47}] = s[--sp]; pc = ${nextPc}; break;`);
					break;
				case 0x4b:
				case 0x4c:
				case 0x4d:
				case 0x4e:
					lines.push(`l[${op - 0x4b}] = s[--sp]; pc = ${nextPc}; break;`);
					break;
				case 0x4f:
				case 0x50:
				case 0x51:
				case 0x52:
				case 0x53:
				case 0x54:
				case 0x55:
				case 0x56:
					lines.push(`val = s[--sp]; idx = s[--sp]; arr = s[--sp]; vm.arraySet(arr, idx, val); pc = ${nextPc}; break;`);
					break;
				case 0x57:
					lines.push(`sp--; pc = ${nextPc}; break;`);
					break;
				case 0x58: // pop2 (bigint is 1 JS slot)
					lines.push(`a = s[--sp]; if (typeof a !== 'bigint') sp--; pc = ${nextPc}; break;`);
					break;
				case 0x59: // dup
					lines.push(`s[sp] = s[sp - 1]; sp++; pc = ${nextPc}; break;`);
					break;
				case 0x5a: // dup_x1
					lines.push(`a = s[--sp]; b = s[--sp]; s[sp++] = a; s[sp++] = b; s[sp++] = a; pc = ${nextPc}; break;`);
					break;
				case 0x5b: // dup_x2
					lines.push(`a = s[--sp]; b = s[--sp]; if (typeof b === 'bigint') { s[sp++] = a; s[sp++] = b; s[sp++] = a; } else { c = s[--sp]; s[sp++] = a; s[sp++] = c; s[sp++] = b; s[sp++] = a; } pc = ${nextPc}; break;`);
					break;
				case 0x5c: // dup2
					lines.push(`a = s[sp - 1]; if (typeof a === 'bigint') { s[sp++] = a; } else { b = s[sp - 2]; s[sp++] = b; s[sp++] = a; } pc = ${nextPc}; break;`);
					break;
				case 0x5f: // swap
					lines.push(`a = s[sp - 1]; s[sp - 1] = s[sp - 2]; s[sp - 2] = a; pc = ${nextPc}; break;`);
					break;
				case 0x60: // iadd
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (a + b) | 0; pc = ${nextPc}; break;`);
					break;
				case 0x61: // ladd
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a + b); pc = ${nextPc}; break;`);
					break;
				case 0x62: // fadd
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a + b); pc = ${nextPc}; break;`);
					break;
				case 0x63: // dadd
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a + b; pc = ${nextPc}; break;`);
					break;
				case 0x64: // isub
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (a - b) | 0; pc = ${nextPc}; break;`);
					break;
				case 0x65: // lsub
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a - b); pc = ${nextPc}; break;`);
					break;
				case 0x66: // fsub
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a - b); pc = ${nextPc}; break;`);
					break;
				case 0x67: // dsub
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a - b; pc = ${nextPc}; break;`);
					break;
				case 0x68: // imul
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.imul(a, b); pc = ${nextPc}; break;`);
					break;
				case 0x69: // lmul
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a * b); pc = ${nextPc}; break;`);
					break;
				case 0x6a: // fmul
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a * b); pc = ${nextPc}; break;`);
					break;
				case 0x6b: // dmul
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a * b; pc = ${nextPc}; break;`);
					break;
				case 0x6c: // idiv
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i32Div(a, b); pc = ${nextPc}; break;`);
					break;
				case 0x6d: // ldiv
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i64Div(a, b); pc = ${nextPc}; break;`);
					break;
				case 0x6e: // fdiv
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a / b); pc = ${nextPc}; break;`);
					break;
				case 0x6f: // ddiv
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a / b; pc = ${nextPc}; break;`);
					break;
				case 0x70: // irem
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i32Rem(a, b); pc = ${nextPc}; break;`);
					break;
				case 0x71: // lrem
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i64Rem(a, b); pc = ${nextPc}; break;`);
					break;
				case 0x72: // frem
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a % b); pc = ${nextPc}; break;`);
					break;
				case 0x73: // drem
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a % b; pc = ${nextPc}; break;`);
					break;
				case 0x74: // ineg
					lines.push(`s[sp - 1] = (-s[sp - 1]) | 0; pc = ${nextPc}; break;`);
					break;
				case 0x75: // lneg
					lines.push(`s[sp - 1] = BigInt.asIntN(64, -s[sp - 1]); pc = ${nextPc}; break;`);
					break;
				case 0x76: // fneg
				case 0x77: // dneg
					lines.push(`s[sp - 1] = -s[sp - 1]; pc = ${nextPc}; break;`);
					break;
				case 0x78: // ishl
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a << (b & 31); pc = ${nextPc}; break;`);
					break;
				case 0x79: // lshl
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a << BigInt(b & 63)); pc = ${nextPc}; break;`);
					break;
				case 0x7a: // ishr
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a >> (b & 31); pc = ${nextPc}; break;`);
					break;
				case 0x7b: // lshr
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a >> BigInt(b & 63)); pc = ${nextPc}; break;`);
					break;
				case 0x7c: // iushr
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (a >>> (b & 31)) | 0; pc = ${nextPc}; break;`);
					break;
				case 0x7d: // lushr
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i64Ushr(a, b); pc = ${nextPc}; break;`);
					break;
				case 0x7e: // iand
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a & b; pc = ${nextPc}; break;`);
					break;
				case 0x7f: // land
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a & b); pc = ${nextPc}; break;`);
					break;
				case 0x80: // ior
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a | b; pc = ${nextPc}; break;`);
					break;
				case 0x81: // lor
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a | b); pc = ${nextPc}; break;`);
					break;
				case 0x82: // ixor
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a ^ b; pc = ${nextPc}; break;`);
					break;
				case 0x83: // lxor
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a ^ b); pc = ${nextPc}; break;`);
					break;
				case 0x84: // iinc
					lines.push(`l[${code[pc + 1]}] = (l[${code[pc + 1]}] + ${readS8(code, pc + 2)}) | 0; pc = ${nextPc}; break;`);
					break;
				case 0x85: // i2l
					lines.push(`s[sp - 1] = BigInt(s[sp - 1] | 0); pc = ${nextPc}; break;`);
					break;
				case 0x86: // i2f
					lines.push(`s[sp - 1] = Math.fround(s[sp - 1] | 0); pc = ${nextPc}; break;`);
					break;
				case 0x87: // i2d
					lines.push(`s[sp - 1] = Number(s[sp - 1] | 0); pc = ${nextPc}; break;`);
					break;
				case 0x88: // l2i
					lines.push(`s[sp - 1] = Number(BigInt.asIntN(32, s[sp - 1])); pc = ${nextPc}; break;`);
					break;
				case 0x89: // l2f
					lines.push(`s[sp - 1] = Math.fround(Number(s[sp - 1])); pc = ${nextPc}; break;`);
					break;
				case 0x8a: // l2d
					lines.push(`s[sp - 1] = Number(s[sp - 1]); pc = ${nextPc}; break;`);
					break;
				case 0x8b: // f2i
				case 0x8e: // d2i
					lines.push(`a = s[sp - 1]; s[sp - 1] = Number.isNaN(a) ? 0 : a >= 2147483647 ? 2147483647 : a <= -2147483648 ? -2147483648 : Math.trunc(a) | 0; pc = ${nextPc}; break;`);
					break;
				case 0x8c: // f2l
				case 0x8f: // d2l
					lines.push(`a = s[sp - 1]; s[sp - 1] = Number.isNaN(a) ? 0n : BigInt.asIntN(64, BigInt(Math.trunc(a))); pc = ${nextPc}; break;`);
					break;
				case 0x8d: // f2d
					lines.push(`pc = ${nextPc}; break;`);
					break;
				case 0x90: // d2f
					lines.push(`s[sp - 1] = Math.fround(s[sp - 1]); pc = ${nextPc}; break;`);
					break;
				case 0x91: // i2b
					lines.push(`s[sp - 1] = (s[sp - 1] << 24) >> 24; pc = ${nextPc}; break;`);
					break;
				case 0x92: // i2c
					lines.push(`s[sp - 1] = s[sp - 1] & 0xffff; pc = ${nextPc}; break;`);
					break;
				case 0x93: // i2s
					lines.push(`s[sp - 1] = (s[sp - 1] << 16) >> 16; pc = ${nextPc}; break;`);
					break;
				case 0x94: // lcmp
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a > b ? 1 : a < b ? -1 : 0; pc = ${nextPc}; break;`);
					break;
				case 0x95: // fcmpl
				case 0x97: // dcmpl
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (Number.isNaN(a) || Number.isNaN(b)) ? -1 : a > b ? 1 : a < b ? -1 : 0; pc = ${nextPc}; break;`);
					break;
				case 0x96: // fcmpg
				case 0x98: // dcmpg
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (Number.isNaN(a) || Number.isNaN(b)) ? 1 : a > b ? 1 : a < b ? -1 : 0; pc = ${nextPc}; break;`);
					break;
				case 0x99:
					lines.push(`pc = s[--sp] === 0 ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0x9a:
					lines.push(`pc = s[--sp] !== 0 ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0x9b:
					lines.push(`pc = s[--sp] < 0 ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0x9c:
					lines.push(`pc = s[--sp] >= 0 ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0x9d:
					lines.push(`pc = s[--sp] > 0 ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0x9e:
					lines.push(`pc = s[--sp] <= 0 ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0x9f:
					lines.push(`b = s[--sp]; a = s[--sp]; pc = a === b ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xa0:
					lines.push(`b = s[--sp]; a = s[--sp]; pc = a !== b ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xa1:
					lines.push(`b = s[--sp]; a = s[--sp]; pc = a < b ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xa2:
					lines.push(`b = s[--sp]; a = s[--sp]; pc = a >= b ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xa3:
					lines.push(`b = s[--sp]; a = s[--sp]; pc = a > b ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xa4:
					lines.push(`b = s[--sp]; a = s[--sp]; pc = a <= b ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xa5:
					lines.push(`b = s[--sp]; a = s[--sp]; pc = a === b ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xa6:
					lines.push(`b = s[--sp]; a = s[--sp]; pc = a !== b ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xa7:
					lines.push(`pc = ${pc + readI16(code, pc + 1)}; break;`);
					break;
				case 0xaa: {
					const pad = (4 - ((pc + 1) & 3)) & 3;
					const base = pc + 1 + pad;
					const def = pc + readI32(code, base);
					const low = readI32(code, base + 4);
					const high = readI32(code, base + 8);
					const targets: number[] = [];
					for (let k = 0; k <= high - low; k++) {
						targets.push(pc + readI32(code, base + 12 + k * 4));
					}
					lines.push(`a = s[--sp]; pc = (a >= ${low} && a <= ${high}) ? ${JSON.stringify(targets)}[a - ${low}] : ${def}; break;`);
					break;
				}
				case 0xab: {
					const pad = (4 - ((pc + 1) & 3)) & 3;
					const base = pc + 1 + pad;
					const def = pc + readI32(code, base);
					const npairs = readI32(code, base + 4);
					lines.push(`a = s[--sp]; switch (a) {`);
					for (let k = 0; k < npairs; k++) {
						const match = readI32(code, base + 8 + k * 8);
						const target = pc + readI32(code, base + 12 + k * 8);
						lines.push(`case ${match}: pc = ${target}; break;`);
					}
					lines.push(`default: pc = ${def}; } break;`);
					break;
				}
				case 0xac:
				case 0xad:
				case 0xae:
				case 0xaf:
				case 0xb0:
					lines.push(`return s[--sp];`);
					break;
				case 0xb1:
					lines.push(`return undefined;`);
					break;
				case 0xb2: {
					const ref = cpMemberRef(cp, readU16(code, pc + 1));
					lines.push(
						`s[sp++] = vm.getStaticField(${JSON.stringify(ref.className)}, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)}); pc = ${nextPc}; break;`
					);
					break;
				}
				case 0xb3: {
					const ref = cpMemberRef(cp, readU16(code, pc + 1));
					lines.push(
						`vm.putStaticField(${JSON.stringify(ref.className)}, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)}, s[--sp]); pc = ${nextPc}; break;`
					);
					break;
				}
				case 0xb4: {
					const ref = cpMemberRef(cp, readU16(code, pc + 1));
					lines.push(
						`a = s[--sp]; s[sp++] = vm.getInstanceField(a, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)}); pc = ${nextPc}; break;`
					);
					break;
				}
				case 0xb5: {
					const ref = cpMemberRef(cp, readU16(code, pc + 1));
					lines.push(
						`val = s[--sp]; a = s[--sp]; vm.putInstanceField(a, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)}, val); pc = ${nextPc}; break;`
					);
					break;
				}
				case 0xb6:
				case 0xb7:
				case 0xb8:
				case 0xb9:
				case 0xba:
					emitInvoke(op, pc, nextPc);
					break;
				case 0xbb: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					lines.push(`s[sp++] = vm.createObject(${JSON.stringify(cn)}); pc = ${nextPc}; break;`);
					break;
				}
				case 0xbc:
					lines.push(`s[sp - 1] = vm.createPrimitiveArray(${code[pc + 1]}, s[sp - 1]); pc = ${nextPc}; break;`);
					break;
				case 0xbd: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					lines.push(`s[sp - 1] = vm.createObjectArray(${JSON.stringify(cn)}, s[sp - 1]); pc = ${nextPc}; break;`);
					break;
				}
				case 0xbe:
					lines.push(`s[sp - 1] = vm.arrayLength(s[sp - 1]); pc = ${nextPc}; break;`);
					break;
				case 0xbf:
					lines.push(`vm.throwObject(s[--sp]);`);
					break;
				case 0xc0: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					lines.push(`vm.checkCast(s[sp - 1], ${JSON.stringify(cn)}); pc = ${nextPc}; break;`);
					break;
				}
				case 0xc1: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					lines.push(`s[sp - 1] = vm.instanceOf(s[sp - 1], ${JSON.stringify(cn)}); pc = ${nextPc}; break;`);
					break;
				}
				case 0xc2:
				case 0xc3:
					lines.push(`sp--; pc = ${nextPc}; break;`);
					break;
				case 0xc5: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					const dims = code[pc + 3];
					lines.push(`{ const da = new Array(${dims}); for (let i = ${dims - 1}; i >= 0; i--) da[i] = s[--sp]; s[sp++] = vm.createMultiArray(${JSON.stringify(cn)}, da); } pc = ${nextPc}; break;`);
					break;
				}
				case 0xc6:
					lines.push(`pc = s[--sp] == null ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xc7:
					lines.push(`pc = s[--sp] != null ? ${pc + readI16(code, pc + 1)} : ${nextPc}; break;`);
					break;
				case 0xc8:
					lines.push(`pc = ${pc + readI32(code, pc + 1)}; break;`);
					break;
				default:
					// Fallback to interpreter for rare opcodes (dup2_x1, dup2_x2, wide)
					method.jitFailed = true;
					return;
			}
		}

		lines.push(`default: return undefined; }`);
		if (hasEx) {
			lines.push(`} catch (err) {`);
			lines.push(`const handler = vm.matchException(err, cls, ${JSON.stringify(codeAttr.exceptionTable)}, pc);`);
			lines.push(`if (handler < 0) throw err;`);
			lines.push(`sp = 0; s[sp++] = err.throwable; pc = handler;`);
			lines.push(`}`);
		}
		lines.push(`}`);

		try {
			const fn = new Function('vm', 'cls', 'cp', 'args', lines.join('\n')) as RuntimeMethod['jitFn'];
			method.jitFn = fn;
			this.stats.compiledMethods++;
		} catch {
			method.jitFailed = true;
		}
	}

	// Helpers called by both JIT and interpreter
	i32Div(a: number, b: number): number {
		return i32Div(a, b, this);
	}
	i32Rem(a: number, b: number): number {
		return i32Rem(a, b, this);
	}
	i64Div(a: bigint, b: bigint): bigint {
		return i64Div(a, b, this);
	}
	i64Rem(a: bigint, b: bigint): bigint {
		return i64Rem(a, b, this);
	}
	i64Ushr(a: bigint, b: number): bigint {
		return i64Ushr(a, b);
	}

	arrayLength(arr: JValue): number {
		if (!arr || typeof arr !== 'object' || !(arr as JObject).array) {
			throw this.createThrowable('java/lang/NullPointerException', 'arraylength');
		}
		return (arr as JObject).array!.length;
	}

	arrayGet(arr: JValue, idx: number): JValue {
		if (!arr || typeof arr !== 'object' || !(arr as JObject).array) {
			throw this.createThrowable('java/lang/NullPointerException', 'array load');
		}
		const storage = (arr as JObject).array!;
		if (idx < 0 || idx >= storage.length) {
			throw this.createThrowable('java/lang/ArrayIndexOutOfBoundsException', String(idx));
		}
		return storage[idx];
	}

	arraySet(arr: JValue, idx: number, val: JValue): void {
		if (!arr || typeof arr !== 'object' || !(arr as JObject).array) {
			throw this.createThrowable('java/lang/NullPointerException', 'array store');
		}
		const storage = (arr as JObject).array!;
		if (idx < 0 || idx >= storage.length) {
			throw this.createThrowable('java/lang/ArrayIndexOutOfBoundsException', String(idx));
		}
		if (Array.isArray(storage)) {
			storage[idx] = val;
		} else if (storage instanceof BigInt64Array) {
			storage[idx] = BigInt(val as bigint | number);
		} else {
			storage[idx] = Number(val);
		}
	}

	throwObject(obj: JValue): never {
		if (!obj || typeof obj !== 'object') {
			throw this.createThrowable('java/lang/NullPointerException', 'athrow null');
		}
		const jo = obj as JObject;
		const msgObj = jo.fields.get('detailMessage:Ljava/lang/String;');
		throw new JavaThrowable(jo, msgObj ? this.extractString(msgObj) : jo.cls.name);
	}

	checkCast(obj: JValue, targetClass: string): void {
		if (obj == null) return;
		const jo = obj as JObject;
		if (!this.isAssignableFrom(targetClass, jo.cls)) {
			throw this.createThrowable('java/lang/ClassCastException', `${jo.cls.name} cannot be cast to ${targetClass}`);
		}
	}

	instanceOf(obj: JValue, targetClass: string): number {
		if (obj == null || typeof obj !== 'object') return 0;
		return this.isAssignableFrom(targetClass, (obj as JObject).cls) ? 1 : 0;
	}

	matchException(
		err: unknown,
		_cls: RuntimeClass,
		table: Array<{ startPc: number; endPc: number; handlerPc: number; catchType: string | null }>,
		pc: number
	): number {
		if (!(err instanceof JavaThrowable)) return -1;
		for (const entry of table) {
			if (pc >= entry.startPc && pc < entry.endPc) {
				if (entry.catchType === null || this.isAssignableFrom(entry.catchType, err.throwable.cls)) {
					return entry.handlerPc;
				}
			}
		}
		return -1;
	}

	// Full JVM bytecode interpreter covering all 200+ Java 8 opcodes
	private interpretMethod(method: RuntimeMethod, cp: Array<ConstantPoolEntry | null>, args: JValue[]): JValue {
		const codeAttr = method.info.code!;
		const code = codeAttr.code;
		const locals: JValue[] = new Array(Math.max(codeAttr.maxLocals, 1)).fill(0);
		const isStatic = (method.info.accessFlags & ACC_STATIC) !== 0;

		let slot = 0;
		let argIdx = 0;
		if (!isStatic) {
			locals[0] = args[0];
			slot = 1;
			argIdx = 1;
		}
		for (const p of method.parsedDesc.params) {
			locals[slot] = args[argIdx++];
			slot += isWideStackValue(p) ? 2 : 1;
		}

		const stack: JValue[] = [];
		let pc = 0;

		while (pc < code.length) {
			if (++this.stats.instructionsExecuted > this.maxInstructions) {
				throw new Error(`JVM instruction budget exceeded (${this.maxInstructions})`);
			}
			const opPc = pc;
			try {
				const op = code[pc++];
				switch (op) {
					case 0x00: // nop
						break;
					case 0x01:
						stack.push(null);
						break;
					case 0x02:
					case 0x03:
					case 0x04:
					case 0x05:
					case 0x06:
					case 0x07:
					case 0x08:
						stack.push(op - 3);
						break;
					case 0x09:
						stack.push(0n);
						break;
					case 0x0a:
						stack.push(1n);
						break;
					case 0x0b:
					case 0x0c:
					case 0x0d:
						stack.push(op - 0x0b);
						break;
					case 0x0e:
					case 0x0f:
						stack.push(op - 0x0e);
						break;
					case 0x10:
						stack.push(readS8(code, pc++));
						break;
					case 0x11:
						stack.push(readI16(code, pc));
						pc += 2;
						break;
					case 0x12:
						stack.push(this.resolveLdc(cp, code[pc++]));
						break;
					case 0x13:
					case 0x14:
						stack.push(this.resolveLdc(cp, readU16(code, pc)));
						pc += 2;
						break;
					case 0x15:
					case 0x16:
					case 0x17:
					case 0x18:
					case 0x19:
						stack.push(locals[code[pc++]]);
						break;
					case 0x1a:
					case 0x1b:
					case 0x1c:
					case 0x1d:
						stack.push(locals[op - 0x1a]);
						break;
					case 0x1e:
					case 0x1f:
					case 0x20:
					case 0x21:
						stack.push(locals[op - 0x1e]);
						break;
					case 0x22:
					case 0x23:
					case 0x24:
					case 0x25:
						stack.push(locals[op - 0x22]);
						break;
					case 0x26:
					case 0x27:
					case 0x28:
					case 0x29:
						stack.push(locals[op - 0x26]);
						break;
					case 0x2a:
					case 0x2b:
					case 0x2c:
					case 0x2d:
						stack.push(locals[op - 0x2a]);
						break;
					case 0x2e:
					case 0x2f:
					case 0x30:
					case 0x31:
					case 0x32:
					case 0x33:
					case 0x34:
					case 0x35: {
						const idx = Number(stack.pop());
						const arr = stack.pop();
						stack.push(this.arrayGet(arr, idx));
						break;
					}
					case 0x36:
					case 0x37:
					case 0x38:
					case 0x39:
					case 0x3a:
						locals[code[pc++]] = stack.pop();
						break;
					case 0x3b:
					case 0x3c:
					case 0x3d:
					case 0x3e:
						locals[op - 0x3b] = stack.pop();
						break;
					case 0x3f:
					case 0x40:
					case 0x41:
					case 0x42:
						locals[op - 0x3f] = stack.pop();
						break;
					case 0x43:
					case 0x44:
					case 0x45:
					case 0x46:
						locals[op - 0x43] = stack.pop();
						break;
					case 0x47:
					case 0x48:
					case 0x49:
					case 0x4a:
						locals[op - 0x47] = stack.pop();
						break;
					case 0x4b:
					case 0x4c:
					case 0x4d:
					case 0x4e:
						locals[op - 0x4b] = stack.pop();
						break;
					case 0x4f:
					case 0x50:
					case 0x51:
					case 0x52:
					case 0x53:
					case 0x54:
					case 0x55:
					case 0x56: {
						const val = stack.pop();
						const idx = Number(stack.pop());
						const arr = stack.pop();
						this.arraySet(arr, idx, val);
						break;
					}
					case 0x57:
						stack.pop();
						break;
					case 0x58: {
						const v1 = stack.pop();
						if (typeof v1 !== 'bigint') stack.pop();
						break;
					}
					case 0x59:
						stack.push(stack[stack.length - 1]);
						break;
					case 0x5a: {
						const v1 = stack.pop();
						const v2 = stack.pop();
						stack.push(v1, v2, v1);
						break;
					}
					case 0x5b: {
						const v1 = stack.pop();
						const v2 = stack.pop();
						if (typeof v2 === 'bigint') {
							stack.push(v1, v2, v1);
						} else {
							const v3 = stack.pop();
							stack.push(v1, v3, v2, v1);
						}
						break;
					}
					case 0x5c: {
						const v1 = stack[stack.length - 1];
						if (typeof v1 === 'bigint') {
							stack.push(v1);
						} else {
							stack.push(stack[stack.length - 2], v1);
						}
						break;
					}
					case 0x5d: {
						const v1 = stack.pop();
						if (typeof v1 === 'bigint') {
							const v2 = stack.pop();
							stack.push(v1, v2, v1);
						} else {
							const v2 = stack.pop();
							const v3 = stack.pop();
							stack.push(v2, v1, v3, v2, v1);
						}
						break;
					}
					case 0x5e: {
						const v1 = stack.pop();
						const v2 = stack.pop();
						const v3 = stack.pop();
						stack.push(v2, v1, v3, v2, v1);
						break;
					}
					case 0x5f: {
						const v1 = stack.pop();
						const v2 = stack.pop();
						stack.push(v1, v2);
						break;
					}
					case 0x60: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push((a + b) | 0);
						break;
					}
					case 0x61: {
						const b = stack.pop() as bigint;
						const a = stack.pop() as bigint;
						stack.push(BigInt.asIntN(64, a + b));
						break;
					}
					case 0x62: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(Math.fround(a + b));
						break;
					}
					case 0x63: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a + b);
						break;
					}
					case 0x64: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push((a - b) | 0);
						break;
					}
					case 0x65: {
						const b = stack.pop() as bigint;
						const a = stack.pop() as bigint;
						stack.push(BigInt.asIntN(64, a - b));
						break;
					}
					case 0x66: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(Math.fround(a - b));
						break;
					}
					case 0x67: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a - b);
						break;
					}
					case 0x68: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(Math.imul(a, b));
						break;
					}
					case 0x69: {
						const b = stack.pop() as bigint;
						const a = stack.pop() as bigint;
						stack.push(BigInt.asIntN(64, a * b));
						break;
					}
					case 0x6a: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(Math.fround(a * b));
						break;
					}
					case 0x6b: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a * b);
						break;
					}
					case 0x6c: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(i32Div(a, b, this));
						break;
					}
					case 0x6d: {
						const b = stack.pop() as bigint;
						const a = stack.pop() as bigint;
						stack.push(i64Div(a, b, this));
						break;
					}
					case 0x6e: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(Math.fround(a / b));
						break;
					}
					case 0x6f: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a / b);
						break;
					}
					case 0x70: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(i32Rem(a, b, this));
						break;
					}
					case 0x71: {
						const b = stack.pop() as bigint;
						const a = stack.pop() as bigint;
						stack.push(i64Rem(a, b, this));
						break;
					}
					case 0x72: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(Math.fround(a % b));
						break;
					}
					case 0x73: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a % b);
						break;
					}
					case 0x74:
						stack.push((-Number(stack.pop())) | 0);
						break;
					case 0x75:
						stack.push(BigInt.asIntN(64, -(stack.pop() as bigint)));
						break;
					case 0x76:
					case 0x77:
						stack.push(-Number(stack.pop()));
						break;
					case 0x78: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a << (b & 31));
						break;
					}
					case 0x79: {
						const b = Number(stack.pop());
						const a = stack.pop() as bigint;
						stack.push(BigInt.asIntN(64, a << BigInt(b & 63)));
						break;
					}
					case 0x7a: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a >> (b & 31));
						break;
					}
					case 0x7b: {
						const b = Number(stack.pop());
						const a = stack.pop() as bigint;
						stack.push(BigInt.asIntN(64, a >> BigInt(b & 63)));
						break;
					}
					case 0x7c: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push((a >>> (b & 31)) | 0);
						break;
					}
					case 0x7d: {
						const b = Number(stack.pop());
						const a = stack.pop() as bigint;
						stack.push(i64Ushr(a, b));
						break;
					}
					case 0x7e: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a & b);
						break;
					}
					case 0x7f: {
						const b = stack.pop() as bigint;
						const a = stack.pop() as bigint;
						stack.push(BigInt.asIntN(64, a & b));
						break;
					}
					case 0x80: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a | b);
						break;
					}
					case 0x81: {
						const b = stack.pop() as bigint;
						const a = stack.pop() as bigint;
						stack.push(BigInt.asIntN(64, a | b));
						break;
					}
					case 0x82: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(a ^ b);
						break;
					}
					case 0x83: {
						const b = stack.pop() as bigint;
						const a = stack.pop() as bigint;
						stack.push(BigInt.asIntN(64, a ^ b));
						break;
					}
					case 0x84: {
						const idx = code[pc++];
						const c = readS8(code, pc++);
						locals[idx] = (Number(locals[idx]) + c) | 0;
						break;
					}
					case 0x85:
						stack.push(BigInt(Number(stack.pop()) | 0));
						break;
					case 0x86:
						stack.push(Math.fround(Number(stack.pop()) | 0));
						break;
					case 0x87:
						stack.push(Number(stack.pop()) | 0);
						break;
					case 0x88:
						stack.push(Number(BigInt.asIntN(32, stack.pop() as bigint)));
						break;
					case 0x89:
						stack.push(Math.fround(Number(stack.pop() as bigint)));
						break;
					case 0x8a:
						stack.push(Number(stack.pop() as bigint));
						break;
					case 0x8b:
					case 0x8e: {
						const v = Number(stack.pop());
						stack.push(Number.isNaN(v) ? 0 : v >= 2147483647 ? 2147483647 : v <= -2147483648 ? -2147483648 : Math.trunc(v) | 0);
						break;
					}
					case 0x8c:
					case 0x8f: {
						const v = Number(stack.pop());
						stack.push(Number.isNaN(v) ? 0n : BigInt.asIntN(64, BigInt(Math.trunc(v))));
						break;
					}
					case 0x8d:
						break;
					case 0x90:
						stack.push(Math.fround(Number(stack.pop())));
						break;
					case 0x91:
						stack.push((Number(stack.pop()) << 24) >> 24);
						break;
					case 0x92:
						stack.push(Number(stack.pop()) & 0xffff);
						break;
					case 0x93:
						stack.push((Number(stack.pop()) << 16) >> 16);
						break;
					case 0x94: {
						const b = stack.pop() as bigint;
						const a = stack.pop() as bigint;
						stack.push(a > b ? 1 : a < b ? -1 : 0);
						break;
					}
					case 0x95:
					case 0x97: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(Number.isNaN(a) || Number.isNaN(b) ? -1 : a > b ? 1 : a < b ? -1 : 0);
						break;
					}
					case 0x96:
					case 0x98: {
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						stack.push(Number.isNaN(a) || Number.isNaN(b) ? 1 : a > b ? 1 : a < b ? -1 : 0);
						break;
					}
					case 0x99: {
						const off = readI16(code, pc);
						pc += 2;
						if (Number(stack.pop()) === 0) pc = opPc + off;
						break;
					}
					case 0x9a: {
						const off = readI16(code, pc);
						pc += 2;
						if (Number(stack.pop()) !== 0) pc = opPc + off;
						break;
					}
					case 0x9b: {
						const off = readI16(code, pc);
						pc += 2;
						if (Number(stack.pop()) < 0) pc = opPc + off;
						break;
					}
					case 0x9c: {
						const off = readI16(code, pc);
						pc += 2;
						if (Number(stack.pop()) >= 0) pc = opPc + off;
						break;
					}
					case 0x9d: {
						const off = readI16(code, pc);
						pc += 2;
						if (Number(stack.pop()) > 0) pc = opPc + off;
						break;
					}
					case 0x9e: {
						const off = readI16(code, pc);
						pc += 2;
						if (Number(stack.pop()) <= 0) pc = opPc + off;
						break;
					}
					case 0x9f:
					case 0xa5: {
						const off = readI16(code, pc);
						pc += 2;
						const b = stack.pop();
						const a = stack.pop();
						if (a === b) pc = opPc + off;
						break;
					}
					case 0xa0:
					case 0xa6: {
						const off = readI16(code, pc);
						pc += 2;
						const b = stack.pop();
						const a = stack.pop();
						if (a !== b) pc = opPc + off;
						break;
					}
					case 0xa1: {
						const off = readI16(code, pc);
						pc += 2;
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						if (a < b) pc = opPc + off;
						break;
					}
					case 0xa2: {
						const off = readI16(code, pc);
						pc += 2;
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						if (a >= b) pc = opPc + off;
						break;
					}
					case 0xa3: {
						const off = readI16(code, pc);
						pc += 2;
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						if (a > b) pc = opPc + off;
						break;
					}
					case 0xa4: {
						const off = readI16(code, pc);
						pc += 2;
						const b = Number(stack.pop());
						const a = Number(stack.pop());
						if (a <= b) pc = opPc + off;
						break;
					}
					case 0xa7: {
						const off = readI16(code, pc);
						pc = opPc + off;
						break;
					}
					case 0xa8: {
						const off = readI16(code, pc);
						stack.push(pc + 2);
						pc = opPc + off;
						break;
					}
					case 0xa9: {
						pc = Number(locals[code[pc++]]);
						break;
					}
					case 0xaa: {
						const pad = (4 - (pc & 3)) & 3;
						const base = pc + pad;
						const def = readI32(code, base);
						const low = readI32(code, base + 4);
						const high = readI32(code, base + 8);
						const key = Number(stack.pop());
						if (key >= low && key <= high) {
							pc = opPc + readI32(code, base + 12 + (key - low) * 4);
						} else {
							pc = opPc + def;
						}
						break;
					}
					case 0xab: {
						const pad = (4 - (pc & 3)) & 3;
						const base = pc + pad;
						const def = readI32(code, base);
						const npairs = readI32(code, base + 4);
						const key = Number(stack.pop());
						let matched = false;
						for (let i = 0; i < npairs; i++) {
							const m = readI32(code, base + 8 + i * 8);
							if (m === key) {
								pc = opPc + readI32(code, base + 12 + i * 8);
								matched = true;
								break;
							}
						}
						if (!matched) pc = opPc + def;
						break;
					}
					case 0xac:
					case 0xad:
					case 0xae:
					case 0xaf:
					case 0xb0:
						return stack.pop();
					case 0xb1:
						return undefined;
					case 0xb2: {
						const ref = cpMemberRef(cp, readU16(code, pc));
						pc += 2;
						stack.push(this.getStaticField(ref.className, ref.name, ref.descriptor));
						break;
					}
					case 0xb3: {
						const ref = cpMemberRef(cp, readU16(code, pc));
						pc += 2;
						this.putStaticField(ref.className, ref.name, ref.descriptor, stack.pop());
						break;
					}
					case 0xb4: {
						const ref = cpMemberRef(cp, readU16(code, pc));
						pc += 2;
						stack.push(this.getInstanceField(stack.pop(), ref.name, ref.descriptor));
						break;
					}
					case 0xb5: {
						const ref = cpMemberRef(cp, readU16(code, pc));
						pc += 2;
						const val = stack.pop();
						const obj = stack.pop();
						this.putInstanceField(obj, ref.name, ref.descriptor, val);
						break;
					}
					case 0xb6:
					case 0xb7:
					case 0xb8:
					case 0xb9: {
						const ref = cpMemberRef(cp, readU16(code, pc));
						pc += op === 0xb9 ? 4 : 2;
						const pd = parseMethodDescriptor(ref.descriptor);
						const total = pd.params.length + (op === 0xb8 ? 0 : 1);
						const callArgs: JValue[] = new Array(total);
						for (let i = total - 1; i >= 0; i--) callArgs[i] = stack.pop();
						const rv =
							op === 0xb8
								? this.invokeStatic(ref.className, ref.name, ref.descriptor, callArgs)
								: op === 0xb7
									? this.invokeSpecial(ref.className, ref.name, ref.descriptor, callArgs)
									: this.invokeVirtual(ref.className, ref.name, ref.descriptor, callArgs);
						if (pd.returnType !== 'V') stack.push(rv);
						break;
					}
					case 0xba: {
						const idx = readU16(code, pc);
						pc += 4;
						const indy = cp[idx];
						if (!indy || indy.tag !== ConstantTag.InvokeDynamic) throw new Error('Invalid invokedynamic');
						const nat = cpNameAndType(cp, indy.nameAndTypeIndex);
						const pd = parseMethodDescriptor(nat.descriptor);
						const callArgs: JValue[] = new Array(pd.params.length);
						for (let i = pd.params.length - 1; i >= 0; i--) callArgs[i] = stack.pop();
						const rv = this.invokeDynamic(method.cls, idx, callArgs);
						if (pd.returnType !== 'V') stack.push(rv);
						break;
					}
					case 0xbb: {
						const cn = cpClassName(cp, readU16(code, pc));
						pc += 2;
						stack.push(this.createObject(cn));
						break;
					}
					case 0xbc: {
						const atype = code[pc++];
						stack.push(this.createPrimitiveArray(atype, Number(stack.pop())));
						break;
					}
					case 0xbd: {
						const cn = cpClassName(cp, readU16(code, pc));
						pc += 2;
						stack.push(this.createObjectArray(cn, Number(stack.pop())));
						break;
					}
					case 0xbe:
						stack.push(this.arrayLength(stack.pop()));
						break;
					case 0xbf:
						this.throwObject(stack.pop());
						break;
					case 0xc0: {
						const cn = cpClassName(cp, readU16(code, pc));
						pc += 2;
						this.checkCast(stack[stack.length - 1], cn);
						break;
					}
					case 0xc1: {
						const cn = cpClassName(cp, readU16(code, pc));
						pc += 2;
						stack.push(this.instanceOf(stack.pop(), cn));
						break;
					}
					case 0xc2:
					case 0xc3:
						stack.pop();
						break;
					case 0xc4: {
						// wide prefix
						const sub = code[pc++];
						const idx = readU16(code, pc);
						pc += 2;
						if (sub === 0x84) {
							const c = readI16(code, pc);
							pc += 2;
							locals[idx] = (Number(locals[idx]) + c) | 0;
						} else if (sub >= 0x15 && sub <= 0x19) {
							stack.push(locals[idx]);
						} else if (sub >= 0x36 && sub <= 0x3a) {
							locals[idx] = stack.pop();
						} else if (sub === 0xa9) {
							pc = Number(locals[idx]);
						}
						break;
					}
					case 0xc5: {
						const cn = cpClassName(cp, readU16(code, pc));
						pc += 2;
						const dims = code[pc++];
						const dimLens: number[] = new Array(dims);
						for (let i = dims - 1; i >= 0; i--) dimLens[i] = Number(stack.pop());
						stack.push(this.createMultiArray(cn, dimLens));
						break;
					}
					case 0xc6: {
						const off = readI16(code, pc);
						pc += 2;
						if (stack.pop() == null) pc = opPc + off;
						break;
					}
					case 0xc7: {
						const off = readI16(code, pc);
						pc += 2;
						if (stack.pop() != null) pc = opPc + off;
						break;
					}
					case 0xc8: {
						const off = readI32(code, pc);
						pc = opPc + off;
						break;
					}
					case 0xc9: {
						const off = readI32(code, pc);
						stack.push(pc + 4);
						pc = opPc + off;
						break;
					}
					default:
						throw new Error(`Unsupported JVM opcode 0x${op.toString(16)} at pc=${opPc} in ${method.cls.name}.${method.info.name}`);
				}
			} catch (err) {
				const handler = this.matchException(err, method.cls, codeAttr.exceptionTable, opPc);
				if (handler >= 0) {
					stack.length = 0;
					stack.push((err as JavaThrowable).throwable);
					pc = handler;
				} else {
					throw err;
				}
			}
		}

		return undefined;
	}

	runMain(mainClassName: string, args: readonly string[] = []): void {
		const norm = mainClassName.replace(/\./g, '/');
		const argArr = this.createObjectArray('java/lang/String', args.length);
		const storage = argArr.array as JValue[];
		for (let i = 0; i < args.length; i++) storage[i] = this.createString(args[i]);
		this.invokeStatic(norm, 'main', '([Ljava/lang/String;)V', [argArr]);
	}

	// Register JDK 8 core native intrinsics & bootstrap classes
	private registerCoreNatives(): void {
		const reg = (cls: string, name: string, desc: string | '*', fn: NativeMethodFn) => {
			this.registerNative(cls, name, desc, fn);
		};

		// java.lang.Object
		reg('java/lang/Object', '<init>', '()V', () => undefined);
		reg('java/lang/Object', 'getClass', '()Ljava/lang/Class;', (a) => this.getClassObject((a[0] as JObject).cls));
		reg('java/lang/Object', 'hashCode', '()I', (a) => (a[0] as JObject).id);
		reg('java/lang/Object', 'equals', '(Ljava/lang/Object;)Z', (a) => (a[0] === a[1] ? 1 : 0));
		reg('java/lang/Object', 'toString', '()Ljava/lang/String;', (a) => {
			const jo = a[0] as JObject;
			return this.createString(`${jo.cls.name.replace(/\//g, '.')}@${jo.id.toString(16)}`);
		});
		reg('java/lang/Object', 'clone', '()Ljava/lang/Object;', (a) => {
			const src = a[0] as JObject;
			const copy: JObject = {
				id: this.nextObjectId++,
				cls: src.cls,
				fields: new Map(src.fields),
				nativeData: src.nativeData,
			};
			if (src.array) {
				copy.array = Array.isArray(src.array) ? src.array.slice() : (src.array.slice() as JArrayStorage);
			}
			return copy;
		});
		reg('java/lang/Object', 'notify', '()V', () => undefined);
		reg('java/lang/Object', 'notifyAll', '()V', () => undefined);
		reg('java/lang/Object', 'wait', '*', () => undefined);
		reg('java/lang/Object', 'registerNatives', '()V', () => undefined);

		// java.lang.Class
		reg('java/lang/Class', 'registerNatives', '()V', () => undefined);
		reg('java/lang/Class', 'forName', '*', (a) => {
			const name = this.extractString(a[0]).replace(/\./g, '/');
			const cls = this.loadClass(name);
			this.ensureInitialized(cls);
			return this.getClassObject(cls);
		});
		reg('java/lang/Class', 'getName', '()Ljava/lang/String;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			return this.createString(cls.name.replace(/\//g, '.'));
		});
		reg('java/lang/Class', 'getSimpleName', '()Ljava/lang/String;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			const idx = cls.name.lastIndexOf('/');
			return this.createString(idx >= 0 ? cls.name.slice(idx + 1) : cls.name);
		});
		reg('java/lang/Class', 'isInterface', '()Z', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			return (cls.accessFlags & ACC_INTERFACE) !== 0 ? 1 : 0;
		});
		reg('java/lang/Class', 'isArray', '()Z', (a) => (((a[0] as JObject).nativeData as RuntimeClass).isArray ? 1 : 0));
		reg('java/lang/Class', 'isPrimitive', '()Z', (a) =>
			((a[0] as JObject).nativeData as RuntimeClass).isPrimitive ? 1 : 0
		);
		reg('java/lang/Class', 'getSuperclass', '()Ljava/lang/Class;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			return cls.superClass ? this.getClassObject(cls.superClass) : null;
		});
		reg('java/lang/Class', 'getComponentType', '()Ljava/lang/Class;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			if (!cls.componentType) return null;
			const ct = cls.componentType.startsWith('L') ? cls.componentType.slice(1, -1) : cls.componentType;
			return this.getClassObject(this.loadClass(ct));
		});
		reg('java/lang/Class', 'isAssignableFrom', '(Ljava/lang/Class;)Z', (a) => {
			const target = (a[0] as JObject).nativeData as RuntimeClass;
			const src = (a[1] as JObject).nativeData as RuntimeClass;
			return this.isAssignableFrom(target.name, src) ? 1 : 0;
		});
		reg('java/lang/Class', 'isInstance', '(Ljava/lang/Object;)Z', (a) => {
			const target = (a[0] as JObject).nativeData as RuntimeClass;
			return this.instanceOf(a[1], target.name);
		});
		reg('java/lang/Class', 'newInstance', '()Ljava/lang/Object;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			const obj = this.createObject(cls.name);
			this.invokeSpecial(cls.name, '<init>', '()V', [obj]);
			return obj;
		});
		reg('java/lang/Class', 'desiredAssertionStatus', '()Z', () => 0);
		reg('java/lang/Class', 'desiredAssertionStatus0', '(Ljava/lang/Class;)Z', () => 0);
		reg('java/lang/Class', 'getPrimitiveClass', '(Ljava/lang/String;)Ljava/lang/Class;', (a) => {
			const map: Record<string, string> = {
				boolean: 'Z',
				byte: 'B',
				char: 'C',
				short: 'S',
				int: 'I',
				long: 'J',
				float: 'F',
				double: 'D',
				void: 'V',
			};
			const code = map[this.extractString(a[0])] ?? 'V';
			return this.getClassObject(this.loadClass(code));
		});
		reg('java/lang/Class', 'getResourceAsStream', '(Ljava/lang/String;)Ljava/io/InputStream;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			let path = this.extractString(a[1]);
			if (!path.startsWith('/')) {
				const pkg = cls.name.includes('/') ? cls.name.slice(0, cls.name.lastIndexOf('/') + 1) : '';
				path = pkg + path;
			}
			const data = this.classPath.getResourceSync(path);
			if (!data) return null;
			return this.createObject('java/io/ByteArrayInputStream', { bytes: data, pos: 0 });
		});
		reg('java/lang/Class', 'getClassLoader', '()Ljava/lang/ClassLoader;', () =>
			this.createObject('java/lang/ClassLoader')
		);

		// java.lang.ClassLoader
		reg('java/lang/ClassLoader', 'getResourceAsStream', '(Ljava/lang/String;)Ljava/io/InputStream;', (a) => {
			const data = this.classPath.getResourceSync(this.extractString(a[1]));
			if (!data) return null;
			return this.createObject('java/io/ByteArrayInputStream', { bytes: data, pos: 0 });
		});

		// java.lang.System
		reg('java/lang/System', 'registerNatives', '()V', () => undefined);
		reg('java/lang/System', 'currentTimeMillis', '()J', () => BigInt(Date.now()));
		reg('java/lang/System', 'nanoTime', '()J', () => BigInt(Math.floor(performance.now() * 1e6)));
		reg('java/lang/System', 'identityHashCode', '(Ljava/lang/Object;)I', (a) => (a[0] ? (a[0] as JObject).id : 0));
		reg('java/lang/System', 'arraycopy', '(Ljava/lang/Object;ILjava/lang/Object;II)V', (a) => {
			const src = (a[0] as JObject)?.array;
			const srcPos = Number(a[1]);
			const dst = (a[2] as JObject)?.array;
			const dstPos = Number(a[3]);
			const len = Number(a[4]);
			if (!src || !dst) throw this.createThrowable('java/lang/NullPointerException', 'arraycopy');
			if (src === dst && dstPos > srcPos) {
				for (let i = len - 1; i >= 0; i--) (dst as JValue[])[dstPos + i] = (src as JValue[])[srcPos + i];
			} else {
				for (let i = 0; i < len; i++) (dst as JValue[])[dstPos + i] = (src as JValue[])[srcPos + i];
			}
			return undefined;
		});
		reg('java/lang/System', 'getProperty', '*', (a) => {
			const key = this.extractString(a[0]);
			const val = this.systemProps.get(key);
			if (val !== undefined) return this.createString(val);
			return a.length > 1 ? a[1] : null;
		});
		reg('java/lang/System', 'setProperty', '(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;', (a) => {
			const key = this.extractString(a[0]);
			const prev = this.systemProps.get(key);
			this.systemProps.set(key, this.extractString(a[1]));
			return prev !== undefined ? this.createString(prev) : null;
		});
		reg('java/lang/System', 'getenv', '(Ljava/lang/String;)Ljava/lang/String;', () => null);
		reg('java/lang/System', 'gc', '()V', () => undefined);
		reg('java/lang/System', 'loadLibrary', '(Ljava/lang/String;)V', () => undefined);
		reg('java/lang/System', 'load', '(Ljava/lang/String;)V', () => undefined);
		reg('java/lang/System', 'exit', '(I)V', (a) => {
			throw new Error(`System.exit(${Number(a[0])})`);
		});

		// java.lang.String
		reg('java/lang/String', '<init>', '()V', (a) => {
			(a[0] as JObject).nativeData = '';
		});
		reg('java/lang/String', '<init>', '([C)V', (a) => {
			const arr = (a[1] as JObject)?.array as Uint16Array | undefined;
			let s = '';
			if (arr) for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
			(a[0] as JObject).nativeData = s;
		});
		reg('java/lang/String', '<init>', '([B)V', (a) => {
			const arr = (a[1] as JObject)?.array as Int8Array | undefined;
			(a[0] as JObject).nativeData = arr ? new TextDecoder().decode(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)) : '';
		});
		reg('java/lang/String', 'length', '()I', (a) => this.extractString(a[0]).length);
		reg('java/lang/String', 'isEmpty', '()Z', (a) => (this.extractString(a[0]).length === 0 ? 1 : 0));
		reg('java/lang/String', 'charAt', '(I)C', (a) => this.extractString(a[0]).charCodeAt(Number(a[1])));
		reg('java/lang/String', 'equals', '(Ljava/lang/Object;)Z', (a) => {
			if (!a[1] || typeof a[1] !== 'object' || (a[1] as JObject).cls.name !== 'java/lang/String') return 0;
			return this.extractString(a[0]) === this.extractString(a[1]) ? 1 : 0;
		});
		reg('java/lang/String', 'equalsIgnoreCase', '(Ljava/lang/String;)Z', (a) =>
			a[1] != null && this.extractString(a[0]).toLowerCase() === this.extractString(a[1]).toLowerCase() ? 1 : 0
		);
		reg('java/lang/String', 'hashCode', '()I', (a) => {
			const s = this.extractString(a[0]);
			let h = 0;
			for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
			return h;
		});
		reg('java/lang/String', 'intern', '()Ljava/lang/String;', (a) => this.internString(this.extractString(a[0])));
		reg('java/lang/String', 'concat', '(Ljava/lang/String;)Ljava/lang/String;', (a) =>
			this.createString(this.extractString(a[0]) + this.extractString(a[1]))
		);
		reg('java/lang/String', 'substring', '(I)Ljava/lang/String;', (a) =>
			this.createString(this.extractString(a[0]).slice(Number(a[1])))
		);
		reg('java/lang/String', 'substring', '(II)Ljava/lang/String;', (a) =>
			this.createString(this.extractString(a[0]).slice(Number(a[1]), Number(a[2])))
		);
		reg('java/lang/String', 'indexOf', '(I)I', (a) =>
			this.extractString(a[0]).indexOf(String.fromCharCode(Number(a[1])))
		);
		reg('java/lang/String', 'indexOf', '(Ljava/lang/String;)I', (a) =>
			this.extractString(a[0]).indexOf(this.extractString(a[1]))
		);
		reg('java/lang/String', 'startsWith', '(Ljava/lang/String;)Z', (a) =>
			this.extractString(a[0]).startsWith(this.extractString(a[1])) ? 1 : 0
		);
		reg('java/lang/String', 'endsWith', '(Ljava/lang/String;)Z', (a) =>
			this.extractString(a[0]).endsWith(this.extractString(a[1])) ? 1 : 0
		);
		reg('java/lang/String', 'toLowerCase', '*', (a) => this.createString(this.extractString(a[0]).toLowerCase()));
		reg('java/lang/String', 'toUpperCase', '*', (a) => this.createString(this.extractString(a[0]).toUpperCase()));
		reg('java/lang/String', 'trim', '()Ljava/lang/String;', (a) => this.createString(this.extractString(a[0]).trim()));
		reg('java/lang/String', 'replace', '(CC)Ljava/lang/String;', (a) =>
			this.createString(this.extractString(a[0]).split(String.fromCharCode(Number(a[1]))).join(String.fromCharCode(Number(a[2]))))
		);
		reg('java/lang/String', 'toCharArray', '()[C', (a) => {
			const s = this.extractString(a[0]);
			const arr = this.createPrimitiveArray(5, s.length);
			const dst = arr.array as Uint16Array;
			for (let i = 0; i < s.length; i++) dst[i] = s.charCodeAt(i);
			return arr;
		});
		reg('java/lang/String', 'getBytes', '*', (a) => {
			const enc = new TextEncoder().encode(this.extractString(a[0]));
			const arr = this.createPrimitiveArray(8, enc.length);
			(arr.array as Int8Array).set(new Int8Array(enc.buffer, enc.byteOffset, enc.byteLength));
			return arr;
		});
		reg('java/lang/String', 'toString', '()Ljava/lang/String;', (a) => a[0]);
		reg('java/lang/String', 'valueOf', '*', (a) => {
			const v = a[0];
			if (typeof v === 'object' && v && (v as JObject).cls.name === 'java/lang/String') return v;
			return this.createString(v == null ? 'null' : this.extractString(v));
		});
		reg('java/lang/String', 'format', '*', (a) => {
			const fmt = this.extractString(a[0]);
			const varargs = (a[1] as JObject)?.array as JValue[] | undefined;
			let idx = 0;
			const out = fmt.replace(/%[sdif]/g, () => {
				const v = varargs?.[idx++];
				return v == null ? 'null' : this.extractString(v);
			});
			return this.createString(out);
		});

		// java.lang.StringBuilder & StringBuffer
		for (const sb of ['java/lang/StringBuilder', 'java/lang/StringBuffer']) {
			reg(sb, '<init>', '*', (a) => {
				const self = a[0] as JObject;
				self.nativeData = a.length > 1 && typeof a[1] === 'object' ? this.extractString(a[1]) : '';
			});
			reg(sb, 'append', '*', (a) => {
				const self = a[0] as JObject;
				const v = a[1];
				const piece =
					typeof v === 'number' && a.length === 2
						? String(v)
						: typeof v === 'bigint'
							? v.toString()
							: this.extractString(v);
				self.nativeData = String(self.nativeData ?? '') + piece;
				return self;
			});
			reg(sb, 'append', '(C)Ljava/lang/StringBuilder;', (a) => {
				const self = a[0] as JObject;
				self.nativeData = String(self.nativeData ?? '') + String.fromCharCode(Number(a[1]));
				return self;
			});
			reg(sb, 'append', '(Z)Ljava/lang/StringBuilder;', (a) => {
				const self = a[0] as JObject;
				self.nativeData = String(self.nativeData ?? '') + (Number(a[1]) !== 0 ? 'true' : 'false');
				return self;
			});
			reg(sb, 'length', '()I', (a) => String((a[0] as JObject).nativeData ?? '').length);
			reg(sb, 'toString', '()Ljava/lang/String;', (a) => this.createString(String((a[0] as JObject).nativeData ?? '')));
		}

		// Primitive wrappers & Math
		reg('java/lang/Integer', 'valueOf', '(I)Ljava/lang/Integer;', (a) => this.createObject('java/lang/Integer', Number(a[0]) | 0));
		reg('java/lang/Integer', 'intValue', '()I', (a) => Number((a[0] as JObject).nativeData ?? 0) | 0);
		reg('java/lang/Integer', 'parseInt', '(Ljava/lang/String;)I', (a) => Number.parseInt(this.extractString(a[0]), 10) | 0);
		reg('java/lang/Integer', 'toString', '(I)Ljava/lang/String;', (a) => this.createString(String(Number(a[0]) | 0)));
		reg('java/lang/Integer', 'toHexString', '(I)Ljava/lang/String;', (a) => this.createString((Number(a[0]) >>> 0).toString(16)));
		reg('java/lang/Long', 'valueOf', '(J)Ljava/lang/Long;', (a) => this.createObject('java/lang/Long', a[0] as bigint));
		reg('java/lang/Long', 'longValue', '()J', (a) => ((a[0] as JObject).nativeData as bigint) ?? 0n);
		reg('java/lang/Float', 'valueOf', '(F)Ljava/lang/Float;', (a) => this.createObject('java/lang/Float', Math.fround(Number(a[0]))));
		reg('java/lang/Float', 'floatValue', '()F', (a) => Math.fround(Number((a[0] as JObject).nativeData ?? 0)));
		reg('java/lang/Float', 'floatToRawIntBits', '(F)I', (a) => floatToIntBits(Number(a[0])));
		reg('java/lang/Float', 'floatToIntBits', '(F)I', (a) => (Number.isNaN(Number(a[0])) ? 0x7fc00000 : floatToIntBits(Number(a[0]))));
		reg('java/lang/Float', 'intBitsToFloat', '(I)F', (a) => intBitsToFloat(Number(a[0])));
		reg('java/lang/Double', 'valueOf', '(D)Ljava/lang/Double;', (a) => this.createObject('java/lang/Double', Number(a[0])));
		reg('java/lang/Double', 'doubleValue', '()D', (a) => Number((a[0] as JObject).nativeData ?? 0));
		reg('java/lang/Double', 'doubleToRawLongBits', '(D)J', (a) => doubleToLongBits(Number(a[0])));
		reg('java/lang/Double', 'doubleToLongBits', '(D)J', (a) => (Number.isNaN(Number(a[0])) ? 0x7ff8000000000000n : doubleToLongBits(Number(a[0]))));
		reg('java/lang/Double', 'longBitsToDouble', '(J)D', (a) => longBitsToDouble(a[0] as bigint));
		reg('java/lang/Boolean', 'valueOf', '(Z)Ljava/lang/Boolean;', (a) => this.createObject('java/lang/Boolean', Number(a[0]) ? 1 : 0));
		reg('java/lang/Boolean', 'booleanValue', '()Z', (a) => (Number((a[0] as JObject).nativeData ?? 0) ? 1 : 0));

		for (const mCls of ['java/lang/Math', 'java/lang/StrictMath']) {
			reg(mCls, 'sin', '(D)D', (a) => Math.sin(Number(a[0])));
			reg(mCls, 'cos', '(D)D', (a) => Math.cos(Number(a[0])));
			reg(mCls, 'tan', '(D)D', (a) => Math.tan(Number(a[0])));
			reg(mCls, 'sqrt', '(D)D', (a) => Math.sqrt(Number(a[0])));
			reg(mCls, 'pow', '(DD)D', (a) => Math.pow(Number(a[0]), Number(a[1])));
			reg(mCls, 'floor', '(D)D', (a) => Math.floor(Number(a[0])));
			reg(mCls, 'ceil', '(D)D', (a) => Math.ceil(Number(a[0])));
			reg(mCls, 'abs', '(I)I', (a) => Math.abs(Number(a[0]) | 0) | 0);
			reg(mCls, 'abs', '(D)D', (a) => Math.abs(Number(a[0])));
			reg(mCls, 'abs', '(F)F', (a) => Math.fround(Math.abs(Number(a[0]))));
			reg(mCls, 'max', '(II)I', (a) => Math.max(Number(a[0]) | 0, Number(a[1]) | 0));
			reg(mCls, 'min', '(II)I', (a) => Math.min(Number(a[0]) | 0, Number(a[1]) | 0));
			reg(mCls, 'max', '(DD)D', (a) => Math.max(Number(a[0]), Number(a[1])));
			reg(mCls, 'min', '(DD)D', (a) => Math.min(Number(a[0]), Number(a[1])));
			reg(mCls, 'atan2', '(DD)D', (a) => Math.atan2(Number(a[0]), Number(a[1])));
			reg(mCls, 'log', '(D)D', (a) => Math.log(Number(a[0])));
			reg(mCls, 'exp', '(D)D', (a) => Math.exp(Number(a[0])));
			reg(mCls, 'random', '()D', () => Math.random());
		}

		// java.lang.Runtime & Thread & Throwable
		const rtObj = this.createObject('java/lang/Runtime');
		reg('java/lang/Runtime', 'getRuntime', '()Ljava/lang/Runtime;', () => rtObj);
		reg('java/lang/Runtime', 'availableProcessors', '()I', () =>
			typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4
		);
		reg('java/lang/Runtime', 'maxMemory', '()J', () => 2147483648n);
		reg('java/lang/Runtime', 'totalMemory', '()J', () => 536870912n);
		reg('java/lang/Runtime', 'freeMemory', '()J', () => 402653184n);
		reg('java/lang/Runtime', 'addShutdownHook', '(Ljava/lang/Thread;)V', () => undefined);

		const mainThread = this.createObject('java/lang/Thread', { name: 'Client thread' });
		reg('java/lang/Thread', 'registerNatives', '()V', () => undefined);
		reg('java/lang/Thread', 'currentThread', '()Ljava/lang/Thread;', () => mainThread);
		reg('java/lang/Thread', 'setName', '(Ljava/lang/String;)V', (a) => {
			((a[0] as JObject).nativeData as { name: string }).name = this.extractString(a[1]);
		});
		reg('java/lang/Thread', 'getName', '()Ljava/lang/String;', (a) =>
			this.createString(((a[0] as JObject).nativeData as { name?: string })?.name ?? 'Thread')
		);
		reg('java/lang/Thread', 'sleep', '(J)V', () => undefined);
		reg('java/lang/Thread', 'yield', '()V', () => undefined);
		reg('java/lang/Thread', 'start', '()V', () => undefined);

		reg('java/lang/Throwable', '<init>', '*', (a) => {
			const self = a[0] as JObject;
			if (a.length > 1 && typeof a[1] === 'object' && a[1] !== null) {
				self.fields.set('detailMessage:Ljava/lang/String;', a[1]);
			}
		});
		reg('java/lang/Throwable', 'fillInStackTrace', '*', (a) => a[0]);
		reg('java/lang/Throwable', 'getMessage', '()Ljava/lang/String;', (a) =>
			(a[0] as JObject).fields.get('detailMessage:Ljava/lang/String;') ?? null
		);
		reg('java/lang/Throwable', 'printStackTrace', '*', (a) => {
			const jo = a[0] as JObject;
			const msg = jo.fields.get('detailMessage:Ljava/lang/String;');
			this.stderr(`${jo.cls.name}: ${msg ? this.extractString(msg) : ''}`);
		});

		// java.security.AccessController
		reg('java/security/AccessController', 'doPrivileged', '*', (a) => {
			const action = a[0] as JObject;
			return this.invokeVirtual('java/security/PrivilegedAction', 'run', '()Ljava/lang/Object;', [action]);
		});

		// sun.misc.Unsafe
		const unsafeObj = this.createObject('sun/misc/Unsafe');
		reg('sun/misc/Unsafe', 'registerNatives', '()V', () => undefined);
		reg('sun/misc/Unsafe', 'getUnsafe', '()Lsun/misc/Unsafe;', () => unsafeObj);
		reg('sun/misc/Unsafe', 'arrayBaseOffset', '(Ljava/lang/Class;)I', () => 16);
		reg('sun/misc/Unsafe', 'arrayIndexScale', '(Ljava/lang/Class;)I', () => 4);
		reg('sun/misc/Unsafe', 'addressSize', '()I', () => 8);
		reg('sun/misc/Unsafe', 'allocateInstance', '(Ljava/lang/Class;)Ljava/lang/Object;', (a) => {
			const cls = (a[1] as JObject).nativeData as RuntimeClass;
			return this.createObject(cls.name);
		});
		reg('sun/misc/Unsafe', 'objectFieldOffset', '(Ljava/lang/reflect/Field;)J', (a) => {
			const fieldObj = a[1] as JObject;
			const meta = (fieldObj.nativeData as { cls: string; field: string }) ?? { cls: 'unknown', field: 'unknown' };
			const key = `${meta.cls}.${meta.field}`;
			let off = this.fieldOffsetReverse.get(key);
			if (off === undefined) {
				off = this.nextFieldOffset;
				this.nextFieldOffset += 8;
				this.fieldOffsetReverse.set(key, off);
				this.fieldOffsetMap.set(off, meta);
			}
			return BigInt(off);
		});
		reg('sun/misc/Unsafe', 'getInt', '(Ljava/lang/Object;J)I', (a) => {
			const obj = a[1] as JObject;
			const off = Number(a[2]);
			const meta = this.fieldOffsetMap.get(off);
			if (meta) return Number(obj.fields.get(meta.field) ?? 0) | 0;
			return Number(obj.fields.get(`__off_${off}`) ?? 0) | 0;
		});
		reg('sun/misc/Unsafe', 'putInt', '(Ljava/lang/Object;JI)V', (a) => {
			const obj = a[1] as JObject;
			const off = Number(a[2]);
			const meta = this.fieldOffsetMap.get(off);
			obj.fields.set(meta ? meta.field : `__off_${off}`, Number(a[3]) | 0);
		});
		reg('sun/misc/Unsafe', 'getLong', '(Ljava/lang/Object;J)J', (a) => {
			const obj = a[1] as JObject;
			const off = Number(a[2]);
			const meta = this.fieldOffsetMap.get(off);
			return (obj.fields.get(meta ? meta.field : `__off_${off}`) as bigint) ?? 0n;
		});
		reg('sun/misc/Unsafe', 'putLong', '(Ljava/lang/Object;JJ)V', (a) => {
			const obj = a[1] as JObject;
			const off = Number(a[2]);
			const meta = this.fieldOffsetMap.get(off);
			obj.fields.set(meta ? meta.field : `__off_${off}`, a[3] as bigint);
		});
		reg('sun/misc/Unsafe', 'getObject', '(Ljava/lang/Object;J)Ljava/lang/Object;', (a) => {
			const obj = a[1] as JObject;
			const off = Number(a[2]);
			const meta = this.fieldOffsetMap.get(off);
			return obj.fields.get(meta ? meta.field : `__off_${off}`) ?? null;
		});
		reg('sun/misc/Unsafe', 'putObject', '(Ljava/lang/Object;JLjava/lang/Object;)V', (a) => {
			const obj = a[1] as JObject;
			const off = Number(a[2]);
			const meta = this.fieldOffsetMap.get(off);
			obj.fields.set(meta ? meta.field : `__off_${off}`, a[3]);
		});
		reg('sun/misc/Unsafe', 'compareAndSwapInt', '(Ljava/lang/Object;JII)Z', (a) => {
			const obj = a[1] as JObject;
			const off = Number(a[2]);
			const key = this.fieldOffsetMap.get(off)?.field ?? `__off_${off}`;
			const cur = Number(obj.fields.get(key) ?? 0) | 0;
			if (cur === (Number(a[3]) | 0)) {
				obj.fields.set(key, Number(a[4]) | 0);
				return 1;
			}
			return 0;
		});
		reg('sun/misc/Unsafe', 'compareAndSwapLong', '(Ljava/lang/Object;JJJ)Z', (a) => {
			const obj = a[1] as JObject;
			const off = Number(a[2]);
			const key = this.fieldOffsetMap.get(off)?.field ?? `__off_${off}`;
			const cur = (obj.fields.get(key) as bigint) ?? 0n;
			if (cur === (a[3] as bigint)) {
				obj.fields.set(key, a[4] as bigint);
				return 1;
			}
			return 0;
		});
		reg('sun/misc/Unsafe', 'compareAndSwapObject', '(Ljava/lang/Object;JLjava/lang/Object;Ljava/lang/Object;)Z', (a) => {
			const obj = a[1] as JObject;
			const off = Number(a[2]);
			const key = this.fieldOffsetMap.get(off)?.field ?? `__off_${off}`;
			const cur = obj.fields.get(key) ?? null;
			if (cur === a[3]) {
				obj.fields.set(key, a[4]);
				return 1;
			}
			return 0;
		});
		reg('sun/misc/Unsafe', 'allocateMemory', '(J)J', (a) => {
			const size = Number(a[1]);
			const addr = this.nextUnsafeAddr;
			this.nextUnsafeAddr += Math.max(16, (size + 15) & ~15);
			this.unsafeHeap.set(addr, new Uint8Array(size));
			return BigInt(addr);
		});
		reg('sun/misc/Unsafe', 'freeMemory', '(J)V', (a) => {
			this.unsafeHeap.delete(Number(a[1]));
		});
		reg('sun/misc/Unsafe', 'putByte', '(JB)V', (a) => {
			const addr = Number(a[1]);
			for (const [base, buf] of this.unsafeHeap) {
				if (addr >= base && addr < base + buf.length) {
					buf[addr - base] = Number(a[2]) & 0xff;
					return;
				}
			}
		});
		reg('sun/misc/Unsafe', 'getByte', '(J)B', (a) => {
			const addr = Number(a[1]);
			for (const [base, buf] of this.unsafeHeap) {
				if (addr >= base && addr < base + buf.length) {
					const b = buf[addr - base];
					return b >= 128 ? b - 256 : b;
				}
			}
			return 0;
		});

		// java.io.PrintStream & ByteArrayInputStream
		reg('java/io/PrintStream', 'println', '*', (a) => {
			const isErr = Boolean(((a[0] as JObject).nativeData as { err?: boolean })?.err);
			const msg = a.length > 1 ? this.extractString(a[1]) : '';
			if (isErr) this.stderr(msg);
			else this.stdout(msg);
		});
		reg('java/io/PrintStream', 'print', '*', (a) => {
			const isErr = Boolean(((a[0] as JObject).nativeData as { err?: boolean })?.err);
			const msg = a.length > 1 ? this.extractString(a[1]) : '';
			if (isErr) this.stderr(msg);
			else this.stdout(msg);
		});
		reg('java/io/ByteArrayInputStream', 'read', '()I', (a) => {
			const st = (a[0] as JObject).nativeData as { bytes: Uint8Array; pos: number };
			if (!st || st.pos >= st.bytes.length) return -1;
			return st.bytes[st.pos++];
		});
		reg('java/io/ByteArrayInputStream', 'available', '()I', (a) => {
			const st = (a[0] as JObject).nativeData as { bytes: Uint8Array; pos: number };
			return st ? Math.max(0, st.bytes.length - st.pos) : 0;
		});

		// java.nio.ByteBuffer / FloatBuffer / IntBuffer (essential for LWJGL2)
		const makeByteBuffer = (size: number): JObject => {
			const bytes = new Uint8Array(size);
			return this.createObject('java/nio/ByteBuffer', {
				bytes,
				view: new DataView(bytes.buffer),
				pos: 0,
				limit: size,
				cap: size,
				littleEndian: true,
			});
		};
		reg('java/nio/ByteBuffer', 'allocateDirect', '(I)Ljava/nio/ByteBuffer;', (a) => makeByteBuffer(Number(a[0])));
		reg('java/nio/ByteBuffer', 'allocate', '(I)Ljava/nio/ByteBuffer;', (a) => makeByteBuffer(Number(a[0])));
		reg('java/nio/ByteBuffer', 'order', '(Ljava/nio/ByteOrder;)Ljava/nio/ByteBuffer;', (a) => {
			const self = a[0] as JObject;
			const nd = self.nativeData as { littleEndian: boolean };
			nd.littleEndian = (a[1] as JObject)?.nativeData === 'LITTLE';
			return self;
		});
		reg('java/nio/ByteBuffer', 'asFloatBuffer', '()Ljava/nio/FloatBuffer;', (a) => {
			const nd = (a[0] as JObject).nativeData as { bytes: Uint8Array };
			const floats = new Float32Array(nd.bytes.buffer, nd.bytes.byteOffset, Math.floor(nd.bytes.byteLength / 4));
			return this.createObject('java/nio/FloatBuffer', { floats, pos: 0, limit: floats.length });
		});
		reg('java/nio/ByteBuffer', 'asIntBuffer', '()Ljava/nio/IntBuffer;', (a) => {
			const nd = (a[0] as JObject).nativeData as { bytes: Uint8Array };
			const ints = new Int32Array(nd.bytes.buffer, nd.bytes.byteOffset, Math.floor(nd.bytes.byteLength / 4));
			return this.createObject('java/nio/IntBuffer', { ints, pos: 0, limit: ints.length });
		});
		reg('java/nio/FloatBuffer', 'put', '(F)Ljava/nio/FloatBuffer;', (a) => {
			const nd = (a[0] as JObject).nativeData as { floats: Float32Array; pos: number };
			nd.floats[nd.pos++] = Number(a[1]);
			return a[0];
		});
		reg('java/nio/FloatBuffer', 'get', '(I)F', (a) => {
			const nd = (a[0] as JObject).nativeData as { floats: Float32Array };
			return nd.floats[Number(a[1])];
		});
		reg('java/nio/FloatBuffer', 'flip', '()Ljava/nio/Buffer;', (a) => {
			const nd = (a[0] as JObject).nativeData as { pos: number; limit: number };
			nd.limit = nd.pos;
			nd.pos = 0;
			return a[0];
		});
		reg('java/nio/IntBuffer', 'get', '(I)I', (a) => {
			const nd = (a[0] as JObject).nativeData as { ints: Int32Array };
			return nd.ints[Number(a[1])];
		});

		// java.util.zip.Inflater & CRC32
		reg('java/util/zip/Inflater', 'inflate', '([B)I', (a) => {
			const self = a[0] as JObject;
			const src = (self.nativeData as { input?: Uint8Array })?.input;
			const dst = (a[1] as JObject)?.array as Int8Array | undefined;
			if (!src || !dst) return 0;
			const out = inflateRawSync(src);
			const n = Math.min(out.length, dst.length);
			for (let i = 0; i < n; i++) dst[i] = out[i];
			return n;
		});
		reg('java/util/zip/Inflater', 'setInput', '([B)V', (a) => {
			const arr = (a[1] as JObject)?.array as Int8Array | undefined;
			if (arr) {
				(a[0] as JObject).nativeData = { input: new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength) };
			}
		});

		// java.util.Arrays
		reg('java/util/Arrays', 'copyOf', '*', (a) => {
			const src = a[0] as JObject;
			const newLen = Number(a[1]);
			if (Array.isArray(src.array)) {
				const out = this.createObjectArray('java/lang/Object', newLen);
				const dst = out.array as JValue[];
				for (let i = 0; i < Math.min(src.array.length, newLen); i++) dst[i] = src.array[i];
				return out;
			}
			const out = this.createPrimitiveArray(10, newLen);
			const dst = out.array as Int32Array;
			const s = src.array as Int32Array;
			for (let i = 0; i < Math.min(s.length, newLen); i++) dst[i] = s[i];
			return out;
		});

		// joptsimple CLI parser shim (allows Minecraft 1.12.2 Main.main to parse args when jopt-simple JAR is absent)
		reg('joptsimple/OptionParser', '<init>', '*', (a) => {
			(a[0] as JObject).nativeData = { specs: new Map<string, JObject>() };
		});
		reg('joptsimple/OptionParser', 'allowsUnrecognizedOptions', '()V', () => undefined);
		reg('joptsimple/OptionParser', 'accepts', '(Ljava/lang/String;)Ljoptsimple/OptionSpecBuilder;', (a) => {
			const name = this.extractString(a[1]);
			const spec = this.createObject('joptsimple/OptionSpecBuilder', { name, defaultValue: null, type: 'string' });
			((a[0] as JObject).nativeData as { specs: Map<string, JObject> })?.specs.set(name, spec);
			return spec;
		});
		reg('joptsimple/OptionParser', 'nonOptions', '()Ljoptsimple/NonOptionArgumentSpec;', () =>
			this.createObject('joptsimple/NonOptionArgumentSpec')
		);
		reg('joptsimple/OptionParser', 'parse', '([Ljava/lang/String;)Ljoptsimple/OptionSet;', (a) => {
			const arr = ((a[1] as JObject)?.array as JValue[] | undefined) ?? [];
			const parsed = new Map<string, string>();
			const nonOpts: string[] = [];
			for (let i = 0; i < arr.length; i++) {
				const tok = this.extractString(arr[i]);
				if (tok.startsWith('--')) {
					const key = tok.slice(2);
					if (i + 1 < arr.length && !this.extractString(arr[i + 1]).startsWith('--')) {
						parsed.set(key, this.extractString(arr[++i]));
					} else {
						parsed.set(key, 'true');
					}
				} else {
					nonOpts.push(tok);
				}
			}
			return this.createObject('joptsimple/OptionSet', { parsed, nonOpts });
		});
		for (const specCls of ['joptsimple/OptionSpecBuilder', 'joptsimple/ArgumentAcceptingOptionSpec']) {
			reg(specCls, 'withRequiredArg', '()Ljoptsimple/ArgumentAcceptingOptionSpec;', (a) => a[0]);
			reg(specCls, 'withOptionalArg', '()Ljoptsimple/ArgumentAcceptingOptionSpec;', (a) => a[0]);
			reg(specCls, 'ofType', '(Ljava/lang/Class;)Ljoptsimple/ArgumentAcceptingOptionSpec;', (a) => {
				const nd = (a[0] as JObject).nativeData as { type?: string };
				const target = (a[1] as JObject)?.nativeData as RuntimeClass | undefined;
				if (nd && target) nd.type = target.name;
				return a[0];
			});
			reg(specCls, 'defaultsTo', '*', (a) => {
				const nd = (a[0] as JObject).nativeData as { defaultValue?: JValue };
				if (nd) nd.defaultValue = a[1];
				return a[0];
			});
			reg(specCls, 'value', '(Ljoptsimple/OptionSet;)Ljava/lang/Object;', (a) => {
				const nd = (a[0] as JObject).nativeData as { name: string; defaultValue?: JValue; type?: string };
				const os = (a[1] as JObject)?.nativeData as { parsed: Map<string, string> } | undefined;
				const raw = os?.parsed.get(nd.name);
				if (raw !== undefined) {
					if (nd.type === 'java/lang/Integer') return this.createObject('java/lang/Integer', Number.parseInt(raw, 10) | 0);
					if (nd.type === 'java/io/File') return this.createObject('java/io/File', { path: raw });
					return this.createString(raw);
				}
				return nd.defaultValue ?? null;
			});
		}
		reg('joptsimple/OptionSet', 'has', '*', (a) => {
			const os = (a[0] as JObject).nativeData as { parsed: Map<string, string> };
			const key = typeof a[1] === 'object' && a[1] && (a[1] as JObject).cls.name === 'java/lang/String'
				? this.extractString(a[1])
				: ((a[1] as JObject)?.nativeData as { name?: string })?.name ?? '';
			return os?.parsed.has(key) ? 1 : 0;
		});
		reg('joptsimple/OptionSet', 'valueOf', '*', (a) => {
			const os = (a[0] as JObject).nativeData as { parsed: Map<string, string> };
			const spec = a[1] as JObject;
			const nd = spec?.nativeData as { name?: string; defaultValue?: JValue; type?: string } | undefined;
			const key = spec?.cls.name === 'java/lang/String' ? this.extractString(spec) : nd?.name ?? '';
			const raw = os?.parsed.get(key);
			if (raw !== undefined) {
				if (nd?.type === 'java/lang/Integer') return this.createObject('java/lang/Integer', Number.parseInt(raw, 10) | 0);
				if (nd?.type === 'java/io/File') return this.createObject('java/io/File', { path: raw });
				return this.createString(raw);
			}
			return nd?.defaultValue ?? null;
		});
		reg('joptsimple/OptionSet', 'valuesOf', '*', () => this.createObject('java/util/ArrayList', []));
		reg('java/util/List', 'isEmpty', '()Z', (a) => {
			const arr = (a[0] as JObject)?.nativeData as unknown[] | undefined;
			return !arr || arr.length === 0 ? 1 : 0;
		});
		reg('java/util/ArrayList', 'isEmpty', '()Z', (a) => {
			const arr = (a[0] as JObject)?.nativeData as unknown[] | undefined;
			return !arr || arr.length === 0 ? 1 : 0;
		});
	}
}
