// Core WinRT / COM runtime for vibeDOS UWP support.
// Implements:
//   - HSTRING lifecycle in GuestMemory (heap-allocated + fast-pass references,
//     ref counting, comparison, concat, substring, trim, preallocated buffers)
//   - Real IUnknown + IInspectable COM vtable factory in GuestMemory
//   - WinRT activation & error plumbing (RoInitialize, RoGetActivationFactory,
//     RoActivateInstance, RoRegisterActivationFactories, RoGetParameterizedTypeInstanceIID,
//     RoGetMetaDataFile, RoOriginateError/W, RoTransformError, RestrictedErrorInfo)

import type { X86Cpu } from '../x86hle/cpu';
import type { GuestMemory } from '../x86hle/memory';
import type { HleImportRegistry } from '../x86hle/peLoader';

// Standard WinRT / COM HRESULT constants
export const S_OK = 0x0000_0000;
export const S_FALSE = 0x0000_0001;
export const E_NOTIMPL = 0x8000_4001;
export const E_NOINTERFACE = 0x8000_4002;
export const E_POINTER = 0x8000_4003;
export const E_ABORT = 0x8000_4004;
export const E_FAIL = 0x8000_4005;
export const E_ACCESSDENIED = 0x8007_0005;
export const E_OUTOFMEMORY = 0x8007_000e;
export const E_INVALIDARG = 0x8007_0057;
export const E_BOUNDS = 0x8000_000b;
export const E_CHANGED_STATE = 0x8000_000c;
export const E_ILLEGAL_METHOD_CALL = 0x8000_000e;
export const RO_E_METADATA_NAME_NOT_FOUND = 0x8000_000f;
export const RO_E_CLOSED = 0x8000_0013;
export const CO_E_NOTINITIALIZED = 0x8004_01f0;
export const REGDB_E_CLASSNOTREG = 0x8004_0154;
export const CLASS_E_CLASSNOTAVAILABLE = 0x8004_0111;
export const RPC_E_CHANGED_MODE = 0x8001_0106;
export const MEM_E_INVALID_POINTER = 0x8008_0005;

export const RO_INIT_SINGLETHREADED = 0;
export const RO_INIT_MULTITHREADED = 1;

export const TrustLevel = {
	BaseTrust: 0,
	PartialTrust: 1,
	FullTrust: 2,
} as const;
export type TrustLevel = (typeof TrustLevel)[keyof typeof TrustLevel];

export type UwpReadArgFn = (cpu: X86Cpu, index: number) => number;
export type UwpReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;

// Well-known COM / WinRT interface IIDs (canonical uppercase dashed format)
export const IID_IUnknown = '00000000-0000-0000-C000-000000000046';
export const IID_IInspectable = 'AF86E2E0-B12D-4C6A-9C5A-D7AA65101E90';
export const IID_IActivationFactory = '00000035-0000-0000-C000-000000000046';
export const IID_IAgileObject = '94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90';
export const IID_IMarshal = '00000003-0000-0000-C000-000000000046';
export const IID_IWeakReferenceSource = '00000038-0000-0000-C000-000000000046';
export const IID_IRestrictedErrorInfo = '82BA7092-4C88-427D-A7BC-16DD93FEB67E';
export const IID_IPropertyValue = '4BD682DD-7554-40E9-9A9B-82654EDE7E62';

// Standard GUID binary layout (16 bytes): Data1(u32 LE), Data2(u16 LE), Data3(u16 LE), Data4(8 bytes BE)
export function parseGuid(text: string): Uint8Array | null {
	const cleaned = text.trim().replace(/^\{/, '').replace(/\}$/, '');
	const m = /^([0-9a-fA-F]{8})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{12})$/.exec(cleaned);
	if (!m) return null;
	const out = new Uint8Array(16);
	const view = new DataView(out.buffer);
	view.setUint32(0, parseInt(m[1], 16) >>> 0, true);
	view.setUint16(4, parseInt(m[2], 16) & 0xffff, true);
	view.setUint16(6, parseInt(m[3], 16) & 0xffff, true);
	const tail = m[4] + m[5];
	for (let i = 0; i < 8; i++) {
		out[8 + i] = parseInt(tail.slice(i * 2, i * 2 + 2), 16) & 0xff;
	}
	return out;
}

export function formatGuid(bytes: Uint8Array): string {
	const view = new DataView(bytes.buffer, bytes.byteOffset, 16);
	const d1 = view.getUint32(0, true).toString(16).padStart(8, '0');
	const d2 = view.getUint16(4, true).toString(16).padStart(4, '0');
	const d3 = view.getUint16(6, true).toString(16).padStart(4, '0');
	let d4a = '';
	let d4b = '';
	for (let i = 0; i < 2; i++) d4a += bytes[8 + i].toString(16).padStart(2, '0');
	for (let i = 2; i < 8; i++) d4b += bytes[8 + i].toString(16).padStart(2, '0');
	return `${d1}-${d2}-${d3}-${d4a}-${d4b}`.toUpperCase();
}

export function readGuid(mem: GuestMemory, ptr: number): string {
	if (!ptr) return IID_IUnknown;
	const bytes = mem.readBytes(ptr >>> 0, 16);
	return formatGuid(bytes);
}

export function writeGuid(mem: GuestMemory, ptr: number, guid: string): boolean {
	if (!ptr) return false;
	const bytes = parseGuid(guid);
	if (!bytes) return false;
	mem.writeBytes(ptr >>> 0, bytes);
	return true;
}

export function normalizeGuid(guid: string): string {
	const parsed = parseGuid(guid);
	return parsed ? formatGuid(parsed) : guid.trim().replace(/^\{|\}$/g, '').toUpperCase();
}

export function guidsEqual(a: string, b: string): boolean {
	return normalizeGuid(a) === normalizeGuid(b);
}

// Deterministic RFC-style UUID v5-like derivation for RoGetParameterizedTypeInstanceIID
export function computeDeterministicGuid(seed: string): string {
	// Two independent 64-bit FNV-1a passes produce 128 well-distributed bits.
	const fnv64 = (input: string, basis: bigint): bigint => {
		let h = basis;
		const prime = 0x00000100000001b3n;
		const mask = 0xffffffffffffffffn;
		for (let i = 0; i < input.length; i++) {
			h ^= BigInt(input.charCodeAt(i) & 0xffff);
			h = (h * prime) & mask;
		}
		return h;
	};
	const hi = fnv64('winrt-piid-hi:' + seed, 0xcbf29ce484222325n);
	const lo = fnv64('winrt-piid-lo:' + seed, 0x84222325cbf29ce4n);
	const bytes = new Uint8Array(16);
	const view = new DataView(bytes.buffer);
	view.setBigUint64(0, hi, true);
	view.setBigUint64(8, lo, false);
	// Version 5 + RFC 4122 variant bits
	bytes[7] = (bytes[7] & 0x0f) | 0x50;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	return formatGuid(bytes);
}

// Read a UTF-16LE string of exact length (preserving embedded NULs if present).
export function readUtf16Exact(mem: GuestMemory, ptr: number, length: number): string {
	if (!ptr || length <= 0) return '';
	let out = '';
	const base = ptr >>> 0;
	for (let i = 0; i < length; i++) {
		out += String.fromCharCode(mem.readU16((base + i * 2) >>> 0));
	}
	return out;
}

export function writeUtf16Exact(mem: GuestMemory, ptr: number, text: string): void {
	const base = ptr >>> 0;
	for (let i = 0; i < text.length; i++) {
		mem.writeU16((base + i * 2) >>> 0, text.charCodeAt(i));
	}
	mem.writeU16((base + text.length * 2) >>> 0, 0);
}

// ============================================================================
// HSTRING Table (WinRT immutable UTF-16LE string handles in GuestMemory)
// ============================================================================

interface HStringRecord {
	handle: number;
	text: string;
	bufPtr: number;
	length: number;
	refCount: number;
	isFastPass: boolean;
	promotedFromBuffer: boolean;
}

interface HStringBufferRecord {
	handle: number;
	bufPtr: number;
	length: number;
	promoted: boolean;
	deleted: boolean;
}

const HSTRING_FLAGS_REFERENCE = 0x0000_0001;

export class HStringTable {
	private readonly strings = new Map<number, HStringRecord>();
	private readonly buffers = new Map<number, HStringBufferRecord>();
	private nextBufferHandle = 0x5100_0001;
	private emptyBufPtr = 0;

	private ensureEmptyBuf(mem: GuestMemory): number {
		if (!this.emptyBufPtr) {
			this.emptyBufPtr = mem.heapAlloc(4, true);
			mem.writeU16(this.emptyBufPtr, 0);
		}
		return this.emptyBufPtr;
	}

	private allocHeapHString(mem: GuestMemory, text: string): number {
		if (text.length === 0) {
			// Per WinRT specification, the empty string is represented by NULL (0).
			return 0;
		}
		// Layout in GuestMemory: [flags(4), length(4), refCount(4), bufPtr(4), utf16 data...]
		const headerSize = 16;
		const byteLen = (text.length + 1) * 2;
		const handle = mem.heapAlloc(headerSize + byteLen, true);
		const bufPtr = (handle + headerSize) >>> 0;
		mem.writeU32(handle, 0);
		mem.writeU32(handle + 4, text.length >>> 0);
		mem.writeU32(handle + 8, 1);
		mem.writeU32(handle + 12, bufPtr);
		writeUtf16Exact(mem, bufPtr, text);
		this.strings.set(handle, {
			handle,
			text,
			bufPtr,
			length: text.length,
			refCount: 1,
			isFastPass: false,
			promotedFromBuffer: false,
		});
		return handle;
	}

	createFromJs(mem: GuestMemory, text: string): number {
		return this.allocHeapHString(mem, text);
	}

	readJs(hstring: number, mem?: GuestMemory): string {
		const h = hstring >>> 0;
		if (h === 0) return '';
		const rec = this.strings.get(h);
		if (rec) return rec.text;
		// C++/WinRT constructs fast-pass HSTRING_HEADER structs inline on the stack
		// without calling WindowsCreateStringReference: { flags(u32), len(u32), pad(8), ptr(u32) }.
		if (mem && h >= 0x1000 && h + 20 <= mem.byteLength) {
			const flags = mem.readU32(h);
			const len = mem.readU32((h + 4) >>> 0);
			const strPtr = mem.readU32((h + 16) >>> 0);
			if ((flags & 1) !== 0 && len > 0 && len < 65536 && strPtr >= 0x1000 && strPtr + len * 2 <= mem.byteLength) {
				return readUtf16Exact(mem, strPtr, len);
			}
		}
		return '';
	}

	has(hstring: number): boolean {
		const h = hstring >>> 0;
		return h === 0 || this.strings.has(h);
	}

	getRefCount(hstring: number): number {
		const h = hstring >>> 0;
		if (h === 0) return 0;
		return this.strings.get(h)?.refCount ?? 0;
	}

	windowsCreateString(mem: GuestMemory, sourcePtr: number, length: number, outHStringPtr: number): number {
		if (!outHStringPtr) return E_INVALIDARG;
		if (length === 0) {
			mem.writeU32(outHStringPtr, 0);
			return S_OK;
		}
		if (!sourcePtr) return E_POINTER;
		const text = readUtf16Exact(mem, sourcePtr, length >>> 0);
		const handle = this.allocHeapHString(mem, text);
		mem.writeU32(outHStringPtr, handle);
		return S_OK;
	}

	windowsCreateStringReference(
		mem: GuestMemory,
		sourcePtr: number,
		length: number,
		headerPtr: number,
		outHStringPtr: number,
	): number {
		if (!headerPtr || !outHStringPtr) return E_INVALIDARG;
		const len = length >>> 0;
		if (len === 0) {
			mem.writeU32(outHStringPtr, 0);
			return S_OK;
		}
		if (!sourcePtr) return E_POINTER;
		// Per WinRT spec, sourcePtr[length] must be NUL-terminated.
		if (mem.readU16((sourcePtr + len * 2) >>> 0) !== 0) {
			return E_INVALIDARG;
		}
		const text = readUtf16Exact(mem, sourcePtr, len);
		const handle = headerPtr >>> 0;
		// Populate caller-provided HSTRING_HEADER (20 bytes on x86)
		mem.writeU32(handle, HSTRING_FLAGS_REFERENCE);
		mem.writeU32(handle + 4, len);
		mem.writeU32(handle + 8, 1);
		mem.writeU32(handle + 12, sourcePtr >>> 0);
		this.strings.set(handle, {
			handle,
			text,
			bufPtr: sourcePtr >>> 0,
			length: len,
			refCount: 1,
			isFastPass: true,
			promotedFromBuffer: false,
		});
		mem.writeU32(outHStringPtr, handle);
		return S_OK;
	}

	windowsDeleteString(mem: GuestMemory, hstring: number): number {
		const h = hstring >>> 0;
		if (h === 0) return S_OK;
		const rec = this.strings.get(h);
		if (!rec) return S_OK;
		if (rec.isFastPass) {
			// Fast-pass references are owned by the caller's stack header; no heap free.
			this.strings.delete(h);
			return S_OK;
		}
		rec.refCount--;
		if (rec.refCount <= 0) {
			this.strings.delete(h);
			mem.heapFree(h);
		} else {
			mem.writeU32(h + 8, rec.refCount >>> 0);
		}
		return S_OK;
	}

	windowsDuplicateString(mem: GuestMemory, hstring: number, outNewPtr: number): number {
		if (!outNewPtr) return E_INVALIDARG;
		const h = hstring >>> 0;
		if (h === 0) {
			mem.writeU32(outNewPtr, 0);
			return S_OK;
		}
		const rec = this.strings.get(h);
		if (!rec) {
			mem.writeU32(outNewPtr, 0);
			return E_INVALIDARG;
		}
		if (rec.isFastPass) {
			// Duplicating a fast-pass HSTRING copies it to a heap-allocated HSTRING.
			const copy = this.allocHeapHString(mem, rec.text);
			mem.writeU32(outNewPtr, copy);
			return S_OK;
		}
		rec.refCount++;
		mem.writeU32(h + 8, rec.refCount >>> 0);
		mem.writeU32(outNewPtr, h);
		return S_OK;
	}

	windowsGetStringRawBuffer(mem: GuestMemory, hstring: number, outLengthPtr: number): number {
		const h = hstring >>> 0;
		if (h === 0) {
			if (outLengthPtr) mem.writeU32(outLengthPtr, 0);
			return this.ensureEmptyBuf(mem);
		}
		const rec = this.strings.get(h);
		if (!rec) {
			if (outLengthPtr) mem.writeU32(outLengthPtr, 0);
			return this.ensureEmptyBuf(mem);
		}
		if (outLengthPtr) mem.writeU32(outLengthPtr, rec.length >>> 0);
		return rec.bufPtr;
	}

	windowsGetStringLen(hstring: number): number {
		const h = hstring >>> 0;
		if (h === 0) return 0;
		return this.strings.get(h)?.length ?? 0;
	}

	windowsIsStringEmpty(hstring: number): number {
		return this.windowsGetStringLen(hstring) === 0 ? 1 : 0;
	}

	windowsStringHasEmbeddedNull(hstring: number, outHasNullPtr: number, mem: GuestMemory): number {
		if (!outHasNullPtr) return E_INVALIDARG;
		const text = this.readJs(hstring);
		const hasNull = text.includes('\0') ? 1 : 0;
		mem.writeU32(outHasNullPtr, hasNull);
		return S_OK;
	}

	windowsCompareStringOrdinal(h1: number, h2: number, outResultPtr: number, mem: GuestMemory): number {
		if (!outResultPtr) return E_INVALIDARG;
		const s1 = this.readJs(h1);
		const s2 = this.readJs(h2);
		const minLen = Math.min(s1.length, s2.length);
		let cmp = 0;
		for (let i = 0; i < minLen; i++) {
			const c1 = s1.charCodeAt(i);
			const c2 = s2.charCodeAt(i);
			if (c1 !== c2) {
				cmp = c1 < c2 ? -1 : 1;
				break;
			}
		}
		if (cmp === 0 && s1.length !== s2.length) {
			cmp = s1.length < s2.length ? -1 : 1;
		}
		mem.writeU32(outResultPtr, cmp >>> 0);
		return S_OK;
	}

	windowsConcatString(mem: GuestMemory, h1: number, h2: number, outNewPtr: number): number {
		if (!outNewPtr) return E_INVALIDARG;
		const combined = this.readJs(h1) + this.readJs(h2);
		mem.writeU32(outNewPtr, this.allocHeapHString(mem, combined));
		return S_OK;
	}

	windowsSubstring(mem: GuestMemory, h: number, startIndex: number, outNewPtr: number): number {
		if (!outNewPtr) return E_INVALIDARG;
		const text = this.readJs(h);
		const idx = startIndex >>> 0;
		if (idx > text.length) return E_BOUNDS;
		mem.writeU32(outNewPtr, this.allocHeapHString(mem, text.slice(idx)));
		return S_OK;
	}

	windowsSubstringWithSpecifiedLength(
		mem: GuestMemory,
		h: number,
		startIndex: number,
		length: number,
		outNewPtr: number,
	): number {
		if (!outNewPtr) return E_INVALIDARG;
		const text = this.readJs(h);
		const idx = startIndex >>> 0;
		const len = length >>> 0;
		if (idx > text.length || idx + len > text.length) return E_BOUNDS;
		mem.writeU32(outNewPtr, this.allocHeapHString(mem, text.slice(idx, idx + len)));
		return S_OK;
	}

	windowsTrimStringStart(mem: GuestMemory, h: number, trimH: number, outNewPtr: number): number {
		if (!outNewPtr) return E_INVALIDARG;
		const text = this.readJs(h);
		const trim = this.readJs(trimH);
		if (!trim) return E_INVALIDARG;
		let pos = 0;
		while (pos + trim.length <= text.length && text.startsWith(trim, pos)) {
			pos += trim.length;
		}
		mem.writeU32(outNewPtr, this.allocHeapHString(mem, text.slice(pos)));
		return S_OK;
	}

	windowsTrimStringEnd(mem: GuestMemory, h: number, trimH: number, outNewPtr: number): number {
		if (!outNewPtr) return E_INVALIDARG;
		const text = this.readJs(h);
		const trim = this.readJs(trimH);
		if (!trim) return E_INVALIDARG;
		let end = text.length;
		while (end >= trim.length && text.slice(end - trim.length, end) === trim) {
			end -= trim.length;
		}
		mem.writeU32(outNewPtr, this.allocHeapHString(mem, text.slice(0, end)));
		return S_OK;
	}

	windowsPreallocateStringBuffer(
		mem: GuestMemory,
		length: number,
		outCharBufPtr: number,
		outBufHandlePtr: number,
	): number {
		if (!outCharBufPtr || !outBufHandlePtr) return E_INVALIDARG;
		const len = length >>> 0;
		const bufPtr = mem.heapAlloc((len + 1) * 2, true);
		mem.writeU16((bufPtr + len * 2) >>> 0, 0);
		const handle = this.nextBufferHandle++;
		this.buffers.set(handle, {
			handle,
			bufPtr,
			length: len,
			promoted: false,
			deleted: false,
		});
		mem.writeU32(outCharBufPtr, bufPtr);
		mem.writeU32(outBufHandlePtr, handle);
		return S_OK;
	}

	windowsPromoteStringBuffer(mem: GuestMemory, bufHandle: number, outHStringPtr: number): number {
		if (!outHStringPtr) return E_INVALIDARG;
		const rec = this.buffers.get(bufHandle >>> 0);
		if (!rec || rec.promoted || rec.deleted) return E_INVALIDARG;
		rec.promoted = true;
		const text = readUtf16Exact(mem, rec.bufPtr, rec.length);
		const hstring = this.allocHeapHString(mem, text);
		mem.heapFree(rec.bufPtr);
		this.buffers.delete(rec.handle);
		mem.writeU32(outHStringPtr, hstring);
		return S_OK;
	}

	windowsDeleteStringBuffer(mem: GuestMemory, bufHandle: number): number {
		const h = bufHandle >>> 0;
		if (h === 0) return S_OK;
		const rec = this.buffers.get(h);
		if (!rec || rec.promoted || rec.deleted) return S_OK;
		rec.deleted = true;
		mem.heapFree(rec.bufPtr);
		this.buffers.delete(h);
		return S_OK;
	}
}

// ============================================================================
// IUnknown + IInspectable COM Vtable Factory in GuestMemory
// ============================================================================

export type WinRtComMethodHandler = (
	self: WinRtComObject,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
) => void;

export interface WinRtComMethodSpec {
	name: string;
	handler: WinRtComMethodHandler;
}

export interface WinRtComObject {
	readonly addr: number;
	readonly vtableAddr: number;
	readonly className: string;
	readonly iids: string[];
	readonly trustLevel: TrustLevel;
	refCount: number;
	/** Arbitrary JS payload attached to this COM object (runtime class instance, etc.). */
	payload: unknown;
	onDestroy?: () => void;
}

export interface CreateInspectableOptions {
	className: string;
	iids?: string[];
	trustLevel?: TrustLevel;
	extraMethods?: WinRtComMethodSpec[];
	payload?: unknown;
	onDestroy?: () => void;
}

const WINRT_COM_DLL = 'winrt_com.dll';

export class WinRtComRegistry {
	private readonly objects = new Map<number, WinRtComObject>();
	private readonly vtables = new Map<string, number>();
	private readonly methodHandlers = new Map<string, WinRtComMethodHandler>();
	private readonly thunkToKey = new Map<number, string>();
	private nextSyntheticThunk = 0xf1fe_0000;

	private readonly hstrings: HStringTable;
	private readonly imports?: HleImportRegistry;

	constructor(
		hstrings: HStringTable,
		imports?: HleImportRegistry,
	) {
		this.hstrings = hstrings;
		this.imports = imports;
	}

	private allocThunk(key: string): number {
		if (this.imports) {
			const entry = this.imports.register(WINRT_COM_DLL, key);
			this.thunkToKey.set(entry.thunkAddr, key);
			return entry.thunkAddr;
		}
		const addr = this.nextSyntheticThunk;
		this.nextSyntheticThunk = (this.nextSyntheticThunk + 4) >>> 0;
		this.thunkToKey.set(addr, key);
		return addr;
	}

	getObject(addr: number): WinRtComObject | undefined {
		return this.objects.get(addr >>> 0);
	}

	resolveThunkKey(thunkAddr: number): string | undefined {
		return this.thunkToKey.get(thunkAddr >>> 0);
	}

	createInspectable(mem: GuestMemory, options: CreateInspectableOptions): WinRtComObject {
		const iids = Array.from(
			new Set([
				IID_IUnknown,
				IID_IInspectable,
				IID_IAgileObject,
				...(options.iids ?? []).map(normalizeGuid),
			]),
		);
		const extra = options.extraMethods ?? [];
		const vtableKey = `${options.className}:${extra.map((m) => m.name).join(',')}`;

		let vtableAddr = this.vtables.get(vtableKey);
		if (vtableAddr === undefined) {
			const totalSlots = 6 + extra.length;
			vtableAddr = mem.heapAlloc(totalSlots * 4, true);

			const baseMethods: WinRtComMethodSpec[] = [
				{
					name: 'QueryInterface',
					handler: (self, cpu, m, readArg, returnStdcall) => {
						const riidPtr = readArg(cpu, 1);
						const ppv = readArg(cpu, 2);
						if (!ppv) {
							returnStdcall(cpu, E_POINTER, 3);
							return;
						}
						const requested = readGuid(m, riidPtr);
						if (self.iids.includes(requested)) {
							self.refCount++;
							m.writeU32(self.addr + 4, self.refCount >>> 0);
							m.writeU32(ppv, self.addr);
							returnStdcall(cpu, S_OK, 3);
							return;
						}
						m.writeU32(ppv, 0);
						returnStdcall(cpu, E_NOINTERFACE, 3);
					},
				},
				{
					name: 'AddRef',
					handler: (self, cpu, m, _readArg, returnStdcall) => {
						self.refCount++;
						m.writeU32(self.addr + 4, self.refCount >>> 0);
						returnStdcall(cpu, self.refCount >>> 0, 1);
					},
				},
				{
					name: 'Release',
					handler: (self, cpu, m, _readArg, returnStdcall) => {
						self.refCount = Math.max(0, self.refCount - 1);
						m.writeU32(self.addr + 4, self.refCount >>> 0);
						const remaining = self.refCount >>> 0;
						if (remaining === 0) {
							this.objects.delete(self.addr);
							self.onDestroy?.();
							m.heapFree(self.addr);
						}
						returnStdcall(cpu, remaining, 1);
					},
				},
				{
					name: 'GetIids',
					handler: (self, cpu, m, readArg, returnStdcall) => {
						const countPtr = readArg(cpu, 1);
						const iidsOutPtr = readArg(cpu, 2);
						if (!countPtr || !iidsOutPtr) {
							returnStdcall(cpu, E_POINTER, 3);
							return;
						}
						// Per WinRT spec, GetIids excludes IUnknown and IInspectable.
						const customIids = self.iids.filter((id) => id !== IID_IUnknown && id !== IID_IInspectable);
						m.writeU32(countPtr, customIids.length >>> 0);
						if (customIids.length === 0) {
							m.writeU32(iidsOutPtr, 0);
							returnStdcall(cpu, S_OK, 3);
							return;
						}
						const buf = m.heapAlloc(customIids.length * 16, true);
						for (let i = 0; i < customIids.length; i++) {
							writeGuid(m, (buf + i * 16) >>> 0, customIids[i]);
						}
						m.writeU32(iidsOutPtr, buf);
						returnStdcall(cpu, S_OK, 3);
					},
				},
				{
					name: 'GetRuntimeClassName',
					handler: (self, cpu, m, readArg, returnStdcall) => {
						const outPtr = readArg(cpu, 1);
						if (!outPtr) {
							returnStdcall(cpu, E_POINTER, 2);
							return;
						}
						const hstr = this.hstrings.createFromJs(m, self.className);
						m.writeU32(outPtr, hstr);
						returnStdcall(cpu, S_OK, 2);
					},
				},
				{
					name: 'GetTrustLevel',
					handler: (self, cpu, m, readArg, returnStdcall) => {
						const outPtr = readArg(cpu, 1);
						if (!outPtr) {
							returnStdcall(cpu, E_POINTER, 2);
							return;
						}
						m.writeU32(outPtr, self.trustLevel >>> 0);
						returnStdcall(cpu, S_OK, 2);
					},
				},
			];

			const allMethods = [...baseMethods, ...extra];
			for (let i = 0; i < allMethods.length; i++) {
				const method = allMethods[i];
				const methodKey = `${vtableKey}::${i}:${method.name}`;
				this.methodHandlers.set(methodKey, method.handler);
				const thunkAddr = this.allocThunk(methodKey);
				mem.writeU32((vtableAddr + i * 4) >>> 0, thunkAddr);
			}
			this.vtables.set(vtableKey, vtableAddr);
		}

		// Object layout in GuestMemory: [vtablePtr(4), refCount(4), reserved(8)]
		const objAddr = mem.heapAlloc(16, true);
		mem.writeU32(objAddr, vtableAddr);
		mem.writeU32(objAddr + 4, 1);

		const obj: WinRtComObject = {
			addr: objAddr,
			vtableAddr,
			className: options.className,
			iids,
			trustLevel: options.trustLevel ?? TrustLevel.BaseTrust,
			refCount: 1,
			payload: options.payload ?? null,
			onDestroy: options.onDestroy,
		};
		this.objects.set(objAddr, obj);
		return obj;
	}

	dispatchByMethodKey(
		methodKey: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: UwpReadArgFn,
		returnStdcall: UwpReturnStdcallFn,
	): boolean {
		const handler = this.methodHandlers.get(methodKey);
		if (!handler) return false;
		const thisPtr = readArg(cpu, 0) >>> 0;
		const obj = this.objects.get(thisPtr);
		if (!obj) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}
		handler(obj, cpu, mem, readArg, returnStdcall);
		return true;
	}

	dispatchByThunk(
		thunkAddr: number,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: UwpReadArgFn,
		returnStdcall: UwpReturnStdcallFn,
	): boolean {
		const key = this.thunkToKey.get(thunkAddr >>> 0);
		if (!key) return false;
		return this.dispatchByMethodKey(key, cpu, mem, readArg, returnStdcall);
	}
}

// ============================================================================
// WinRT Activation & Error Runtime (Ro* APIs)
// ============================================================================

export interface WinRtClassRegistration {
	className: string;
	factoryIids?: string[];
	instanceIids?: string[];
	trustLevel?: TrustLevel;
	factoryMethods?: WinRtComMethodSpec[];
	activateInstance?: (mem: GuestMemory, runtime: WinRtRuntime) => WinRtComObject;
	createFactoryPayload?: () => unknown;
}

export interface RestrictedErrorState {
	hr: number;
	description: string;
	restrictedDescription: string;
	capabilitySid: string;
	reference: string;
	languageException: number;
}

export class WinRtRuntime {
	readonly hstrings = new HStringTable();
	readonly com: WinRtComRegistry;

	private initCount = 0;
	private initType: number | null = null;
	private mtaUsageCount = 0;
	private readonly classes = new Map<string, WinRtClassRegistration>();
	private readonly factoryCache = new Map<string, WinRtComObject>();
	private readonly registeredCookies = new Map<number, string[]>();
	private nextCookie = 0x7000_0001;
	private restrictedError: RestrictedErrorState | null = null;
	private restrictedErrorComAddr = 0;
	private lastFailFastHr: number | null = null;

	constructor(imports?: HleImportRegistry) {
		this.com = new WinRtComRegistry(this.hstrings, imports);
	}

	get initialized(): boolean {
		return this.initCount > 0;
	}

	get apartmentType(): number | null {
		return this.initType;
	}

	get lastFailFast(): number | null {
		return this.lastFailFastHr;
	}

	get currentRestrictedError(): RestrictedErrorState | null {
		return this.restrictedError;
	}

	roInitialize(initType: number): number {
		const mode = initType === RO_INIT_SINGLETHREADED ? RO_INIT_SINGLETHREADED : RO_INIT_MULTITHREADED;
		if (this.initCount === 0) {
			this.initType = mode;
			this.initCount = 1;
			return S_OK;
		}
		if (this.initType !== mode) {
			return RPC_E_CHANGED_MODE;
		}
		this.initCount++;
		return S_FALSE;
	}

	roUninitialize(): void {
		if (this.initCount > 0) {
			this.initCount--;
			if (this.initCount === 0) {
				this.initType = null;
			}
		}
	}

	incrementMtaUsage(): number {
		this.mtaUsageCount++;
		return this.mtaUsageCount;
	}

	decrementMtaUsage(): void {
		if (this.mtaUsageCount > 0) this.mtaUsageCount--;
	}

	registerClass(reg: WinRtClassRegistration): void {
		this.classes.set(reg.className, reg);
	}

	unregisterClass(className: string): void {
		this.classes.delete(className);
		this.factoryCache.delete(className);
	}

	hasClass(className: string): boolean {
		return this.classes.has(className);
	}

	listRegisteredClasses(): string[] {
		return Array.from(this.classes.keys());
	}

	roRegisterActivationFactories(
		mem: GuestMemory,
		classIdsPtr: number,
		callbacksPtr: number,
		count: number,
		cookieOutPtr: number,
	): number {
		if (!classIdsPtr || !callbacksPtr || !cookieOutPtr || count === 0) {
			return E_INVALIDARG;
		}
		const registered: string[] = [];
		for (let i = 0; i < (count >>> 0); i++) {
			const hstr = mem.readU32((classIdsPtr + i * 4) >>> 0);
			const cbPtr = mem.readU32((callbacksPtr + i * 4) >>> 0);
			const className = this.hstrings.readJs(hstr);
			if (!className) continue;
			this.registerClass({
				className,
				createFactoryPayload: () => ({ callbackPtr: cbPtr }),
			});
			registered.push(className);
		}
		const cookie = this.nextCookie++;
		this.registeredCookies.set(cookie, registered);
		mem.writeU32(cookieOutPtr, cookie);
		return S_OK;
	}

	roRevokeActivationFactories(cookie: number): void {
		const names = this.registeredCookies.get(cookie >>> 0);
		if (!names) return;
		for (const name of names) {
			this.unregisterClass(name);
		}
		this.registeredCookies.delete(cookie >>> 0);
	}

	getOrCreateActivationFactory(mem: GuestMemory, className: string): WinRtComObject | null {
		const reg = this.classes.get(className);
		if (!reg) return null;

		const cached = this.factoryCache.get(className);
		if (cached && this.com.getObject(cached.addr)) {
			cached.refCount++;
			mem.writeU32(cached.addr + 4, cached.refCount >>> 0);
			return cached;
		}

		// Slot 6 on every IActivationFactory is ActivateInstance(this, IInspectable** instance).
		const activateMethod: WinRtComMethodSpec = {
			name: 'ActivateInstance',
			handler: (_self, cpu, m, readArg, returnStdcall) => {
				const outInstancePtr = readArg(cpu, 1);
				if (!outInstancePtr) {
					returnStdcall(cpu, E_POINTER, 2);
					return;
				}
				const inst = this.createInstance(m, className);
				if (!inst) {
					m.writeU32(outInstancePtr, 0);
					returnStdcall(cpu, E_NOTIMPL, 2);
					return;
				}
				m.writeU32(outInstancePtr, inst.addr);
				returnStdcall(cpu, S_OK, 2);
			},
		};

		const extraMethods: WinRtComMethodSpec[] = [activateMethod, ...(reg.factoryMethods ?? [])];
		const factoryObj = this.com.createInspectable(mem, {
			className: `${className}Factory`,
			iids: [IID_IActivationFactory, ...(reg.factoryIids ?? [])],
			trustLevel: reg.trustLevel ?? TrustLevel.BaseTrust,
			extraMethods,
			payload: reg.createFactoryPayload ? reg.createFactoryPayload() : { className },
		});
		this.factoryCache.set(className, factoryObj);
		return factoryObj;
	}

	createInstance(mem: GuestMemory, className: string): WinRtComObject | null {
		const reg = this.classes.get(className);
		if (!reg) return null;
		if (reg.activateInstance) {
			return reg.activateInstance(mem, this);
		}
		return this.com.createInspectable(mem, {
			className,
			iids: reg.instanceIids ?? [],
			trustLevel: reg.trustLevel ?? TrustLevel.BaseTrust,
			payload: { className },
		});
	}

	roGetActivationFactory(mem: GuestMemory, classIdHString: number, riidPtr: number, outFactoryPtr: number): number {
		if (!outFactoryPtr) return E_POINTER;
		const className = this.hstrings.readJs(classIdHString, mem);
		if (!className) {
			mem.writeU32(outFactoryPtr, 0);
			return E_INVALIDARG;
		}
		const factory = this.getOrCreateActivationFactory(mem, className);
		if (!factory) {
			mem.writeU32(outFactoryPtr, 0);
			return REGDB_E_CLASSNOTREG;
		}
		if (riidPtr) {
			const requested = readGuid(mem, riidPtr);
			if (!factory.iids.includes(requested)) {
				mem.writeU32(outFactoryPtr, 0);
				return E_NOINTERFACE;
			}
		}
		mem.writeU32(outFactoryPtr, factory.addr);
		return S_OK;
	}

	roActivateInstance(mem: GuestMemory, classIdHString: number, outInstancePtr: number): number {
		if (!outInstancePtr) return E_POINTER;
		const className = this.hstrings.readJs(classIdHString, mem);
		if (!className) {
			mem.writeU32(outInstancePtr, 0);
			return E_INVALIDARG;
		}
		const inst = this.createInstance(mem, className);
		if (!inst) {
			mem.writeU32(outInstancePtr, 0);
			return REGDB_E_CLASSNOTREG;
		}
		mem.writeU32(outInstancePtr, inst.addr);
		return S_OK;
	}

	roGetParameterizedTypeInstanceIID(
		mem: GuestMemory,
		nameElementCount: number,
		nameElementsPtr: number,
		outIidPtr: number,
	): number {
		if (!outIidPtr || nameElementCount === 0 || !nameElementsPtr) return E_INVALIDARG;
		const parts: string[] = [];
		for (let i = 0; i < (nameElementCount >>> 0); i++) {
			const strPtr = mem.readU32((nameElementsPtr + i * 4) >>> 0);
			parts.push(strPtr ? mem.readWString(strPtr) : '');
		}
		const guid = computeDeterministicGuid(parts.join(';'));
		writeGuid(mem, outIidPtr, guid);
		return S_OK;
	}

	roGetMetaDataFile(
		mem: GuestMemory,
		nameHString: number,
		outFilePathHStringPtr: number,
	): number {
		const typeName = this.hstrings.readJs(nameHString);
		if (!typeName) return E_INVALIDARG;
		if (!typeName.startsWith('Windows.') && !typeName.startsWith('Microsoft.')) {
			if (outFilePathHStringPtr) mem.writeU32(outFilePathHStringPtr, 0);
			return RO_E_METADATA_NAME_NOT_FOUND;
		}
		// Standard Windows 10/11 WinMetadata path resolution
		const parts = typeName.split('.');
		const ns = parts.length > 1 ? parts.slice(0, -1).join('.') : typeName;
		const winmdPath = `C:\\Windows\\System32\\WinMetadata\\${ns}.winmd`;
		if (outFilePathHStringPtr) {
			mem.writeU32(outFilePathHStringPtr, this.hstrings.createFromJs(mem, winmdPath));
		}
		return S_OK;
	}

	roOriginateError(hr: number, messageHString: number): number {
		const msg = this.hstrings.readJs(messageHString);
		this.restrictedError = {
			hr: hr >>> 0,
			description: msg,
			restrictedDescription: msg,
			capabilitySid: '',
			reference: '',
			languageException: 0,
		};
		this.restrictedErrorComAddr = 0;
		return 1; // TRUE
	}

	roOriginateErrorW(mem: GuestMemory, hr: number, cchMax: number, messagePtr: number): number {
		let msg = '';
		if (messagePtr) {
			msg = cchMax > 0 ? readUtf16Exact(mem, messagePtr, cchMax >>> 0).replace(/\0.*$/, '') : mem.readWString(messagePtr);
		}
		this.restrictedError = {
			hr: hr >>> 0,
			description: msg,
			restrictedDescription: msg,
			capabilitySid: '',
			reference: '',
			languageException: 0,
		};
		this.restrictedErrorComAddr = 0;
		return 1;
	}

	roOriginateLanguageException(hr: number, messageHString: number, langExceptionPtr: number): number {
		const msg = this.hstrings.readJs(messageHString);
		this.restrictedError = {
			hr: hr >>> 0,
			description: msg,
			restrictedDescription: msg,
			capabilitySid: '',
			reference: '',
			languageException: langExceptionPtr >>> 0,
		};
		this.restrictedErrorComAddr = 0;
		return 1;
	}

	roTransformError(oldError: number, newError: number, messageHString: number): number {
		if ((oldError >>> 0) === (newError >>> 0)) return 0;
		return this.roOriginateError(newError, messageHString);
	}

	roTransformErrorW(mem: GuestMemory, oldError: number, newError: number, cchMax: number, messagePtr: number): number {
		if ((oldError >>> 0) === (newError >>> 0)) return 0;
		return this.roOriginateErrorW(mem, newError, cchMax, messagePtr);
	}

	setRestrictedErrorInfo(errorInfoAddr: number): number {
		this.restrictedErrorComAddr = errorInfoAddr >>> 0;
		if (errorInfoAddr === 0) {
			this.restrictedError = null;
			return S_OK;
		}
		const obj = this.com.getObject(errorInfoAddr);
		if (obj && obj.payload && typeof obj.payload === 'object' && 'hr' in obj.payload) {
			this.restrictedError = obj.payload as RestrictedErrorState;
		}
		return S_OK;
	}

	getRestrictedErrorInfo(mem: GuestMemory, outInfoPtr: number): number {
		if (!outInfoPtr) return E_INVALIDARG;
		if (!this.restrictedError && !this.restrictedErrorComAddr) {
			mem.writeU32(outInfoPtr, 0);
			return S_FALSE;
		}
		if (this.restrictedErrorComAddr && this.com.getObject(this.restrictedErrorComAddr)) {
			const addr = this.restrictedErrorComAddr;
			this.restrictedErrorComAddr = 0;
			this.restrictedError = null;
			mem.writeU32(outInfoPtr, addr);
			return S_OK;
		}
		const state = this.restrictedError!;
		this.restrictedError = null;
		const errObj = this.com.createInspectable(mem, {
			className: 'Windows.Foundation.RestrictedErrorInfo',
			iids: [IID_IRestrictedErrorInfo],
			payload: state,
			extraMethods: [
				{
					name: 'GetErrorDetails',
					handler: (self, cpu, m, readArg, returnStdcall) => {
						const st = self.payload as RestrictedErrorState;
						const descOut = readArg(cpu, 1);
						const hrOut = readArg(cpu, 2);
						const rdescOut = readArg(cpu, 3);
						const capOut = readArg(cpu, 4);
						if (descOut) m.writeU32(descOut, m.allocStaticStringW(st.description));
						if (hrOut) m.writeU32(hrOut, st.hr >>> 0);
						if (rdescOut) m.writeU32(rdescOut, m.allocStaticStringW(st.restrictedDescription));
						if (capOut) m.writeU32(capOut, m.allocStaticStringW(st.capabilitySid));
						returnStdcall(cpu, S_OK, 5);
					},
				},
				{
					name: 'GetReference',
					handler: (self, cpu, m, readArg, returnStdcall) => {
						const st = self.payload as RestrictedErrorState;
						const refOut = readArg(cpu, 1);
						if (refOut) m.writeU32(refOut, m.allocStaticStringW(st.reference));
						returnStdcall(cpu, S_OK, 2);
					},
				},
			],
		});
		mem.writeU32(outInfoPtr, errObj.addr);
		return S_OK;
	}

	roFailFastWithErrorContext(hrError: number): void {
		this.lastFailFastHr = hrError >>> 0;
	}
}
