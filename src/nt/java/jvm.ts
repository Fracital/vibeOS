// Full Java 8 bytecode interpreter + V8 Hot-Method JS JIT compiler + JDK 8 native intrinsics for vibeDOS.

import {
	ACC_INTERFACE,
	ACC_NATIVE,
	ACC_PUBLIC,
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
import { JarClassPath, deflateStored, inflateRawSync, inflateRawWithConsumed } from './jarLoader';
import type { LwjglBridge, LwjglNativeTarget } from './lwjglBridge';
import { registerJavaSoundNatives, registerOpenAlNatives, type JavaAudio } from './javaAudio';

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
	CRC32_TABLE[i] = c >>> 0;
}

function crc32UpdateBytes(crc: number, bytes: Int8Array | Uint8Array, off: number, len: number): number {
	let c = (~crc) >>> 0;
	const end = Math.min(bytes.length, off + len);
	for (let i = Math.max(0, off); i < end; i++) {
		c = CRC32_TABLE[(c ^ (bytes[i] & 0xff)) & 0xff] ^ (c >>> 8);
	}
	return (~c) | 0;
}

function adler32UpdateBytes(adler: number, bytes: Int8Array | Uint8Array, off: number, len: number): number {
	let s1 = adler & 0xffff;
	let s2 = (adler >>> 16) & 0xffff;
	const end = Math.min(bytes.length, off + len);
	for (let i = Math.max(0, off); i < end; i++) {
		s1 = (s1 + (bytes[i] & 0xff)) % 65521;
		s2 = (s2 + s1) % 65521;
	}
	return ((s2 << 16) | s1) | 0;
}

// thrown by paulscode SimpleThread.snooze() inside a cooperative step to end the step; it is not a
// JavaThrowable, so no Java catch or finally handler sees it
const COOP_YIELD = new Error('cooperative thread yield');

interface CooperativeThread {
	threadObj: JObject;
	name: string;
	alive: boolean;
	step: () => boolean;
}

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

export interface CachedMemberRef {
	readonly className: string;
	readonly name: string;
	readonly descriptor: string;
	readonly fieldKey: string;
	readonly vkey: string;
	readonly paramCount: number;
	readonly returnType: string;
	readonly defaultVal: JValue;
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
	readonly vtableCache: Map<string, NativeMethodFn | RuntimeMethod | null>;
	readonly staticMethodCache: Map<string, NativeMethodFn | RuntimeMethod | null>;
	readonly specialMethodCache: Map<string, NativeMethodFn | RuntimeMethod | null>;
	readonly assignableCache: Map<string, boolean>;
	readonly cpCache: Array<unknown>;
	readonly cpLdcCache: Array<unknown>;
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
const EMPTY_ARGS: JValue[] = [];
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
	private readonly fieldOffsetMap = new Map<number, { cls: string; field: string; isStatic?: boolean }>();
	private readonly fieldOffsetReverse = new Map<string, number>();
	private nextFieldOffset = 16;
	private readonly callFrameStack: RuntimeMethod[] = [];
	private currentThreadObj: JObject | null = null;
	private readonly coopThreads: CooperativeThread[] = [];
	private readonly activePumpingThreads = new Set<CooperativeThread>();
	onThreadStart?: (name: string, targetClass: string) => void;
	// threads with no built-in pump below (server connector, ping pool workers) never run unless
	// a hook supplies a cooperative step for them; return null to leave a thread parked
	threadStartHook?: (threadObj: JObject, target: JObject) => (() => boolean) | null;
	// Netty executors only drain their task queue here; an NIO event loop also needs its socket
	// readiness processed after each drain, which javaNet.ts does through this hook
	executorStepHook?: (executor: JObject) => void;
	// runs on every idle point (Thread.sleep, yield, park, Object.wait, paulscode snooze) after the
	// cooperative threads; the audio mixer renders the frames due on the wall clock here
	idleHook?: () => void;
	// paulscode SimpleThread steps in progress: snooze() calls seen so far in the current step
	private readonly snoozeSteps = new Map<JObject, number>();
	// the in-memory C:\ the guest sees; the launcher seeds files such as servers.dat into it
	virtualFiles = new Map<string, Uint8Array>();
	virtualDirs = new Set<string>();

	pumpCooperativeThreads(): void {
		if (this.coopThreads.length === 0) return;
		const prevThread = this.currentThreadObj;
		const snapshot = this.coopThreads.slice();
		try {
			for (let i = 0; i < snapshot.length; i++) {
				const ct = snapshot[i];
				if (!ct.alive || this.activePumpingThreads.has(ct)) continue;
				this.activePumpingThreads.add(ct);
				this.currentThreadObj = ct.threadObj;
				try {
					const keepAlive = ct.step();
					if (!keepAlive) {
						ct.alive = false;
						ct.threadObj.fields.set('threadStatus:I', 2);
					}
				} catch (err) {
					let extra = '';
					if (err instanceof JavaThrowable) {
						const msg = this.extractString(err.throwable.fields.get('detailMessage:Ljava/lang/String;'));
						const frames = ((err.throwable.nativeData as { frames?: RuntimeMethod[] } | undefined)?.frames ?? [])
							.slice(0, 12)
							.map((f) => `${f.cls.name}.${f.info.name}${f.info.descriptor}`)
							.join('\n    at ');
						extra = ` [${err.throwable.cls.name}: ${msg}]${frames ? `\n    at ${frames}` : ''}`;
					}
					this.stderr(`[JVM Thread "${ct.name}"] Uncaught exception: ${err instanceof Error ? err.message : String(err)}${extra}`);
					ct.alive = false;
					ct.threadObj.fields.set('threadStatus:I', 2);
				} finally {
					this.activePumpingThreads.delete(ct);
				}
			}
			// Prune dead threads only at outermost pump
			if (this.activePumpingThreads.size === 0) {
				for (let i = this.coopThreads.length - 1; i >= 0; i--) {
					if (!this.coopThreads[i].alive) this.coopThreads.splice(i, 1);
				}
			}
		} finally {
			this.currentThreadObj = prevThread;
		}
	}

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
			'java.specification.version': '1.8',
			'java.vm.version': '25.472-b01',
			'java.vm.name': 'vibeDOS HotSpot(TM) 64-Bit Server VM',
			'java.class.version': '52.0',
			'os.name': 'Windows 10',
			'os.arch': 'amd64',
			'os.version': '10.0',
			'file.separator': '\\',
			'path.separator': ';',
			'line.separator': '\r\n',
			'file.encoding': 'UTF-8',
			'sun.jnu.encoding': 'UTF-8',
			'sun.stdout.encoding': 'UTF-8',
			'sun.stderr.encoding': 'UTF-8',
			'sun.io.unicode.encoding': 'UnicodeLittle',
			'sun.cpu.endian': 'little',
			'sun.arch.data.model': '64',
			'user.name': 'Player',
			'user.home': 'C:\\Users\\Player',
			'user.dir': 'C:\\Users\\Player\\.minecraft',
			'user.language': 'en',
			'user.country': 'US',
			'user.timezone': 'UTC',
			'java.io.tmpdir': 'C:\\Temp',
			// after 15 Method.invoke calls the JDK swaps the native accessor for generated
			// bytecode, which this VM cannot define, and invoke starts throwing NPE (paulscode looks
			// up its library title by reflection on every buffer it queues)
			'sun.reflect.inflationThreshold': '2147483647',
			...options.systemProperties,
		};
		for (const [k, v] of Object.entries(defaultProps)) {
			this.systemProps.set(k, v);
		}

		this.registerCoreNatives();
	}

	attachLwjgl(bridge: LwjglBridge): void {
		bridge.registerNatives(this);
		bridge.onTick = () => this.pumpCooperativeThreads();
		this.attachAudio(bridge.audio);
	}

	// OpenAL (LWJGL) and javax.sound.sampled, both mixed by one JavaAudio
	attachAudio(audio: JavaAudio): void {
		registerOpenAlNatives(this, audio);
		registerJavaSoundNatives(this, audio);
		audio.idle = () => this.pumpCooperativeThreads();
		this.idleHook = () => audio.pump(true);
	}

	private idle(): void {
		this.pumpCooperativeThreads();
		this.idleHook?.();
	}

	// paulscode's CommandThread and StreamThread loop forever around snooze(); one step runs run()
	// from the top until its second snooze() call, which unwinds back here (see the snooze native)
	private stepSnoozingThread(t: JObject): boolean {
		this.snoozeSteps.set(t, 0);
		try {
			this.invokeVirtual(t.cls.name, 'run', '()V', [t]);
			return false;
		} catch (err) {
			if (err === COOP_YIELD) return true;
			throw err;
		} finally {
			this.snoozeSteps.delete(t);
		}
	}

	registerNative(
		className: string,
		methodName: string,
		descriptor: string | '*',
		fn: (args: JValue[], vm: JavaVm) => JValue | void
	): void {
		const norm = className.includes('.') ? className.replace(/\./g, '/') : className;
		this.natives.set(`${norm}.${methodName}${descriptor}`, fn);
		for (const cls of this.classes.values()) {
			cls.vtableCache.clear();
			cls.staticMethodCache.clear();
			cls.specialMethodCache.clear();
		}
	}

	findNative(className: string, methodName: string, descriptor: string): NativeMethodFn | null {
		const exact = this.natives.get(`${className}.${methodName}${descriptor}`);
		if (exact) return exact;
		const wild = this.natives.get(`${className}.${methodName}*`);
		return wild ?? null;
	}

	loadClass(name: string): RuntimeClass {
		let existing = this.classes.get(name);
		if (existing) return existing;
		const norm = name.includes('.') ? name.replace(/\./g, '/') : name;
		if (norm !== name) {
			existing = this.classes.get(norm);
			if (existing) return existing;
		}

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
				vtableCache: new Map(),
				staticMethodCache: new Map(),
				specialMethodCache: new Map(),
				assignableCache: new Map(),
				cpCache: [],
				cpLdcCache: [],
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
				vtableCache: new Map(),
				staticMethodCache: new Map(),
				specialMethodCache: new Map(),
				assignableCache: new Map(),
				cpCache: [],
				cpLdcCache: [],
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
				vtableCache: new Map(),
				staticMethodCache: new Map(),
				specialMethodCache: new Map(),
				assignableCache: new Map(),
				cpCache: [],
				cpLdcCache: [],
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
			vtableCache: new Map(),
			staticMethodCache: new Map(),
			specialMethodCache: new Map(),
			assignableCache: new Map(),
			cpCache: new Array(cf.constantPool.length),
			cpLdcCache: new Array(cf.constantPool.length),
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
		if (cls.name === 'java/lang/System') {
			if (!cls.staticFields.get('out:Ljava/io/PrintStream;')) {
				cls.staticFields.set('out:Ljava/io/PrintStream;', this.createObject('java/io/PrintStream', { err: false }));
			}
			if (!cls.staticFields.get('err:Ljava/io/PrintStream;')) {
				cls.staticFields.set('err:Ljava/io/PrintStream;', this.createObject('java/io/PrintStream', { err: true }));
			}
			if (!cls.staticFields.get('in:Ljava/io/InputStream;')) {
				cls.staticFields.set('in:Ljava/io/InputStream;', this.createObject('java/io/InputStream'));
			}
			if (!cls.staticFields.get('lineSeparator:Ljava/lang/String;')) {
				cls.staticFields.set('lineSeparator:Ljava/lang/String;', this.createString('\n'));
			}
		}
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

	private findUnsafeSlice(addr: number, byteLen?: number): Uint8Array | null {
		for (const [base, buf] of this.unsafeHeap) {
			if (addr >= base && addr < base + buf.length) {
				const off = addr - base;
				const end = byteLen !== undefined ? Math.min(buf.length, off + byteLen) : buf.length;
				return buf.subarray(off, end);
			}
		}
		return null;
	}

	extractByteBuffer(obj: unknown): Uint8Array | null {
		if (!obj || typeof obj !== 'object') return null;
		const jo = obj as JObject;
		const nd = jo.nativeData as { bytes?: Uint8Array; view?: ArrayBufferView; ints?: Int32Array; floats?: Float32Array } | undefined;
		if (nd?.bytes instanceof Uint8Array) return nd.bytes;
		if (nd?.ints instanceof Int32Array) return new Uint8Array(nd.ints.buffer, nd.ints.byteOffset, nd.ints.byteLength);
		if (nd?.floats instanceof Float32Array) return new Uint8Array(nd.floats.buffer, nd.floats.byteOffset, nd.floats.byteLength);
		if (nd?.view) return new Uint8Array(nd.view.buffer, nd.view.byteOffset, nd.view.byteLength);
		if (jo.array instanceof Int8Array) {
			return new Uint8Array(jo.array.buffer, jo.array.byteOffset, jo.array.byteLength);
		}
		const addr = jo.fields?.get('address:J');
		if (typeof addr === 'bigint' && addr !== 0n) {
			const clsName = jo.cls?.name ?? '';
			const elemShift =
				clsName.includes('IntBuffer') || clsName.includes('FloatBuffer')
					? 2
					: clsName.includes('ShortBuffer') || clsName.includes('CharBuffer')
						? 1
						: clsName.includes('LongBuffer') || clsName.includes('DoubleBuffer')
							? 3
							: 0;
			const pos = (Number(jo.fields.get('position:I') ?? 0) | 0) << elemShift;
			const cap = (Number(jo.fields.get('capacity:I') ?? 0) | 0) << elemShift;
			const slice = this.findUnsafeSlice(Number(addr) + pos, cap > pos ? cap - pos : undefined);
			if (slice) return slice;
		}
		const hb = jo.fields?.get('hb:[B') as JObject | undefined;
		if (hb?.array instanceof Int8Array) {
			const pos = (Number(jo.fields.get('offset:I') ?? 0) | 0) + (Number(jo.fields.get('position:I') ?? 0) | 0);
			return new Uint8Array(hb.array.buffer, hb.array.byteOffset + pos, Math.max(0, hb.array.byteLength - pos));
		}
		const hbi = jo.fields?.get('hb:[I') as JObject | undefined;
		if (hbi?.array instanceof Int32Array) {
			const pos = (Number(jo.fields.get('offset:I') ?? 0) | 0) + (Number(jo.fields.get('position:I') ?? 0) | 0);
			return new Uint8Array(hbi.array.buffer, hbi.array.byteOffset + pos * 4, Math.max(0, hbi.array.byteLength - pos * 4));
		}
		return null;
	}

	extractFloatBuffer(obj: unknown): Float32Array | null {
		if (!obj || typeof obj !== 'object') return null;
		const jo = obj as JObject;
		const nd = jo.nativeData as { floats?: Float32Array; bytes?: Uint8Array } | undefined;
		if (nd?.floats instanceof Float32Array) return nd.floats;
		if (nd?.bytes instanceof Uint8Array) {
			return new Float32Array(nd.bytes.buffer, nd.bytes.byteOffset, Math.floor(nd.bytes.byteLength / 4));
		}
		if (jo.array instanceof Float32Array) return jo.array;
		const addr = jo.fields?.get('address:J');
		if (typeof addr === 'bigint' && addr !== 0n) {
			const pos = Number(jo.fields.get('position:I') ?? 0) | 0;
			const cap = Number(jo.fields.get('capacity:I') ?? 0) | 0;
			const slice = this.findUnsafeSlice(Number(addr) + pos * 4, cap > pos ? (cap - pos) * 4 : undefined);
			if (slice) return new Float32Array(slice.buffer, slice.byteOffset, Math.floor(slice.byteLength / 4));
		}
		const hb = jo.fields?.get('hb:[F') as JObject | undefined;
		if (hb?.array instanceof Float32Array) {
			const pos = (Number(jo.fields.get('offset:I') ?? 0) | 0) + (Number(jo.fields.get('position:I') ?? 0) | 0);
			return hb.array.subarray(pos);
		}
		return null;
	}

	extractIntBuffer(obj: unknown): Int32Array | null {
		if (!obj || typeof obj !== 'object') return null;
		const jo = obj as JObject;
		const nd = jo.nativeData as { ints?: Int32Array; bytes?: Uint8Array } | undefined;
		if (nd?.ints instanceof Int32Array) return nd.ints;
		if (nd?.bytes instanceof Uint8Array) {
			return new Int32Array(nd.bytes.buffer, nd.bytes.byteOffset, Math.floor(nd.bytes.byteLength / 4));
		}
		if (jo.array instanceof Int32Array) return jo.array;
		const addr = jo.fields?.get('address:J');
		if (typeof addr === 'bigint' && addr !== 0n) {
			const pos = Number(jo.fields.get('position:I') ?? 0) | 0;
			const cap = Number(jo.fields.get('capacity:I') ?? 0) | 0;
			const slice = this.findUnsafeSlice(Number(addr) + pos * 4, cap > pos ? (cap - pos) * 4 : undefined);
			if (slice) return new Int32Array(slice.buffer, slice.byteOffset, Math.floor(slice.byteLength / 4));
		}
		const hb = jo.fields?.get('hb:[I') as JObject | undefined;
		if (hb?.array instanceof Int32Array) {
			const pos = (Number(jo.fields.get('offset:I') ?? 0) | 0) + (Number(jo.fields.get('position:I') ?? 0) | 0);
			return hb.array.subarray(pos);
		}
		return null;
	}

	getClassObject(cls: RuntimeClass): JObject {
		if (cls.classObject) return cls.classObject;
		const co = this.createObject('java/lang/Class', cls);
		cls.classObject = co;
		return co;
	}

	createThrowable(className: string, message?: string): JavaThrowable {
		const obj = this.createObject(className, {
			message: message ?? '',
			frames: this.callFrameStack.slice().reverse(),
		});
		if (message !== undefined) {
			obj.fields.set('detailMessage:Ljava/lang/String;', this.createString(message));
		}
		return new JavaThrowable(obj, `${className}: ${message ?? ''}`);
	}

	isAssignableFrom(targetName: string, sourceCls: RuntimeClass): boolean {
		if (targetName === 'java/lang/Object') return true;
		if (sourceCls.name === targetName) return true;
		const cached = sourceCls.assignableCache.get(targetName);
		if (cached !== undefined) return cached;
		let result = false;
		if (sourceCls.isArray && targetName.startsWith('[')) {
			const tComp = targetName.slice(1);
			const sComp = sourceCls.componentType ?? '';
			if (tComp === sComp) {
				result = true;
			} else if (tComp.startsWith('L') && sComp.startsWith('L')) {
				result = this.isAssignableFrom(tComp.slice(1, -1), this.loadClass(sComp.slice(1, -1)));
			}
		}
		if (!result) {
			let cur: RuntimeClass | null = sourceCls;
			outer: while (cur) {
				if (cur.name === targetName) {
					result = true;
					break;
				}
				for (const iface of cur.interfaces) {
					if (this.isAssignableFrom(targetName, iface)) {
						result = true;
						break outer;
					}
				}
				cur = cur.superClass;
			}
		}
		sourceCls.assignableCache.set(targetName, result);
		return result;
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

	private findInterfaceStaticField(iface: RuntimeClass, key: string): JValue | undefined {
		if (!iface.initialized) this.ensureInitialized(iface);
		const v = iface.staticFields.get(key);
		if (v !== undefined) return v;
		for (const parent of iface.interfaces) {
			const pv = this.findInterfaceStaticField(parent, key);
			if (pv !== undefined) return pv;
		}
		return undefined;
	}

	getStaticField(className: string, name: string, descriptor: string): JValue {
		const cls = this.loadClass(className);
		if (!cls.initialized) this.ensureInitialized(cls);
		const key = `${name}:${descriptor}`;
		let cur: RuntimeClass | null = cls;
		while (cur) {
			const v = cur.staticFields.get(key);
			if (v !== undefined) return v;
			for (const iface of cur.interfaces) {
				const iv = this.findInterfaceStaticField(iface, key);
				if (iv !== undefined) return iv;
			}
			cur = cur.superClass;
		}
		return defaultFieldValue(descriptor);
	}

	putStaticField(className: string, name: string, descriptor: string, value: JValue): void {
		const cls = this.loadClass(className);
		if (!cls.initialized) this.ensureInitialized(cls);
		cls.staticFields.set(`${name}:${descriptor}`, value);
	}

	getInstanceField(obj: JValue, name: string, descriptor: string): JValue {
		if (!obj || typeof obj !== 'object') {
			throw this.createThrowable('java/lang/NullPointerException', `getfield ${name}`);
		}
		const v = (obj as JObject).fields.get(`${name}:${descriptor}`);
		return v !== undefined ? v : defaultFieldValue(descriptor);
	}

	putInstanceField(obj: JValue, name: string, descriptor: string, value: JValue): void {
		if (!obj || typeof obj !== 'object') {
			throw this.createThrowable('java/lang/NullPointerException', `putfield ${name}`);
		}
		(obj as JObject).fields.set(`${name}:${descriptor}`, value);
	}

	invokeStatic(className: string, name: string, descriptor: string, args: JValue[]): JValue {
		const cls = this.loadClass(className);
		if (!cls.initialized) this.ensureInitialized(cls);
		const key = `${name}${descriptor}`;
		const cached = cls.staticMethodCache.get(key);
		if (cached !== undefined) {
			if (cached === null) return defaultFieldValue(parseMethodDescriptor(descriptor).returnType);
			if (typeof cached === 'function') return cached(args, this) as JValue;
			if (cached.jitFn) {
				this.stats.jitInvocations++;
				this.callFrameStack.push(cached);
				try {
					return cached.jitFn(this, cached.cls, cached.cls.classFile!.constantPool, args);
				} finally {
					this.callFrameStack.pop();
				}
			}
			return this.executeMethod(cached, args);
		}
		const nativeFn = this.findNative(cls.name, name, descriptor);
		if (nativeFn) {
			cls.staticMethodCache.set(key, nativeFn);
			return nativeFn(args, this) as JValue;
		}
		const method = this.resolveMethod(cls, name, descriptor);
		if (method) {
			cls.staticMethodCache.set(key, method);
			return this.executeMethod(method, args);
		}
		cls.staticMethodCache.set(key, null);
		// Fallback stub for missing optional library static methods
		return defaultFieldValue(parseMethodDescriptor(descriptor).returnType);
	}

	invokeSpecial(className: string, name: string, descriptor: string, args: JValue[]): JValue {
		const receiver = args[0];
		if (!receiver || typeof receiver !== 'object') {
			throw this.createThrowable('java/lang/NullPointerException', `invokespecial ${className}.${name}`);
		}
		const cls = this.loadClass(className);
		const key = `${name}${descriptor}`;
		const cached = cls.specialMethodCache.get(key);
		if (cached !== undefined) {
			if (cached === null) {
				if (name === '<init>') return undefined;
				return defaultFieldValue(parseMethodDescriptor(descriptor).returnType);
			}
			if (typeof cached === 'function') return cached(args, this) as JValue;
			if (cached.jitFn) {
				this.stats.jitInvocations++;
				this.callFrameStack.push(cached);
				try {
					return cached.jitFn(this, cached.cls, cached.cls.classFile!.constantPool, args);
				} finally {
					this.callFrameStack.pop();
				}
			}
			return this.executeMethod(cached, args);
		}
		const nativeFn = this.findNative(cls.name, name, descriptor);
		if (nativeFn) {
			cls.specialMethodCache.set(key, nativeFn);
			return nativeFn(args, this) as JValue;
		}
		const method = this.resolveMethod(cls, name, descriptor);
		if (method) {
			cls.specialMethodCache.set(key, method);
			return this.executeMethod(method, args);
		}
		cls.specialMethodCache.set(key, null);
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

		const vkey = `${name}${descriptor}`;
		const cached = jo.cls.vtableCache.get(vkey);
		if (cached !== undefined) {
			if (cached === null) {
				const fallbackNat = this.findNative(className, name, descriptor);
				if (fallbackNat) return fallbackNat(args, this) as JValue;
				return defaultFieldValue(parseMethodDescriptor(descriptor).returnType);
			}
			if (typeof cached === 'function') return cached(args, this) as JValue;
			if (cached.jitFn) {
				this.stats.jitInvocations++;
				this.callFrameStack.push(cached);
				try {
					return cached.jitFn(this, cached.cls, cached.cls.classFile!.constantPool, args);
				} finally {
					this.callFrameStack.pop();
				}
			}
			return this.executeMethod(cached, args);
		}

		// Walk receiver class hierarchy for native override or bytecode method
		let cur: RuntimeClass | null = jo.cls;
		while (cur) {
			const nat = this.findNative(cur.name, name, descriptor);
			if (nat) {
				jo.cls.vtableCache.set(vkey, nat);
				return nat(args, this) as JValue;
			}
			const m = cur.methods.get(vkey);
			if (m) {
				jo.cls.vtableCache.set(vkey, m);
				return this.executeMethod(m, args);
			}
			cur = cur.superClass;
		}
		// Check interfaces for Java 8 default methods
		const ifaceMethod = this.resolveMethod(jo.cls, name, descriptor);
		if (ifaceMethod) {
			jo.cls.vtableCache.set(vkey, ifaceMethod);
			return this.executeMethod(ifaceMethod, args);
		}

		jo.cls.vtableCache.set(vkey, null);
		// Check declared target class native fallback
		const fallbackNat = this.findNative(className, name, descriptor);
		if (fallbackNat) return fallbackNat(args, this) as JValue;

		return defaultFieldValue(parseMethodDescriptor(descriptor).returnType);
	}

	createLambdaNativeData(
		samName: string,
		implKind: number,
		implClass: string,
		implName: string,
		implDesc: string,
		captured: JValue[]
	): Record<string, unknown> {
		return {
			samName,
			implKind,
			implClass,
			implName,
			implDesc,
			captured,
			__lambdaInvoke: (callArgs: JValue[]): JValue => {
				const fullArgs = [...captured, ...callArgs];
				switch (implKind) {
					case MethodHandleKind.InvokeStatic:
						return this.invokeStatic(implClass, implName, implDesc, fullArgs);
					case MethodHandleKind.InvokeVirtual:
					case MethodHandleKind.InvokeInterface:
						return this.invokeVirtual(implClass, implName, implDesc, fullArgs);
					case MethodHandleKind.InvokeSpecial:
						return this.invokeSpecial(implClass, implName, implDesc, fullArgs);
					case MethodHandleKind.NewInvokeSpecial: {
						const inst = this.createObject(implClass);
						this.invokeSpecial(implClass, '<init>', implDesc, [inst, ...fullArgs]);
						return inst;
					}
					default:
						throw new Error(`Unsupported lambda MethodHandle kind ${implKind}`);
				}
			},
		};
	}

	getSnapshotInternals(): {
		nextObjectId: number;
		nextUnsafeAddr: number;
		unsafeHeap: Map<number, Uint8Array>;
		fieldOffsetMap: Map<number, { cls: string; field: string; isStatic?: boolean }>;
		nextFieldOffset: number;
		currentThreadObj: JObject | null;
	} {
		return {
			nextObjectId: this.nextObjectId,
			nextUnsafeAddr: this.nextUnsafeAddr,
			unsafeHeap: this.unsafeHeap,
			fieldOffsetMap: this.fieldOffsetMap,
			nextFieldOffset: this.nextFieldOffset,
			currentThreadObj: this.currentThreadObj,
		};
	}

	restoreSnapshotInternals(state: {
		nextObjectId: number;
		nextUnsafeAddr: number;
		unsafeHeap: Array<[number, Uint8Array]>;
		fieldOffsetEntries: Array<[number, { cls: string; field: string; isStatic?: boolean }]>;
		nextFieldOffset: number;
		currentThreadObj: JObject | null;
	}): void {
		this.nextObjectId = state.nextObjectId;
		this.nextUnsafeAddr = state.nextUnsafeAddr;
		this.unsafeHeap.clear();
		for (const [addr, bytes] of state.unsafeHeap) {
			this.unsafeHeap.set(addr, bytes);
		}
		this.fieldOffsetMap.clear();
		this.fieldOffsetReverse.clear();
		for (const [off, entry] of state.fieldOffsetEntries) {
			this.fieldOffsetMap.set(off, entry);
			this.fieldOffsetReverse.set(`${entry.cls}#${entry.field}#${entry.isStatic ? 'S' : 'I'}`, off);
		}
		this.nextFieldOffset = state.nextFieldOffset;
		this.currentThreadObj = state.currentThreadObj;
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

			return this.createObject(
				targetInterfaceName,
				this.createLambdaNativeData(
					samName,
					implKind,
					implRef.className,
					implRef.name,
					implRef.descriptor,
					captured
				)
			);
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

	resolveLdcCached(cls: RuntimeClass, cp: Array<ConstantPoolEntry | null>, index: number): JValue {
		const cached = cls.cpLdcCache[index];
		if (cached !== undefined) return cached as JValue;
		const val = this.resolveLdc(cp, index);
		cls.cpLdcCache[index] = val;
		return val;
	}

	resolveInstanceFieldKey(ownerClassName: string, name: string, descriptor: string): string {
		const baseKey = `${name}:${descriptor}`;
		let cur: RuntimeClass | null = this.loadClass(ownerClassName);
		let declCls: RuntimeClass | null = null;
		while (cur) {
			if (cur.classFile) {
				for (const f of cur.classFile.fields) {
					if ((f.accessFlags & ACC_STATIC) === 0 && f.name === name && f.descriptor === descriptor) {
						declCls = cur;
						break;
					}
				}
			}
			if (declCls) break;
			cur = cur.superClass;
		}
		if (!declCls) return baseKey;
		// Check if any superclass of declCls also declares this instance field (shadowing)
		let sup = declCls.superClass;
		while (sup) {
			if (sup.classFile) {
				for (const f of sup.classFile.fields) {
					if ((f.accessFlags & ACC_STATIC) === 0 && f.name === name && f.descriptor === descriptor) {
						return `${declCls.name}#${baseKey}`;
					}
				}
			}
			sup = sup.superClass;
		}
		return baseKey;
	}

	private resolveMemberRefCached(cls: RuntimeClass, cp: Array<ConstantPoolEntry | null>, index: number): CachedMemberRef {
		const cached = cls.cpCache[index];
		if (cached !== undefined) return cached as CachedMemberRef;
		const ref = cpMemberRef(cp, index);
		const isMethod = ref.descriptor.startsWith('(');
		const pd = isMethod ? parseMethodDescriptor(ref.descriptor) : null;
		const entry: CachedMemberRef = {
			className: ref.className,
			name: ref.name,
			descriptor: ref.descriptor,
			fieldKey: isMethod ? '' : this.resolveInstanceFieldKey(ref.className, ref.name, ref.descriptor),
			vkey: isMethod ? `${ref.name}${ref.descriptor}` : '',
			paramCount: pd ? pd.params.length : 0,
			returnType: pd ? pd.returnType : ref.descriptor,
			defaultVal: isMethod ? undefined : defaultFieldValue(ref.descriptor),
		};
		cls.cpCache[index] = entry;
		return entry;
	}

	private resolveClassNameCached(cls: RuntimeClass, cp: Array<ConstantPoolEntry | null>, index: number): string {
		const cached = cls.cpCache[index];
		if (cached !== undefined) return cached as string;
		const cn = cpClassName(cp, index);
		cls.cpCache[index] = cn;
		return cn;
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
		this.callFrameStack.push(method);
		try {
			if (method.jitFn) {
				this.stats.jitInvocations++;
				return method.jitFn(this, method.cls, cp, args);
			}

			this.stats.interpreterInvocations++;
			return this.interpretMethod(method, cp, args);
		} finally {
			this.callFrameStack.pop();
		}
	}

	readonly emptyArgs: JValue[] = EMPTY_ARGS;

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

		const emitArgsPop = (n: number): { popCode: string; argExpr: string } => {
			if (n === 0) return { popCode: '', argExpr: 'vm.emptyArgs' };
			if (n === 1) return { popCode: 'a = s[--sp];', argExpr: '[a]' };
			if (n === 2) return { popCode: 'b = s[--sp]; a = s[--sp];', argExpr: '[a, b]' };
			if (n === 3) return { popCode: 'c = s[--sp]; b = s[--sp]; a = s[--sp];', argExpr: '[a, b, c]' };
			if (n === 4) return { popCode: 'd = s[--sp]; c = s[--sp]; b = s[--sp]; a = s[--sp];', argExpr: '[a, b, c, d]' };
			return {
				popCode: `const ia = new Array(${n}); for (let i = ${n - 1}; i >= 0; i--) ia[i] = s[--sp];`,
				argExpr: 'ia',
			};
		};

		const emitLdcExpr = (idx: number): string => {
			const entry = cp[idx];
			if (entry) {
				if (entry.tag === ConstantTag.Integer) return String(entry.value);
				if (entry.tag === ConstantTag.Long) return `${entry.value}n`;
				if (entry.tag === ConstantTag.Float || entry.tag === ConstantTag.Double) {
					const v = entry.value;
					if (Object.is(v, -0)) return '-0';
					if (Number.isNaN(v)) return 'NaN';
					if (v === Infinity) return 'Infinity';
					if (v === -Infinity) return '-Infinity';
					return String(v);
				}
			}
			return `vm.resolveLdcCached(cls, cp, ${idx})`;
		};

		const emitInvoke = (op: number, pc: number, fall: string) => {
			const refIdx = readU16(code, pc + 1);
			if (op === 0xba) {
				// invokedynamic
				const indy = cp[refIdx];
				if (!indy || indy.tag !== ConstantTag.InvokeDynamic) {
					throw new Error('bad indy');
				}
				const nat = cpNameAndType(cp, indy.nameAndTypeIndex);
				const pd = parseMethodDescriptor(nat.descriptor);
				const { popCode, argExpr } = emitArgsPop(pd.params.length);
				lines.push(`{ ${popCode} const rv = vm.invokeDynamic(cls, ${refIdx}, ${argExpr});`);
				if (pd.returnType !== 'V') lines.push(`s[sp++] = rv;`);
				lines.push(`}${fall}`);
				return;
			}
			const ref = cpMemberRef(cp, refIdx);
			const pd = parseMethodDescriptor(ref.descriptor);
			const totalArgs = pd.params.length + (op === 0xb8 ? 0 : 1);
			const fnName = op === 0xb8 ? 'invokeStatic' : op === 0xb7 ? 'invokeSpecial' : 'invokeVirtual';
			const { popCode, argExpr } = emitArgsPop(totalArgs);
			lines.push(
				`{ ${popCode} const rv = vm.${fnName}(${JSON.stringify(ref.className)}, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)}, ${argExpr});`
			);
			if (pd.returnType !== 'V') lines.push(`s[sp++] = rv;`);
			lines.push(`}${fall}`);
		};

		for (let i = 0; i < pcs.length; i++) {
			const pc = pcs[i];
			const isLast = i + 1 >= pcs.length;
			const nextPc = isLast ? code.length : pcs[i + 1];
			const fall = isLast ? ` pc = ${nextPc}; break;` : hasEx ? ` pc = ${nextPc};` : '';
			const op = code[pc];
			lines.push(`case ${pc}:`);

			switch (op) {
				case 0x00:
					if (fall) lines.push(fall);
					break;
				case 0x01:
					lines.push(`s[sp++] = null;${fall}`);
					break;
				case 0x02:
				case 0x03:
				case 0x04:
				case 0x05:
				case 0x06:
				case 0x07:
				case 0x08:
					lines.push(`s[sp++] = ${op - 3};${fall}`);
					break;
				case 0x09:
					lines.push(`s[sp++] = 0n;${fall}`);
					break;
				case 0x0a:
					lines.push(`s[sp++] = 1n;${fall}`);
					break;
				case 0x0b:
				case 0x0c:
				case 0x0d:
					lines.push(`s[sp++] = ${op - 0x0b};${fall}`);
					break;
				case 0x0e:
				case 0x0f:
					lines.push(`s[sp++] = ${op - 0x0e};${fall}`);
					break;
				case 0x10:
					lines.push(`s[sp++] = ${readS8(code, pc + 1)};${fall}`);
					break;
				case 0x11:
					lines.push(`s[sp++] = ${readI16(code, pc + 1)};${fall}`);
					break;
				case 0x12:
					lines.push(`s[sp++] = ${emitLdcExpr(code[pc + 1])};${fall}`);
					break;
				case 0x13:
				case 0x14:
					lines.push(`s[sp++] = ${emitLdcExpr(readU16(code, pc + 1))};${fall}`);
					break;
				case 0x15:
				case 0x16:
				case 0x17:
				case 0x18:
				case 0x19:
					lines.push(`s[sp++] = l[${code[pc + 1]}];${fall}`);
					break;
				case 0x1a:
				case 0x1b:
				case 0x1c:
				case 0x1d:
					lines.push(`s[sp++] = l[${op - 0x1a}];${fall}`);
					break;
				case 0x1e:
				case 0x1f:
				case 0x20:
				case 0x21:
					lines.push(`s[sp++] = l[${op - 0x1e}];${fall}`);
					break;
				case 0x22:
				case 0x23:
				case 0x24:
				case 0x25:
					lines.push(`s[sp++] = l[${op - 0x22}];${fall}`);
					break;
				case 0x26:
				case 0x27:
				case 0x28:
				case 0x29:
					lines.push(`s[sp++] = l[${op - 0x26}];${fall}`);
					break;
				case 0x2a:
				case 0x2b:
				case 0x2c:
				case 0x2d:
					lines.push(`s[sp++] = l[${op - 0x2a}];${fall}`);
					break;
				case 0x2e:
				case 0x2f:
				case 0x30:
				case 0x31:
				case 0x32:
				case 0x33:
				case 0x34:
				case 0x35:
					lines.push(`idx = s[--sp]; arr = s[--sp]; s[sp++] = (arr && arr.array && idx >= 0 && idx < arr.array.length) ? arr.array[idx] : vm.arrayGet(arr, idx);${fall}`);
					break;
				case 0x36:
				case 0x37:
				case 0x38:
				case 0x39:
				case 0x3a:
					lines.push(`l[${code[pc + 1]}] = s[--sp];${fall}`);
					break;
				case 0x3b:
				case 0x3c:
				case 0x3d:
				case 0x3e:
					lines.push(`l[${op - 0x3b}] = s[--sp];${fall}`);
					break;
				case 0x3f:
				case 0x40:
				case 0x41:
				case 0x42:
					lines.push(`l[${op - 0x3f}] = s[--sp];${fall}`);
					break;
				case 0x43:
				case 0x44:
				case 0x45:
				case 0x46:
					lines.push(`l[${op - 0x43}] = s[--sp];${fall}`);
					break;
				case 0x47:
				case 0x48:
				case 0x49:
				case 0x4a:
					lines.push(`l[${op - 0x47}] = s[--sp];${fall}`);
					break;
				case 0x4b:
				case 0x4c:
				case 0x4d:
				case 0x4e:
					lines.push(`l[${op - 0x4b}] = s[--sp];${fall}`);
					break;
				case 0x4f:
				case 0x51:
				case 0x52:
				case 0x53:
				case 0x54:
				case 0x55:
				case 0x56:
					lines.push(`val = s[--sp]; idx = s[--sp]; arr = s[--sp]; if (arr && arr.array && idx >= 0 && idx < arr.array.length) arr.array[idx] = val; else vm.arraySet(arr, idx, val);${fall}`);
					break;
				case 0x50: // lastore
					lines.push(`val = s[--sp]; idx = s[--sp]; arr = s[--sp]; if (arr && arr.array && idx >= 0 && idx < arr.array.length && typeof val === 'bigint') arr.array[idx] = val; else vm.arraySet(arr, idx, val);${fall}`);
					break;
				case 0x57:
					lines.push(`sp--;${fall}`);
					break;
				case 0x58: // pop2 (bigint is 1 JS slot)
					lines.push(`a = s[--sp]; if (typeof a !== 'bigint') sp--;${fall}`);
					break;
				case 0x59: // dup
					lines.push(`s[sp] = s[sp - 1]; sp++;${fall}`);
					break;
				case 0x5a: // dup_x1
					lines.push(`a = s[--sp]; b = s[--sp]; s[sp++] = a; s[sp++] = b; s[sp++] = a;${fall}`);
					break;
				case 0x5b: // dup_x2
					lines.push(`a = s[--sp]; b = s[--sp]; if (typeof b === 'bigint') { s[sp++] = a; s[sp++] = b; s[sp++] = a; } else { c = s[--sp]; s[sp++] = a; s[sp++] = c; s[sp++] = b; s[sp++] = a; }${fall}`);
					break;
				case 0x5c: // dup2
					lines.push(`a = s[sp - 1]; if (typeof a === 'bigint') { s[sp++] = a; } else { b = s[sp - 2]; s[sp++] = b; s[sp++] = a; }${fall}`);
					break;
				case 0x5f: // swap
					lines.push(`a = s[sp - 1]; s[sp - 1] = s[sp - 2]; s[sp - 2] = a;${fall}`);
					break;
				case 0x60: // iadd
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (a + b) | 0;${fall}`);
					break;
				case 0x61: // ladd
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a + b);${fall}`);
					break;
				case 0x62: // fadd
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a + b);${fall}`);
					break;
				case 0x63: // dadd
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a + b;${fall}`);
					break;
				case 0x64: // isub
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (a - b) | 0;${fall}`);
					break;
				case 0x65: // lsub
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a - b);${fall}`);
					break;
				case 0x66: // fsub
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a - b);${fall}`);
					break;
				case 0x67: // dsub
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a - b;${fall}`);
					break;
				case 0x68: // imul
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.imul(a, b);${fall}`);
					break;
				case 0x69: // lmul
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a * b);${fall}`);
					break;
				case 0x6a: // fmul
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a * b);${fall}`);
					break;
				case 0x6b: // dmul
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a * b;${fall}`);
					break;
				case 0x6c: // idiv
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i32Div(a, b);${fall}`);
					break;
				case 0x6d: // ldiv
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i64Div(a, b);${fall}`);
					break;
				case 0x6e: // fdiv
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a / b);${fall}`);
					break;
				case 0x6f: // ddiv
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a / b;${fall}`);
					break;
				case 0x70: // irem
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i32Rem(a, b);${fall}`);
					break;
				case 0x71: // lrem
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i64Rem(a, b);${fall}`);
					break;
				case 0x72: // frem
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = Math.fround(a % b);${fall}`);
					break;
				case 0x73: // drem
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a % b;${fall}`);
					break;
				case 0x74: // ineg
					lines.push(`s[sp - 1] = (-s[sp - 1]) | 0;${fall}`);
					break;
				case 0x75: // lneg
					lines.push(`s[sp - 1] = BigInt.asIntN(64, -s[sp - 1]);${fall}`);
					break;
				case 0x76: // fneg
				case 0x77: // dneg
					lines.push(`s[sp - 1] = -s[sp - 1];${fall}`);
					break;
				case 0x78: // ishl
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a << (b & 31);${fall}`);
					break;
				case 0x79: // lshl
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a << BigInt(b & 63));${fall}`);
					break;
				case 0x7a: // ishr
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a >> (b & 31);${fall}`);
					break;
				case 0x7b: // lshr
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a >> BigInt(b & 63));${fall}`);
					break;
				case 0x7c: // iushr
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (a >>> (b & 31)) | 0;${fall}`);
					break;
				case 0x7d: // lushr
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = vm.i64Ushr(a, b);${fall}`);
					break;
				case 0x7e: // iand
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a & b;${fall}`);
					break;
				case 0x7f: // land
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a & b);${fall}`);
					break;
				case 0x80: // ior
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a | b;${fall}`);
					break;
				case 0x81: // lor
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a | b);${fall}`);
					break;
				case 0x82: // ixor
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a ^ b;${fall}`);
					break;
				case 0x83: // lxor
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = BigInt.asIntN(64, a ^ b);${fall}`);
					break;
				case 0x84: // iinc
					lines.push(`l[${code[pc + 1]}] = (l[${code[pc + 1]}] + ${readS8(code, pc + 2)}) | 0;${fall}`);
					break;
				case 0x85: // i2l
					lines.push(`s[sp - 1] = BigInt(s[sp - 1] | 0);${fall}`);
					break;
				case 0x86: // i2f
					lines.push(`s[sp - 1] = Math.fround(s[sp - 1] | 0);${fall}`);
					break;
				case 0x87: // i2d
					lines.push(`s[sp - 1] = Number(s[sp - 1] | 0);${fall}`);
					break;
				case 0x88: // l2i
					lines.push(`s[sp - 1] = Number(BigInt.asIntN(32, s[sp - 1]));${fall}`);
					break;
				case 0x89: // l2f
					lines.push(`s[sp - 1] = Math.fround(Number(s[sp - 1]));${fall}`);
					break;
				case 0x8a: // l2d
					lines.push(`s[sp - 1] = Number(s[sp - 1]);${fall}`);
					break;
				case 0x8b: // f2i
				case 0x8e: // d2i
					lines.push(`a = s[sp - 1]; s[sp - 1] = Number.isNaN(a) ? 0 : a >= 2147483647 ? 2147483647 : a <= -2147483648 ? -2147483648 : Math.trunc(a) | 0;${fall}`);
					break;
				case 0x8c: // f2l
				case 0x8f: // d2l
					lines.push(`a = s[sp - 1]; s[sp - 1] = Number.isNaN(a) ? 0n : BigInt.asIntN(64, BigInt(Math.trunc(a)));${fall}`);
					break;
				case 0x8d: // f2d
					if (fall) lines.push(fall);
					break;
				case 0x90: // d2f
					lines.push(`s[sp - 1] = Math.fround(s[sp - 1]);${fall}`);
					break;
				case 0x91: // i2b
					lines.push(`s[sp - 1] = (s[sp - 1] << 24) >> 24;${fall}`);
					break;
				case 0x92: // i2c
					lines.push(`s[sp - 1] = s[sp - 1] & 0xffff;${fall}`);
					break;
				case 0x93: // i2s
					lines.push(`s[sp - 1] = (s[sp - 1] << 16) >> 16;${fall}`);
					break;
				case 0x94: // lcmp
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = a > b ? 1 : a < b ? -1 : 0;${fall}`);
					break;
				case 0x95: // fcmpl
				case 0x97: // dcmpl
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (Number.isNaN(a) || Number.isNaN(b)) ? -1 : a > b ? 1 : a < b ? -1 : 0;${fall}`);
					break;
				case 0x96: // fcmpg
				case 0x98: // dcmpg
					lines.push(`b = s[--sp]; a = s[--sp]; s[sp++] = (Number.isNaN(a) || Number.isNaN(b)) ? 1 : a > b ? 1 : a < b ? -1 : 0;${fall}`);
					break;
				case 0x99:
					lines.push(`if (s[--sp] === 0) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0x9a:
					lines.push(`if (s[--sp] !== 0) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0x9b:
					lines.push(`if (s[--sp] < 0) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0x9c:
					lines.push(`if (s[--sp] >= 0) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0x9d:
					lines.push(`if (s[--sp] > 0) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0x9e:
					lines.push(`if (s[--sp] <= 0) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0x9f:
					lines.push(`b = s[--sp]; a = s[--sp]; if (a === b) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0xa0:
					lines.push(`b = s[--sp]; a = s[--sp]; if (a !== b) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0xa1:
					lines.push(`b = s[--sp]; a = s[--sp]; if (a < b) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0xa2:
					lines.push(`b = s[--sp]; a = s[--sp]; if (a >= b) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0xa3:
					lines.push(`b = s[--sp]; a = s[--sp]; if (a > b) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0xa4:
					lines.push(`b = s[--sp]; a = s[--sp]; if (a <= b) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0xa5:
					lines.push(`b = s[--sp]; a = s[--sp]; if (a === b) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0xa6:
					lines.push(`b = s[--sp]; a = s[--sp]; if (a !== b) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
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
					lines.push(`a = s[--sp]; switch (a) {`);
					for (let k = 0; k <= high - low; k++) {
						const target = pc + readI32(code, base + 12 + k * 4);
						lines.push(`case ${low + k}: pc = ${target}; break;`);
					}
					lines.push(`default: pc = ${def}; } break;`);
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
						`s[sp++] = vm.getStaticField(${JSON.stringify(ref.className)}, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)});${fall}`
					);
					break;
				}
				case 0xb3: {
					const ref = cpMemberRef(cp, readU16(code, pc + 1));
					lines.push(
						`vm.putStaticField(${JSON.stringify(ref.className)}, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)}, s[--sp]);${fall}`
					);
					break;
				}
				case 0xb4: {
					const ref = cpMemberRef(cp, readU16(code, pc + 1));
					const fkey = JSON.stringify(this.resolveInstanceFieldKey(ref.className, ref.name, ref.descriptor));
					const defVal = defaultFieldValue(ref.descriptor);
					const defExpr = typeof defVal === 'bigint' ? '0n' : defVal === null ? 'null' : '0';
					lines.push(
						`a = s[--sp]; if (!a) vm.getInstanceField(a, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)}); val = a.fields.get(${fkey}); s[sp++] = val !== undefined ? val : ${defExpr};${fall}`
					);
					break;
				}
				case 0xb5: {
					const ref = cpMemberRef(cp, readU16(code, pc + 1));
					const fkey = JSON.stringify(this.resolveInstanceFieldKey(ref.className, ref.name, ref.descriptor));
					lines.push(
						`val = s[--sp]; a = s[--sp]; if (!a) vm.putInstanceField(a, ${JSON.stringify(ref.name)}, ${JSON.stringify(ref.descriptor)}, val); a.fields.set(${fkey}, val);${fall}`
					);
					break;
				}
				case 0xb6:
				case 0xb7:
				case 0xb8:
				case 0xb9:
				case 0xba:
					emitInvoke(op, pc, fall);
					break;
				case 0xbb: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					lines.push(`s[sp++] = vm.createObject(${JSON.stringify(cn)});${fall}`);
					break;
				}
				case 0xbc:
					lines.push(`s[sp - 1] = vm.createPrimitiveArray(${code[pc + 1]}, s[sp - 1]);${fall}`);
					break;
				case 0xbd: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					lines.push(`s[sp - 1] = vm.createObjectArray(${JSON.stringify(cn)}, s[sp - 1]);${fall}`);
					break;
				}
				case 0xbe:
					lines.push(`arr = s[sp - 1]; s[sp - 1] = arr && arr.array ? arr.array.length : vm.arrayLength(arr);${fall}`);
					break;
				case 0xbf:
					lines.push(`vm.throwObject(s[--sp]);`);
					break;
				case 0xc0: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					lines.push(`vm.checkCast(s[sp - 1], ${JSON.stringify(cn)});${fall}`);
					break;
				}
				case 0xc1: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					lines.push(`s[sp - 1] = vm.instanceOf(s[sp - 1], ${JSON.stringify(cn)});${fall}`);
					break;
				}
				case 0xc2:
				case 0xc3:
					lines.push(`sp--;${fall}`);
					break;
				case 0xc5: {
					const cn = cpClassName(cp, readU16(code, pc + 1));
					const dims = code[pc + 3];
					lines.push(`{ const da = new Array(${dims}); for (let i = ${dims - 1}; i >= 0; i--) da[i] = s[--sp]; s[sp++] = vm.createMultiArray(${JSON.stringify(cn)}, da); }${fall}`);
					break;
				}
				case 0xc6:
					lines.push(`if (s[--sp] == null) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
					break;
				case 0xc7:
					lines.push(`if (s[--sp] != null) { pc = ${pc + readI16(code, pc + 1)}; break; }${fall}`);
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
		const cls = method.cls;
		const exTable = codeAttr.exceptionTable;
		const hasEx = exTable.length > 0;
		let pc = 0;
		let opPc = 0;

		for (;;) {
			try {
				while (pc < code.length) {
					if (++this.stats.instructionsExecuted > this.maxInstructions) {
						throw new Error(`JVM instruction budget exceeded (${this.maxInstructions})`);
					}
					opPc = pc;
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
						stack.push(this.resolveLdcCached(cls, cp, code[pc++]));
						break;
					case 0x13:
					case 0x14:
						stack.push(this.resolveLdcCached(cls, cp, readU16(code, pc)));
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
						const ref = this.resolveMemberRefCached(cls, cp, readU16(code, pc));
						pc += 2;
						stack.push(this.getStaticField(ref.className, ref.name, ref.descriptor));
						break;
					}
					case 0xb3: {
						const ref = this.resolveMemberRefCached(cls, cp, readU16(code, pc));
						pc += 2;
						this.putStaticField(ref.className, ref.name, ref.descriptor, stack.pop());
						break;
					}
					case 0xb4: {
						const ref = this.resolveMemberRefCached(cls, cp, readU16(code, pc));
						pc += 2;
						const obj = stack.pop();
						if (!obj || typeof obj !== 'object') {
							throw this.createThrowable('java/lang/NullPointerException', `getfield ${ref.name}`);
						}
						const fv = (obj as JObject).fields.get(ref.fieldKey);
						stack.push(fv !== undefined ? fv : ref.defaultVal);
						break;
					}
					case 0xb5: {
						const ref = this.resolveMemberRefCached(cls, cp, readU16(code, pc));
						pc += 2;
						const val = stack.pop();
						const obj = stack.pop();
						if (!obj || typeof obj !== 'object') {
							throw this.createThrowable('java/lang/NullPointerException', `putfield ${ref.name}`);
						}
						(obj as JObject).fields.set(ref.fieldKey, val);
						break;
					}
					case 0xb6:
					case 0xb7:
					case 0xb8:
					case 0xb9: {
						const ref = this.resolveMemberRefCached(cls, cp, readU16(code, pc));
						pc += op === 0xb9 ? 4 : 2;
						const total = ref.paramCount + (op === 0xb8 ? 0 : 1);
						let callArgs: JValue[];
						if (total === 0) {
							callArgs = EMPTY_ARGS;
						} else {
							callArgs = new Array(total);
							for (let i = total - 1; i >= 0; i--) callArgs[i] = stack.pop();
						}
						const rv =
							op === 0xb8
								? this.invokeStatic(ref.className, ref.name, ref.descriptor, callArgs)
								: op === 0xb7
									? this.invokeSpecial(ref.className, ref.name, ref.descriptor, callArgs)
									: this.invokeVirtual(ref.className, ref.name, ref.descriptor, callArgs);
						if (ref.returnType !== 'V') stack.push(rv);
						break;
					}
					case 0xba: {
						const idx = readU16(code, pc);
						pc += 4;
						let indyDesc = cls.cpCache[idx] as { paramCount: number; returnType: string } | undefined;
						if (!indyDesc) {
							const indy = cp[idx];
							if (!indy || indy.tag !== ConstantTag.InvokeDynamic) throw new Error('Invalid invokedynamic');
							const nat = cpNameAndType(cp, indy.nameAndTypeIndex);
							const pd = parseMethodDescriptor(nat.descriptor);
							indyDesc = { paramCount: pd.params.length, returnType: pd.returnType };
							cls.cpCache[idx] = indyDesc;
						}
						let callArgs: JValue[];
						if (indyDesc.paramCount === 0) {
							callArgs = EMPTY_ARGS;
						} else {
							callArgs = new Array(indyDesc.paramCount);
							for (let i = indyDesc.paramCount - 1; i >= 0; i--) callArgs[i] = stack.pop();
						}
						const rv = this.invokeDynamic(cls, idx, callArgs);
						if (indyDesc.returnType !== 'V') stack.push(rv);
						break;
					}
					case 0xbb: {
						const cn = this.resolveClassNameCached(cls, cp, readU16(code, pc));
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
						const cn = this.resolveClassNameCached(cls, cp, readU16(code, pc));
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
						const cn = this.resolveClassNameCached(cls, cp, readU16(code, pc));
						pc += 2;
						this.checkCast(stack[stack.length - 1], cn);
						break;
					}
					case 0xc1: {
						const cn = this.resolveClassNameCached(cls, cp, readU16(code, pc));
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
						const cn = this.resolveClassNameCached(cls, cp, readU16(code, pc));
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
				}
				return undefined;
			} catch (err) {
				if (!hasEx) throw err;
				const handler = this.matchException(err, cls, exTable, opPc);
				if (handler >= 0) {
					stack.length = 0;
					stack.push((err as JavaThrowable).throwable);
					pc = handler;
				} else {
					throw err;
				}
			}
		}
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
		const hasClass = (cls: string): boolean => Boolean(this.classPath.loadClassSync(cls));
		const regStub = (cls: string, name: string, desc: string | '*', fn: NativeMethodFn) => {
			if (!hasClass(cls)) this.registerNative(cls, name, desc, fn);
		};
		const makeByteArrayInputStream = (data: Uint8Array): JObject => {
			const bais = this.createObject('java/io/ByteArrayInputStream', { bytes: data, pos: 0 });
			const bufArr = this.createPrimitiveArray(8, data.length);
			(bufArr.array as Int8Array).set(new Int8Array(data.buffer, data.byteOffset, data.byteLength));
			bais.fields.set('buf:[B', bufArr);
			bais.fields.set('pos:I', 0);
			bais.fields.set('mark:I', 0);
			bais.fields.set('count:I', data.length);
			return bais;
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
		reg('java/lang/Object', 'wait', '*', () => {
			this.idle();
		});
		reg('java/lang/Object', 'registerNatives', '()V', () => undefined);

		// Helper: convert a JVM field/type descriptor (I, Ljava/lang/String;, [B, etc.) to a java.lang.Class object
		const descToClass = (desc: string): JObject => {
			if (desc.startsWith('L') && desc.endsWith(';')) {
				return this.getClassObject(this.loadClass(desc.slice(1, -1)));
			}
			return this.getClassObject(this.loadClass(desc));
		};

		// java.lang.Class
		reg('java/lang/Class', 'registerNatives', '()V', () => undefined);
		reg('java/lang/Class', 'forName', '*', (a) => {
			const name = this.extractString(a[0]).replace(/\./g, '/');
			const cls = this.loadClass(name);
			if (a.length < 2 || Number(a[1]) !== 0) {
				this.ensureInitialized(cls);
			}
			return this.getClassObject(cls);
		});
		reg('java/lang/Class', 'forName0', '(Ljava/lang/String;ZLjava/lang/ClassLoader;Ljava/lang/Class;)Ljava/lang/Class;', (a) => {
			const name = this.extractString(a[0]).replace(/\./g, '/');
			const cls = this.loadClass(name);
			if (Number(a[1]) !== 0) {
				this.ensureInitialized(cls);
			}
			return this.getClassObject(cls);
		});
		reg('java/lang/Class', 'getName', '()Ljava/lang/String;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			return this.createString(cls.name.replace(/\//g, '.'));
		});
		reg('java/lang/Class', 'getName0', '()Ljava/lang/String;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			return this.createString(cls.name.replace(/\//g, '.'));
		});
		reg('java/lang/Class', 'getSimpleName', '()Ljava/lang/String;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			const idx = cls.name.lastIndexOf('/');
			return this.createString(idx >= 0 ? cls.name.slice(idx + 1) : cls.name);
		});
		reg('java/lang/Class', 'getModifiers', '()I', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			return cls.accessFlags;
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
		reg('java/lang/Class', 'getInterfaces0', '()[Ljava/lang/Class;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			const arr = this.createObjectArray('java/lang/Class', cls.interfaces.length);
			const dst = arr.array as JValue[];
			for (let i = 0; i < cls.interfaces.length; i++) {
				dst[i] = this.getClassObject(cls.interfaces[i]);
			}
			return arr;
		});
		reg('java/lang/Class', 'getComponentType', '()Ljava/lang/Class;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			if (!cls.componentType) return null;
			return descToClass(cls.componentType);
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
		reg('java/lang/Class', 'getDeclaringClass0', '()Ljava/lang/Class;', () => null);
		reg('java/lang/Class', 'getEnclosingMethod0', '()[Ljava/lang/Object;', () => null);
		reg('java/lang/Class', 'getGenericSignature0', '()Ljava/lang/String;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			return cls.classFile?.signature ? this.createString(cls.classFile.signature) : null;
		});
		reg('java/lang/Class', 'getRawAnnotations', '()[B', () => null);
		reg('java/lang/Class', 'getRawTypeAnnotations', '()[B', () => null);
		reg('java/lang/Class', 'getDeclaredFields0', '(Z)[Ljava/lang/reflect/Field;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			const publicOnly = Number(a[1]) !== 0;
			const cfFields = cls.classFile?.fields ?? [];
			const filteredEntries: Array<{ idx: number; f: (typeof cfFields)[number] }> = [];
			for (let idx = 0; idx < cfFields.length; idx++) {
				const f = cfFields[idx];
				if (!publicOnly || (f.accessFlags & ACC_PUBLIC) !== 0) filteredEntries.push({ idx, f });
			}
			const arr = this.createObjectArray('java/lang/reflect/Field', filteredEntries.length);
			const dst = arr.array as JValue[];
			for (let i = 0; i < filteredEntries.length; i++) {
				const { idx, f } = filteredEntries[i];
				const fieldObj = this.createObject('java/lang/reflect/Field', {
					cls: cls.name,
					field: `${f.name}:${f.descriptor}`,
					name: f.name,
					descriptor: f.descriptor,
					isStatic: (f.accessFlags & ACC_STATIC) !== 0,
				});
				fieldObj.fields.set('clazz:Ljava/lang/Class;', this.getClassObject(cls));
				fieldObj.fields.set('name:Ljava/lang/String;', this.internString(f.name));
				fieldObj.fields.set('type:Ljava/lang/Class;', descToClass(f.descriptor));
				fieldObj.fields.set('modifiers:I', f.accessFlags);
				fieldObj.fields.set('slot:I', idx);
				if (f.signature) {
					fieldObj.fields.set('signature:Ljava/lang/String;', this.createString(f.signature));
				}
				dst[i] = fieldObj;
			}
			return arr;
		});
		reg('java/lang/Class', 'getDeclaredMethods0', '(Z)[Ljava/lang/reflect/Method;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			const publicOnly = Number(a[1]) !== 0;
			const cfMethods = (cls.classFile?.methods ?? []).filter((m) => m.name !== '<init>' && m.name !== '<clinit>');
			const filteredEntries: Array<{ idx: number; m: (typeof cfMethods)[number] }> = [];
			for (let idx = 0; idx < cfMethods.length; idx++) {
				const m = cfMethods[idx];
				if (!publicOnly || (m.accessFlags & ACC_PUBLIC) !== 0) filteredEntries.push({ idx, m });
			}
			const arr = this.createObjectArray('java/lang/reflect/Method', filteredEntries.length);
			const dst = arr.array as JValue[];
			for (let i = 0; i < filteredEntries.length; i++) {
				const { idx, m } = filteredEntries[i];
				const parsed = parseMethodDescriptor(m.descriptor);
				const paramArr = this.createObjectArray('java/lang/Class', parsed.params.length);
				const pDst = paramArr.array as JValue[];
				for (let j = 0; j < parsed.params.length; j++) pDst[j] = descToClass(parsed.params[j]);
				const mObj = this.createObject('java/lang/reflect/Method', {
					cls: cls.name,
					name: m.name,
					descriptor: m.descriptor,
				});
				mObj.fields.set('clazz:Ljava/lang/Class;', this.getClassObject(cls));
				mObj.fields.set('name:Ljava/lang/String;', this.internString(m.name));
				mObj.fields.set('returnType:Ljava/lang/Class;', descToClass(parsed.returnType));
				mObj.fields.set('parameterTypes:[Ljava/lang/Class;', paramArr);
				mObj.fields.set('exceptionTypes:[Ljava/lang/Class;', this.createObjectArray('java/lang/Class', 0));
				mObj.fields.set('modifiers:I', m.accessFlags);
				mObj.fields.set('slot:I', idx);
				if (m.signature) {
					mObj.fields.set('signature:Ljava/lang/String;', this.createString(m.signature));
				}
				dst[i] = mObj;
			}
			return arr;
		});
		reg('java/lang/Class', 'getDeclaredConstructors0', '(Z)[Ljava/lang/reflect/Constructor;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			const publicOnly = Number(a[1]) !== 0;
			const cfCtors = (cls.classFile?.methods ?? []).filter((m) => m.name === '<init>');
			const filteredEntries: Array<{ idx: number; m: (typeof cfCtors)[number] }> = [];
			for (let idx = 0; idx < cfCtors.length; idx++) {
				const m = cfCtors[idx];
				if (!publicOnly || (m.accessFlags & ACC_PUBLIC) !== 0) filteredEntries.push({ idx, m });
			}
			const arr = this.createObjectArray('java/lang/reflect/Constructor', filteredEntries.length);
			const dst = arr.array as JValue[];
			for (let i = 0; i < filteredEntries.length; i++) {
				const { idx, m } = filteredEntries[i];
				const parsed = parseMethodDescriptor(m.descriptor);
				const paramArr = this.createObjectArray('java/lang/Class', parsed.params.length);
				const pDst = paramArr.array as JValue[];
				for (let j = 0; j < parsed.params.length; j++) pDst[j] = descToClass(parsed.params[j]);
				const cObj = this.createObject('java/lang/reflect/Constructor', {
					cls: cls.name,
					name: '<init>',
					descriptor: m.descriptor,
				});
				cObj.fields.set('clazz:Ljava/lang/Class;', this.getClassObject(cls));
				cObj.fields.set('parameterTypes:[Ljava/lang/Class;', paramArr);
				cObj.fields.set('exceptionTypes:[Ljava/lang/Class;', this.createObjectArray('java/lang/Class', 0));
				cObj.fields.set('modifiers:I', m.accessFlags);
				cObj.fields.set('slot:I', idx);
				if (m.signature) {
					cObj.fields.set('signature:Ljava/lang/String;', this.createString(m.signature));
				}
				dst[i] = cObj;
			}
			return arr;
		});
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
		const makeResourceUrl = (cleanPath: string): JObject => {
			const clean = cleanPath.startsWith('/') ? cleanPath.slice(1) : cleanPath;
			const urlStr = `jar:file:/1.12.2.jar!/${clean}`;
			const urlObj = this.createObject('java/net/URL', { resourcePath: clean, urlStr });
			urlObj.fields.set('protocol:Ljava/lang/String;', this.createString('jar'));
			urlObj.fields.set('host:Ljava/lang/String;', this.createString(''));
			urlObj.fields.set('port:I', -1);
			urlObj.fields.set('file:Ljava/lang/String;', this.createString(`file:/1.12.2.jar!/${clean}`));
			urlObj.fields.set('path:Ljava/lang/String;', this.createString(`file:/1.12.2.jar!/${clean}`));
			urlObj.fields.set('authority:Ljava/lang/String;', this.createString(''));
			return urlObj;
		};
		reg('java/lang/Class', 'getResource', '(Ljava/lang/String;)Ljava/net/URL;', (a) => {
			const cls = (a[0] as JObject).nativeData as RuntimeClass;
			let path = this.extractString(a[1]);
			if (!path.startsWith('/')) {
				const pkg = cls.name.includes('/') ? cls.name.slice(0, cls.name.lastIndexOf('/') + 1) : '';
				path = pkg + path;
			}
			if (!this.classPath.hasResourceOrDirSync(path)) return null;
			return makeResourceUrl(path);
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
			return makeByteArrayInputStream(data);
		});
		let defaultClassLoader: JObject | null = null;
		const getDefaultClassLoader = (): JObject => {
			if (!defaultClassLoader) defaultClassLoader = this.createObject('java/lang/ClassLoader');
			return defaultClassLoader;
		};
		reg('java/lang/Class', 'getClassLoader', '()Ljava/lang/ClassLoader;', () => getDefaultClassLoader());
		reg('java/lang/Class', 'getClassLoader0', '()Ljava/lang/ClassLoader;', () => getDefaultClassLoader());

		// java.lang.ClassLoader
		reg('java/lang/ClassLoader', 'registerNatives', '()V', () => undefined);
		reg('java/lang/ClassLoader', 'findLoadedClass0', '(Ljava/lang/String;)Ljava/lang/Class;', (a) => {
			if (!a[1]) return null;
			const norm = this.extractString(a[1]).replace(/\./g, '/');
			const existing = this.classes.get(norm);
			return existing ? this.getClassObject(existing) : null;
		});
		reg('java/lang/ClassLoader', 'findBootstrapClass', '(Ljava/lang/String;)Ljava/lang/Class;', (a) => {
			if (!a[1]) return null;
			const norm = this.extractString(a[1]).replace(/\./g, '/');
			if (this.classes.has(norm) || this.classPath.loadClassSync(norm)) {
				return this.getClassObject(this.loadClass(norm));
			}
			return null;
		});
		reg('java/lang/ClassLoader', 'getResource', '(Ljava/lang/String;)Ljava/net/URL;', (a) => {
			const p = this.extractString(a[1]);
			if (!this.classPath.hasResourceOrDirSync(p)) return null;
			return makeResourceUrl(p);
		});
		reg('java/lang/ClassLoader', 'getResourceAsStream', '(Ljava/lang/String;)Ljava/io/InputStream;', (a) => {
			const data = this.classPath.getResourceSync(this.extractString(a[1]));
			if (!data) return null;
			return makeByteArrayInputStream(data);
		});
		reg('java/net/URL', 'toExternalForm', '()Ljava/lang/String;', (a) => {
			const self = a[0] as JObject;
			const nd = self.nativeData as { urlStr?: string } | undefined;
			if (nd?.urlStr) return this.createString(nd.urlStr);
			const proto = this.extractString(self.fields.get('protocol:Ljava/lang/String;'));
			const auth = this.extractString(self.fields.get('authority:Ljava/lang/String;'));
			const file = this.extractString(self.fields.get('file:Ljava/lang/String;'));
			return this.createString(auth ? `${proto}://${auth}${file}` : `${proto}:${file}`);
		});
		reg('java/net/URL', 'toURI', '()Ljava/net/URI;', (a) => {
			const ext = this.invokeVirtual('java/net/URL', 'toExternalForm', '()Ljava/lang/String;', [a[0]]);
			const uri = this.createObject('java/net/URI');
			this.invokeSpecial('java/net/URI', '<init>', '(Ljava/lang/String;)V', [uri, ext]);
			return uri;
		});

		// Virtual jar: FileSystem / Path / Files support (used by CraftingManager, AdvancementManager, etc.)
		const makeJarPath = (p: string): JObject => {
			const norm = '/' + p.replace(/^\/+/, '').replace(/\/+$/, '');
			return this.createObject('java/nio/file/Path', { kind: 'jarpath', path: norm });
		};
		reg('java/nio/file/FileSystems', 'newFileSystem', '(Ljava/net/URI;Ljava/util/Map;Ljava/lang/ClassLoader;)Ljava/nio/file/FileSystem;', (a) => {
			const uriStr = this.extractString(this.invokeVirtual('java/net/URI', 'toString', '()Ljava/lang/String;', [a[0]]));
			if (uriStr.startsWith('jar:')) {
				return this.createObject('java/nio/file/FileSystem', { kind: 'jarfs', uri: uriStr });
			}
			throw this.createThrowable('java/nio/file/ProviderNotFoundException', `Provider not found for ${uriStr}`);
		});
		reg('java/nio/file/FileSystem', 'getPath', '(Ljava/lang/String;[Ljava/lang/String;)Ljava/nio/file/Path;', (a) => {
			let p = this.extractString(a[1]);
			const more = ((a[2] as JObject | null)?.array as JValue[] | undefined) ?? [];
			for (const seg of more) {
				const s = this.extractString(seg);
				if (s) p = p.endsWith('/') ? p + s : `${p}/${s}`;
			}
			return makeJarPath(p);
		});
		reg('java/nio/file/FileSystem', 'close', '()V', () => undefined);
		reg('java/nio/file/Path', 'toString', '()Ljava/lang/String;', (a) => {
			const nd = (a[0] as JObject).nativeData as { kind?: string; path?: string } | undefined;
			return this.createString(nd?.path ?? '');
		});
		reg('java/nio/file/Path', 'relativize', '(Ljava/nio/file/Path;)Ljava/nio/file/Path;', (a) => {
			const base = ((a[0] as JObject).nativeData as { path?: string } | undefined)?.path ?? '';
			const other = ((a[1] as JObject).nativeData as { path?: string } | undefined)?.path ?? '';
			const prefix = base.endsWith('/') ? base : `${base}/`;
			const rel = other.startsWith(prefix) ? other.slice(prefix.length) : other.replace(/^\/+/, '');
			return this.createObject('java/nio/file/Path', { kind: 'jarpath', path: rel });
		});
		reg('java/nio/file/Path', 'getFileName', '()Ljava/nio/file/Path;', (a) => {
			const p = ((a[0] as JObject).nativeData as { path?: string } | undefined)?.path ?? '';
			const idx = p.lastIndexOf('/');
			return this.createObject('java/nio/file/Path', { kind: 'jarpath', path: idx >= 0 ? p.slice(idx + 1) : p });
		});
		const jarWalk = (pathObj: JObject): JObject => {
			const nd = pathObj.nativeData as { kind?: string; path?: string } | undefined;
			const startPath = nd?.path ?? '';
			const entries = this.classPath.listResourcesSync(startPath);
			const list = this.createObject('java/util/ArrayList');
			this.invokeSpecial('java/util/ArrayList', '<init>', '(I)V', [list, entries.length]);
			for (const entry of entries) {
				this.invokeVirtual('java/util/ArrayList', 'add', '(Ljava/lang/Object;)Z', [list, makeJarPath(entry)]);
			}
			return this.invokeVirtual('java/util/Collection', 'stream', '()Ljava/util/stream/Stream;', [list]) as JObject;
		};
		reg('java/nio/file/Files', 'walk', '(Ljava/nio/file/Path;[Ljava/nio/file/FileVisitOption;)Ljava/util/stream/Stream;', (a) => jarWalk(a[0] as JObject));
		reg('java/nio/file/Files', 'walk', '(Ljava/nio/file/Path;I[Ljava/nio/file/FileVisitOption;)Ljava/util/stream/Stream;', (a) => jarWalk(a[0] as JObject));
		const openJarPathStream = (pathObj: JObject): JObject => {
			const nd = pathObj.nativeData as { kind?: string; path?: string } | undefined;
			const clean = (nd?.path ?? '').replace(/^\/+/, '');
			const bytes = this.classPath.getResourceSync(clean);
			if (!bytes) throw this.createThrowable('java/nio/file/NoSuchFileException', clean);
			return makeByteArrayInputStream(bytes);
		};
		reg('java/nio/file/Files', 'newInputStream', '(Ljava/nio/file/Path;[Ljava/nio/file/OpenOption;)Ljava/io/InputStream;', (a) =>
			openJarPathStream(a[0] as JObject)
		);
		const makeJarBufferedReader = (pathObj: JObject): JObject => {
			const bis = openJarPathStream(pathObj);
			const isr = this.createObject('java/io/InputStreamReader');
			this.invokeSpecial('java/io/InputStreamReader', '<init>', '(Ljava/io/InputStream;Ljava/lang/String;)V', [
				isr,
				bis,
				this.createString('UTF-8'),
			]);
			const br = this.createObject('java/io/BufferedReader');
			this.invokeSpecial('java/io/BufferedReader', '<init>', '(Ljava/io/Reader;)V', [br, isr]);
			return br;
		};
		reg('java/nio/file/Files', 'newBufferedReader', '(Ljava/nio/file/Path;)Ljava/io/BufferedReader;', (a) =>
			makeJarBufferedReader(a[0] as JObject)
		);
		reg('java/nio/file/Files', 'newBufferedReader', '(Ljava/nio/file/Path;Ljava/nio/charset/Charset;)Ljava/io/BufferedReader;', (a) =>
			makeJarBufferedReader(a[0] as JObject)
		);
		reg('java/nio/file/Files', 'exists', '(Ljava/nio/file/Path;[Ljava/nio/file/LinkOption;)Z', (a) => {
			const nd = (a[0] as JObject)?.nativeData as { kind?: string; path?: string } | undefined;
			if (nd?.kind === 'jarpath') {
				return this.classPath.hasResourceOrDirSync(nd.path ?? '') ? 1 : 0;
			}
			return 0;
		});

		// Lightweight in-memory Selector for Netty NioEventLoopGroup (LocalServerChannel / LocalChannel)
		reg('sun/nio/ch/WindowsSelectorProvider', 'openSelector', '()Ljava/nio/channels/spi/AbstractSelector;', (a) => {
			const sel = this.createObject('java/nio/channels/spi/AbstractSelector', { open: true });
			sel.fields.set('provider:Ljava/nio/channels/spi/SelectorProvider;', a[0]);
			const openAtom = this.createObject('java/util/concurrent/atomic/AtomicBoolean');
			openAtom.fields.set('value:I', 1);
			sel.fields.set('selectorOpen:Ljava/util/concurrent/atomic/AtomicBoolean;', openAtom);
			return sel;
		});
		reg('java/nio/channels/spi/AbstractSelector', 'selectedKeys', '()Ljava/util/Set;', () => {
			const s = this.createObject('java/util/HashSet');
			this.invokeSpecial('java/util/HashSet', '<init>', '()V', [s]);
			return s;
		});
		reg('java/nio/channels/spi/AbstractSelector', 'keys', '()Ljava/util/Set;', () => {
			const s = this.createObject('java/util/HashSet');
			this.invokeSpecial('java/util/HashSet', '<init>', '()V', [s]);
			return s;
		});
		reg('java/nio/channels/spi/AbstractSelector', 'select', '()I', () => 0);
		reg('java/nio/channels/spi/AbstractSelector', 'select', '(J)I', () => 0);
		reg('java/nio/channels/spi/AbstractSelector', 'selectNow', '()I', () => 0);
		reg('java/nio/channels/spi/AbstractSelector', 'wakeup', '()Ljava/nio/channels/Selector;', (a) => a[0]);
		reg('java/nio/channels/spi/AbstractSelector', 'implCloseSelector', '()V', () => undefined);
		reg('java/net/URL', 'openStream', '()Ljava/io/InputStream;', (a) => {
			const nd = (a[0] as JObject).nativeData as { resourcePath?: string } | undefined;
			if (nd?.resourcePath) {
				const data = this.classPath.getResourceSync(nd.resourcePath);
				if (data) return makeByteArrayInputStream(data);
			}
			const fileField = (a[0] as JObject).fields.get('file:Ljava/lang/String;');
			if (fileField) {
				const fStr = this.extractString(fileField);
				const bang = fStr.indexOf('!/');
				if (bang >= 0) {
					const data = this.classPath.getResourceSync(fStr.slice(bang + 2));
					if (data) return makeByteArrayInputStream(data);
				}
			}
			throw this.createThrowable('java/io/FileNotFoundException', 'URL.openStream');
		});

		// java.lang.System
		let javaLangAccessInit = false;
		const ensureJavaLangAccess = (): void => {
			if (javaLangAccessInit) return;
			javaLangAccessInit = true;
			const sysCls = this.loadClass('java/lang/System');
			const setJla = sysCls.methods.get('setJavaLangAccess()V');
			if (setJla) {
				this.executeMethod(setJla, []);
			}
		};
		reg('java/lang/System', 'registerNatives', '()V', () => {
			const sysCls = this.loadClass('java/lang/System');
			if (!sysCls.staticFields.get('out:Ljava/io/PrintStream;')) {
				sysCls.staticFields.set('out:Ljava/io/PrintStream;', this.createObject('java/io/PrintStream', { err: false }));
			}
			if (!sysCls.staticFields.get('err:Ljava/io/PrintStream;')) {
				sysCls.staticFields.set('err:Ljava/io/PrintStream;', this.createObject('java/io/PrintStream', { err: true }));
			}
			if (!sysCls.staticFields.get('in:Ljava/io/InputStream;')) {
				sysCls.staticFields.set('in:Ljava/io/InputStream;', this.createObject('java/io/InputStream'));
			}
			sysCls.staticFields.set('lineSeparator:Ljava/lang/String;', this.createString('\n'));
			return undefined;
		});
		reg('java/lang/System', 'initProperties', '(Ljava/util/Properties;)Ljava/util/Properties;', (a) => {
			const props = a[0] as JObject;
			for (const [k, v] of this.systemProps) {
				this.invokeVirtual('java/util/Properties', 'setProperty', '(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/Object;', [
					props,
					this.createString(k),
					this.createString(v),
				]);
			}
			return props;
		});
		let sysPropsObj: JObject | null = null;
		reg('java/lang/System', 'getProperties', '()Ljava/util/Properties;', () => {
			if (!sysPropsObj) {
				sysPropsObj = this.createObject('java/util/Properties');
				this.invokeSpecial('java/util/Properties', '<init>', '()V', [sysPropsObj]);
				for (const [k, v] of this.systemProps) {
					this.invokeVirtual('java/util/Properties', 'setProperty', '(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/Object;', [
						sysPropsObj,
						this.createString(k),
						this.createString(v),
					]);
				}
			}
			return sysPropsObj;
		});
		reg('sun/misc/SharedSecrets', 'getJavaLangAccess', '()Lsun/misc/JavaLangAccess;', () => {
			ensureJavaLangAccess();
			const ssCls = this.loadClass('sun/misc/SharedSecrets');
			return ssCls.staticFields.get('javaLangAccess:Lsun/misc/JavaLangAccess;') ?? null;
		});
		reg('sun/misc/VM', 'getSavedProperty', '(Ljava/lang/String;)Ljava/lang/String;', (a) => {
			const key = this.extractString(a[0]);
			const val = this.systemProps.get(key);
			return val !== undefined ? this.createString(val) : null;
		});
		reg('sun/misc/VM', 'isBooted', '()Z', () => 1);
		reg('sun/misc/VM', 'maxDirectMemory', '()J', () => 536870912n);
		reg('sun/misc/URLClassPath', 'getLookupCacheURLs', '(Ljava/lang/ClassLoader;)[Ljava/net/URL;', () => null);
		reg('java/lang/System', 'lineSeparator', '()Ljava/lang/String;', () => this.createString('\n'));
		reg('java/lang/System', 'setIn0', '(Ljava/io/InputStream;)V', (a) => {
			this.loadClass('java/lang/System').staticFields.set('in:Ljava/io/InputStream;', a[0]);
		});
		reg('java/lang/System', 'setOut0', '(Ljava/io/PrintStream;)V', (a) => {
			this.loadClass('java/lang/System').staticFields.set('out:Ljava/io/PrintStream;', a[0]);
		});
		reg('java/lang/System', 'setErr0', '(Ljava/io/PrintStream;)V', (a) => {
			this.loadClass('java/lang/System').staticFields.set('err:Ljava/io/PrintStream;', a[0]);
		});
		reg('java/lang/System', 'mapLibraryName', '(Ljava/lang/String;)Ljava/lang/String;', (a) =>
			this.createString(`${this.extractString(a[0])}.dll`)
		);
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
			if (len <= 0) return undefined;
			if (!Array.isArray(src) && !Array.isArray(dst) && src.constructor === dst.constructor) {
				(dst as Int32Array).set((src as Int32Array).subarray(srcPos, srcPos + len), dstPos);
			} else if (src === dst && dstPos > srcPos) {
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

		// java.lang.String (keep intern native; stub other methods only when rt.jar is absent)
		reg('java/lang/String', 'intern', '()Ljava/lang/String;', (a) => this.internString(this.extractString(a[0])));
		regStub('java/lang/String', '<init>', '()V', (a) => {
			(a[0] as JObject).nativeData = '';
		});
		regStub('java/lang/String', '<init>', '([C)V', (a) => {
			const arr = (a[1] as JObject)?.array as Uint16Array | undefined;
			let s = '';
			if (arr) for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
			(a[0] as JObject).nativeData = s;
		});
		regStub('java/lang/String', '<init>', '([B)V', (a) => {
			const arr = (a[1] as JObject)?.array as Int8Array | undefined;
			(a[0] as JObject).nativeData = arr ? new TextDecoder().decode(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)) : '';
		});
		regStub('java/lang/String', 'length', '()I', (a) => this.extractString(a[0]).length);
		regStub('java/lang/String', 'isEmpty', '()Z', (a) => (this.extractString(a[0]).length === 0 ? 1 : 0));
		regStub('java/lang/String', 'charAt', '(I)C', (a) => this.extractString(a[0]).charCodeAt(Number(a[1])));
		regStub('java/lang/String', 'equals', '(Ljava/lang/Object;)Z', (a) => {
			if (!a[1] || typeof a[1] !== 'object' || (a[1] as JObject).cls.name !== 'java/lang/String') return 0;
			return this.extractString(a[0]) === this.extractString(a[1]) ? 1 : 0;
		});
		regStub('java/lang/String', 'equalsIgnoreCase', '(Ljava/lang/String;)Z', (a) =>
			a[1] != null && this.extractString(a[0]).toLowerCase() === this.extractString(a[1]).toLowerCase() ? 1 : 0
		);
		regStub('java/lang/String', 'hashCode', '()I', (a) => {
			const s = this.extractString(a[0]);
			let h = 0;
			for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
			return h;
		});
		regStub('java/lang/String', 'concat', '(Ljava/lang/String;)Ljava/lang/String;', (a) =>
			this.createString(this.extractString(a[0]) + this.extractString(a[1]))
		);
		regStub('java/lang/String', 'substring', '(I)Ljava/lang/String;', (a) =>
			this.createString(this.extractString(a[0]).slice(Number(a[1])))
		);
		regStub('java/lang/String', 'substring', '(II)Ljava/lang/String;', (a) =>
			this.createString(this.extractString(a[0]).slice(Number(a[1]), Number(a[2])))
		);
		regStub('java/lang/String', 'indexOf', '(I)I', (a) =>
			this.extractString(a[0]).indexOf(String.fromCharCode(Number(a[1])))
		);
		regStub('java/lang/String', 'indexOf', '(Ljava/lang/String;)I', (a) =>
			this.extractString(a[0]).indexOf(this.extractString(a[1]))
		);
		regStub('java/lang/String', 'startsWith', '(Ljava/lang/String;)Z', (a) =>
			this.extractString(a[0]).startsWith(this.extractString(a[1])) ? 1 : 0
		);
		regStub('java/lang/String', 'endsWith', '(Ljava/lang/String;)Z', (a) =>
			this.extractString(a[0]).endsWith(this.extractString(a[1])) ? 1 : 0
		);
		regStub('java/lang/String', 'toLowerCase', '*', (a) => this.createString(this.extractString(a[0]).toLowerCase()));
		regStub('java/lang/String', 'toUpperCase', '*', (a) => this.createString(this.extractString(a[0]).toUpperCase()));
		regStub('java/lang/String', 'trim', '()Ljava/lang/String;', (a) => this.createString(this.extractString(a[0]).trim()));
		regStub('java/lang/String', 'replace', '(CC)Ljava/lang/String;', (a) =>
			this.createString(this.extractString(a[0]).split(String.fromCharCode(Number(a[1]))).join(String.fromCharCode(Number(a[2]))))
		);
		regStub('java/lang/String', 'toCharArray', '()[C', (a) => {
			const s = this.extractString(a[0]);
			const arr = this.createPrimitiveArray(5, s.length);
			const dst = arr.array as Uint16Array;
			for (let i = 0; i < s.length; i++) dst[i] = s.charCodeAt(i);
			return arr;
		});
		regStub('java/lang/String', 'getBytes', '*', (a) => {
			const enc = new TextEncoder().encode(this.extractString(a[0]));
			const arr = this.createPrimitiveArray(8, enc.length);
			(arr.array as Int8Array).set(new Int8Array(enc.buffer, enc.byteOffset, enc.byteLength));
			return arr;
		});
		regStub('java/lang/String', 'toString', '()Ljava/lang/String;', (a) => a[0]);
		regStub('java/lang/String', 'valueOf', '*', (a) => {
			const v = a[0];
			if (typeof v === 'object' && v && (v as JObject).cls.name === 'java/lang/String') return v;
			return this.createString(v == null ? 'null' : this.extractString(v));
		});
		regStub('java/lang/String', 'format', '*', (a) => {
			const fmt = this.extractString(a[0]);
			const varargs = (a[1] as JObject)?.array as JValue[] | undefined;
			let idx = 0;
			const out = fmt.replace(/%[sdif]/g, () => {
				const v = varargs?.[idx++];
				return v == null ? 'null' : this.extractString(v);
			});
			return this.createString(out);
		});

		// java.lang.StringBuilder & StringBuffer (stub only when rt.jar is absent)
		for (const sb of ['java/lang/StringBuilder', 'java/lang/StringBuffer']) {
			regStub(sb, '<init>', '*', (a) => {
				const self = a[0] as JObject;
				self.nativeData = a.length > 1 && typeof a[1] === 'object' ? this.extractString(a[1]) : '';
			});
			regStub(sb, 'append', '*', (a) => {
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
			regStub(sb, 'append', '(C)Ljava/lang/StringBuilder;', (a) => {
				const self = a[0] as JObject;
				self.nativeData = String(self.nativeData ?? '') + String.fromCharCode(Number(a[1]));
				return self;
			});
			regStub(sb, 'append', '(Z)Ljava/lang/StringBuilder;', (a) => {
				const self = a[0] as JObject;
				self.nativeData = String(self.nativeData ?? '') + (Number(a[1]) !== 0 ? 'true' : 'false');
				return self;
			});
			regStub(sb, 'length', '()I', (a) => String((a[0] as JObject).nativeData ?? '').length);
			regStub(sb, 'toString', '()Ljava/lang/String;', (a) => this.createString(String((a[0] as JObject).nativeData ?? '')));
		}

		// Primitive wrappers (keep IEEE-754 bit-conversion natives; stub wrapper methods only when rt.jar is absent)
		regStub('java/lang/Integer', 'valueOf', '(I)Ljava/lang/Integer;', (a) => {
			const v = Number(a[0]) | 0;
			const o = this.createObject('java/lang/Integer', v);
			o.fields.set('value:I', v);
			return o;
		});
		regStub('java/lang/Integer', 'intValue', '()I', (a) => {
			const o = a[0] as JObject;
			return Number(o.fields.get('value:I') ?? o.nativeData ?? 0) | 0;
		});
		regStub('java/lang/Integer', 'parseInt', '(Ljava/lang/String;)I', (a) => Number.parseInt(this.extractString(a[0]), 10) | 0);
		regStub('java/lang/Integer', 'toString', '(I)Ljava/lang/String;', (a) => this.createString(String(Number(a[0]) | 0)));
		regStub('java/lang/Integer', 'toHexString', '(I)Ljava/lang/String;', (a) => this.createString((Number(a[0]) >>> 0).toString(16)));
		regStub('java/lang/Long', 'valueOf', '(J)Ljava/lang/Long;', (a) => {
			const v = a[0] as bigint;
			const o = this.createObject('java/lang/Long', v);
			o.fields.set('value:J', v);
			return o;
		});
		regStub('java/lang/Long', 'longValue', '()J', (a) => {
			const o = a[0] as JObject;
			return (o.fields.get('value:J') as bigint | undefined) ?? (o.nativeData as bigint | undefined) ?? 0n;
		});
		regStub('java/lang/Float', 'valueOf', '(F)Ljava/lang/Float;', (a) => {
			const v = Math.fround(Number(a[0]));
			const o = this.createObject('java/lang/Float', v);
			o.fields.set('value:F', v);
			return o;
		});
		regStub('java/lang/Float', 'floatValue', '()F', (a) => {
			const o = a[0] as JObject;
			return Math.fround(Number(o.fields.get('value:F') ?? o.nativeData ?? 0));
		});
		reg('java/lang/Float', 'floatToRawIntBits', '(F)I', (a) => floatToIntBits(Number(a[0])));
		reg('java/lang/Float', 'floatToIntBits', '(F)I', (a) => (Number.isNaN(Number(a[0])) ? 0x7fc00000 : floatToIntBits(Number(a[0]))));
		reg('java/lang/Float', 'intBitsToFloat', '(I)F', (a) => intBitsToFloat(Number(a[0])));
		regStub('java/lang/Double', 'valueOf', '(D)Ljava/lang/Double;', (a) => {
			const v = Number(a[0]);
			const o = this.createObject('java/lang/Double', v);
			o.fields.set('value:D', v);
			return o;
		});
		regStub('java/lang/Double', 'doubleValue', '()D', (a) => {
			const o = a[0] as JObject;
			return Number(o.fields.get('value:D') ?? o.nativeData ?? 0);
		});
		reg('java/lang/Double', 'doubleToRawLongBits', '(D)J', (a) => doubleToLongBits(Number(a[0])));
		reg('java/lang/Double', 'doubleToLongBits', '(D)J', (a) => (Number.isNaN(Number(a[0])) ? 0x7ff8000000000000n : doubleToLongBits(Number(a[0]))));
		reg('java/lang/Double', 'longBitsToDouble', '(J)D', (a) => longBitsToDouble(a[0] as bigint));
		regStub('java/lang/Boolean', 'valueOf', '(Z)Ljava/lang/Boolean;', (a) => {
			const v = Number(a[0]) ? 1 : 0;
			const o = this.createObject('java/lang/Boolean', v);
			o.fields.set('value:Z', v);
			return o;
		});
		regStub('java/lang/Boolean', 'booleanValue', '()Z', (a) => {
			const o = a[0] as JObject;
			return Number(o.fields.get('value:Z') ?? o.nativeData ?? 0) ? 1 : 0;
		});

		for (const mCls of ['java/lang/Math', 'java/lang/StrictMath']) {
			reg(mCls, 'sin', '(D)D', (a) => Math.sin(Number(a[0])));
			reg(mCls, 'cos', '(D)D', (a) => Math.cos(Number(a[0])));
			reg(mCls, 'tan', '(D)D', (a) => Math.tan(Number(a[0])));
			reg(mCls, 'asin', '(D)D', (a) => Math.asin(Number(a[0])));
			reg(mCls, 'acos', '(D)D', (a) => Math.acos(Number(a[0])));
			reg(mCls, 'atan', '(D)D', (a) => Math.atan(Number(a[0])));
			reg(mCls, 'sinh', '(D)D', (a) => Math.sinh(Number(a[0])));
			reg(mCls, 'cosh', '(D)D', (a) => Math.cosh(Number(a[0])));
			reg(mCls, 'tanh', '(D)D', (a) => Math.tanh(Number(a[0])));
			reg(mCls, 'sqrt', '(D)D', (a) => Math.sqrt(Number(a[0])));
			reg(mCls, 'cbrt', '(D)D', (a) => Math.cbrt(Number(a[0])));
			reg(mCls, 'pow', '(DD)D', (a) => Math.pow(Number(a[0]), Number(a[1])));
			reg(mCls, 'floor', '(D)D', (a) => Math.floor(Number(a[0])));
			reg(mCls, 'ceil', '(D)D', (a) => Math.ceil(Number(a[0])));
			reg(mCls, 'abs', '(I)I', (a) => Math.abs(Number(a[0]) | 0) | 0);
			reg(mCls, 'abs', '(J)J', (a) => ((a[0] as bigint) < 0n ? -(a[0] as bigint) : (a[0] as bigint)));
			reg(mCls, 'abs', '(D)D', (a) => Math.abs(Number(a[0])));
			reg(mCls, 'abs', '(F)F', (a) => Math.fround(Math.abs(Number(a[0]))));
			reg(mCls, 'max', '(II)I', (a) => Math.max(Number(a[0]) | 0, Number(a[1]) | 0));
			reg(mCls, 'min', '(II)I', (a) => Math.min(Number(a[0]) | 0, Number(a[1]) | 0));
			reg(mCls, 'max', '(DD)D', (a) => Math.max(Number(a[0]), Number(a[1])));
			reg(mCls, 'min', '(DD)D', (a) => Math.min(Number(a[0]), Number(a[1])));
			reg(mCls, 'max', '(FF)F', (a) => Math.fround(Math.max(Number(a[0]), Number(a[1]))));
			reg(mCls, 'min', '(FF)F', (a) => Math.fround(Math.min(Number(a[0]), Number(a[1]))));
			reg(mCls, 'atan2', '(DD)D', (a) => Math.atan2(Number(a[0]), Number(a[1])));
			reg(mCls, 'hypot', '(DD)D', (a) => Math.hypot(Number(a[0]), Number(a[1])));
			reg(mCls, 'log', '(D)D', (a) => Math.log(Number(a[0])));
			reg(mCls, 'log10', '(D)D', (a) => Math.log10(Number(a[0])));
			reg(mCls, 'log1p', '(D)D', (a) => Math.log1p(Number(a[0])));
			reg(mCls, 'exp', '(D)D', (a) => Math.exp(Number(a[0])));
			reg(mCls, 'expm1', '(D)D', (a) => Math.expm1(Number(a[0])));
			reg(mCls, 'IEEEremainder', '(DD)D', (a) => {
				const x = Number(a[0]);
				const y = Number(a[1]);
				return x - Math.round(x / y) * y;
			});
			reg(mCls, 'random', '()D', () => Math.random());
		}
		reg('java/awt/Toolkit', 'initIDs', '()V', () => undefined);

		// Fast native PNG decoder for javax.imageio.ImageIO & java.awt.image.BufferedImage (used by Minecraft TextureUtil)
		const decodePngToArgb = (png: Uint8Array): { width: number; height: number; argb: Int32Array } | null => {
			if (png.length < 33) return null;
			if (png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return null;
			const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
			let pos = 8;
			let width = 0;
			let height = 0;
			let bitDepth = 8;
			let colorType = 6;
			let palette: Uint8Array | null = null;
			let trns: Uint8Array | null = null;
			const idatParts: Uint8Array[] = [];
			let idatLen = 0;
			while (pos + 12 <= png.length) {
				const len = dv.getUint32(pos, false);
				const type =
					String.fromCharCode(png[pos + 4], png[pos + 5], png[pos + 6], png[pos + 7]);
				const dataStart = pos + 8;
				if (dataStart + len > png.length) break;
				if (type === 'IHDR' && len >= 13) {
					width = dv.getUint32(dataStart, false);
					height = dv.getUint32(dataStart + 4, false);
					bitDepth = png[dataStart + 8];
					colorType = png[dataStart + 9];
				} else if (type === 'PLTE') {
					palette = png.subarray(dataStart, dataStart + len);
				} else if (type === 'tRNS') {
					trns = png.subarray(dataStart, dataStart + len);
				} else if (type === 'IDAT') {
					const chunk = png.subarray(dataStart, dataStart + len);
					idatParts.push(chunk);
					idatLen += len;
				} else if (type === 'IEND') {
					break;
				}
				pos = dataStart + len + 4;
			}
			if (width <= 0 || height <= 0 || idatLen < 6) return null;
			const zlib = new Uint8Array(idatLen);
			let zOff = 0;
			for (const p of idatParts) {
				zlib.set(p, zOff);
				zOff += p.length;
			}
			const fdict = (zlib[1] & 0x20) !== 0 ? 4 : 0;
			const raw = inflateRawSync(zlib.subarray(2 + fdict, zlib.length - 4));
			const samplesPerPixel =
				colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
			const bpp = Math.max(1, Math.ceil((samplesPerPixel * bitDepth) / 8));
			const stride = Math.ceil((width * samplesPerPixel * bitDepth) / 8);
			const recon = new Uint8Array(height * stride);
			const paeth = (a: number, b: number, c: number): number => {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				if (pa <= pb && pa <= pc) return a;
				if (pb <= pc) return b;
				return c;
			};
			let inPos = 0;
			for (let y = 0; y < height; y++) {
				if (inPos >= raw.length) break;
				const filter = raw[inPos++];
				const rowOff = y * stride;
				const prevOff = (y - 1) * stride;
				for (let x = 0; x < stride; x++) {
					const xVal = raw[inPos++] ?? 0;
					const a = x >= bpp ? recon[rowOff + x - bpp] : 0;
					const b = y > 0 ? recon[prevOff + x] : 0;
					const c = x >= bpp && y > 0 ? recon[prevOff + x - bpp] : 0;
					let out = xVal;
					if (filter === 1) out = (xVal + a) & 0xff;
					else if (filter === 2) out = (xVal + b) & 0xff;
					else if (filter === 3) out = (xVal + ((a + b) >> 1)) & 0xff;
					else if (filter === 4) out = (xVal + paeth(a, b, c)) & 0xff;
					recon[rowOff + x] = out;
				}
			}
			const argb = new Int32Array(width * height);
			for (let y = 0; y < height; y++) {
				const rowOff = y * stride;
				for (let x = 0; x < width; x++) {
					let r = 255;
					let g = 255;
					let b = 255;
					let a = 255;
					if (colorType === 6 && bitDepth === 8) {
						const o = rowOff + x * 4;
						r = recon[o];
						g = recon[o + 1];
						b = recon[o + 2];
						a = recon[o + 3];
					} else if (colorType === 2 && bitDepth === 8) {
						const o = rowOff + x * 3;
						r = recon[o];
						g = recon[o + 1];
						b = recon[o + 2];
					} else if (colorType === 4 && bitDepth === 8) {
						const o = rowOff + x * 2;
						r = g = b = recon[o];
						a = recon[o + 1];
					} else if (colorType === 0 && bitDepth === 8) {
						r = g = b = recon[rowOff + x];
					} else if (colorType === 3 && palette) {
						let idx = 0;
						if (bitDepth === 8) idx = recon[rowOff + x];
						else if (bitDepth === 4) idx = (recon[rowOff + (x >> 1)] >> ((1 - (x & 1)) * 4)) & 0x0f;
						else if (bitDepth === 2) idx = (recon[rowOff + (x >> 2)] >> ((3 - (x & 3)) * 2)) & 0x03;
						else if (bitDepth === 1) idx = (recon[rowOff + (x >> 3)] >> (7 - (x & 7))) & 0x01;
						r = palette[idx * 3] ?? 0;
						g = palette[idx * 3 + 1] ?? 0;
						b = palette[idx * 3 + 2] ?? 0;
						a = trns && idx < trns.length ? trns[idx] : 255;
					} else if (colorType === 6 && bitDepth === 16) {
						const o = rowOff + x * 8;
						r = recon[o];
						g = recon[o + 2];
						b = recon[o + 4];
						a = recon[o + 6];
					} else if (colorType === 2 && bitDepth === 16) {
						const o = rowOff + x * 6;
						r = recon[o];
						g = recon[o + 2];
						b = recon[o + 4];
					}
					argb[y * width + x] = ((a << 24) | (r << 16) | (g << 8) | b) | 0;
				}
			}
			return { width, height, argb };
		};
		const readAllStreamBytes = (streamObj: JObject): Uint8Array => {
			const nd = streamObj.nativeData as { bytes?: Uint8Array; pos?: number } | undefined;
			if (nd?.bytes instanceof Uint8Array) {
				const start = nd.pos ?? 0;
				nd.pos = nd.bytes.length;
				return nd.bytes.subarray(start);
			}
			const bufArr = streamObj.fields.get('buf:[B') as JObject | undefined;
			if (bufArr?.array instanceof Int8Array) {
				const pos = Number(streamObj.fields.get('pos:I') ?? 0) | 0;
				const count = Number(streamObj.fields.get('count:I') ?? bufArr.array.length) | 0;
				streamObj.fields.set('pos:I', count);
				return new Uint8Array(bufArr.array.buffer, bufArr.array.byteOffset + pos, Math.max(0, count - pos));
			}
			const chunks: number[] = [];
			const tmpArr = this.createPrimitiveArray(8, 4096);
			const tmp = tmpArr.array as Int8Array;
			for (;;) {
				const n = Number(this.invokeVirtual('java/io/InputStream', 'read', '([BII)I', [streamObj, tmpArr, 0, 4096])) | 0;
				if (n <= 0) break;
				for (let i = 0; i < n; i++) chunks.push(tmp[i] & 0xff);
			}
			return new Uint8Array(chunks);
		};
		reg('javax/imageio/ImageIO', 'read', '(Ljava/io/InputStream;)Ljava/awt/image/BufferedImage;', (a) => {
			if (!a[0] || typeof a[0] !== 'object') {
				throw this.createThrowable('java/lang/IllegalArgumentException', 'input == null!');
			}
			const bytes = readAllStreamBytes(a[0] as JObject);
			const decoded = decodePngToArgb(bytes);
			if (!decoded) {
				throw this.createThrowable('java/io/IOException', 'Unsupported image format');
			}
			const img = this.createObject('java/awt/image/BufferedImage', decoded);
			img.fields.set('imageType:I', 2); // TYPE_INT_ARGB
			return img;
		});
		reg('java/awt/image/BufferedImage', '<init>', '(III)V', (a) => {
			const self = a[0] as JObject;
			const width = Math.max(1, Number(a[1]) | 0);
			const height = Math.max(1, Number(a[2]) | 0);
			self.nativeData = { width, height, argb: new Int32Array(width * height) };
			self.fields.set('imageType:I', Number(a[3]) | 0);
		});
		reg('java/awt/image/BufferedImage', 'getWidth', '()I', (a) => {
			const nd = (a[0] as JObject).nativeData as { width?: number } | undefined;
			return nd?.width ?? 0;
		});
		reg('java/awt/image/BufferedImage', 'getHeight', '()I', (a) => {
			const nd = (a[0] as JObject).nativeData as { height?: number } | undefined;
			return nd?.height ?? 0;
		});
		reg('java/awt/image/BufferedImage', 'getType', '()I', (a) => Number((a[0] as JObject).fields.get('imageType:I') ?? 2) | 0);
		reg('java/awt/image/BufferedImage', 'getRGB', '(II)I', (a) => {
			const nd = (a[0] as JObject).nativeData as { width: number; height: number; argb: Int32Array } | undefined;
			if (!nd) return 0;
			const x = Number(a[1]) | 0;
			const y = Number(a[2]) | 0;
			return nd.argb[y * nd.width + x] ?? 0;
		});
		reg('java/awt/image/BufferedImage', 'getRGB', '(IIII[III)[I', (a) => {
			const nd = (a[0] as JObject).nativeData as { width: number; height: number; argb: Int32Array } | undefined;
			const startX = Number(a[1]) | 0;
			const startY = Number(a[2]) | 0;
			const w = Number(a[3]) | 0;
			const h = Number(a[4]) | 0;
			let rgbObj = a[5] as JObject | null;
			const offset = Number(a[6]) | 0;
			const scansize = Number(a[7]) | 0;
			if (!rgbObj) rgbObj = this.createPrimitiveArray(10, offset + h * scansize);
			const dst = rgbObj.array as Int32Array;
			if (nd && dst) {
				for (let row = 0; row < h; row++) {
					const srcRow = (startY + row) * nd.width + startX;
					const dstRow = offset + row * scansize;
					for (let col = 0; col < w; col++) {
						dst[dstRow + col] = nd.argb[srcRow + col] ?? 0;
					}
				}
			}
			return rgbObj;
		});
		reg('java/awt/image/BufferedImage', 'setRGB', '(III)V', (a) => {
			const nd = (a[0] as JObject).nativeData as { width: number; height: number; argb: Int32Array } | undefined;
			if (!nd) return;
			const x = Number(a[1]) | 0;
			const y = Number(a[2]) | 0;
			nd.argb[y * nd.width + x] = Number(a[3]) | 0;
		});
		// java.util.TimeZone & sun.util.calendar.ZoneInfo (avoids needing tzdb.dat on disk)
		reg('java/util/TimeZone', 'getSystemTimeZoneID', '*', () => this.createString('UTC'));
		reg('java/util/TimeZone', 'getSystemGMTOffsetID', '()Ljava/lang/String;', () => this.createString('GMT+00:00'));
		let utcZone: JObject | null = null;
		reg('sun/util/calendar/ZoneInfo', 'getTimeZone', '(Ljava/lang/String;)Ljava/util/TimeZone;', (a) => {
			const id = a[0] ? this.extractString(a[0]) : 'UTC';
			if (id === 'UTC' && utcZone) return utcZone;
			const tz = this.createObject('java/util/SimpleTimeZone');
			this.invokeSpecial('java/util/SimpleTimeZone', '<init>', '(ILjava/lang/String;)V', [tz, 0, this.createString(id)]);
			if (id === 'UTC') utcZone = tz;
			return tz;
		});

		// java.lang.Runtime & Thread & Throwable
		let rtObj: JObject | null = null;
		reg('java/lang/Runtime', 'getRuntime', '()Ljava/lang/Runtime;', () => {
			if (!rtObj) rtObj = this.createObject('java/lang/Runtime');
			return rtObj;
		});
		reg('java/lang/Runtime', 'availableProcessors', '()I', () => 2);
		reg('java/lang/Runtime', 'maxMemory', '()J', () => 2147483648n);
		reg('java/lang/Runtime', 'totalMemory', '()J', () => 536870912n);
		reg('java/lang/Runtime', 'freeMemory', '()J', () => 402653184n);
		reg('java/lang/Runtime', 'addShutdownHook', '(Ljava/lang/Thread;)V', () => undefined);

		let mainThreadGroup: JObject | null = null;
		let mainThread: JObject | null = null;
		const getMainThread = (): JObject => {
			if (mainThread) return mainThread;
			mainThreadGroup = this.createObject('java/lang/ThreadGroup', { name: 'main' });
			mainThreadGroup.fields.set('name:Ljava/lang/String;', this.createString('main'));
			mainThreadGroup.fields.set('maxPriority:I', 10);
			mainThreadGroup.fields.set('parent:Ljava/lang/ThreadGroup;', null);
			mainThreadGroup.fields.set('nthreads:I', 1);
			mainThread = this.createObject('java/lang/Thread', { name: 'Client thread' });
			const nameStr = 'Client thread';
			const nameChars = this.createPrimitiveArray(5, nameStr.length);
			const dst = nameChars.array as Uint16Array;
			for (let i = 0; i < nameStr.length; i++) dst[i] = nameStr.charCodeAt(i);
			mainThread.fields.set('name:[C', nameChars);
			mainThread.fields.set('group:Ljava/lang/ThreadGroup;', mainThreadGroup);
			mainThread.fields.set('priority:I', 5);
			mainThread.fields.set('tid:J', 1n);
			mainThread.fields.set('threadStatus:I', 5);
			mainThread.fields.set('contextClassLoader:Ljava/lang/ClassLoader;', getDefaultClassLoader());
			const threadsArr = this.createObjectArray('java/lang/Thread', 4);
			(threadsArr.array as JValue[])[0] = mainThread;
			mainThreadGroup.fields.set('threads:[Ljava/lang/Thread;', threadsArr);
			return mainThread;
		};
		const getThreadName = (self: JObject): string => {
			const ndName = (self.nativeData as { name?: string } | undefined)?.name;
			if (ndName) return ndName;
			// the rt.jar in use keeps Thread.name as a String; older JDK 8 builds use char[]
			const nameStr = self.fields.get('name:Ljava/lang/String;') as JObject | null | undefined;
			if (nameStr) return this.extractString(nameStr);
			const nameArr = self.fields.get('name:[C') as JObject | undefined;
			if (nameArr?.array instanceof Uint16Array) {
				let s = '';
				for (let i = 0; i < nameArr.array.length; i++) s += String.fromCharCode(nameArr.array[i]);
				return s;
			}
			return 'Thread';
		};
		const startJavaThread = (t: JObject): void => {
			const target = (t.fields.get('target:Ljava/lang/Runnable;') as JObject | null | undefined) ?? t;
			const name = getThreadName(t);
			const targetClsName = target.cls.name;
			this.onThreadStart?.(name, targetClsName);
			t.fields.set('threadStatus:I', 5);

			// Minecraft's SoundManager starts its paulscode SoundSystem from a one-shot "Sound Library
			// Loader" thread; it runs to completion inside start() so the engine is up before the
			// game asks for a sound
			if (name === 'Sound Library Loader') {
				const prev = this.currentThreadObj;
				this.currentThreadObj = t;
				try {
					this.invokeVirtual(targetClsName, 'run', '()V', [target]);
				} catch (err) {
					if (!(err instanceof JavaThrowable)) throw err;
					this.stderr(`[JVM Thread "${name}"] Uncaught exception: ${err.message}`);
				} finally {
					this.currentThreadObj = prev;
					t.fields.set('threadStatus:I', 2);
				}
				return;
			}

			// paulscode CommandThread / StreamThread
			if (this.isAssignableFrom('paulscode/sound/SimpleThread', t.cls)) {
				this.coopThreads.push({ threadObj: t, name, alive: true, step: () => this.stepSnoozingThread(t) });
				return;
			}

			// 1. MinecraftServer / IntegratedServer ("Server thread")
			if (this.isAssignableFrom('net/minecraft/server/MinecraftServer', target.cls)) {
				let phase = 0; // 0 = init, 1 = ticking, 2 = done
				this.coopThreads.push({
					threadObj: t,
					name,
					alive: true,
					step: () => {
						if (phase === 0) {
							target.fields.set('aa:Ljava/lang/Thread;', t);
							const ok = Number(this.invokeVirtual(targetClsName, 'j', '()Z', [target]) ?? 0);
							if (ok !== 0) {
								target.fields.set('ab:J', BigInt(Date.now()));
								target.fields.set('Q:Z', 1);
								phase = 1;
								return true;
							}
							phase = 2;
							target.fields.set('x:Z', 1);
							return false;
						}
						if (phase === 1) {
							if (Number(target.fields.get('w:Z') ?? 0) === 0) {
								try {
									this.invokeVirtual(targetClsName, 'u', '()V', [target]);
								} finally {
									target.fields.set('x:Z', 1);
									phase = 2;
								}
								return false;
							}
							target.fields.set('ab:J', BigInt(Date.now()));
							this.invokeVirtual(targetClsName, 'C', '()V', [target]);
							return true;
						}
						return false;
					},
				});
				return;
			}

			// 2. ThreadedFileIOBase (bgx in MC 1.12.2): pump processQueue() (c()V)
			if (targetClsName === 'bgx') {
				this.coopThreads.push({
					threadObj: t,
					name,
					alive: true,
					step: () => {
						this.invokeVirtual('bgx', 'c', '()V', [target]);
						return true;
					},
				});
				return;
			}

			// 3. ChunkRenderWorker (bxn in MC 1.12.2): pump pending chunk compile tasks without blocking
			if (targetClsName === 'bxn') {
				this.coopThreads.push({
					threadObj: t,
					name,
					alive: true,
					step: () => {
						if (Number(target.fields.get('d:Z') ?? 1) === 0) return false;
						const dispatcher = target.fields.get('b:Lbxm;') as JObject | null | undefined;
						if (!dispatcher) return false;
						const queue = dispatcher.fields.get('f:Ljava/util/concurrent/PriorityBlockingQueue;') as JObject | null | undefined;
						if (!queue) return true;
						for (let k = 0; k < 4; k++) {
							const task = this.invokeVirtual(queue.cls.name, 'poll', '()Ljava/lang/Object;', [queue]) as JObject | null;
							if (!task) break;
							this.invokeVirtual('bxn', 'a', '(Lbxk;)V', [target, task]);
						}
						return true;
					},
				});
				return;
			}

			// 4. Netty SingleThreadEventExecutor worker threads (possibly wrapped in DefaultRunnableDecorator)
			let unwrappedTarget = target;
			if (unwrappedTarget.cls.name.includes('DefaultRunnableDecorator')) {
				const inner = unwrappedTarget.fields.get('r:Ljava/lang/Runnable;') as JObject | null | undefined;
				if (inner) unwrappedTarget = inner;
			}
			if (unwrappedTarget.cls.name.startsWith('io/netty/util/concurrent/SingleThreadEventExecutor')) {
				const exec = (unwrappedTarget.fields.get('this$0:Lio/netty/util/concurrent/SingleThreadEventExecutor;') ??
					Array.from(unwrappedTarget.fields.values()).find(
						(v) => v && typeof v === 'object' && this.isAssignableFrom('io/netty/util/concurrent/SingleThreadEventExecutor', (v as JObject).cls)
					)) as JObject | undefined;
				if (exec) {
					exec.fields.set('thread:Ljava/lang/Thread;', t);
					this.coopThreads.push({
						threadObj: t,
						name,
						alive: true,
						step: () => {
							const state = Number(exec.fields.get('state:I') ?? 2);
							if (state >= 3) return false;
							this.invokeVirtual(exec.cls.name, 'runAllTasks', '()Z', [exec]);
							this.executorStepHook?.(exec);
							return true;
						},
					});
					const prev = this.currentThreadObj;
					this.currentThreadObj = t;
					try {
						this.invokeVirtual(exec.cls.name, 'runAllTasks', '()Z', [exec]);
					} finally {
						this.currentThreadObj = prev;
					}
					return;
				}
			}

			const hookStep = this.threadStartHook?.(t, target);
			if (hookStep) this.coopThreads.push({ threadObj: t, name, alive: true, step: hookStep });
		};

		// Fast 5x5 (25 chunks) spawn area preload instead of 25x25 (625 chunks) so world creation
		// finishes in seconds instead of stalling for minutes; surrounding chunks stream dynamically.
		reg('net/minecraft/server/MinecraftServer', 'l', '()V', (a) => {
			const server = a[0] as JObject;
			const worldsArr = (server.fields.get('d:[Loo;') as JObject | null | undefined)?.array as JValue[] | undefined;
			const overworld = worldsArr?.[0] as JObject | null | undefined;
			if (!overworld) return;
			const spawn = this.invokeVirtual('oo', 'T', '()Let;', [overworld]) as JObject | null;
			const chunkProvider = this.invokeVirtual('oo', 'r', '()Lon;', [overworld]) as JObject | null;
			if (!spawn || !chunkProvider) return;
			const sx = Number(this.invokeVirtual('et', 'p', '()I', [spawn]) ?? 0) | 0;
			const sz = Number(this.invokeVirtual('et', 'r', '()I', [spawn]) ?? 0) | 0;
			for (let dx = -32; dx <= 32; dx += 16) {
				for (let dz = -32; dz <= 32; dz += 16) {
					this.invokeVirtual('on', 'c', '(II)Laxw;', [chunkProvider, (sx + dx) >> 4, (sz + dz) >> 4]);
				}
			}
			this.invokeVirtual('net/minecraft/server/MinecraftServer', 't', '()V', [server]);
		});

		reg('java/lang/Thread', 'registerNatives', '()V', () => undefined);
		reg('java/lang/Thread', 'currentThread', '()Ljava/lang/Thread;', () => this.currentThreadObj ?? getMainThread());
		reg('java/lang/Thread', 'setName', '(Ljava/lang/String;)V', (a) => {
			const self = a[0] as JObject;
			const s = this.extractString(a[1]);
			if (!self.nativeData || typeof self.nativeData !== 'object') self.nativeData = { name: s };
			else (self.nativeData as { name: string }).name = s;
			const chars = this.createPrimitiveArray(5, s.length);
			const dst = chars.array as Uint16Array;
			for (let i = 0; i < s.length; i++) dst[i] = s.charCodeAt(i);
			self.fields.set('name:[C', chars);
		});
		reg('java/lang/Thread', 'getName', '()Ljava/lang/String;', (a) => this.createString(getThreadName(a[0] as JObject)));
		reg('java/lang/Thread', 'sleep', '(J)V', () => {
			this.idle();
		});
		reg('java/lang/Thread', 'yield', '()V', () => {
			this.idle();
		});
		// inside a SimpleThread step the first snooze() returns (the loop top) and the second ends
		// the step; anywhere else it is an idle point like Thread.sleep
		reg('paulscode/sound/SimpleThread', 'snooze', '(J)V', (a) => {
			const self = a[0] as JObject;
			const seen = this.snoozeSteps.get(self);
			if (seen !== undefined && this.currentThreadObj === self) {
				if (seen === 0) {
					this.snoozeSteps.set(self, 1);
					return;
				}
				throw COOP_YIELD;
			}
			this.idle();
		});
		reg('java/lang/Thread', 'start', '()V', (a) => startJavaThread(a[0] as JObject));
		reg('java/lang/Thread', 'start0', '()V', (a) => startJavaThread(a[0] as JObject));
		reg('java/lang/Thread', 'setPriority0', '(I)V', () => undefined);
		reg('java/lang/Thread', 'isAlive', '()Z', (a) => {
			const self = a[0] as JObject;
			if (self === mainThread) return 1;
			return this.coopThreads.some((ct) => ct.threadObj === self && ct.alive) ? 1 : 0;
		});
		reg('java/lang/Thread', 'isInterrupted', '(Z)Z', () => 0);
		reg('java/lang/Thread', 'interrupt0', '()V', () => undefined);
		reg('java/lang/Thread', 'holdsLock', '(Ljava/lang/Object;)Z', () => 1);
		reg('java/lang/Thread', 'getThreads', '()[Ljava/lang/Thread;', () => {
			const alive = [getMainThread(), ...this.coopThreads.filter((ct) => ct.alive).map((ct) => ct.threadObj)];
			const arr = this.createObjectArray('java/lang/Thread', alive.length);
			const dst = arr.array as JValue[];
			for (let i = 0; i < alive.length; i++) dst[i] = alive[i];
			return arr;
		});

		regStub('java/lang/Throwable', '<init>', '*', (a) => {
			const self = a[0] as JObject;
			if (a.length > 1 && typeof a[1] === 'object' && a[1] !== null) {
				const arg1 = a[1] as JObject;
				if (arg1.cls.name === 'java/lang/String') {
					self.fields.set('detailMessage:Ljava/lang/String;', arg1);
				} else {
					self.fields.set('cause:Ljava/lang/Throwable;', arg1);
				}
			}
			if (a.length > 2 && typeof a[2] === 'object' && a[2] !== null) {
				self.fields.set('cause:Ljava/lang/Throwable;', a[2]);
			}
		});
		reg('java/lang/Throwable', 'fillInStackTrace', '*', (a) => {
			const self = a[0] as JObject;
			const frames = this.callFrameStack.slice().reverse();
			self.nativeData = { ...(typeof self.nativeData === 'object' && self.nativeData ? (self.nativeData as Record<string, unknown>) : {}), frames };
			self.fields.set('backtrace:Ljava/lang/Object;', self);
			return self;
		});
		reg('java/lang/Throwable', 'getStackTraceDepth', '()I', (a) => {
			const frames = ((a[0] as JObject).nativeData as { frames?: RuntimeMethod[] } | undefined)?.frames;
			return frames ? frames.length : 0;
		});
		reg('java/lang/Throwable', 'getStackTraceElement', '(I)Ljava/lang/StackTraceElement;', (a) => {
			const frames = ((a[0] as JObject).nativeData as { frames?: RuntimeMethod[] } | undefined)?.frames ?? [];
			const f = frames[Number(a[1]) | 0];
			const ste = this.createObject('java/lang/StackTraceElement');
			const clsName = f ? f.cls.name.replace(/\//g, '.') : 'Unknown';
			const methodName = f ? f.info.name : 'unknown';
			const simple = clsName.includes('.') ? clsName.slice(clsName.lastIndexOf('.') + 1) : clsName;
			ste.fields.set('declaringClass:Ljava/lang/String;', this.createString(clsName));
			ste.fields.set('methodName:Ljava/lang/String;', this.createString(methodName));
			ste.fields.set('fileName:Ljava/lang/String;', this.createString(`${simple}.java`));
			ste.fields.set('lineNumber:I', 1);
			return ste;
		});
		regStub('java/lang/Throwable', 'getMessage', '()Ljava/lang/String;', (a) =>
			(a[0] as JObject).fields.get('detailMessage:Ljava/lang/String;') ?? null
		);
		regStub('java/lang/Throwable', 'printStackTrace', '*', (a) => {
			const jo = a[0] as JObject;
			const msg = jo.fields.get('detailMessage:Ljava/lang/String;');
			this.stderr(`${jo.cls.name}: ${msg ? this.extractString(msg) : ''}`);
		});

		// java.security.AccessController
		reg('java/security/AccessController', 'doPrivileged', '*', (a) => {
			const action = a[0] as JObject;
			return this.invokeVirtual('java/security/PrivilegedAction', 'run', '()Ljava/lang/Object;', [action]);
		});
		reg('java/security/AccessController', 'getStackAccessControlContext', '()Ljava/security/AccessControlContext;', () => null);
		reg('java/security/AccessController', 'getInheritedAccessControlContext', '()Ljava/security/AccessControlContext;', () => null);

		// sun.reflect.Reflection
		reg('sun/reflect/Reflection', 'getCallerClass', '()Ljava/lang/Class;', () => {
			const idx = this.callFrameStack.length - 2;
			const cls = idx >= 0 ? this.callFrameStack[idx].cls : this.loadClass('java/lang/Object');
			return this.getClassObject(cls);
		});
		reg('sun/reflect/Reflection', 'getCallerClass', '(I)Ljava/lang/Class;', (a) => {
			const depth = Number(a[0]) | 0;
			const idx = this.callFrameStack.length - depth;
			const cls = idx >= 0 && idx < this.callFrameStack.length ? this.callFrameStack[idx].cls : this.loadClass('java/lang/Object');
			return this.getClassObject(cls);
		});
		reg('sun/reflect/Reflection', 'getClassAccessFlags', '(Ljava/lang/Class;)I', (a) => {
			const cls = (a[0] as JObject)?.nativeData as RuntimeClass | undefined;
			return cls ? cls.accessFlags : 0x0001;
		});
		const unboxArg = (val: JValue, desc: string): JValue => {
			if (val == null || typeof val !== 'object') return val;
			const jo = val as JObject;
			switch (desc) {
				case 'Z':
					return Number(jo.fields.get('value:Z') ?? jo.nativeData ?? 0) ? 1 : 0;
				case 'B':
					return (Number(jo.fields.get('value:B') ?? jo.nativeData ?? 0) << 24) >> 24;
				case 'C':
					return Number(jo.fields.get('value:C') ?? jo.nativeData ?? 0) & 0xffff;
				case 'S':
					return (Number(jo.fields.get('value:S') ?? jo.nativeData ?? 0) << 16) >> 16;
				case 'I':
					return Number(jo.fields.get('value:I') ?? jo.nativeData ?? 0) | 0;
				case 'J':
					return (jo.fields.get('value:J') as bigint | undefined) ?? (jo.nativeData as bigint | undefined) ?? 0n;
				case 'F':
					return Math.fround(Number(jo.fields.get('value:F') ?? jo.nativeData ?? 0));
				case 'D':
					return Number(jo.fields.get('value:D') ?? jo.nativeData ?? 0);
				default:
					return val;
			}
		};
		const boxReturn = (val: JValue, desc: string): JValue => {
			switch (desc) {
				case 'V':
					return null;
				case 'Z':
					return this.invokeStatic('java/lang/Boolean', 'valueOf', '(Z)Ljava/lang/Boolean;', [val]);
				case 'B':
					return this.invokeStatic('java/lang/Byte', 'valueOf', '(B)Ljava/lang/Byte;', [val]);
				case 'C':
					return this.invokeStatic('java/lang/Character', 'valueOf', '(C)Ljava/lang/Character;', [val]);
				case 'S':
					return this.invokeStatic('java/lang/Short', 'valueOf', '(S)Ljava/lang/Short;', [val]);
				case 'I':
					return this.invokeStatic('java/lang/Integer', 'valueOf', '(I)Ljava/lang/Integer;', [val]);
				case 'J':
					return this.invokeStatic('java/lang/Long', 'valueOf', '(J)Ljava/lang/Long;', [val]);
				case 'F':
					return this.invokeStatic('java/lang/Float', 'valueOf', '(F)Ljava/lang/Float;', [val]);
				case 'D':
					return this.invokeStatic('java/lang/Double', 'valueOf', '(D)Ljava/lang/Double;', [val]);
				default:
					return val;
			}
		};
		reg(
			'sun/reflect/NativeMethodAccessorImpl',
			'invoke0',
			'(Ljava/lang/reflect/Method;Ljava/lang/Object;[Ljava/lang/Object;)Ljava/lang/Object;',
			(a) => {
				const mObj = a[0] as JObject;
				const target = a[1];
				const argsArr = ((a[2] as JObject | null)?.array as JValue[] | undefined) ?? [];
				const nd = mObj.nativeData as { cls: string; name: string; descriptor: string } | undefined;
				let clsName = nd?.cls;
				let mName = nd?.name;
				let mDesc = nd?.descriptor;
				if (!clsName || !mName || !mDesc) {
					const clazzObj = mObj.fields.get('clazz:Ljava/lang/Class;') as JObject;
					const cls = clazzObj.nativeData as RuntimeClass;
					clsName = cls.name;
					mName = this.extractString(mObj.fields.get('name:Ljava/lang/String;'));
					const slot = Number(mObj.fields.get('slot:I') ?? 0);
					const cfMethods = (cls.classFile?.methods ?? []).filter((m) => m.name !== '<init>' && m.name !== '<clinit>');
					mDesc = cfMethods[slot]?.descriptor ?? '()Ljava/lang/Object;';
				}
				const parsed = parseMethodDescriptor(mDesc);
				const unboxed = parsed.params.map((p, idx) => unboxArg(argsArr[idx], p));
				const mods = Number(mObj.fields.get('modifiers:I') ?? 0);
				let res: JValue;
				if ((mods & ACC_STATIC) !== 0) {
					res = this.invokeStatic(clsName, mName, mDesc, unboxed);
				} else {
					res = this.invokeVirtual(clsName, mName, mDesc, [target, ...unboxed]);
				}
				return boxReturn(res, parsed.returnType);
			}
		);
		reg(
			'sun/reflect/NativeConstructorAccessorImpl',
			'newInstance0',
			'(Ljava/lang/reflect/Constructor;[Ljava/lang/Object;)Ljava/lang/Object;',
			(a) => {
				const cObj = a[0] as JObject;
				const argsArr = ((a[1] as JObject | null)?.array as JValue[] | undefined) ?? [];
				const nd = cObj.nativeData as { cls: string; descriptor: string } | undefined;
				let clsName = nd?.cls;
				let cDesc = nd?.descriptor;
				if (!clsName || !cDesc) {
					const clazzObj = cObj.fields.get('clazz:Ljava/lang/Class;') as JObject;
					const cls = clazzObj.nativeData as RuntimeClass;
					clsName = cls.name;
					const slot = Number(cObj.fields.get('slot:I') ?? 0);
					const cfCtors = (cls.classFile?.methods ?? []).filter((m) => m.name === '<init>');
					cDesc = cfCtors[slot]?.descriptor ?? '()V';
				}
				const parsed = parseMethodDescriptor(cDesc);
				const unboxed = parsed.params.map((p, idx) => unboxArg(argsArr[idx], p));
				const inst = this.createObject(clsName);
				this.invokeSpecial(clsName, '<init>', cDesc, [inst, ...unboxed]);
				return inst;
			}
		);

		// sun.misc.Unsafe
		let unsafeObj: JObject | null = null;
		const getUnsafeObj = (): JObject => {
			if (!unsafeObj) unsafeObj = this.createObject('sun/misc/Unsafe');
			return unsafeObj;
		};
		const getFieldMeta = (fieldObj: JObject): { cls: string; field: string; isStatic?: boolean } => {
			const nd = fieldObj.nativeData as { cls?: string; field?: string; isStatic?: boolean } | undefined;
			if (nd?.cls && nd?.field) return { cls: nd.cls, field: nd.field, isStatic: nd.isStatic };
			const clazzObj = fieldObj.fields.get('clazz:Ljava/lang/Class;') as JObject | undefined;
			const ownerCls = clazzObj?.nativeData as RuntimeClass | undefined;
			const nameObj = fieldObj.fields.get('name:Ljava/lang/String;');
			const typeObj = fieldObj.fields.get('type:Ljava/lang/Class;') as JObject | undefined;
			const typeCls = typeObj?.nativeData as RuntimeClass | undefined;
			const fName = nameObj ? this.extractString(nameObj) : 'unknown';
			const clsName = ownerCls?.name ?? 'unknown';
			let fDesc = 'Ljava/lang/Object;';
			if (typeCls) {
				fDesc = typeCls.isPrimitive || typeCls.isArray ? typeCls.name : `L${typeCls.name};`;
			} else if (ownerCls?.classFile) {
				const found = ownerCls.classFile.fields.find((f) => f.name === fName);
				if (found) fDesc = found.descriptor;
			}
			const mods = Number(fieldObj.fields.get('modifiers:I') ?? 0);
			const isStatic = (mods & ACC_STATIC) !== 0;
			const fieldKey = isStatic ? `${fName}:${fDesc}` : this.resolveInstanceFieldKey(clsName, fName, fDesc);
			return { cls: clsName, field: fieldKey, isStatic };
		};
		const fieldOffsetOf = (fieldObj: JObject): bigint => {
			const meta = getFieldMeta(fieldObj);
			const key = `${meta.cls}.${meta.field}`;
			let off = this.fieldOffsetReverse.get(key);
			if (off === undefined) {
				off = this.nextFieldOffset;
				this.nextFieldOffset += 8;
				this.fieldOffsetReverse.set(key, off);
				this.fieldOffsetMap.set(off, meta);
			}
			return BigInt(off);
		};
		const unsafeReadSlot = (obj: JObject | null, off: number): JValue => {
			if (!obj) return null;
			if (obj.array) {
				const idx = (off - 16) >> 2;
				if (idx >= 0 && idx < obj.array.length) return (obj.array as JValue[])[idx];
				return null;
			}
			const meta = this.fieldOffsetMap.get(off);
			if (meta) {
				if (meta.isStatic && obj.cls.name === 'java/lang/Class' && obj.nativeData) {
					return (obj.nativeData as RuntimeClass).staticFields.get(meta.field) ?? null;
				}
				return obj.fields.get(meta.field) ?? null;
			}
			return obj.fields.get(`__off_${off}`) ?? null;
		};
		const unsafeWriteSlot = (obj: JObject | null, off: number, val: JValue): void => {
			if (!obj) return;
			if (obj.array) {
				const idx = (off - 16) >> 2;
				if (idx >= 0 && idx < obj.array.length) (obj.array as JValue[])[idx] = val;
				return;
			}
			const meta = this.fieldOffsetMap.get(off);
			if (meta) {
				if (meta.isStatic && obj.cls.name === 'java/lang/Class' && obj.nativeData) {
					(obj.nativeData as RuntimeClass).staticFields.set(meta.field, val);
					return;
				}
				obj.fields.set(meta.field, val);
				return;
			}
			obj.fields.set(`__off_${off}`, val);
		};
		reg('sun/misc/VM', 'initialize', '()V', () => undefined);
		reg('sun/management/VMManagementImpl', 'getVersion0', '()Ljava/lang/String;', () => this.createString('1.2'));
		reg('sun/management/VMManagementImpl', 'initOptionalSupportFields', '()V', () => undefined);
		reg('sun/management/VMManagementImpl', 'getStartupTime', '()J', () => BigInt(Date.now()));
		reg('sun/management/VMManagementImpl', 'getVmArguments0', '()[Ljava/lang/String;', () =>
			this.createObjectArray('java/lang/String', 0)
		);
		reg('sun/management/VMManagementImpl', 'getAvailableProcessors', '()I', () =>
			typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4
		);

		// java.security.SecureRandom (backed by Web Crypto / Math.random so UUID.randomUUID & crypto work without JCA disk configs)
		const fillRandomBytes = (dst: Int8Array): void => {
			if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
				const u8 = new Uint8Array(dst.buffer, dst.byteOffset, dst.byteLength);
				crypto.getRandomValues(u8);
			} else {
				for (let i = 0; i < dst.length; i++) dst[i] = ((Math.random() * 256) | 0) - 128;
			}
		};
		reg('java/security/SecureRandom', '<init>', '()V', () => undefined);
		reg('java/security/SecureRandom', '<init>', '([B)V', () => undefined);
		reg('java/security/SecureRandom', 'nextBytes', '([B)V', (a) => {
			const arr = (a[1] as JObject | null)?.array as Int8Array | undefined;
			if (arr) fillRandomBytes(arr);
		});
		reg('java/security/SecureRandom', 'generateSeed', '(I)[B', (a) => {
			const arr = this.createPrimitiveArray(8, Math.max(0, Number(a[1]) | 0));
			fillRandomBytes(arr.array as Int8Array);
			return arr;
		});
		reg('java/security/KeyFactory', 'getInstance', '*', (a) =>
			this.createObject('java/security/KeyFactory', { algorithm: this.extractString(a[0]) })
		);
		reg('java/security/KeyFactory', 'generatePublic', '(Ljava/security/spec/KeySpec;)Ljava/security/PublicKey;', (a) =>
			this.createObject('java/security/PublicKey', { spec: a[1] })
		);
		reg('java/security/MessageDigest', 'getInstance', '*', (a) =>
			this.createObject('java/security/MessageDigest', { algorithm: this.extractString(a[0]), chunks: [] as number[] })
		);
		reg('java/security/MessageDigest', 'update', '([B)V', (a) => {
			const nd = (a[0] as JObject).nativeData as { chunks: number[] } | undefined;
			const arr = (a[1] as JObject | null)?.array as Int8Array | undefined;
			if (nd && arr) for (let i = 0; i < arr.length; i++) nd.chunks.push(arr[i] & 0xff);
		});
		reg('java/security/MessageDigest', 'update', '([BII)V', (a) => {
			const nd = (a[0] as JObject).nativeData as { chunks: number[] } | undefined;
			const arr = (a[1] as JObject | null)?.array as Int8Array | undefined;
			const off = Number(a[2]) | 0;
			const len = Number(a[3]) | 0;
			if (nd && arr) for (let i = 0; i < len && off + i < arr.length; i++) nd.chunks.push(arr[off + i] & 0xff);
		});
		reg('java/security/MessageDigest', 'digest', '*', (a) => {
			const nd = (a[0] as JObject).nativeData as { algorithm?: string; chunks?: number[] } | undefined;
			const chunks = nd?.chunks ?? [];
			if (a.length > 1 && a[1] && typeof a[1] === 'object') {
				const arr = (a[1] as JObject).array as Int8Array | undefined;
				if (arr) for (let i = 0; i < arr.length; i++) chunks.push(arr[i] & 0xff);
			}
			const algo = (nd?.algorithm ?? 'SHA-1').toUpperCase();
			const outLen = algo.includes('256') ? 32 : algo.includes('MD5') ? 16 : 20;
			const out = this.createPrimitiveArray(8, outLen);
			const dst = out.array as Int8Array;
			let h = 0x811c9dc5;
			for (let i = 0; i < chunks.length; i++) {
				h = Math.imul(h ^ chunks[i], 0x01000193);
			}
			for (let i = 0; i < outLen; i++) {
				h = Math.imul(h ^ (i * 31 + 17), 0x01000193);
				dst[i] = (h >>> ((i & 3) * 8)) & 0xff;
			}
			if (nd) nd.chunks = [];
			return out;
		});

		// java.io.WinNTFileSystem (in-memory virtual FS for vibeDOS)
		const vfsDirs = new Set<string>([
			'C:',
			'C:\\',
			'C:\\Users',
			'C:\\Users\\Player',
			'C:\\Users\\Player\\.minecraft',
			'C:\\Users\\Player\\.minecraft\\assets',
			'C:\\Users\\Player\\.minecraft\\assets\\indexes',
			'C:\\Users\\Player\\.minecraft\\assets\\objects',
			'C:\\Users\\Player\\.minecraft\\resourcepacks',
			'C:\\Users\\Player\\.minecraft\\saves',
			'C:\\Users\\Player\\.minecraft\\logs',
			'C:\\Temp',
		]);
		const vfsFiles = new Map<string, Uint8Array>();
		this.virtualFiles = vfsFiles;
		this.virtualDirs = vfsDirs;
		// Default low renderDistance (3 chunks) so integrated server + chunk meshing stay responsive
		vfsFiles.set(
			'C:\\Users\\Player\\.minecraft\\options.txt',
			new TextEncoder().encode('renderDistance:3\nmaxFps:60\nuseVbo:true\nsnooperEnabled:false\n')
		);
		// Synthesize minimal valid OpenJDK 8 currency.data (format version 3) so java.util.Currency & DecimalFormatSymbols initialize cleanly
		{
			const curBuf = new Uint8Array(12 + 26 * 26 * 4 + 32);
			const dv = new DataView(curBuf.buffer);
			dv.setInt32(0, 0x43757244, false); // MAGIC_NUMBER "CurD"
			dv.setInt32(4, 3, false); // VALID_FORMAT_VERSION (OpenJDK 8u202+)
			dv.setInt32(8, 1, false); // dataVersion
			// mainTable: 26*26 ints = 0x7f (INVALID_COUNTRY_ENTRY)
			for (let i = 0; i < 26 * 26; i++) dv.setInt32(12 + i * 4, 0x7f, false);
			vfsFiles.set('C:\\jre\\lib\\currency.data', curBuf);
		}
		const normVfsPath = (fileObj: JValue): string => {
			if (!fileObj || typeof fileObj !== 'object') return '';
			const jo = fileObj as JObject;
			const pField = jo.fields.get('path:Ljava/lang/String;');
			const raw = pField ? this.extractString(pField) : ((jo.nativeData as { path?: string } | undefined)?.path ?? '');
			return raw.replace(/\//g, '\\').replace(/\\+$/, '') || 'C:\\';
		};
		reg('java/io/WinNTFileSystem', 'initIDs', '()V', () => undefined);
		reg('java/io/WinNTFileSystem', 'getBooleanAttributes', '(Ljava/io/File;)I', (a) => {
			const p = normVfsPath(a[1]);
			if (vfsDirs.has(p)) return 0x01 | 0x04; // BA_EXISTS | BA_DIRECTORY
			if (vfsFiles.has(p)) return 0x01 | 0x02; // BA_EXISTS | BA_REGULAR
			return 0;
		});
		reg('java/io/WinNTFileSystem', 'checkAccess', '(Ljava/io/File;I)Z', (a) => {
			const p = normVfsPath(a[1]);
			return vfsDirs.has(p) || vfsFiles.has(p) ? 1 : 0;
		});
		reg('java/io/WinNTFileSystem', 'createDirectory', '(Ljava/io/File;)Z', (a) => {
			const p = normVfsPath(a[1]);
			if (!p) return 0;
			vfsDirs.add(p);
			return 1;
		});
		reg('java/io/WinNTFileSystem', 'getLength', '(Ljava/io/File;)J', (a) => {
			const p = normVfsPath(a[1]);
			return BigInt(vfsFiles.get(p)?.length ?? 0);
		});
		reg('java/io/WinNTFileSystem', 'list', '(Ljava/io/File;)[Ljava/lang/String;', (a) => {
			const dir = normVfsPath(a[1]);
			const prefix = dir.endsWith('\\') ? dir : dir + '\\';
			const children = new Set<string>();
			for (const d of vfsDirs) {
				if (d.startsWith(prefix)) {
					const rest = d.slice(prefix.length);
					if (rest && !rest.includes('\\')) children.add(rest);
				}
			}
			for (const f of vfsFiles.keys()) {
				if (f.startsWith(prefix)) {
					const rest = f.slice(prefix.length);
					if (rest && !rest.includes('\\')) children.add(rest);
				}
			}
			const list = Array.from(children);
			const arr = this.createObjectArray('java/lang/String', list.length);
			const dst = arr.array as JValue[];
			for (let i = 0; i < list.length; i++) dst[i] = this.createString(list[i]);
			return arr;
		});
		reg('java/io/WinNTFileSystem', 'canonicalize0', '(Ljava/lang/String;)Ljava/lang/String;', (a) => a[1]);
		reg('java/io/WinNTFileSystem', 'canonicalizeWithPrefix0', '(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;', (a) => a[2]);
		reg('java/io/WinNTFileSystem', 'delete0', '(Ljava/io/File;)Z', (a) => {
			const p = normVfsPath(a[1]);
			return vfsFiles.delete(p) || vfsDirs.delete(p) ? 1 : 0;
		});
		reg('java/io/WinNTFileSystem', 'createFileExclusively', '(Ljava/lang/String;)Z', (a) => {
			const p = this.extractString(a[1]).replace(/\//g, '\\');
			if (vfsFiles.has(p)) return 0;
			vfsFiles.set(p, new Uint8Array(0));
			return 1;
		});
		reg('java/io/WinNTFileSystem', 'rename0', '(Ljava/io/File;Ljava/io/File;)Z', (a) => {
			const src = normVfsPath(a[1]);
			const dst = normVfsPath(a[2]);
			if (vfsFiles.has(src)) {
				const data = vfsFiles.get(src)!;
				vfsFiles.delete(src);
				vfsFiles.set(dst, data);
				return 1;
			}
			if (vfsDirs.has(src)) {
				vfsDirs.delete(src);
				vfsDirs.add(dst);
				const prefix = src + '\\';
				const toMoveFiles: Array<[string, Uint8Array]> = [];
				for (const [k, v] of vfsFiles) {
					if (k.startsWith(prefix)) toMoveFiles.push([k, v]);
				}
				for (const [k, v] of toMoveFiles) {
					vfsFiles.delete(k);
					vfsFiles.set(dst + k.slice(src.length), v);
				}
				const toMoveDirs: string[] = [];
				for (const d of vfsDirs) {
					if (d.startsWith(prefix)) toMoveDirs.push(d);
				}
				for (const d of toMoveDirs) {
					vfsDirs.delete(d);
					vfsDirs.add(dst + d.slice(src.length));
				}
				return 1;
			}
			return 0;
		});
		reg('java/io/WinNTFileSystem', 'getLastModifiedTime', '(Ljava/io/File;)J', (a) => {
			const p = normVfsPath(a[1]);
			return vfsFiles.has(p) || vfsDirs.has(p) ? BigInt(Date.now()) : 0n;
		});
		reg('java/io/WinNTFileSystem', 'setLastModifiedTime', '(Ljava/io/File;J)Z', () => 1);
		reg('java/io/WinNTFileSystem', 'setPermission', '(Ljava/io/File;IZZ)Z', () => 1);
		reg('java/io/WinNTFileSystem', 'setReadOnly', '(Ljava/io/File;)Z', () => 1);
		reg('java/io/WinNTFileSystem', 'getSpace0', '(Ljava/io/File;I)J', () => 1073741824n);
		reg('java/io/WinNTFileSystem', 'listRoots0', '()I', () => 1 << 2); // C:\
		reg('java/io/WinNTFileSystem', 'getDriveDirectory', '(I)Ljava/lang/String;', () => this.createString('C:\\'));

		// java.io.RandomAccessFile (backed by vfsFiles, used by Anvil .mca RegionFile)
		interface RafState {
			path: string;
			buf: Uint8Array;
			len: number;
			pos: number;
			writable: boolean;
		}
		const rafSync = (st: RafState): void => {
			vfsFiles.set(st.path, st.buf.subarray(0, st.len).slice());
		};
		const rafEnsureCap = (st: RafState, needed: number): void => {
			if (needed <= st.buf.length) return;
			let cap = Math.max(4096, st.buf.length * 2);
			while (cap < needed) cap *= 2;
			const next = new Uint8Array(cap);
			next.set(st.buf.subarray(0, st.len));
			st.buf = next;
		};
		reg('java/io/RandomAccessFile', 'initIDs', '()V', () => undefined);
		reg('java/io/RandomAccessFile', 'open0', '(Ljava/lang/String;I)V', (a) => {
			const self = a[0] as JObject;
			const p = this.extractString(a[1]).replace(/\//g, '\\').replace(/\\+$/, '');
			const mode = Number(a[2]) | 0;
			const writable = (mode & 2) !== 0; // O_RDWR
			const existing = vfsFiles.get(p);
			if (!existing && !writable) {
				throw this.createThrowable('java/io/FileNotFoundException', `${p} (The system cannot find the file specified)`);
			}
			const initBytes = existing ? existing.slice() : new Uint8Array(0);
			const st: RafState = { path: p, buf: initBytes, len: initBytes.length, pos: 0, writable };
			self.nativeData = st;
			if (!existing && writable) vfsFiles.set(p, new Uint8Array(0));
		});
		reg('java/io/RandomAccessFile', 'read0', '()I', (a) => {
			const st = (a[0] as JObject).nativeData as RafState | undefined;
			if (!st || st.pos >= st.len) return -1;
			return st.buf[st.pos++];
		});
		reg('java/io/RandomAccessFile', 'readBytes', '([BII)I', (a) => {
			const st = (a[0] as JObject).nativeData as RafState | undefined;
			const dst = (a[1] as JObject)?.array as Int8Array | undefined;
			const off = Number(a[2]) | 0;
			const len = Number(a[3]) | 0;
			if (!st || !dst || st.pos >= st.len) return -1;
			const n = Math.min(len, st.len - st.pos, dst.length - off);
			if (n <= 0) return -1;
			for (let i = 0; i < n; i++) dst[off + i] = st.buf[st.pos++];
			return n;
		});
		reg('java/io/RandomAccessFile', 'write0', '(I)V', (a) => {
			const st = (a[0] as JObject).nativeData as RafState | undefined;
			if (!st) return;
			rafEnsureCap(st, st.pos + 1);
			st.buf[st.pos++] = Number(a[1]) & 0xff;
			if (st.pos > st.len) st.len = st.pos;
			rafSync(st);
		});
		reg('java/io/RandomAccessFile', 'writeBytes', '([BII)V', (a) => {
			const st = (a[0] as JObject).nativeData as RafState | undefined;
			const src = (a[1] as JObject)?.array as Int8Array | undefined;
			const off = Number(a[2]) | 0;
			const len = Number(a[3]) | 0;
			if (!st || !src || len <= 0) return;
			const n = Math.min(len, src.length - off);
			rafEnsureCap(st, st.pos + n);
			for (let i = 0; i < n; i++) st.buf[st.pos++] = src[off + i] & 0xff;
			if (st.pos > st.len) st.len = st.pos;
			rafSync(st);
		});
		reg('java/io/RandomAccessFile', 'getFilePointer', '()J', (a) => {
			const st = (a[0] as JObject).nativeData as RafState | undefined;
			return BigInt(st?.pos ?? 0);
		});
		reg('java/io/RandomAccessFile', 'seek0', '(J)V', (a) => {
			const st = (a[0] as JObject).nativeData as RafState | undefined;
			if (st) st.pos = Math.max(0, Number(a[1]));
		});
		reg('java/io/RandomAccessFile', 'length', '()J', (a) => {
			const st = (a[0] as JObject).nativeData as RafState | undefined;
			return BigInt(st?.len ?? 0);
		});
		reg('java/io/RandomAccessFile', 'setLength', '(J)V', (a) => {
			const st = (a[0] as JObject).nativeData as RafState | undefined;
			if (!st) return;
			const newLen = Math.max(0, Number(a[1]));
			rafEnsureCap(st, newLen);
			if (newLen > st.len) st.buf.fill(0, st.len, newLen);
			st.len = newLen;
			if (st.pos > st.len) st.pos = st.len;
			rafSync(st);
		});
		reg('java/io/RandomAccessFile', 'close0', '()V', (a) => {
			const st = (a[0] as JObject).nativeData as RafState | undefined;
			if (st && st.writable) rafSync(st);
		});

		// java.io.FileDescriptor, FileInputStream, FileOutputStream (backed by vfsFiles)
		reg('java/io/FileDescriptor', 'initIDs', '()V', () => undefined);
		reg('java/io/FileDescriptor', 'set', '(I)J', (a) => BigInt(Number(a[0]) | 0));
		reg('java/io/FileInputStream', 'initIDs', '()V', () => undefined);
		reg('java/io/FileInputStream', 'open0', '(Ljava/lang/String;)V', (a) => {
			const self = a[0] as JObject;
			const p = this.extractString(a[1]).replace(/\//g, '\\');
			const data = vfsFiles.get(p);
			if (!data) {
				throw this.createThrowable('java/io/FileNotFoundException', `${p} (The system cannot find the file specified)`);
			}
			self.nativeData = { bytes: data, pos: 0 };
		});
		reg('java/io/FileInputStream', 'read0', '()I', (a) => {
			const st = (a[0] as JObject).nativeData as { bytes: Uint8Array; pos: number } | undefined;
			if (!st || st.pos >= st.bytes.length) return -1;
			return st.bytes[st.pos++];
		});
		reg('java/io/FileInputStream', 'readBytes', '([BII)I', (a) => {
			const st = (a[0] as JObject).nativeData as { bytes: Uint8Array; pos: number } | undefined;
			const dst = (a[1] as JObject)?.array as Int8Array | undefined;
			const off = Number(a[2]) | 0;
			const len = Number(a[3]) | 0;
			if (!st || !dst || st.pos >= st.bytes.length) return -1;
			const n = Math.min(len, st.bytes.length - st.pos, dst.length - off);
			if (n <= 0) return -1;
			for (let i = 0; i < n; i++) dst[off + i] = st.bytes[st.pos++];
			return n;
		});
		reg('java/io/FileInputStream', 'available0', '()I', (a) => {
			const st = (a[0] as JObject).nativeData as { bytes: Uint8Array; pos: number } | undefined;
			return st ? Math.max(0, st.bytes.length - st.pos) : 0;
		});
		reg('java/io/FileInputStream', 'skip0', '(J)J', (a) => {
			const st = (a[0] as JObject).nativeData as { bytes: Uint8Array; pos: number } | undefined;
			if (!st) return 0n;
			const n = Math.max(0, Math.min(Number(a[1]), st.bytes.length - st.pos));
			st.pos += n;
			return BigInt(n);
		});
		reg('java/io/FileInputStream', 'close0', '()V', () => undefined);

		reg('java/io/FileOutputStream', 'initIDs', '()V', () => undefined);
		reg('java/io/FileOutputStream', 'open0', '(Ljava/lang/String;Z)V', (a) => {
			const self = a[0] as JObject;
			const p = this.extractString(a[1]).replace(/\//g, '\\');
			const append = Number(a[2]) !== 0;
			const chunks: number[] = append && vfsFiles.has(p) ? Array.from(vfsFiles.get(p)!) : [];
			self.nativeData = { path: p, chunks };
			vfsFiles.set(p, new Uint8Array(chunks));
		});
		reg('java/io/FileOutputStream', 'write', '(IZ)V', (a) => {
			const st = (a[0] as JObject).nativeData as { path: string; chunks: number[] } | undefined;
			if (!st) return;
			st.chunks.push(Number(a[1]) & 0xff);
			vfsFiles.set(st.path, new Uint8Array(st.chunks));
		});
		reg('java/io/FileOutputStream', 'writeBytes', '([BIIZ)V', (a) => {
			const st = (a[0] as JObject).nativeData as { path: string; chunks: number[] } | undefined;
			const src = (a[1] as JObject)?.array as Int8Array | undefined;
			const off = Number(a[2]) | 0;
			const len = Number(a[3]) | 0;
			if (!st || !src) return;
			for (let i = 0; i < len && off + i < src.length; i++) st.chunks.push(src[off + i] & 0xff);
			vfsFiles.set(st.path, new Uint8Array(st.chunks));
		});
		reg('java/io/FileOutputStream', 'close0', '()V', () => undefined);
		reg('sun/misc/Unsafe', 'registerNatives', '()V', () => undefined);
		reg('sun/misc/Unsafe', 'getUnsafe', '()Lsun/misc/Unsafe;', () => getUnsafeObj());
		reg('sun/misc/Unsafe', 'arrayBaseOffset', '(Ljava/lang/Class;)I', () => 16);
		reg('sun/misc/Unsafe', 'arrayIndexScale', '(Ljava/lang/Class;)I', (a) => {
			const cls = (a[1] as JObject | null)?.nativeData as RuntimeClass | undefined;
			const comp = cls?.componentType;
			if (comp === 'B' || comp === 'Z') return 1;
			if (comp === 'S' || comp === 'C') return 2;
			if (comp === 'J' || comp === 'D') return 8;
			return 4;
		});
		reg('sun/misc/Unsafe', 'addressSize', '()I', () => 8);
		reg('sun/misc/Unsafe', 'pageSize', '()I', () => 4096);
		reg('sun/misc/Unsafe', 'allocateInstance', '(Ljava/lang/Class;)Ljava/lang/Object;', (a) => {
			const cls = (a[1] as JObject).nativeData as RuntimeClass;
			return this.createObject(cls.name);
		});
		reg('sun/misc/Unsafe', 'objectFieldOffset', '(Ljava/lang/reflect/Field;)J', (a) => fieldOffsetOf(a[1] as JObject));
		reg('sun/misc/Unsafe', 'staticFieldOffset', '(Ljava/lang/reflect/Field;)J', (a) => fieldOffsetOf(a[1] as JObject));
		reg('sun/misc/Unsafe', 'staticFieldBase', '(Ljava/lang/reflect/Field;)Ljava/lang/Object;', (a) => {
			const meta = getFieldMeta(a[1] as JObject);
			return this.getClassObject(this.loadClass(meta.cls));
		});
		reg('sun/misc/Unsafe', 'ensureClassInitialized', '(Ljava/lang/Class;)V', (a) => {
			const cls = (a[1] as JObject)?.nativeData as RuntimeClass | undefined;
			if (cls) this.ensureInitialized(cls);
		});
		reg('sun/misc/Unsafe', 'shouldBeInitialized', '(Ljava/lang/Class;)Z', (a) => {
			const cls = (a[1] as JObject)?.nativeData as RuntimeClass | undefined;
			return cls && !cls.initialized ? 1 : 0;
		});
		const unsafeGetInt = (a: JValue[]) => Number(unsafeReadSlot(a[1] as JObject | null, Number(a[2])) ?? 0) | 0;
		const unsafePutInt = (a: JValue[]) => {
			unsafeWriteSlot(a[1] as JObject | null, Number(a[2]), Number(a[3]) | 0);
		};
		const unsafeGetLong = (a: JValue[]) => (unsafeReadSlot(a[1] as JObject | null, Number(a[2])) as bigint | null) ?? 0n;
		const unsafePutLong = (a: JValue[]) => {
			unsafeWriteSlot(a[1] as JObject | null, Number(a[2]), a[3] as bigint);
		};
		const unsafeGetObj = (a: JValue[]) => unsafeReadSlot(a[1] as JObject | null, Number(a[2])) ?? null;
		const unsafePutObj = (a: JValue[]) => {
			unsafeWriteSlot(a[1] as JObject | null, Number(a[2]), a[3]);
		};
		reg('sun/misc/Unsafe', 'getInt', '(Ljava/lang/Object;J)I', unsafeGetInt);
		reg('sun/misc/Unsafe', 'getIntVolatile', '(Ljava/lang/Object;J)I', unsafeGetInt);
		reg('sun/misc/Unsafe', 'putInt', '(Ljava/lang/Object;JI)V', unsafePutInt);
		reg('sun/misc/Unsafe', 'putIntVolatile', '(Ljava/lang/Object;JI)V', unsafePutInt);
		reg('sun/misc/Unsafe', 'putOrderedInt', '(Ljava/lang/Object;JI)V', unsafePutInt);
		reg('sun/misc/Unsafe', 'getLong', '(Ljava/lang/Object;J)J', unsafeGetLong);
		reg('sun/misc/Unsafe', 'getLongVolatile', '(Ljava/lang/Object;J)J', unsafeGetLong);
		reg('sun/misc/Unsafe', 'putLong', '(Ljava/lang/Object;JJ)V', unsafePutLong);
		reg('sun/misc/Unsafe', 'putLongVolatile', '(Ljava/lang/Object;JJ)V', unsafePutLong);
		reg('sun/misc/Unsafe', 'putOrderedLong', '(Ljava/lang/Object;JJ)V', unsafePutLong);
		reg('sun/misc/Unsafe', 'getObject', '(Ljava/lang/Object;J)Ljava/lang/Object;', unsafeGetObj);
		reg('sun/misc/Unsafe', 'getObjectVolatile', '(Ljava/lang/Object;J)Ljava/lang/Object;', unsafeGetObj);
		reg('sun/misc/Unsafe', 'putObject', '(Ljava/lang/Object;JLjava/lang/Object;)V', unsafePutObj);
		reg('sun/misc/Unsafe', 'putObjectVolatile', '(Ljava/lang/Object;JLjava/lang/Object;)V', unsafePutObj);
		reg('sun/misc/Unsafe', 'putOrderedObject', '(Ljava/lang/Object;JLjava/lang/Object;)V', unsafePutObj);
		reg('sun/misc/Unsafe', 'getBoolean', '(Ljava/lang/Object;J)Z', (a) => (unsafeGetInt(a) !== 0 ? 1 : 0));
		reg('sun/misc/Unsafe', 'getBooleanVolatile', '(Ljava/lang/Object;J)Z', (a) => (unsafeGetInt(a) !== 0 ? 1 : 0));
		reg('sun/misc/Unsafe', 'putBoolean', '(Ljava/lang/Object;JZ)V', unsafePutInt);
		reg('sun/misc/Unsafe', 'putBooleanVolatile', '(Ljava/lang/Object;JZ)V', unsafePutInt);
		reg('sun/misc/Unsafe', 'getByte', '(Ljava/lang/Object;J)B', unsafeGetInt);
		reg('sun/misc/Unsafe', 'putByte', '(Ljava/lang/Object;JB)V', unsafePutInt);
		reg('sun/misc/Unsafe', 'getShort', '(Ljava/lang/Object;J)S', unsafeGetInt);
		reg('sun/misc/Unsafe', 'putShort', '(Ljava/lang/Object;JS)V', unsafePutInt);
		reg('sun/misc/Unsafe', 'getChar', '(Ljava/lang/Object;J)C', unsafeGetInt);
		reg('sun/misc/Unsafe', 'putChar', '(Ljava/lang/Object;JC)V', unsafePutInt);
		reg('sun/misc/Unsafe', 'getFloat', '(Ljava/lang/Object;J)F', (a) => Number(unsafeReadSlot(a[1] as JObject | null, Number(a[2])) ?? 0));
		reg('sun/misc/Unsafe', 'putFloat', '(Ljava/lang/Object;JF)V', (a) => {
			unsafeWriteSlot(a[1] as JObject | null, Number(a[2]), Math.fround(Number(a[3])));
		});
		reg('sun/misc/Unsafe', 'getDouble', '(Ljava/lang/Object;J)D', (a) => Number(unsafeReadSlot(a[1] as JObject | null, Number(a[2])) ?? 0));
		reg('sun/misc/Unsafe', 'putDouble', '(Ljava/lang/Object;JD)V', (a) => {
			unsafeWriteSlot(a[1] as JObject | null, Number(a[2]), Number(a[3]));
		});
		reg('sun/misc/Unsafe', 'compareAndSwapInt', '(Ljava/lang/Object;JII)Z', (a) => {
			const obj = a[1] as JObject | null;
			const off = Number(a[2]);
			const cur = Number(unsafeReadSlot(obj, off) ?? 0) | 0;
			if (cur === (Number(a[3]) | 0)) {
				unsafeWriteSlot(obj, off, Number(a[4]) | 0);
				return 1;
			}
			return 0;
		});
		reg('sun/misc/Unsafe', 'compareAndSwapLong', '(Ljava/lang/Object;JJJ)Z', (a) => {
			const obj = a[1] as JObject | null;
			const off = Number(a[2]);
			const cur = (unsafeReadSlot(obj, off) as bigint | null) ?? 0n;
			if (cur === (a[3] as bigint)) {
				unsafeWriteSlot(obj, off, a[4] as bigint);
				return 1;
			}
			return 0;
		});
		reg('sun/misc/Unsafe', 'compareAndSwapObject', '(Ljava/lang/Object;JLjava/lang/Object;Ljava/lang/Object;)Z', (a) => {
			const obj = a[1] as JObject | null;
			const off = Number(a[2]);
			const cur = unsafeReadSlot(obj, off) ?? null;
			if (cur === a[3]) {
				unsafeWriteSlot(obj, off, a[4]);
				return 1;
			}
			return 0;
		});
		reg('sun/misc/Unsafe', 'loadFence', '()V', () => undefined);
		reg('sun/misc/Unsafe', 'storeFence', '()V', () => undefined);
		reg('sun/misc/Unsafe', 'fullFence', '()V', () => undefined);
		reg('sun/misc/Unsafe', 'park', '(ZJ)V', () => {
			this.idle();
		});
		reg('sun/misc/Unsafe', 'unpark', '(Ljava/lang/Object;)V', () => undefined);
		reg('sun/misc/Unsafe', 'allocateMemory', '(J)J', (a) => {
			const size = Number(a[1]);
			const addr = this.nextUnsafeAddr;
			this.nextUnsafeAddr += Math.max(16, (size + 15) & ~15);
			this.unsafeHeap.set(addr, new Uint8Array(size));
			return BigInt(addr);
		});
		reg('sun/misc/Unsafe', 'reallocateMemory', '(JJ)J', (a) => {
			const oldAddr = Number(a[1]);
			const newSize = Number(a[2]);
			const oldBuf = this.unsafeHeap.get(oldAddr);
			const nextBuf = new Uint8Array(newSize);
			if (oldBuf) {
				nextBuf.set(oldBuf.subarray(0, Math.min(oldBuf.length, newSize)));
				this.unsafeHeap.delete(oldAddr);
			}
			const addr = this.nextUnsafeAddr;
			this.nextUnsafeAddr += Math.max(16, (newSize + 15) & ~15);
			this.unsafeHeap.set(addr, nextBuf);
			return BigInt(addr);
		});
		reg('sun/misc/Unsafe', 'freeMemory', '(J)V', (a) => {
			this.unsafeHeap.delete(Number(a[1]));
		});
		const findUnsafeView = (addr: number): { buf: Uint8Array; off: number; view: DataView } | null => {
			for (const [base, buf] of this.unsafeHeap) {
				if (addr >= base && addr < base + buf.length) {
					return { buf, off: addr - base, view: new DataView(buf.buffer, buf.byteOffset, buf.byteLength) };
				}
			}
			return null;
		};
		reg('sun/misc/Unsafe', 'putByte', '(JB)V', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			if (loc) loc.buf[loc.off] = Number(a[2]) & 0xff;
		});
		reg('sun/misc/Unsafe', 'getByte', '(J)B', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			if (!loc) return 0;
			const b = loc.buf[loc.off];
			return b >= 128 ? b - 256 : b;
		});
		reg('sun/misc/Unsafe', 'putShort', '(JS)V', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			if (loc) loc.view.setInt16(loc.off, Number(a[2]), true);
		});
		reg('sun/misc/Unsafe', 'getShort', '(J)S', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			return loc ? loc.view.getInt16(loc.off, true) : 0;
		});
		reg('sun/misc/Unsafe', 'putChar', '(JC)V', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			if (loc) loc.view.setUint16(loc.off, Number(a[2]), true);
		});
		reg('sun/misc/Unsafe', 'getChar', '(J)C', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			return loc ? loc.view.getUint16(loc.off, true) : 0;
		});
		reg('sun/misc/Unsafe', 'putInt', '(JI)V', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			if (loc) loc.view.setInt32(loc.off, Number(a[2]), true);
		});
		reg('sun/misc/Unsafe', 'getInt', '(J)I', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			return loc ? loc.view.getInt32(loc.off, true) : 0;
		});
		reg('sun/misc/Unsafe', 'putLong', '(JJ)V', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			if (loc) loc.view.setBigInt64(loc.off, a[2] as bigint, true);
		});
		reg('sun/misc/Unsafe', 'getLong', '(J)J', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			return loc ? loc.view.getBigInt64(loc.off, true) : 0n;
		});
		reg('sun/misc/Unsafe', 'putFloat', '(JF)V', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			if (loc) loc.view.setFloat32(loc.off, Number(a[2]), true);
		});
		reg('sun/misc/Unsafe', 'getFloat', '(J)F', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			return loc ? loc.view.getFloat32(loc.off, true) : 0;
		});
		reg('sun/misc/Unsafe', 'putDouble', '(JD)V', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			if (loc) loc.view.setFloat64(loc.off, Number(a[2]), true);
		});
		reg('sun/misc/Unsafe', 'getDouble', '(J)D', (a) => {
			const loc = findUnsafeView(Number(a[1]));
			return loc ? loc.view.getFloat64(loc.off, true) : 0;
		});
		reg('sun/misc/Unsafe', 'setMemory', '(Ljava/lang/Object;JJB)V', (a) => {
			const loc = findUnsafeView(Number(a[2]));
			const bytes = Number(a[3]);
			const val = Number(a[4]) & 0xff;
			if (loc) loc.buf.fill(val, loc.off, Math.min(loc.buf.length, loc.off + bytes));
		});
		const arrayRawBytes = (arrObj: JObject | null): Uint8Array | null => {
			if (!arrObj?.array || Array.isArray(arrObj.array)) return null;
			const ta = arrObj.array as ArrayBufferView;
			return new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength);
		};
		reg('sun/misc/Unsafe', 'copyMemory', '(Ljava/lang/Object;JLjava/lang/Object;JJ)V', (a) => {
			const srcObj = a[1] as JObject | null;
			const srcOff = Number(a[2]);
			const dstObj = a[3] as JObject | null;
			const dstOff = Number(a[4]);
			const len = Number(a[5]);
			if (len <= 0) return;
			let srcBytes: Uint8Array | null = null;
			let srcStart = 0;
			if (srcObj) {
				const raw = arrayRawBytes(srcObj);
				if (raw) {
					srcBytes = raw;
					srcStart = Math.max(0, srcOff - 16);
				}
			} else {
				const loc = findUnsafeView(srcOff);
				if (loc) {
					srcBytes = loc.buf;
					srcStart = loc.off;
				}
			}
			let dstBytes: Uint8Array | null = null;
			let dstStart = 0;
			if (dstObj) {
				const raw = arrayRawBytes(dstObj);
				if (raw) {
					dstBytes = raw;
					dstStart = Math.max(0, dstOff - 16);
				}
			} else {
				const loc = findUnsafeView(dstOff);
				if (loc) {
					dstBytes = loc.buf;
					dstStart = loc.off;
				}
			}
			if (srcBytes && dstBytes) {
				const n = Math.min(len, srcBytes.length - srcStart, dstBytes.length - dstStart);
				if (n > 0) dstBytes.set(srcBytes.subarray(srcStart, srcStart + n), dstStart);
			}
		});
		reg('java/util/concurrent/atomic/AtomicLong', 'VMSupportsCS8', '()Z', () => 1);

		// java.nio.Bits bulk array <-> DirectBuffer native memory copy (used by IntBuffer.put(int[]) / TextureUtil!)
		const bitsCopyFrom = (srcObj: JObject | null, srcByteOff: number, dstAddr: number, byteLen: number): void => {
			const src = arrayRawBytes(srcObj);
			const dst = findUnsafeView(dstAddr);
			if (!src || !dst || byteLen <= 0) return;
			const n = Math.min(byteLen, src.length - srcByteOff, dst.buf.length - dst.off);
			if (n > 0) dst.buf.set(src.subarray(srcByteOff, srcByteOff + n), dst.off);
		};
		const bitsCopyTo = (srcAddr: number, dstObj: JObject | null, dstByteOff: number, byteLen: number): void => {
			const src = findUnsafeView(srcAddr);
			const dst = arrayRawBytes(dstObj);
			if (!src || !dst || byteLen <= 0) return;
			const n = Math.min(byteLen, src.buf.length - src.off, dst.length - dstByteOff);
			if (n > 0) dst.set(src.buf.subarray(src.off, src.off + n), dstByteOff);
		};
		reg('java/nio/Bits', 'copyFromArray', '(Ljava/lang/Object;JJJJ)V', (a) => {
			bitsCopyFrom(a[0] as JObject | null, Number(a[2]), Number(a[3]), Number(a[4]));
		});
		reg('java/nio/Bits', 'copyToArray', '(JLjava/lang/Object;JJJ)V', (a) => {
			bitsCopyTo(Number(a[0]), a[1] as JObject | null, Number(a[3]), Number(a[4]));
		});
		reg('java/nio/Bits', 'copyFromShortArray', '(Ljava/lang/Object;JJJ)V', (a) => {
			bitsCopyFrom(a[0] as JObject | null, Number(a[1]), Number(a[2]), Number(a[3]));
		});
		reg('java/nio/Bits', 'copyToShortArray', '(JLjava/lang/Object;JJ)V', (a) => {
			bitsCopyTo(Number(a[0]), a[1] as JObject | null, Number(a[2]), Number(a[3]));
		});
		reg('java/nio/Bits', 'copyFromIntArray', '(Ljava/lang/Object;JJJ)V', (a) => {
			bitsCopyFrom(a[0] as JObject | null, Number(a[1]), Number(a[2]), Number(a[3]));
		});
		reg('java/nio/Bits', 'copyToIntArray', '(JLjava/lang/Object;JJ)V', (a) => {
			bitsCopyTo(Number(a[0]), a[1] as JObject | null, Number(a[2]), Number(a[3]));
		});
		reg('java/nio/Bits', 'copyFromLongArray', '(Ljava/lang/Object;JJJ)V', (a) => {
			bitsCopyFrom(a[0] as JObject | null, Number(a[1]), Number(a[2]), Number(a[3]));
		});
		reg('java/nio/Bits', 'copyToLongArray', '(JLjava/lang/Object;JJ)V', (a) => {
			bitsCopyTo(Number(a[0]), a[1] as JObject | null, Number(a[2]), Number(a[3]));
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
		regStub('java/io/ByteArrayInputStream', 'read', '()I', (a) => {
			const st = (a[0] as JObject).nativeData as { bytes: Uint8Array; pos: number };
			if (!st || st.pos >= st.bytes.length) return -1;
			return st.bytes[st.pos++];
		});
		regStub('java/io/ByteArrayInputStream', 'available', '()I', (a) => {
			const st = (a[0] as JObject).nativeData as { bytes: Uint8Array; pos: number };
			return st ? Math.max(0, st.bytes.length - st.pos) : 0;
		});

		// java.lang.reflect.Array
		const newReflectArray = (compCls: RuntimeClass, len: number): JObject => {
			if (compCls.isPrimitive) {
				const map: Record<string, number> = { Z: 4, C: 5, F: 6, D: 7, B: 8, S: 9, I: 10, J: 11 };
				return this.createPrimitiveArray(map[compCls.name] ?? 10, len);
			}
			return this.createObjectArray(compCls.name, len);
		};
		reg('java/lang/reflect/Array', 'newArray', '(Ljava/lang/Class;I)Ljava/lang/Object;', (a) => {
			const compCls = (a[0] as JObject).nativeData as RuntimeClass;
			return newReflectArray(compCls, Number(a[1]) | 0);
		});
		reg('java/lang/reflect/Array', 'multiNewArray', '(Ljava/lang/Class;[I)Ljava/lang/Object;', (a) => {
			const compCls = (a[0] as JObject).nativeData as RuntimeClass;
			const dimsArr = (a[1] as JObject).array as Int32Array;
			const dims = Array.from(dimsArr);
			let desc = compCls.isPrimitive || compCls.isArray ? compCls.name : `L${compCls.name};`;
			for (let i = 0; i < dims.length; i++) desc = '[' + desc;
			return this.createMultiArray(desc, dims);
		});
		reg('java/lang/reflect/Array', 'getLength', '(Ljava/lang/Object;)I', (a) => this.arrayLength(a[0]));

		// java.nio.ByteBuffer / FloatBuffer / IntBuffer (stub only when rt.jar is absent)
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
		regStub('java/nio/ByteBuffer', 'allocateDirect', '(I)Ljava/nio/ByteBuffer;', (a) => makeByteBuffer(Number(a[0])));
		regStub('java/nio/ByteBuffer', 'allocate', '(I)Ljava/nio/ByteBuffer;', (a) => makeByteBuffer(Number(a[0])));
		regStub('java/nio/ByteBuffer', 'order', '(Ljava/nio/ByteOrder;)Ljava/nio/ByteBuffer;', (a) => {
			const self = a[0] as JObject;
			const nd = self.nativeData as { littleEndian: boolean };
			nd.littleEndian = (a[1] as JObject)?.nativeData === 'LITTLE';
			return self;
		});
		regStub('java/nio/ByteBuffer', 'asFloatBuffer', '()Ljava/nio/FloatBuffer;', (a) => {
			const nd = (a[0] as JObject).nativeData as { bytes: Uint8Array };
			const floats = new Float32Array(nd.bytes.buffer, nd.bytes.byteOffset, Math.floor(nd.bytes.byteLength / 4));
			return this.createObject('java/nio/FloatBuffer', { floats, pos: 0, limit: floats.length });
		});
		regStub('java/nio/ByteBuffer', 'asIntBuffer', '()Ljava/nio/IntBuffer;', (a) => {
			const nd = (a[0] as JObject).nativeData as { bytes: Uint8Array };
			const ints = new Int32Array(nd.bytes.buffer, nd.bytes.byteOffset, Math.floor(nd.bytes.byteLength / 4));
			return this.createObject('java/nio/IntBuffer', { ints, pos: 0, limit: ints.length });
		});
		regStub('java/nio/FloatBuffer', 'put', '(F)Ljava/nio/FloatBuffer;', (a) => {
			const nd = (a[0] as JObject).nativeData as { floats: Float32Array; pos: number };
			nd.floats[nd.pos++] = Number(a[1]);
			return a[0];
		});
		regStub('java/nio/FloatBuffer', 'get', '(I)F', (a) => {
			const nd = (a[0] as JObject).nativeData as { floats: Float32Array };
			return nd.floats[Number(a[1])];
		});
		regStub('java/nio/FloatBuffer', 'flip', '()Ljava/nio/Buffer;', (a) => {
			const nd = (a[0] as JObject).nativeData as { pos: number; limit: number };
			nd.limit = nd.pos;
			nd.pos = 0;
			return a[0];
		});
		regStub('java/nio/IntBuffer', 'get', '(I)I', (a) => {
			const nd = (a[0] as JObject).nativeData as { ints: Int32Array };
			return nd.ints[Number(a[1])];
		});

		// java.util.zip.CRC32, Adler32, Inflater, Deflater (JDK 8 native implementation)
		reg('java/util/zip/CRC32', 'update', '(II)I', (a) => {
			const tmp = new Uint8Array([Number(a[1]) & 0xff]);
			return crc32UpdateBytes(Number(a[0]) | 0, tmp, 0, 1);
		});
		reg('java/util/zip/CRC32', 'updateBytes', '(I[BII)I', (a) => {
			const arr = (a[1] as JObject)?.array as Int8Array | undefined;
			if (!arr) return Number(a[0]) | 0;
			return crc32UpdateBytes(Number(a[0]) | 0, arr, Number(a[2]) | 0, Number(a[3]) | 0);
		});
		reg('java/util/zip/CRC32', 'updateByteBuffer', '(IJII)I', (a) => {
			const slice = this.findUnsafeSlice(Number(a[1]), Number(a[2]) + Number(a[3]));
			if (!slice) return Number(a[0]) | 0;
			return crc32UpdateBytes(Number(a[0]) | 0, slice, Number(a[2]) | 0, Number(a[3]) | 0);
		});
		reg('java/util/zip/Adler32', 'update', '(II)I', (a) => {
			const tmp = new Uint8Array([Number(a[1]) & 0xff]);
			return adler32UpdateBytes(Number(a[0]) | 0, tmp, 0, 1);
		});
		reg('java/util/zip/Adler32', 'updateBytes', '(I[BII)I', (a) => {
			const arr = (a[1] as JObject)?.array as Int8Array | undefined;
			if (!arr) return Number(a[0]) | 0;
			return adler32UpdateBytes(Number(a[0]) | 0, arr, Number(a[2]) | 0, Number(a[3]) | 0);
		});
		reg('java/util/zip/Adler32', 'updateByteBuffer', '(IJII)I', (a) => {
			const slice = this.findUnsafeSlice(Number(a[1]), Number(a[2]) + Number(a[3]));
			if (!slice) return Number(a[0]) | 0;
			return adler32UpdateBytes(Number(a[0]) | 0, slice, Number(a[2]) | 0, Number(a[3]) | 0);
		});

		interface InflateStreamState {
			nowrap: boolean;
			inChunks: Uint8Array[];
			outBuf: Uint8Array | null;
			outPos: number;
			adler: number;
			finished: boolean;
		}
		interface DeflateStreamState {
			nowrap: boolean;
			inChunks: Uint8Array[];
			outBuf: Uint8Array | null;
			outPos: number;
			adler: number;
			wroteHeader: boolean;
			finished: boolean;
		}
		let nextZStreamId = 1;
		const inflateStreams = new Map<number, InflateStreamState>();
		const deflateStreams = new Map<number, DeflateStreamState>();

		reg('java/util/zip/Inflater', 'initIDs', '()V', () => undefined);
		reg('java/util/zip/Inflater', 'init', '(Z)J', (a) => {
			const id = nextZStreamId++;
			inflateStreams.set(id, {
				nowrap: Number(a[0]) !== 0,
				inChunks: [],
				outBuf: null,
				outPos: 0,
				adler: 1,
				finished: false,
			});
			return BigInt(id);
		});
		reg('java/util/zip/Inflater', 'setDictionary', '(J[BII)V', () => undefined);
		reg('java/util/zip/Inflater', 'getAdler', '(J)I', (a) => inflateStreams.get(Number(a[0]))?.adler ?? 1);
		reg('java/util/zip/Inflater', 'reset', '(J)V', (a) => {
			const st = inflateStreams.get(Number(a[0]));
			if (st) {
				st.inChunks = [];
				st.outBuf = null;
				st.outPos = 0;
				st.adler = 1;
				st.finished = false;
			}
		});
		reg('java/util/zip/Inflater', 'end', '(J)V', (a) => {
			inflateStreams.delete(Number(a[0]));
		});
		reg('java/util/zip/Inflater', 'inflateBytes', '(J[BII)I', (a) => {
			const self = a[0] as JObject;
			const st = inflateStreams.get(Number(a[1]));
			const dst = (a[2] as JObject)?.array as Int8Array | undefined;
			const dstOff = Number(a[3]) | 0;
			const dstLen = Number(a[4]) | 0;
			if (!st || !dst || dstLen <= 0) return 0;

			if (!st.outBuf) {
				const inArr = (self.fields.get('buf:[B') as JObject | undefined)?.array as Int8Array | undefined;
				const inOff = Number(self.fields.get('off:I') ?? 0) | 0;
				const inLen = Number(self.fields.get('len:I') ?? 0) | 0;
				if (inArr && inLen > 0) {
					const chunk = new Uint8Array(inLen);
					for (let i = 0; i < inLen; i++) chunk[i] = inArr[inOff + i] & 0xff;
					st.inChunks.push(chunk);
				}
				let totalIn = 0;
				for (const c of st.inChunks) totalIn += c.length;
				if (totalIn === 0) return 0;
				const combined = new Uint8Array(totalIn);
				let p = 0;
				for (const c of st.inChunks) {
					combined.set(c, p);
					p += c.length;
				}
				const headerLen = st.nowrap ? 0 : 2;
				if (combined.length <= headerLen) {
					if (inLen > 0) {
						self.fields.set('off:I', inOff + inLen);
						self.fields.set('len:I', 0);
						self.fields.set('bytesRead:J', BigInt(self.fields.get('bytesRead:J') as bigint ?? 0n) + BigInt(inLen));
					}
					return 0;
				}
				try {
					const res = inflateRawWithConsumed(combined.subarray(headerLen));
					const consumedTotal = headerLen + res.bytesConsumed + (st.nowrap ? 0 : 4);
					const prevChunksBytes = totalIn - inLen;
					const consumedFromCurrent = Math.max(0, Math.min(inLen, consumedTotal - prevChunksBytes));
					if (inLen > 0) {
						self.fields.set('off:I', inOff + consumedFromCurrent);
						self.fields.set('len:I', inLen - consumedFromCurrent);
						self.fields.set('bytesRead:J', BigInt(self.fields.get('bytesRead:J') as bigint ?? 0n) + BigInt(consumedFromCurrent));
					}
					st.inChunks = [];
					st.outBuf = res.output;
					st.outPos = 0;
					st.adler = adler32UpdateBytes(1, res.output, 0, res.output.length);
				} catch {
					// Stream incomplete: consume current input chunk and wait for more bytes
					if (inLen > 0) {
						self.fields.set('off:I', inOff + inLen);
						self.fields.set('len:I', 0);
						self.fields.set('bytesRead:J', BigInt(self.fields.get('bytesRead:J') as bigint ?? 0n) + BigInt(inLen));
					}
					return 0;
				}
			}

			const rem = st.outBuf.length - st.outPos;
			const n = Math.min(dstLen, rem, dst.length - dstOff);
			for (let i = 0; i < n; i++) dst[dstOff + i] = st.outBuf[st.outPos++];
			self.fields.set('bytesWritten:J', BigInt(self.fields.get('bytesWritten:J') as bigint ?? 0n) + BigInt(n));
			if (st.outPos >= st.outBuf.length) {
				st.finished = true;
				self.fields.set('finished:Z', 1);
			}
			return n;
		});

		reg('java/util/zip/Deflater', 'initIDs', '()V', () => undefined);
		reg('java/util/zip/Deflater', 'init', '(IIZ)J', (a) => {
			const id = nextZStreamId++;
			deflateStreams.set(id, {
				nowrap: Number(a[2]) !== 0,
				inChunks: [],
				outBuf: null,
				outPos: 0,
				adler: 1,
				wroteHeader: false,
				finished: false,
			});
			return BigInt(id);
		});
		reg('java/util/zip/Deflater', 'setDictionary', '(J[BII)V', () => undefined);
		reg('java/util/zip/Deflater', 'getAdler', '(J)I', (a) => deflateStreams.get(Number(a[0]))?.adler ?? 1);
		reg('java/util/zip/Deflater', 'reset', '(J)V', (a) => {
			const st = deflateStreams.get(Number(a[0]));
			if (st) {
				st.inChunks = [];
				st.outBuf = null;
				st.outPos = 0;
				st.adler = 1;
				st.wroteHeader = false;
				st.finished = false;
			}
		});
		reg('java/util/zip/Deflater', 'end', '(J)V', (a) => {
			deflateStreams.delete(Number(a[0]));
		});
		reg('java/util/zip/Deflater', 'deflateBytes', '(J[BIII)I', (a) => {
			const self = a[0] as JObject;
			const st = deflateStreams.get(Number(a[1]));
			const dst = (a[2] as JObject)?.array as Int8Array | undefined;
			const dstOff = Number(a[3]) | 0;
			const dstLen = Number(a[4]) | 0;
			const flush = Number(a[5]) | 0;
			if (!st || !dst || dstLen <= 0) return 0;

			const inArr = (self.fields.get('buf:[B') as JObject | undefined)?.array as Int8Array | undefined;
			const inOff = Number(self.fields.get('off:I') ?? 0) | 0;
			const inLen = Number(self.fields.get('len:I') ?? 0) | 0;
			const finish = Number(self.fields.get('finish:Z') ?? 0) !== 0;

			if (inArr && inLen > 0) {
				const chunk = new Uint8Array(inLen);
				for (let i = 0; i < inLen; i++) chunk[i] = inArr[inOff + i] & 0xff;
				st.adler = adler32UpdateBytes(st.adler, chunk, 0, chunk.length);
				st.inChunks.push(chunk);
				self.fields.set('off:I', inOff + inLen);
				self.fields.set('len:I', 0);
				self.fields.set('bytesRead:J', BigInt(self.fields.get('bytesRead:J') as bigint ?? 0n) + BigInt(inLen));
			}

			if (!st.outBuf || st.outPos >= st.outBuf.length) {
				if (finish || flush === 2 || flush === 3) {
					let totalIn = 0;
					for (const c of st.inChunks) totalIn += c.length;
					const raw = new Uint8Array(totalIn);
					let p = 0;
					for (const c of st.inChunks) {
						raw.set(c, p);
						p += c.length;
					}
					st.inChunks = [];
					const deflated = deflateStored(raw);
					const parts: Uint8Array[] = [];
					if (!st.nowrap && !st.wroteHeader) {
						parts.push(new Uint8Array([0x78, 0x01]));
						st.wroteHeader = true;
					}
					parts.push(deflated);
					if (!st.nowrap && finish) {
						const ad = st.adler >>> 0;
						parts.push(new Uint8Array([(ad >>> 24) & 0xff, (ad >>> 16) & 0xff, (ad >>> 8) & 0xff, ad & 0xff]));
					}
					let outTotal = 0;
					for (const pt of parts) outTotal += pt.length;
					const out = new Uint8Array(outTotal);
					let op = 0;
					for (const pt of parts) {
						out.set(pt, op);
						op += pt.length;
					}
					st.outBuf = out;
					st.outPos = 0;
				} else {
					return 0;
				}
			}

			const rem = st.outBuf.length - st.outPos;
			const n = Math.min(dstLen, rem, dst.length - dstOff);
			for (let i = 0; i < n; i++) dst[dstOff + i] = st.outBuf[st.outPos++];
			self.fields.set('bytesWritten:J', BigInt(self.fields.get('bytesWritten:J') as bigint ?? 0n) + BigInt(n));
			if (finish && st.outPos >= st.outBuf.length) {
				st.finished = true;
				self.fields.set('finished:Z', 1);
			}
			return n;
		});

		// Fallback stubs when rt.jar is absent
		regStub('java/util/zip/Inflater', 'inflate', '([B)I', (a) => {
			const self = a[0] as JObject;
			const src = (self.nativeData as { input?: Uint8Array })?.input;
			const dst = (a[1] as JObject)?.array as Int8Array | undefined;
			if (!src || !dst) return 0;
			const out = inflateRawSync(src);
			const n = Math.min(out.length, dst.length);
			for (let i = 0; i < n; i++) dst[i] = out[i];
			return n;
		});
		regStub('java/util/zip/Inflater', 'setInput', '([B)V', (a) => {
			const arr = (a[1] as JObject)?.array as Int8Array | undefined;
			if (arr) {
				(a[0] as JObject).nativeData = { input: new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength) };
			}
		});

		// java.util.Arrays (stub only when rt.jar is absent)
		regStub('java/util/Arrays', 'copyOf', '*', (a) => {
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
		regStub('joptsimple/OptionParser', '<init>', '*', (a) => {
			(a[0] as JObject).nativeData = { specs: new Map<string, JObject>() };
		});
		regStub('joptsimple/OptionParser', 'allowsUnrecognizedOptions', '()V', () => undefined);
		regStub('joptsimple/OptionParser', 'accepts', '(Ljava/lang/String;)Ljoptsimple/OptionSpecBuilder;', (a) => {
			const name = this.extractString(a[1]);
			const spec = this.createObject('joptsimple/OptionSpecBuilder', { name, defaultValue: null, type: 'string' });
			((a[0] as JObject).nativeData as { specs: Map<string, JObject> })?.specs.set(name, spec);
			return spec;
		});
		regStub('joptsimple/OptionParser', 'nonOptions', '()Ljoptsimple/NonOptionArgumentSpec;', () =>
			this.createObject('joptsimple/NonOptionArgumentSpec')
		);
		regStub('joptsimple/OptionParser', 'parse', '([Ljava/lang/String;)Ljoptsimple/OptionSet;', (a) => {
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
			regStub(specCls, 'withRequiredArg', '()Ljoptsimple/ArgumentAcceptingOptionSpec;', (a) => a[0]);
			regStub(specCls, 'withOptionalArg', '()Ljoptsimple/ArgumentAcceptingOptionSpec;', (a) => a[0]);
			regStub(specCls, 'ofType', '(Ljava/lang/Class;)Ljoptsimple/ArgumentAcceptingOptionSpec;', (a) => {
				const nd = (a[0] as JObject).nativeData as { type?: string };
				const target = (a[1] as JObject)?.nativeData as RuntimeClass | undefined;
				if (nd && target) nd.type = target.name;
				return a[0];
			});
			regStub(specCls, 'defaultsTo', '*', (a) => {
				const nd = (a[0] as JObject).nativeData as { defaultValue?: JValue };
				if (nd) nd.defaultValue = a[1];
				return a[0];
			});
			regStub(specCls, 'value', '(Ljoptsimple/OptionSet;)Ljava/lang/Object;', (a) => {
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
		regStub('joptsimple/OptionSet', 'has', '*', (a) => {
			const os = (a[0] as JObject).nativeData as { parsed: Map<string, string> };
			const key = typeof a[1] === 'object' && a[1] && (a[1] as JObject).cls.name === 'java/lang/String'
				? this.extractString(a[1])
				: ((a[1] as JObject)?.nativeData as { name?: string })?.name ?? '';
			return os?.parsed.has(key) ? 1 : 0;
		});
		regStub('joptsimple/OptionSet', 'valueOf', '*', (a) => {
			const os = (a[0] as JObject).nativeData as { parsed: Map<string, string> };
			const spec = a[1] as JObject;
			const nd = spec?.nativeData as { name?: string; defaultValue?: JValue; type?: string } | undefined;
			const key = spec?.cls.name === 'java/lang/String' ? this.extractString(spec) : nd?.name ?? '';
			const raw = os?.parsed.get(key);
			if (raw !== undefined) {
				if (nd?.type === 'java/lang/Integer') {
					const v = Number.parseInt(raw, 10) | 0;
					const o = this.createObject('java/lang/Integer', v);
					o.fields.set('value:I', v);
					return o;
				}
				if (nd?.type === 'java/io/File') {
					const f = this.createObject('java/io/File', { path: raw });
					f.fields.set('path:Ljava/lang/String;', this.createString(raw));
					return f;
				}
				return this.createString(raw);
			}
			return nd?.defaultValue ?? null;
		});
		regStub('joptsimple/OptionSet', 'valuesOf', '*', () => this.createObject('java/util/ArrayList', []));
		regStub('java/util/List', 'isEmpty', '()Z', (a) => {
			const jo = a[0] as JObject;
			if (Array.isArray(jo?.nativeData)) return jo.nativeData.length === 0 ? 1 : 0;
			return Number(jo?.fields.get('size:I') ?? 0) === 0 ? 1 : 0;
		});
		regStub('java/util/ArrayList', 'isEmpty', '()Z', (a) => {
			const jo = a[0] as JObject;
			if (Array.isArray(jo?.nativeData)) return jo.nativeData.length === 0 ? 1 : 0;
			return Number(jo?.fields.get('size:I') ?? 0) === 0 ? 1 : 0;
		});
	}
}
