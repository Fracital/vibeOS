// Compact binary JVM heap + LWJGL2 WebGL2 state snapshot serializer and loader.
// Captures the fully initialized JavaVm heap (classes, statics, objects, arrays, Unsafe memory,
// lambdas, reflection metadata) and LwjglBridge GPU resources (textures, mipmaps, FBOs, VBOs,
// display lists) so Minecraft 1.12.2 can resume directly at the live Main Menu in ~1-2 seconds.

import type { JArrayStorage, JObject, JValue, JavaVm, RuntimeClass } from './jvm';
import type {
	GlFramebufferSnapshot,
	GlRenderbufferSnapshot,
	GlTextureLevelSnapshot,
	GlTextureSnapshot,
	LwjglBridge,
	LwjglSnapshot,
} from './lwjglBridge';

const SNAP_MAGIC = 'JVMSNAP1';
const SNAP_VERSION = 2;

const VAL_NULL = 0;
const VAL_UNDEF = 1;
const VAL_INT32 = 2;
const VAL_FLOAT64 = 3;
const VAL_BIGINT = 4;
const VAL_OBJ = 5;

const ARR_OBJ = 0;
const ARR_I8 = 1;
const ARR_U16 = 2;
const ARR_I16 = 3;
const ARR_I32 = 4;
const ARR_F32 = 5;
const ARR_F64 = 6;
const ARR_I64 = 7;

const ND_NONE = 0;
const ND_STRING = 1;
const ND_CLASS = 2;
const ND_FIELD = 3;
const ND_METHOD = 4;
const ND_LAMBDA = 5;
const ND_PRINTSTREAM = 6;
const ND_DISPLAYMODE = 7;
const ND_PUBKEY = 8;
const ND_JSON = 9;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

class BinWriter {
	private buf: Uint8Array;
	private dv: DataView;
	pos = 0;

	constructor(initialBytes = 4 * 1024 * 1024) {
		this.buf = new Uint8Array(initialBytes);
		this.dv = new DataView(this.buf.buffer);
	}

	private ensure(extra: number): void {
		if (this.pos + extra <= this.buf.length) return;
		let nextLen = this.buf.length * 2;
		while (nextLen < this.pos + extra) nextLen *= 2;
		const next = new Uint8Array(nextLen);
		next.set(this.buf.subarray(0, this.pos));
		this.buf = next;
		this.dv = new DataView(this.buf.buffer);
	}

	u8(v: number): void {
		this.ensure(1);
		this.buf[this.pos++] = v & 0xff;
	}

	u16(v: number): void {
		this.ensure(2);
		this.dv.setUint16(this.pos, v, true);
		this.pos += 2;
	}

	u32(v: number): void {
		this.ensure(4);
		this.dv.setUint32(this.pos, v >>> 0, true);
		this.pos += 4;
	}

	i32(v: number): void {
		this.ensure(4);
		this.dv.setInt32(this.pos, v | 0, true);
		this.pos += 4;
	}

	f64(v: number): void {
		this.ensure(8);
		this.dv.setFloat64(this.pos, v, true);
		this.pos += 8;
	}

	i64(v: bigint): void {
		this.ensure(8);
		this.dv.setBigInt64(this.pos, v, true);
		this.pos += 8;
	}

	bytes(data: Uint8Array): void {
		this.ensure(data.length);
		this.buf.set(data, this.pos);
		this.pos += data.length;
	}

	finish(): Uint8Array {
		return this.buf.subarray(0, this.pos).slice();
	}
}

class BinReader {
	private readonly buf: Uint8Array;
	private readonly dv: DataView;
	pos = 0;

	constructor(data: Uint8Array) {
		this.buf = data;
		this.dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
	}

	u8(): number {
		return this.buf[this.pos++];
	}

	u16(): number {
		const v = this.dv.getUint16(this.pos, true);
		this.pos += 2;
		return v;
	}

	u32(): number {
		const v = this.dv.getUint32(this.pos, true);
		this.pos += 4;
		return v;
	}

	i32(): number {
		const v = this.dv.getInt32(this.pos, true);
		this.pos += 4;
		return v;
	}

	f64(): number {
		const v = this.dv.getFloat64(this.pos, true);
		this.pos += 8;
		return v;
	}

	i64(): bigint {
		const v = this.dv.getBigInt64(this.pos, true);
		this.pos += 8;
		return v;
	}

	bytesCopy(len: number): Uint8Array {
		const out = this.buf.slice(this.pos, this.pos + len);
		this.pos += len;
		return out;
	}

	bytesView(len: number): Uint8Array {
		const out = this.buf.subarray(this.pos, this.pos + len);
		this.pos += len;
		return out;
	}
}

export interface SnapshotExportOptions {
	rootObj: JObject;
	runLoopClass: string;
	runLoopMethod: string;
	runLoopDesc: string;
}

export interface SnapshotRestoreResult {
	rootObj: JObject;
	runLoopClass: string;
	runLoopMethod: string;
	runLoopDesc: string;
	objectCount: number;
	classCount: number;
	textureCount: number;
}

function isJObject(v: unknown): v is JObject {
	return Boolean(v && typeof v === 'object' && typeof (v as JObject).id === 'number' && (v as JObject).cls);
}

export function exportJvmSnapshot(vm: JavaVm, bridge: LwjglBridge, opts: SnapshotExportOptions): Uint8Array {
	const internals = vm.getSnapshotInternals();
	const glSnap = bridge.exportGlSnapshot();

	// 1. Collect all reachable JObjects
	const visited = new Map<number, JObject>();
	const objList: JObject[] = [];
	const enqueue = (v: unknown): void => {
		if (isJObject(v) && !visited.has(v.id)) {
			visited.set(v.id, v);
			objList.push(v);
		}
	};

	enqueue(opts.rootObj);
	enqueue(internals.currentThreadObj);
	for (const cls of vm.classes.values()) {
		if (cls.classObject) enqueue(cls.classObject);
		for (const v of cls.staticFields.values()) enqueue(v);
	}
	for (const v of vm.internedStrings.values()) enqueue(v);

	for (let i = 0; i < objList.length; i++) {
		const obj = objList[i];
		for (const v of obj.fields.values()) enqueue(v);
		if (obj.array && Array.isArray(obj.array)) {
			for (let j = 0; j < obj.array.length; j++) enqueue(obj.array[j]);
		}
		const nd = obj.nativeData as Record<string, unknown> | undefined;
		if (nd && typeof nd === 'object') {
			if (Array.isArray(nd.captured)) {
				for (const cap of nd.captured) enqueue(cap);
			}
			if ('spec' in nd) enqueue(nd.spec);
		}
	}

	// 2. Build deduplicated string table
	const strToIdx = new Map<string, number>();
	const strings: string[] = [];
	const internStr = (s: string): number => {
		let idx = strToIdx.get(s);
		if (idx === undefined) {
			idx = strings.length;
			strings.push(s);
			strToIdx.set(s, idx);
		}
		return idx;
	};

	const runLoopClsIdx = internStr(opts.runLoopClass);
	const runLoopMethodIdx = internStr(opts.runLoopMethod);
	const runLoopDescIdx = internStr(opts.runLoopDesc);
	const titleIdx = internStr(glSnap.title);

	// Pre-intern strings used in classes, objects, and metadata
	const classList = Array.from(vm.classes.values());
	for (const cls of classList) {
		internStr(cls.name);
		for (const k of cls.staticFields.keys()) internStr(k);
	}
	for (const s of vm.internedStrings.keys()) internStr(s);
	for (const entry of internals.fieldOffsetMap.values()) {
		internStr(entry.cls);
		internStr(entry.field);
	}

	// Pre-classify nativeData and intern its strings
	const objNdTags = new Uint8Array(objList.length);
	const objNdPayload: Array<unknown> = new Array(objList.length);
	for (let i = 0; i < objList.length; i++) {
		const obj = objList[i];
		internStr(obj.cls.name);
		for (const k of obj.fields.keys()) internStr(k);
		const nd = obj.nativeData;
		if (nd === undefined || nd === null) {
			objNdTags[i] = ND_NONE;
		} else if (typeof nd === 'string') {
			objNdTags[i] = ND_STRING;
			objNdPayload[i] = internStr(nd);
		} else if (typeof nd === 'object') {
			const rec = nd as Record<string, unknown>;
			if (obj.cls.name === 'java/lang/Class' && typeof rec.name === 'string') {
				objNdTags[i] = ND_CLASS;
				objNdPayload[i] = internStr(rec.name);
			} else if (obj.cls.name === 'java/lang/reflect/Field' && typeof rec.field === 'string') {
				objNdTags[i] = ND_FIELD;
				objNdPayload[i] = [
					internStr(String(rec.cls ?? '')),
					internStr(String(rec.field ?? '')),
					internStr(String(rec.name ?? '')),
					internStr(String(rec.descriptor ?? '')),
					rec.isStatic ? 1 : 0,
				];
			} else if (
				(obj.cls.name === 'java/lang/reflect/Method' || obj.cls.name === 'java/lang/reflect/Constructor') &&
				typeof rec.descriptor === 'string'
			) {
				objNdTags[i] = ND_METHOD;
				objNdPayload[i] = [
					internStr(String(rec.cls ?? '')),
					internStr(String(rec.name ?? '')),
					internStr(String(rec.descriptor ?? '')),
				];
			} else if (typeof rec.__lambdaInvoke === 'function' && typeof rec.implClass === 'string') {
				objNdTags[i] = ND_LAMBDA;
				objNdPayload[i] = [
					internStr(String(rec.samName ?? '')),
					Number(rec.implKind ?? 0) & 0xff,
					internStr(String(rec.implClass ?? '')),
					internStr(String(rec.implName ?? '')),
					internStr(String(rec.implDesc ?? '')),
					Array.isArray(rec.captured) ? (rec.captured as JValue[]) : [],
				];
			} else if (obj.cls.name === 'java/io/PrintStream') {
				objNdTags[i] = ND_PRINTSTREAM;
				objNdPayload[i] = rec.err ? 1 : 0;
			} else if (obj.cls.name === 'org/lwjgl/opengl/DisplayMode') {
				objNdTags[i] = ND_DISPLAYMODE;
				objNdPayload[i] = [
					Number(rec.width ?? 854) | 0,
					Number(rec.height ?? 480) | 0,
					Number(rec.bpp ?? 32) | 0,
					Number(rec.freq ?? 60) | 0,
				];
			} else if (obj.cls.name === 'java/security/PublicKey') {
				objNdTags[i] = ND_PUBKEY;
				objNdPayload[i] = rec.spec as JValue;
			} else {
				try {
					const json = JSON.stringify(rec);
					if (json !== undefined) {
						objNdTags[i] = ND_JSON;
						objNdPayload[i] = internStr(json);
					}
				} catch {
					objNdTags[i] = ND_NONE;
				}
			}
		}
	}

	// 3. Serialize binary stream
	const w = new BinWriter(32 * 1024 * 1024);
	w.bytes(textEncoder.encode(SNAP_MAGIC));
	w.u32(SNAP_VERSION);
	w.u32(internals.nextObjectId);
	w.u32(internals.nextUnsafeAddr);
	w.u32(internals.nextFieldOffset);
	w.u32(internals.currentThreadObj?.id ?? 0);
	w.u32(opts.rootObj.id);
	w.u32(runLoopClsIdx);
	w.u32(runLoopMethodIdx);
	w.u32(runLoopDescIdx);

	const writeVal = (v: JValue): void => {
		if (v === null) {
			w.u8(VAL_NULL);
		} else if (v === undefined) {
			w.u8(VAL_UNDEF);
		} else if (typeof v === 'number') {
			if ((v | 0) === v && !Object.is(v, -0)) {
				w.u8(VAL_INT32);
				w.i32(v);
			} else {
				w.u8(VAL_FLOAT64);
				w.f64(v);
			}
		} else if (typeof v === 'bigint') {
			w.u8(VAL_BIGINT);
			w.i64(v);
		} else if (isJObject(v)) {
			w.u8(VAL_OBJ);
			w.u32(v.id);
		} else {
			w.u8(VAL_NULL);
		}
	};

	// String table
	w.u32(strings.length);
	for (let i = 0; i < strings.length; i++) {
		const b = textEncoder.encode(strings[i]);
		w.u32(b.length);
		w.bytes(b);
	}

	// Classes
	w.u32(classList.length);
	for (const cls of classList) {
		w.u32(strToIdx.get(cls.name)!);
		w.u8(cls.initialized ? 1 : 0);
		w.u32(cls.classObject?.id ?? 0);
		w.u32(cls.staticFields.size);
		for (const [k, v] of cls.staticFields) {
			w.u32(strToIdx.get(k)!);
			writeVal(v);
		}
	}

	// Interned strings
	w.u32(vm.internedStrings.size);
	for (const [s, obj] of vm.internedStrings) {
		w.u32(strToIdx.get(s)!);
		w.u32(obj.id);
	}

	// Field offsets
	w.u32(internals.fieldOffsetMap.size);
	for (const [off, entry] of internals.fieldOffsetMap) {
		w.u32(off);
		w.u32(strToIdx.get(entry.cls)!);
		w.u32(strToIdx.get(entry.field)!);
		w.u8(entry.isStatic ? 1 : 0);
	}

	// Unsafe heap
	w.u32(internals.unsafeHeap.size);
	for (const [addr, bytes] of internals.unsafeHeap) {
		w.u32(addr);
		w.u32(bytes.length);
		w.bytes(bytes);
	}

	// Objects
	w.u32(objList.length);
	for (let i = 0; i < objList.length; i++) {
		const obj = objList[i];
		const ndTag = objNdTags[i];
		const flags = (obj.fields.size > 0 ? 1 : 0) | (obj.array !== undefined ? 2 : 0) | (ndTag !== ND_NONE ? 4 : 0);
		w.u32(obj.id);
		w.u32(strToIdx.get(obj.cls.name)!);
		w.u8(flags);

		if (obj.fields.size > 0) {
			w.u16(obj.fields.size);
			for (const [k, v] of obj.fields) {
				w.u32(strToIdx.get(k)!);
				writeVal(v);
			}
		}

		if (obj.array !== undefined) {
			const arr = obj.array;
			if (Array.isArray(arr)) {
				w.u8(ARR_OBJ);
				w.u32(arr.length);
				for (let j = 0; j < arr.length; j++) writeVal(arr[j]);
			} else {
				let tag = ARR_I8;
				if (arr instanceof Uint16Array) tag = ARR_U16;
				else if (arr instanceof Int16Array) tag = ARR_I16;
				else if (arr instanceof Int32Array) tag = ARR_I32;
				else if (arr instanceof Float32Array) tag = ARR_F32;
				else if (arr instanceof Float64Array) tag = ARR_F64;
				else if (arr instanceof BigInt64Array) tag = ARR_I64;
				w.u8(tag);
				const raw = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
				w.u32(raw.length);
				w.bytes(raw);
			}
		}

		if (ndTag !== ND_NONE) {
			w.u8(ndTag);
			const p = objNdPayload[i];
			if (ndTag === ND_STRING || ndTag === ND_CLASS || ndTag === ND_JSON) {
				w.u32(p as number);
			} else if (ndTag === ND_FIELD) {
				const arr = p as [number, number, number, number, number];
				w.u32(arr[0]);
				w.u32(arr[1]);
				w.u32(arr[2]);
				w.u32(arr[3]);
				w.u8(arr[4]);
			} else if (ndTag === ND_METHOD) {
				const arr = p as [number, number, number];
				w.u32(arr[0]);
				w.u32(arr[1]);
				w.u32(arr[2]);
			} else if (ndTag === ND_LAMBDA) {
				const arr = p as [number, number, number, number, number, JValue[]];
				w.u32(arr[0]);
				w.u8(arr[1]);
				w.u32(arr[2]);
				w.u32(arr[3]);
				w.u32(arr[4]);
				w.u8(arr[5].length);
				for (const cap of arr[5]) writeVal(cap);
			} else if (ndTag === ND_PRINTSTREAM) {
				w.u8(p as number);
			} else if (ndTag === ND_DISPLAYMODE) {
				const arr = p as [number, number, number, number];
				w.i32(arr[0]);
				w.i32(arr[1]);
				w.i32(arr[2]);
				w.i32(arr[3]);
			} else if (ndTag === ND_PUBKEY) {
				writeVal(p as JValue);
			}
		}
	}

	// GL snapshot
	w.u32(glSnap.nextId);
	w.u32(glSnap.width);
	w.u32(glSnap.height);
	w.u32(titleIdx);
	w.u16(glSnap.caps.length);
	for (const [cap, enabled] of glSnap.caps) {
		w.u32(cap);
		w.u8(enabled ? 1 : 0);
	}
	w.u8(glSnap.tex2DEnabled[0] ? 1 : 0);
	w.u8(glSnap.tex2DEnabled[1] ? 1 : 0);
	w.u32(glSnap.boundTextures[0]);
	w.u32(glSnap.boundTextures[1]);
	w.u32(glSnap.activeTextureUnit);
	for (let i = 0; i < 4; i++) w.u32(glSnap.blendState[i]);
	w.u32(glSnap.depthFunc);
	w.u8(glSnap.depthMask ? 1 : 0);
	w.u32(glSnap.cullFace);
	w.u32(glSnap.alphaFunc);
	w.f64(glSnap.alphaRef);
	for (let i = 0; i < 4; i++) w.f64(glSnap.clearColor[i]);
	for (let i = 0; i < 4; i++) w.u8(glSnap.colorMask[i] ? 1 : 0);
	for (let i = 0; i < 4; i++) w.f64(glSnap.curColor[i]);
	w.u32(glSnap.matrixMode);
	w.bytes(new Uint8Array(glSnap.projectionTop.buffer, glSnap.projectionTop.byteOffset, 64));
	w.bytes(new Uint8Array(glSnap.modelviewTop.buffer, glSnap.modelviewTop.byteOffset, 64));

	w.u32(glSnap.textures.length);
	for (const t of glSnap.textures) {
		w.u32(t.id);
		w.u16(t.params.length);
		for (const [k, v] of t.params) {
			w.u32(k);
			w.i32(v);
		}
		w.u16(t.levels.length);
		for (const lv of t.levels) {
			w.u16(lv.level);
			w.u32(lv.width);
			w.u32(lv.height);
			if (lv.rgba) {
				w.u8(1);
				w.u32(lv.rgba.length);
				w.bytes(lv.rgba);
			} else {
				w.u8(0);
			}
		}
	}

	w.u32(glSnap.renderbuffers.length);
	for (const rb of glSnap.renderbuffers) {
		w.u32(rb.id);
		w.u32(rb.internalFormat);
		w.u32(rb.width);
		w.u32(rb.height);
	}

	w.u32(glSnap.framebuffers.length);
	for (const fb of glSnap.framebuffers) {
		w.u32(fb.id);
		w.u16(fb.texAttachments.length);
		for (const [att, texId, lv] of fb.texAttachments) {
			w.u32(att);
			w.u32(texId);
			w.u16(lv);
		}
		w.u16(fb.rbAttachments.length);
		for (const [att, rbId] of fb.rbAttachments) {
			w.u32(att);
			w.u32(rbId);
		}
	}

	w.u32(glSnap.buffers.length);
	for (const [id, bytes] of glSnap.buffers) {
		w.u32(id);
		w.u32(bytes.length);
		w.bytes(bytes);
	}

	w.u32(glSnap.displayLists.length);
	for (const [id, chunks] of glSnap.displayLists) {
		w.u32(id);
		w.u32(chunks.length);
		for (const ch of chunks) {
			w.u32(ch.mode);
			const raw = new Uint8Array(ch.data.buffer, ch.data.byteOffset, ch.data.byteLength);
			w.u32(raw.length);
			w.bytes(raw);
		}
	}

	return w.finish();
}

export function importJvmSnapshot(vm: JavaVm, bridge: LwjglBridge, data: Uint8Array): SnapshotRestoreResult {
	const r = new BinReader(data);
	const magic = textDecoder.decode(r.bytesView(8));
	if (magic !== SNAP_MAGIC) {
		throw new Error(`Invalid JVM snapshot magic: ${magic}`);
	}
	const version = r.u32();
	if (version !== SNAP_VERSION) {
		throw new Error(`Unsupported JVM snapshot version: ${version}`);
	}

	const nextObjectId = r.u32();
	const nextUnsafeAddr = r.u32();
	const nextFieldOffset = r.u32();
	const currentThreadObjId = r.u32();
	const rootObjId = r.u32();
	const runLoopClsIdx = r.u32();
	const runLoopMethodIdx = r.u32();
	const runLoopDescIdx = r.u32();

	// String table
	const strCount = r.u32();
	const strings: string[] = new Array(strCount);
	for (let i = 0; i < strCount; i++) {
		const len = r.u32();
		strings[i] = textDecoder.decode(r.bytesView(len));
	}

	// Read class descriptors (statics resolved after objects are allocated)
	const classCount = r.u32();
	const classDescs: Array<{
		cls: RuntimeClass;
		initialized: boolean;
		classObjId: number;
		statics: Array<[string, number, unknown]>;
	}> = new Array(classCount);

	const readRawVal = (): [number, unknown] => {
		const tag = r.u8();
		if (tag === VAL_NULL) return [tag, null];
		if (tag === VAL_UNDEF) return [tag, undefined];
		if (tag === VAL_INT32) return [tag, r.i32()];
		if (tag === VAL_FLOAT64) return [tag, r.f64()];
		if (tag === VAL_BIGINT) return [tag, r.i64()];
		if (tag === VAL_OBJ) return [tag, r.u32()];
		return [VAL_NULL, null];
	};

	for (let i = 0; i < classCount; i++) {
		const name = strings[r.u32()];
		const initialized = r.u8() !== 0;
		const classObjId = r.u32();
		const staticCount = r.u32();
		const statics: Array<[string, number, unknown]> = new Array(staticCount);
		for (let j = 0; j < staticCount; j++) {
			const k = strings[r.u32()];
			const [tag, val] = readRawVal();
			statics[j] = [k, tag, val];
		}
		const cls = vm.loadClass(name);
		classDescs[i] = { cls, initialized, classObjId, statics };
	}

	// Interned strings
	const internCount = r.u32();
	const internEntries: Array<[string, number]> = new Array(internCount);
	for (let i = 0; i < internCount; i++) {
		internEntries[i] = [strings[r.u32()], r.u32()];
	}

	// Field offsets
	const fieldOffCount = r.u32();
	const fieldOffsetEntries: Array<[number, { cls: string; field: string; isStatic?: boolean }]> = new Array(
		fieldOffCount
	);
	for (let i = 0; i < fieldOffCount; i++) {
		const off = r.u32();
		const cls = strings[r.u32()];
		const field = strings[r.u32()];
		const isStatic = r.u8() !== 0;
		fieldOffsetEntries[i] = [off, { cls, field, isStatic }];
	}

	// Unsafe heap
	const unsafeCount = r.u32();
	const unsafeHeap: Array<[number, Uint8Array]> = new Array(unsafeCount);
	for (let i = 0; i < unsafeCount; i++) {
		const addr = r.u32();
		const len = r.u32();
		unsafeHeap[i] = [addr, r.bytesCopy(len)];
	}

	// Objects (pass 1: allocate shells & typed arrays, defer object-ref patching)
	const objCount = r.u32();
	const objById = new Map<number, JObject>();
	const deferredFieldPatches: Array<{ obj: JObject; key: string; refId: number }> = [];
	const deferredArrayPatches: Array<{ arr: JValue[]; idx: number; refId: number }> = [];
	const deferredLambdas: Array<{
		obj: JObject;
		samName: string;
		implKind: number;
		implClass: string;
		implName: string;
		implDesc: string;
		rawCaps: Array<[number, unknown]>;
	}> = [];
	const deferredPubKeys: Array<{ obj: JObject; rawSpec: [number, unknown] }> = [];

	for (let i = 0; i < objCount; i++) {
		const id = r.u32();
		const clsName = strings[r.u32()];
		const flags = r.u8();
		const cls = vm.loadClass(clsName);
		const fields = new Map<string, JValue>();
		const obj: JObject = { id, cls, fields };
		objById.set(id, obj);

		if (flags & 1) {
			const fCount = r.u16();
			for (let j = 0; j < fCount; j++) {
				const k = strings[r.u32()];
				const [tag, val] = readRawVal();
				if (tag === VAL_OBJ) {
					deferredFieldPatches.push({ obj, key: k, refId: val as number });
				} else {
					fields.set(k, val as JValue);
				}
			}
		}

		if (flags & 2) {
			const arrTag = r.u8();
			if (arrTag === ARR_OBJ) {
				const len = r.u32();
				const arr: JValue[] = new Array(len);
				for (let j = 0; j < len; j++) {
					const [tag, val] = readRawVal();
					if (tag === VAL_OBJ) {
						arr[j] = null;
						deferredArrayPatches.push({ arr, idx: j, refId: val as number });
					} else {
						arr[j] = val as JValue;
					}
				}
				obj.array = arr;
			} else {
				const byteLen = r.u32();
				const raw = r.bytesCopy(byteLen);
				let storage: JArrayStorage;
				if (arrTag === ARR_I8) storage = new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
				else if (arrTag === ARR_U16) storage = new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
				else if (arrTag === ARR_I16) storage = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
				else if (arrTag === ARR_I32) storage = new Int32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2);
				else if (arrTag === ARR_F32) storage = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2);
				else if (arrTag === ARR_F64) storage = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength >> 3);
				else storage = new BigInt64Array(raw.buffer, raw.byteOffset, raw.byteLength >> 3);
				obj.array = storage;
			}
		}

		if (flags & 4) {
			const ndTag = r.u8();
			if (ndTag === ND_STRING) {
				obj.nativeData = strings[r.u32()];
			} else if (ndTag === ND_CLASS) {
				obj.nativeData = vm.loadClass(strings[r.u32()]);
			} else if (ndTag === ND_FIELD) {
				obj.nativeData = {
					cls: strings[r.u32()],
					field: strings[r.u32()],
					name: strings[r.u32()],
					descriptor: strings[r.u32()],
					isStatic: r.u8() !== 0,
				};
			} else if (ndTag === ND_METHOD) {
				obj.nativeData = {
					cls: strings[r.u32()],
					name: strings[r.u32()],
					descriptor: strings[r.u32()],
				};
			} else if (ndTag === ND_LAMBDA) {
				const samName = strings[r.u32()];
				const implKind = r.u8();
				const implClass = strings[r.u32()];
				const implName = strings[r.u32()];
				const implDesc = strings[r.u32()];
				const capLen = r.u8();
				const rawCaps: Array<[number, unknown]> = new Array(capLen);
				for (let j = 0; j < capLen; j++) rawCaps[j] = readRawVal();
				deferredLambdas.push({ obj, samName, implKind, implClass, implName, implDesc, rawCaps });
			} else if (ndTag === ND_PRINTSTREAM) {
				obj.nativeData = { err: r.u8() !== 0 };
			} else if (ndTag === ND_DISPLAYMODE) {
				obj.nativeData = { width: r.i32(), height: r.i32(), bpp: r.i32(), freq: r.i32() };
			} else if (ndTag === ND_PUBKEY) {
				deferredPubKeys.push({ obj, rawSpec: readRawVal() });
			} else if (ndTag === ND_JSON) {
				obj.nativeData = JSON.parse(strings[r.u32()]);
			}
		}
	}

	// Pass 2: resolve object references
	const resolveVal = (tag: number, val: unknown): JValue =>
		tag === VAL_OBJ ? (objById.get(val as number) ?? null) : (val as JValue);

	for (let i = 0; i < deferredFieldPatches.length; i++) {
		const p = deferredFieldPatches[i];
		p.obj.fields.set(p.key, objById.get(p.refId) ?? null);
	}
	for (let i = 0; i < deferredArrayPatches.length; i++) {
		const p = deferredArrayPatches[i];
		p.arr[p.idx] = objById.get(p.refId) ?? null;
	}
	for (const l of deferredLambdas) {
		const captured = l.rawCaps.map(([tag, val]) => resolveVal(tag, val));
		l.obj.nativeData = vm.createLambdaNativeData(
			l.samName,
			l.implKind,
			l.implClass,
			l.implName,
			l.implDesc,
			captured
		);
	}
	for (const pk of deferredPubKeys) {
		pk.obj.nativeData = { spec: resolveVal(pk.rawSpec[0], pk.rawSpec[1]) };
	}

	for (const cd of classDescs) {
		cd.cls.initialized = cd.initialized;
		cd.cls.initializing = false;
		cd.cls.classObject = cd.classObjId > 0 ? (objById.get(cd.classObjId) ?? null) : null;
		cd.cls.staticFields.clear();
		for (const [k, tag, val] of cd.statics) {
			cd.cls.staticFields.set(k, resolveVal(tag, val));
		}
	}

	vm.internedStrings.clear();
	for (const [s, id] of internEntries) {
		const o = objById.get(id);
		if (o) vm.internedStrings.set(s, o);
	}

	vm.restoreSnapshotInternals({
		nextObjectId,
		nextUnsafeAddr,
		unsafeHeap,
		fieldOffsetEntries,
		nextFieldOffset,
		currentThreadObj: currentThreadObjId > 0 ? (objById.get(currentThreadObjId) ?? null) : null,
	});

	// Read & import GL snapshot
	const glNextId = r.u32();
	const glWidth = r.u32();
	const glHeight = r.u32();
	const glTitle = strings[r.u32()];
	const capCount = r.u16();
	const glCaps: Array<[number, boolean]> = new Array(capCount);
	for (let i = 0; i < capCount; i++) glCaps[i] = [r.u32(), r.u8() !== 0];
	const tex2DEnabled: [boolean, boolean] = [r.u8() !== 0, r.u8() !== 0];
	const boundTextures: [number, number] = [r.u32(), r.u32()];
	const activeTextureUnit = r.u32();
	const blendState: [number, number, number, number] = [r.u32(), r.u32(), r.u32(), r.u32()];
	const depthFunc = r.u32();
	const depthMask = r.u8() !== 0;
	const cullFace = r.u32();
	const alphaFunc = r.u32();
	const alphaRef = r.f64();
	const clearColor: [number, number, number, number] = [r.f64(), r.f64(), r.f64(), r.f64()];
	const colorMask: [boolean, boolean, boolean, boolean] = [r.u8() !== 0, r.u8() !== 0, r.u8() !== 0, r.u8() !== 0];
	const curColor: [number, number, number, number] = [r.f64(), r.f64(), r.f64(), r.f64()];
	const matrixMode = r.u32();
	const projBytes = r.bytesCopy(64);
	const mvBytes = r.bytesCopy(64);
	const projectionTop = new Float32Array(projBytes.buffer, projBytes.byteOffset, 16);
	const modelviewTop = new Float32Array(mvBytes.buffer, mvBytes.byteOffset, 16);

	const texCount = r.u32();
	const textures: GlTextureSnapshot[] = new Array(texCount);
	for (let i = 0; i < texCount; i++) {
		const id = r.u32();
		const pCount = r.u16();
		const params: Array<[number, number]> = new Array(pCount);
		for (let j = 0; j < pCount; j++) params[j] = [r.u32(), r.i32()];
		const lCount = r.u16();
		const levels: GlTextureLevelSnapshot[] = new Array(lCount);
		for (let j = 0; j < lCount; j++) {
			const level = r.u16();
			const width = r.u32();
			const height = r.u32();
			const hasPixels = r.u8() !== 0;
			const rgba = hasPixels ? r.bytesCopy(r.u32()) : null;
			levels[j] = { level, width, height, rgba };
		}
		textures[i] = { id, params, levels };
	}

	const rbCount = r.u32();
	const renderbuffers: GlRenderbufferSnapshot[] = new Array(rbCount);
	for (let i = 0; i < rbCount; i++) {
		renderbuffers[i] = { id: r.u32(), internalFormat: r.u32(), width: r.u32(), height: r.u32() };
	}

	const fbCount = r.u32();
	const framebuffers: GlFramebufferSnapshot[] = new Array(fbCount);
	for (let i = 0; i < fbCount; i++) {
		const id = r.u32();
		const tCount = r.u16();
		const texAttachments: Array<[number, number, number]> = new Array(tCount);
		for (let j = 0; j < tCount; j++) texAttachments[j] = [r.u32(), r.u32(), r.u16()];
		const rCount = r.u16();
		const rbAttachments: Array<[number, number]> = new Array(rCount);
		for (let j = 0; j < rCount; j++) rbAttachments[j] = [r.u32(), r.u32()];
		framebuffers[i] = { id, texAttachments, rbAttachments };
	}

	const bufCount = r.u32();
	const buffers: Array<[number, Uint8Array]> = new Array(bufCount);
	for (let i = 0; i < bufCount; i++) {
		buffers[i] = [r.u32(), r.bytesCopy(r.u32())];
	}

	const dlCount = r.u32();
	const displayLists: Array<[number, Array<{ mode: number; data: Float32Array }>]> = new Array(dlCount);
	for (let i = 0; i < dlCount; i++) {
		const id = r.u32();
		const cCount = r.u32();
		const chunks: Array<{ mode: number; data: Float32Array }> = new Array(cCount);
		for (let j = 0; j < cCount; j++) {
			const mode = r.u32();
			const raw = r.bytesCopy(r.u32());
			chunks[j] = { mode, data: new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2) };
		}
		displayLists[i] = [id, chunks];
	}

	const glSnap: LwjglSnapshot = {
		nextId: glNextId,
		width: glWidth,
		height: glHeight,
		title: glTitle,
		caps: glCaps,
		tex2DEnabled,
		boundTextures,
		activeTextureUnit,
		blendState,
		depthFunc,
		depthMask,
		cullFace,
		alphaFunc,
		alphaRef,
		clearColor,
		colorMask,
		curColor,
		matrixMode,
		projectionTop,
		modelviewTop,
		textures,
		renderbuffers,
		framebuffers,
		buffers,
		displayLists,
	};
	bridge.importGlSnapshot(glSnap);

	const rootObj = objById.get(rootObjId);
	if (!rootObj) {
		throw new Error(`Snapshot missing root object #${rootObjId}`);
	}

	return {
		rootObj,
		runLoopClass: strings[runLoopClsIdx],
		runLoopMethod: strings[runLoopMethodIdx],
		runLoopDesc: strings[runLoopDescIdx],
		objectCount: objCount,
		classCount,
		textureCount: texCount,
	};
}
