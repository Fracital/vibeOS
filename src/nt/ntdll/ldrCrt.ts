// ReactOS/LibreNT-faithful NTDLL Image Loader (Ldr*) and C-Runtime / 64-bit
// math intrinsics (NtdllCrt) for vibeOS.
//
// Modeled on ReactOS dll/ntdll/ldr/ and sdk/lib/crt/ (string, stdlib, math/i386).

import {
	PeStubRegistry,
	getLoadedPeStubRegistry,
	normalizeModuleName,
	stripDllSuffix,
	type PeStubEntry,
} from '../peStubPack';
import { NtStatus } from '../types';

// =============================================================================
// NTSTATUS codes used by Ldr* (superset of src/nt/types.ts NtStatus)
// =============================================================================

export const LdrNtStatus = {
	STATUS_SUCCESS: NtStatus.STATUS_SUCCESS,
	STATUS_INFO_LENGTH_MISMATCH: 0xc0000004,
	STATUS_INVALID_PARAMETER: NtStatus.STATUS_INVALID_PARAMETER,
	STATUS_NO_MEMORY: 0xc0000017,
	STATUS_RESOURCE_DATA_NOT_FOUND: 0xc0000089,
	STATUS_RESOURCE_TYPE_NOT_FOUND: 0xc000008a,
	STATUS_RESOURCE_NAME_NOT_FOUND: 0xc000008b,
	STATUS_DLL_NOT_FOUND: 0xc0000135,
	STATUS_ORDINAL_NOT_FOUND: 0xc0000138,
	STATUS_PROCEDURE_NOT_FOUND: 0xc0000139,
	STATUS_DLL_INIT_FAILED: 0xc0000142,
	STATUS_RESOURCE_LANG_NOT_FOUND: 0xc0000204,
	STATUS_DELAY_LOAD_FAILED: 0xc0000412,
} as const;

export type LdrNtStatusCode = (typeof LdrNtStatus)[keyof typeof LdrNtStatus];

// =============================================================================
// LDR Flags & Constants (ReactOS include/ndk/ldrtypes.h)
// =============================================================================

export const LDRP_STATIC_LINK = 0x00000002;
export const LDRP_IMAGE_DLL = 0x00000004;
export const LDRP_LOAD_IN_PROGRESS = 0x00001000;
export const LDRP_UNLOAD_IN_PROGRESS = 0x00002000;
export const LDRP_ENTRY_PROCESSED = 0x00004000;
export const LDRP_DONT_CALL_FOR_THREADS = 0x00040000;
export const LDRP_PROCESS_ATTACH_CALLED = 0x00080000;
export const LDRP_PINNED = 0x00200000;

export const LDR_GET_DLL_HANDLE_EX_UNCHANGED_REFCOUNT = 0x00000001;
export const LDR_GET_DLL_HANDLE_EX_PIN = 0x00000002;

export const LDR_ADDREF_DLL_PIN = 0x00000001;

export const LDR_DLL_NOTIFICATION_REASON_LOADED = 1;
export const LDR_DLL_NOTIFICATION_REASON_UNLOADED = 2;

export const LDR_PINNED_LOAD_COUNT = 0xffff;

// Size of RTL_PROCESS_MODULE_INFORMATION on x86 (284 bytes)
export const RTL_PROCESS_MODULE_INFO_SIZE = 284;

const DEFAULT_SYNTHETIC_IMAGE_BASE = 0x70000000;
const DEFAULT_SYNTHETIC_IMAGE_SIZE = 0x00040000;
const IMAGE_BASE_ALIGNMENT = 0x00010000;

// =============================================================================
// Memory interface compatible with GuestMemory (src/nt/x86hle/memory.ts)
// =============================================================================

export interface LdrCrtMemory {
	readU8(addr: number): number;
	readU16(addr: number): number;
	readU32(addr: number): number;
	writeU8(addr: number, value: number): void;
	writeU16(addr: number, value: number): void;
	writeU32(addr: number, value: number): void;
	readBytes(addr: number, length: number): Uint8Array;
	writeBytes(addr: number, data: Uint8Array): void;
	readCString?(addr: number, maxLen?: number): string;
	writeCString?(addr: number, text: string, maxBytes?: number): number;
	readWString?(addr: number, maxChars?: number): string;
	writeWString?(addr: number, text: string, maxChars?: number): number;
}

/**
 * Minimal flat Uint8Array-backed memory implementing LdrCrtMemory for
 * standalone usage and unit tests when a full GuestMemory is not needed.
 */
export class FlatCrtMemory implements LdrCrtMemory {
	readonly u8: Uint8Array;
	readonly view: DataView;

	constructor(sizeBytes = 1024 * 1024) {
		this.u8 = new Uint8Array(sizeBytes);
		this.view = new DataView(this.u8.buffer, this.u8.byteOffset, this.u8.byteLength);
	}

	readU8(addr: number): number {
		return this.u8[addr >>> 0] ?? 0;
	}

	readU16(addr: number): number {
		return this.view.getUint16(addr >>> 0, true);
	}

	readU32(addr: number): number {
		return this.view.getUint32(addr >>> 0, true);
	}

	writeU8(addr: number, value: number): void {
		this.u8[addr >>> 0] = value & 0xff;
	}

	writeU16(addr: number, value: number): void {
		this.view.setUint16(addr >>> 0, value & 0xffff, true);
	}

	writeU32(addr: number, value: number): void {
		this.view.setUint32(addr >>> 0, value >>> 0, true);
	}

	readBytes(addr: number, length: number): Uint8Array {
		const start = addr >>> 0;
		return this.u8.slice(start, start + length);
	}

	writeBytes(addr: number, data: Uint8Array): void {
		this.u8.set(data, addr >>> 0);
	}
}

// =============================================================================
// Part 1: NtdllLoader (Ldr* Image Loader)
// =============================================================================

export interface LdrResourceDataEntry {
	offsetToData: number;
	size: number;
	codePage: number;
	reserved: number;
	/** Optional direct backing buffer for host-side resource inspection. */
	data?: Uint8Array;
}

export interface LdrResourceInfo {
	type: number | string;
	name: number | string;
	language?: number;
}

export interface LdrRegisteredResource {
	type: number | string;
	name: number | string;
	language: number;
	entry: LdrResourceDataEntry;
}

export interface LdrDataTableEntry {
	baseAddress: number;
	sizeOfImage: number;
	entryPoint: number;
	fullDllName: string;
	baseDllName: string;
	loadCount: number;
	flags: number;
	exports: Map<string, number>;
	ordinals: Map<number, number>;
	timeDateStamp: number;
	loadOrderIndex: number;
	initOrderIndex: number;
	resources: LdrRegisteredResource[];
}

export interface LdrDllNotificationData {
	flags: number;
	fullDllName: string;
	baseDllName: string;
	dllBase: number;
	sizeOfImage: number;
}

export type LdrDllNotificationCallback = (
	notificationReason: number,
	notificationData: LdrDllNotificationData,
	context: unknown,
) => void;

export interface LdrEnumerateStop {
	stop: boolean;
}

export type LdrEnumerateCallback = (
	module: LdrDataTableEntry,
	context: unknown,
	stop: LdrEnumerateStop,
) => void | boolean;

export interface RtlProcessModuleInformation {
	section: number;
	mappedBase: number;
	imageBase: number;
	imageSize: number;
	flags: number;
	loadOrderIndex: number;
	initOrderIndex: number;
	loadCount: number;
	offsetToFileName: number;
	fullPathName: string;
}

export interface LdrDelayLoadDescriptor {
	dllName: string;
	importByName: boolean;
	procedureName?: string;
	ordinal?: number;
}

export type LdrDelayLoadFailureHook = (
	reason: number,
	info: { dllName: string; procedureName?: string; ordinal?: number },
) => number;

export interface LdrRegisterModuleInput {
	baseAddress?: number;
	sizeOfImage?: number;
	entryPoint?: number;
	fullDllName?: string;
	baseDllName: string;
	loadCount?: number;
	flags?: number;
	exports?: Map<string, number> | Record<string, number>;
	ordinals?: Map<number, number> | Record<number, number>;
	timeDateStamp?: number;
	resources?: LdrRegisteredResource[];
}

export interface NtdllLoaderOptions {
	peStubRegistry?: PeStubRegistry | null;
	memory?: LdrCrtMemory | null;
	systemDirectory?: string;
	/** Optional custom resolver invoked before PeStubRegistry lookup. */
	onResolveModule?: (dllName: string, dllPath: string | null) => LdrRegisterModuleInput | null;
	/** Optional lifecycle hook invoked on DLL_PROCESS_DETACH / DLL_THREAD_DETACH. */
	onDllCallout?: (module: LdrDataTableEntry, reason: 'process_attach' | 'process_detach' | 'thread_detach') => void;
}

interface NotificationRegistration {
	cookie: number;
	callback: LdrDllNotificationCallback;
	context: unknown;
}

function alignUp64k(value: number): number {
	return (((value >>> 0) + (IMAGE_BASE_ALIGNMENT - 1)) & ~(IMAGE_BASE_ALIGNMENT - 1)) >>> 0;
}

function canonicalDllName(rawName: string): { baseDllName: string; lookupKey: string } {
	const cleaned = rawName.trim().replace(/\//g, '\\');
	const slash = cleaned.lastIndexOf('\\');
	let base = slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
	if (base && !base.includes('.')) {
		base = `${base}.dll`;
	}
	return {
		baseDllName: base,
		lookupKey: normalizeModuleName(base),
	};
}

function normalizeResourceId(id: number | string): string {
	if (typeof id === 'number') {
		return `#${id >>> 0}`;
	}
	return `s:${id.toUpperCase()}`;
}

export class NtdllLoader {
	private peStubRegistry: PeStubRegistry | null;
	private memory: LdrCrtMemory | null;
	private readonly systemDirectory: string;
	private readonly onResolveModule?: NtdllLoaderOptions['onResolveModule'];
	private readonly onDllCallout?: NtdllLoaderOptions['onDllCallout'];

	private readonly modulesByBase = new Map<number, LdrDataTableEntry>();
	private readonly modulesByName = new Map<string, LdrDataTableEntry>();
	private readonly loadOrder: LdrDataTableEntry[] = [];
	private readonly notifications = new Map<number, NotificationRegistration>();

	private nextSyntheticBase = DEFAULT_SYNTHETIC_IMAGE_BASE;
	private nextCookie = 1;
	private nextOrderIndex = 0;
	private processShutdownCalled = false;

	constructor(options: NtdllLoaderOptions = {}) {
		this.peStubRegistry = options.peStubRegistry ?? null;
		this.memory = options.memory ?? null;
		this.systemDirectory = options.systemDirectory ?? 'C:\\Windows\\System32';
		this.onResolveModule = options.onResolveModule;
		this.onDllCallout = options.onDllCallout;
	}

	setPeStubRegistry(registry: PeStubRegistry | null): void {
		this.peStubRegistry = registry;
	}

	getPeStubRegistry(): PeStubRegistry | null {
		return this.peStubRegistry ?? getLoadedPeStubRegistry();
	}

	setMemory(memory: LdrCrtMemory | null): void {
		this.memory = memory;
	}

	isProcessShuttingDown(): boolean {
		return this.processShutdownCalled;
	}

	getLoadedModuleCount(): number {
		return this.loadOrder.length;
	}

	getModuleByBase(baseAddress: number): LdrDataTableEntry | undefined {
		return this.modulesByBase.get(baseAddress >>> 0);
	}

	getModuleByName(dllName: string): LdrDataTableEntry | undefined {
		const { lookupKey } = canonicalDllName(dllName);
		const direct = this.modulesByName.get(lookupKey);
		if (direct) return direct;
		const stem = stripDllSuffix(lookupKey);
		return this.modulesByName.get(`${stem}.dll`) ?? this.modulesByName.get(stem);
	}

	private allocateModuleBase(preferredBase: number, sizeOfImage: number): number {
		const size = Math.max(IMAGE_BASE_ALIGNMENT, alignUp64k(sizeOfImage || DEFAULT_SYNTHETIC_IMAGE_SIZE));
		const overlaps = (candidate: number): boolean => {
			const end = (candidate + size) >>> 0;
			for (const mod of this.loadOrder) {
				const modStart = mod.baseAddress >>> 0;
				const modEnd = (modStart + Math.max(IMAGE_BASE_ALIGNMENT, mod.sizeOfImage)) >>> 0;
				if (candidate < modEnd && end > modStart) {
					return true;
				}
			}
			return false;
		};

		const pref = preferredBase >>> 0;
		if (pref >= 0x00010000 && !overlaps(pref)) {
			return pref;
		}

		let candidate = this.nextSyntheticBase;
		while (overlaps(candidate)) {
			candidate = (candidate + size) >>> 0;
			if (candidate < 0x10000000 || candidate >= 0xf0000000) {
				candidate = 0x20000000;
			}
		}
		this.nextSyntheticBase = (candidate + size) >>> 0;
		return candidate >>> 0;
	}

	private notifyDllEvent(reason: number, mod: LdrDataTableEntry): void {
		const data: LdrDllNotificationData = {
			flags: 0,
			fullDllName: mod.fullDllName,
			baseDllName: mod.baseDllName,
			dllBase: mod.baseAddress,
			sizeOfImage: mod.sizeOfImage,
		};
		for (const reg of this.notifications.values()) {
			reg.callback(reason, data, reg.context);
		}
	}

	/**
	 * Registers a pre-loaded or synthetic module directly in the loader table.
	 */
	registerModule(input: LdrRegisterModuleInput, notify = false): LdrDataTableEntry {
		const { baseDllName, lookupKey } = canonicalDllName(input.baseDllName);
		const existing = this.modulesByName.get(lookupKey);
		if (existing) {
			return existing;
		}

		const sizeOfImage = (input.sizeOfImage ?? DEFAULT_SYNTHETIC_IMAGE_SIZE) >>> 0;
		const baseAddress = this.allocateModuleBase(input.baseAddress ?? 0, sizeOfImage);
		const entryPoint = (input.entryPoint ?? 0) >>> 0;
		const fullDllName = input.fullDllName ?? `${this.systemDirectory}\\${baseDllName}`;

		const exportsMap = new Map<string, number>();
		if (input.exports instanceof Map) {
			for (const [k, v] of input.exports.entries()) {
				exportsMap.set(k, v >>> 0);
			}
		} else if (input.exports) {
			for (const [k, v] of Object.entries(input.exports)) {
				exportsMap.set(k, v >>> 0);
			}
		}

		const ordinalsMap = new Map<number, number>();
		if (input.ordinals instanceof Map) {
			for (const [k, v] of input.ordinals.entries()) {
				ordinalsMap.set(k, v >>> 0);
			}
		} else if (input.ordinals) {
			for (const [k, v] of Object.entries(input.ordinals)) {
				ordinalsMap.set(Number(k), v >>> 0);
			}
		}

		const orderIdx = this.nextOrderIndex++;
		const entry: LdrDataTableEntry = {
			baseAddress,
			sizeOfImage,
			entryPoint,
			fullDllName,
			baseDllName,
			loadCount: input.loadCount ?? 1,
			flags: (input.flags ?? (LDRP_IMAGE_DLL | LDRP_ENTRY_PROCESSED | LDRP_PROCESS_ATTACH_CALLED)) >>> 0,
			exports: exportsMap,
			ordinals: ordinalsMap,
			timeDateStamp: (input.timeDateStamp ?? 0) >>> 0,
			loadOrderIndex: orderIdx,
			initOrderIndex: orderIdx,
			resources: input.resources ? [...input.resources] : [],
		};

		this.modulesByBase.set(baseAddress, entry);
		this.modulesByName.set(lookupKey, entry);
		const stem = stripDllSuffix(lookupKey);
		if (stem && !this.modulesByName.has(stem)) {
			this.modulesByName.set(stem, entry);
		}
		this.loadOrder.push(entry);

		if (notify) {
			this.notifyDllEvent(LDR_DLL_NOTIFICATION_REASON_LOADED, entry);
		}
		return entry;
	}

	private buildModuleFromStub(stub: PeStubEntry): LdrDataTableEntry {
		const sizeOfImage = (stub.sizeOfImage || DEFAULT_SYNTHETIC_IMAGE_SIZE) >>> 0;
		const baseAddress = this.allocateModuleBase(stub.imageBase, sizeOfImage);
		const exportsMap = new Map<string, number>();
		const ordinalsMap = new Map<number, number>();

		for (const [name, ordinal, rva] of stub.exports) {
			const va = (baseAddress + (rva >>> 0)) >>> 0;
			if (name) {
				exportsMap.set(name, va);
			}
			if (ordinal > 0 && !ordinalsMap.has(ordinal)) {
				ordinalsMap.set(ordinal, va);
			}
		}

		const fullPath = stub.path
			? `C:\\${stub.path.replace(/\//g, '\\').replace(/^\\+/, '')}`
			: `${this.systemDirectory}\\${stub.name}`;

		return this.registerModule(
			{
				baseAddress,
				sizeOfImage,
				entryPoint: stub.entryPointRva ? (baseAddress + stub.entryPointRva) >>> 0 : 0,
				fullDllName: fullPath,
				baseDllName: stub.name,
				loadCount: 1,
				flags: LDRP_IMAGE_DLL | LDRP_ENTRY_PROCESSED | LDRP_PROCESS_ATTACH_CALLED,
				exports: exportsMap,
				ordinals: ordinalsMap,
				timeDateStamp: stub.timeDateStamp,
			},
			false,
		);
	}

	/**
	 * Registers a resource entry on an already-loaded module for LdrFindResource_U / LdrAccessResource.
	 */
	registerResource(
		baseAddress: number,
		type: number | string,
		name: number | string,
		language: number,
		entry: LdrResourceDataEntry,
	): boolean {
		const mod = this.modulesByBase.get(baseAddress >>> 0);
		if (!mod) return false;
		mod.resources.push({ type, name, language: language >>> 0, entry });
		return true;
	}

	// -------------------------------------------------------------------------
	// LdrLoadDll
	// -------------------------------------------------------------------------
	LdrLoadDll(
		dllPath: string | null,
		dllCharacteristics: number,
		dllName: string,
	): { status: LdrNtStatusCode; moduleHandle: number; entry?: LdrDataTableEntry } {
		if (!dllName || !dllName.trim()) {
			return { status: LdrNtStatus.STATUS_INVALID_PARAMETER, moduleHandle: 0 };
		}

		const existing = this.getModuleByName(dllName);
		if (existing) {
			if ((existing.flags & LDRP_PINNED) === 0 && existing.loadCount !== LDR_PINNED_LOAD_COUNT) {
				existing.loadCount++;
			}
			return { status: LdrNtStatus.STATUS_SUCCESS, moduleHandle: existing.baseAddress, entry: existing };
		}

		// 1. Custom resolver hook
		if (this.onResolveModule) {
			const custom = this.onResolveModule(dllName, dllPath);
			if (custom) {
				const mod = this.registerModule(custom, false);
				if (dllCharacteristics) {
					mod.flags = (mod.flags | (dllCharacteristics >>> 0)) >>> 0;
				}
				this.onDllCallout?.(mod, 'process_attach');
				this.notifyDllEvent(LDR_DLL_NOTIFICATION_REASON_LOADED, mod);
				return { status: LdrNtStatus.STATUS_SUCCESS, moduleHandle: mod.baseAddress, entry: mod };
			}
		}

		// 2. PeStubRegistry O(1) lookup
		const registry = this.getPeStubRegistry();
		if (registry) {
			const { baseDllName } = canonicalDllName(dllName);
			const stub = registry.getEntry(baseDllName) ?? registry.getEntry(dllName);
			if (stub) {
				const mod = this.buildModuleFromStub(stub);
				this.onDllCallout?.(mod, 'process_attach');
				this.notifyDllEvent(LDR_DLL_NOTIFICATION_REASON_LOADED, mod);
				return { status: LdrNtStatus.STATUS_SUCCESS, moduleHandle: mod.baseAddress, entry: mod };
			}
		}

		return { status: LdrNtStatus.STATUS_DLL_NOT_FOUND, moduleHandle: 0 };
	}

	// -------------------------------------------------------------------------
	// LdrUnloadDll
	// -------------------------------------------------------------------------
	LdrUnloadDll(baseAddress: number): LdrNtStatusCode {
		const base = baseAddress >>> 0;
		const mod = this.modulesByBase.get(base);
		if (!mod) {
			return LdrNtStatus.STATUS_DLL_NOT_FOUND;
		}

		// Pinned or static-linked modules stay loaded.
		if ((mod.flags & LDRP_PINNED) !== 0 || mod.loadCount === LDR_PINNED_LOAD_COUNT) {
			return LdrNtStatus.STATUS_SUCCESS;
		}

		mod.loadCount--;
		if (mod.loadCount > 0) {
			return LdrNtStatus.STATUS_SUCCESS;
		}

		mod.flags = (mod.flags | LDRP_UNLOAD_IN_PROGRESS) >>> 0;
		this.onDllCallout?.(mod, 'process_detach');
		this.notifyDllEvent(LDR_DLL_NOTIFICATION_REASON_UNLOADED, mod);

		this.modulesByBase.delete(base);
		const lookupKey = normalizeModuleName(mod.baseDllName);
		if (this.modulesByName.get(lookupKey) === mod) {
			this.modulesByName.delete(lookupKey);
		}
		const stem = stripDllSuffix(lookupKey);
		if (this.modulesByName.get(stem) === mod) {
			this.modulesByName.delete(stem);
		}
		const idx = this.loadOrder.indexOf(mod);
		if (idx >= 0) {
			this.loadOrder.splice(idx, 1);
		}
		return LdrNtStatus.STATUS_SUCCESS;
	}

	// -------------------------------------------------------------------------
	// LdrGetDllHandle
	// -------------------------------------------------------------------------
	LdrGetDllHandle(
		dllPath: string | null,
		dllCharacteristics: number,
		dllName: string,
	): { status: LdrNtStatusCode; moduleHandle: number } {
		return this.LdrGetDllHandleEx(
			LDR_GET_DLL_HANDLE_EX_UNCHANGED_REFCOUNT,
			dllPath,
			dllCharacteristics,
			dllName,
		);
	}

	// -------------------------------------------------------------------------
	// LdrGetDllHandleEx
	// -------------------------------------------------------------------------
	LdrGetDllHandleEx(
		flags: number,
		_dllPath: string | null,
		_dllCharacteristics: number,
		dllName: string,
	): { status: LdrNtStatusCode; moduleHandle: number } {
		const validMask = LDR_GET_DLL_HANDLE_EX_UNCHANGED_REFCOUNT | LDR_GET_DLL_HANDLE_EX_PIN;
		if ((flags & ~validMask) !== 0) {
			return { status: LdrNtStatus.STATUS_INVALID_PARAMETER, moduleHandle: 0 };
		}
		if (
			(flags & LDR_GET_DLL_HANDLE_EX_UNCHANGED_REFCOUNT) !== 0 &&
			(flags & LDR_GET_DLL_HANDLE_EX_PIN) !== 0
		) {
			return { status: LdrNtStatus.STATUS_INVALID_PARAMETER, moduleHandle: 0 };
		}
		if (!dllName || !dllName.trim()) {
			return { status: LdrNtStatus.STATUS_INVALID_PARAMETER, moduleHandle: 0 };
		}

		const mod = this.getModuleByName(dllName);
		if (!mod) {
			return { status: LdrNtStatus.STATUS_DLL_NOT_FOUND, moduleHandle: 0 };
		}

		if ((flags & LDR_GET_DLL_HANDLE_EX_PIN) !== 0) {
			mod.flags = (mod.flags | LDRP_PINNED) >>> 0;
			mod.loadCount = LDR_PINNED_LOAD_COUNT;
		} else if ((flags & LDR_GET_DLL_HANDLE_EX_UNCHANGED_REFCOUNT) === 0) {
			if ((mod.flags & LDRP_PINNED) === 0 && mod.loadCount !== LDR_PINNED_LOAD_COUNT) {
				mod.loadCount++;
			}
		}

		return { status: LdrNtStatus.STATUS_SUCCESS, moduleHandle: mod.baseAddress };
	}

	// -------------------------------------------------------------------------
	// LdrGetProcedureAddress / LdrGetProcedureAddressEx
	// -------------------------------------------------------------------------
	LdrGetProcedureAddress(
		baseAddress: number,
		procedureName: string | null,
		ordinal: number,
	): { status: LdrNtStatusCode; procedureAddress: number } {
		return this.LdrGetProcedureAddressEx(baseAddress, procedureName, ordinal, 0);
	}

	LdrGetProcedureAddressEx(
		baseAddress: number,
		procedureName: string | null,
		ordinal: number,
		_flags: number,
	): { status: LdrNtStatusCode; procedureAddress: number } {
		const mod = this.modulesByBase.get(baseAddress >>> 0);
		if (!mod) {
			return { status: LdrNtStatus.STATUS_DLL_NOT_FOUND, procedureAddress: 0 };
		}

		const registry = this.getPeStubRegistry();

		if (procedureName !== null && procedureName.length > 0) {
			const trimmed = procedureName.trim();
			// Support "#123" / "Ordinal#123" syntax as ordinal lookup.
			if (trimmed.startsWith('#') || /^ordinal#\d+$/i.test(trimmed)) {
				const parsedOrd = Number.parseInt(trimmed.replace(/^ordinal#/i, '').replace(/^#/, ''), 10);
				if (Number.isFinite(parsedOrd) && parsedOrd > 0) {
					return this.LdrGetProcedureAddressEx(baseAddress, null, parsedOrd, _flags);
				}
			}

			// 1. Exact O(1) lookup in module's export table
			const exact = mod.exports.get(trimmed);
			if (exact !== undefined) {
				return { status: LdrNtStatus.STATUS_SUCCESS, procedureAddress: exact };
			}

			// 2. Case-insensitive fallback on module's export table
			const lower = trimmed.toLowerCase();
			for (const [k, v] of mod.exports.entries()) {
				if (k.toLowerCase() === lower) {
					return { status: LdrNtStatus.STATUS_SUCCESS, procedureAddress: v };
				}
			}

			// 3. O(1) fallback via PeStubRegistry
			if (registry) {
				const match = registry.resolveExport(mod.baseDllName, trimmed);
				if (match) {
					const va = (mod.baseAddress + (match.rva >>> 0)) >>> 0;
					mod.exports.set(match.name, va);
					if (match.ordinal > 0) mod.ordinals.set(match.ordinal, va);
					return { status: LdrNtStatus.STATUS_SUCCESS, procedureAddress: va };
				}
			}

			return { status: LdrNtStatus.STATUS_PROCEDURE_NOT_FOUND, procedureAddress: 0 };
		}

		if (ordinal > 0) {
			const ord = ordinal >>> 0;
			const byOrd = mod.ordinals.get(ord);
			if (byOrd !== undefined) {
				return { status: LdrNtStatus.STATUS_SUCCESS, procedureAddress: byOrd };
			}

			if (registry) {
				const match = registry.resolveExport(mod.baseDllName, ord);
				if (match) {
					const va = (mod.baseAddress + (match.rva >>> 0)) >>> 0;
					mod.ordinals.set(ord, va);
					if (match.name) mod.exports.set(match.name, va);
					return { status: LdrNtStatus.STATUS_SUCCESS, procedureAddress: va };
				}
			}

			return { status: LdrNtStatus.STATUS_ORDINAL_NOT_FOUND, procedureAddress: 0 };
		}

		return { status: LdrNtStatus.STATUS_INVALID_PARAMETER, procedureAddress: 0 };
	}

	// -------------------------------------------------------------------------
	// LdrFindResource_U / LdrAccessResource
	// -------------------------------------------------------------------------
	LdrFindResource_U(
		baseAddress: number,
		resourceInfo: LdrResourceInfo,
		level = 3,
	): { status: LdrNtStatusCode; resourceDataEntry: LdrResourceDataEntry | null } {
		if (level < 1 || level > 3) {
			return { status: LdrNtStatus.STATUS_INVALID_PARAMETER, resourceDataEntry: null };
		}
		const mod = this.modulesByBase.get(baseAddress >>> 0);
		if (!mod) {
			return { status: LdrNtStatus.STATUS_DLL_NOT_FOUND, resourceDataEntry: null };
		}

		const wantType = normalizeResourceId(resourceInfo.type);
		const typeMatches = mod.resources.filter((r) => normalizeResourceId(r.type) === wantType);
		if (typeMatches.length === 0) {
			return { status: LdrNtStatus.STATUS_RESOURCE_TYPE_NOT_FOUND, resourceDataEntry: null };
		}
		if (level === 1) {
			return { status: LdrNtStatus.STATUS_SUCCESS, resourceDataEntry: typeMatches[0].entry };
		}

		const wantName = normalizeResourceId(resourceInfo.name);
		const nameMatches = typeMatches.filter((r) => normalizeResourceId(r.name) === wantName);
		if (nameMatches.length === 0) {
			return { status: LdrNtStatus.STATUS_RESOURCE_NAME_NOT_FOUND, resourceDataEntry: null };
		}
		if (level === 2) {
			return { status: LdrNtStatus.STATUS_SUCCESS, resourceDataEntry: nameMatches[0].entry };
		}

		const wantLang = (resourceInfo.language ?? 0) >>> 0;
		if (wantLang === 0) {
			// Language 0 matches neutral (0) first, otherwise the first available language.
			const neutral = nameMatches.find((r) => r.language === 0);
			return {
				status: LdrNtStatus.STATUS_SUCCESS,
				resourceDataEntry: (neutral ?? nameMatches[0]).entry,
			};
		}

		const exactLang = nameMatches.find((r) => r.language === wantLang);
		if (exactLang) {
			return { status: LdrNtStatus.STATUS_SUCCESS, resourceDataEntry: exactLang.entry };
		}

		// Primary language fallback (low 10 bits), then neutral (0), matching Windows LdrFindResource_U.
		const primary = wantLang & 0x3ff;
		const primaryMatch = nameMatches.find((r) => (r.language & 0x3ff) === primary);
		if (primaryMatch) {
			return { status: LdrNtStatus.STATUS_SUCCESS, resourceDataEntry: primaryMatch.entry };
		}

		return { status: LdrNtStatus.STATUS_RESOURCE_LANG_NOT_FOUND, resourceDataEntry: null };
	}

	LdrAccessResource(
		baseAddress: number,
		resourceDataEntry: LdrResourceDataEntry | null,
	): { status: LdrNtStatusCode; dataAddress: number; size: number; data?: Uint8Array } {
		const mod = this.modulesByBase.get(baseAddress >>> 0);
		if (!mod) {
			return { status: LdrNtStatus.STATUS_DLL_NOT_FOUND, dataAddress: 0, size: 0 };
		}
		if (!resourceDataEntry) {
			return { status: LdrNtStatus.STATUS_INVALID_PARAMETER, dataAddress: 0, size: 0 };
		}

		const dataAddress = (mod.baseAddress + (resourceDataEntry.offsetToData >>> 0)) >>> 0;
		const size = resourceDataEntry.size >>> 0;
		let data = resourceDataEntry.data;
		if (!data && this.memory && size > 0) {
			data = this.memory.readBytes(dataAddress, size);
		}
		return {
			status: LdrNtStatus.STATUS_SUCCESS,
			dataAddress,
			size,
			data,
		};
	}

	// -------------------------------------------------------------------------
	// LdrEnumerateLoadedModules
	// -------------------------------------------------------------------------
	LdrEnumerateLoadedModules(
		flags: number,
		callback: LdrEnumerateCallback,
		context: unknown = null,
	): LdrNtStatusCode {
		if (flags !== 0 || typeof callback !== 'function') {
			return LdrNtStatus.STATUS_INVALID_PARAMETER;
		}
		const stop: LdrEnumerateStop = { stop: false };
		const snapshot = [...this.loadOrder];
		for (const mod of snapshot) {
			const ret = callback(mod, context, stop);
			if (stop.stop || ret === true) {
				break;
			}
		}
		return LdrNtStatus.STATUS_SUCCESS;
	}

	// -------------------------------------------------------------------------
	// LdrAddRefDll
	// -------------------------------------------------------------------------
	LdrAddRefDll(flags: number, baseAddress: number): LdrNtStatusCode {
		if ((flags & ~LDR_ADDREF_DLL_PIN) !== 0) {
			return LdrNtStatus.STATUS_INVALID_PARAMETER;
		}
		const mod = this.modulesByBase.get(baseAddress >>> 0);
		if (!mod) {
			return LdrNtStatus.STATUS_DLL_NOT_FOUND;
		}
		if ((flags & LDR_ADDREF_DLL_PIN) !== 0) {
			mod.flags = (mod.flags | LDRP_PINNED) >>> 0;
			mod.loadCount = LDR_PINNED_LOAD_COUNT;
		} else if ((mod.flags & LDRP_PINNED) === 0 && mod.loadCount !== LDR_PINNED_LOAD_COUNT) {
			mod.loadCount++;
		}
		return LdrNtStatus.STATUS_SUCCESS;
	}

	// -------------------------------------------------------------------------
	// LdrDisableThreadCalloutsForDll
	// -------------------------------------------------------------------------
	LdrDisableThreadCalloutsForDll(baseAddress: number): LdrNtStatusCode {
		const mod = this.modulesByBase.get(baseAddress >>> 0);
		if (!mod) {
			return LdrNtStatus.STATUS_DLL_NOT_FOUND;
		}
		mod.flags = (mod.flags | LDRP_DONT_CALL_FOR_THREADS) >>> 0;
		return LdrNtStatus.STATUS_SUCCESS;
	}

	// -------------------------------------------------------------------------
	// LdrRegisterDllNotification / LdrUnregisterDllNotification
	// -------------------------------------------------------------------------
	LdrRegisterDllNotification(
		flags: number,
		notificationFunction: LdrDllNotificationCallback,
		context: unknown = null,
	): { status: LdrNtStatusCode; cookie: number } {
		if (flags !== 0 || typeof notificationFunction !== 'function') {
			return { status: LdrNtStatus.STATUS_INVALID_PARAMETER, cookie: 0 };
		}
		const cookie = this.nextCookie++;
		this.notifications.set(cookie, {
			cookie,
			callback: notificationFunction,
			context,
		});
		return { status: LdrNtStatus.STATUS_SUCCESS, cookie };
	}

	LdrUnregisterDllNotification(cookie: number): LdrNtStatusCode {
		if (!this.notifications.delete(cookie)) {
			return LdrNtStatus.STATUS_INVALID_PARAMETER;
		}
		return LdrNtStatus.STATUS_SUCCESS;
	}

	// -------------------------------------------------------------------------
	// LdrQueryProcessModuleInformation
	// -------------------------------------------------------------------------
	LdrQueryProcessModuleInformation(maxBufferBytes?: number): {
		status: LdrNtStatusCode;
		modules: RtlProcessModuleInformation[];
		requiredSize: number;
	} {
		const modules: RtlProcessModuleInformation[] = this.loadOrder.map((mod) => {
			const slash = Math.max(mod.fullDllName.lastIndexOf('\\'), mod.fullDllName.lastIndexOf('/'));
			const offsetToFileName = slash >= 0 ? slash + 1 : 0;
			return {
				section: 0,
				mappedBase: mod.baseAddress,
				imageBase: mod.baseAddress,
				imageSize: mod.sizeOfImage,
				flags: mod.flags,
				loadOrderIndex: mod.loadOrderIndex,
				initOrderIndex: mod.initOrderIndex,
				loadCount: mod.loadCount,
				offsetToFileName,
				fullPathName: mod.fullDllName,
			};
		});

		const requiredSize = 4 + modules.length * RTL_PROCESS_MODULE_INFO_SIZE;
		if (maxBufferBytes !== undefined && maxBufferBytes < requiredSize) {
			return {
				status: LdrNtStatus.STATUS_INFO_LENGTH_MISMATCH,
				modules: [],
				requiredSize,
			};
		}

		return {
			status: LdrNtStatus.STATUS_SUCCESS,
			modules,
			requiredSize,
		};
	}

	// -------------------------------------------------------------------------
	// LdrShutdownProcess / LdrShutdownThread
	// -------------------------------------------------------------------------
	LdrShutdownProcess(): void {
		if (this.processShutdownCalled) return;
		this.processShutdownCalled = true;
		// Reverse load order per ReactOS LdrShutdownProcess.
		for (let i = this.loadOrder.length - 1; i >= 0; i--) {
			const mod = this.loadOrder[i];
			if ((mod.flags & LDRP_PROCESS_ATTACH_CALLED) !== 0) {
				this.onDllCallout?.(mod, 'process_detach');
			}
		}
	}

	LdrShutdownThread(): void {
		if (this.processShutdownCalled) return;
		for (let i = this.loadOrder.length - 1; i >= 0; i--) {
			const mod = this.loadOrder[i];
			if (
				(mod.flags & LDRP_PROCESS_ATTACH_CALLED) !== 0 &&
				(mod.flags & LDRP_DONT_CALL_FOR_THREADS) === 0
			) {
				this.onDllCallout?.(mod, 'thread_detach');
			}
		}
	}

	// -------------------------------------------------------------------------
	// LdrResolveDelayLoadedAPI
	// -------------------------------------------------------------------------
	LdrResolveDelayLoadedAPI(
		_parentModuleBase: number,
		descriptor: LdrDelayLoadDescriptor,
		failureDllHook?: LdrDelayLoadFailureHook | null,
		failureSystemHook?: LdrDelayLoadFailureHook | null,
		thunkAddress = 0,
		_flags = 0,
	): { status: LdrNtStatusCode; procedureAddress: number } {
		if (!descriptor || !descriptor.dllName) {
			return { status: LdrNtStatus.STATUS_INVALID_PARAMETER, procedureAddress: 0 };
		}

		const loaded = this.LdrLoadDll(null, 0, descriptor.dllName);
		if (loaded.status !== LdrNtStatus.STATUS_SUCCESS) {
			const fallback =
				failureDllHook?.(0, {
					dllName: descriptor.dllName,
					procedureName: descriptor.procedureName,
					ordinal: descriptor.ordinal,
				}) ??
				failureSystemHook?.(0, {
					dllName: descriptor.dllName,
					procedureName: descriptor.procedureName,
					ordinal: descriptor.ordinal,
				}) ??
				0;
			if (fallback !== 0) {
				if (thunkAddress !== 0 && this.memory) {
					this.memory.writeU32(thunkAddress >>> 0, fallback >>> 0);
				}
				return { status: LdrNtStatus.STATUS_SUCCESS, procedureAddress: fallback >>> 0 };
			}
			return { status: loaded.status, procedureAddress: 0 };
		}

		const proc = descriptor.importByName
			? this.LdrGetProcedureAddress(loaded.moduleHandle, descriptor.procedureName ?? null, 0)
			: this.LdrGetProcedureAddress(loaded.moduleHandle, null, descriptor.ordinal ?? 0);

		if (proc.status !== LdrNtStatus.STATUS_SUCCESS) {
			const fallback =
				failureDllHook?.(1, {
					dllName: descriptor.dllName,
					procedureName: descriptor.procedureName,
					ordinal: descriptor.ordinal,
				}) ??
				failureSystemHook?.(1, {
					dllName: descriptor.dllName,
					procedureName: descriptor.procedureName,
					ordinal: descriptor.ordinal,
				}) ??
				0;
			if (fallback !== 0) {
				if (thunkAddress !== 0 && this.memory) {
					this.memory.writeU32(thunkAddress >>> 0, fallback >>> 0);
				}
				return { status: LdrNtStatus.STATUS_SUCCESS, procedureAddress: fallback >>> 0 };
			}
			return { status: proc.status, procedureAddress: 0 };
		}

		if (thunkAddress !== 0 && this.memory) {
			this.memory.writeU32(thunkAddress >>> 0, proc.procedureAddress >>> 0);
		}
		return { status: LdrNtStatus.STATUS_SUCCESS, procedureAddress: proc.procedureAddress };
	}
}

// =============================================================================
// Part 2: 64-bit x86 MSVC/NTDLL Math Intrinsics (standalone + on NtdllCrt)
// =============================================================================

const U64_MASK = 0xffff_ffff_ffff_ffffn;
const I64_MIN = -0x8000_0000_0000_0000n;

export function join64(lo: number, hi: number): bigint {
	return (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
}

export function split64(value: bigint): { lo: number; hi: number } {
	const u = value & U64_MASK;
	return {
		lo: Number(u & 0xffff_ffffn) >>> 0,
		hi: Number((u >> 32n) & 0xffff_ffffn) >>> 0,
	};
}

export function allmul(a: bigint, b: bigint): bigint {
	return BigInt.asIntN(64, BigInt.asIntN(64, a) * BigInt.asIntN(64, b));
}

export function alldiv(dividend: bigint, divisor: bigint): bigint {
	const a = BigInt.asIntN(64, dividend);
	const b = BigInt.asIntN(64, divisor);
	if (b === 0n) {
		throw new RangeError('Division by zero in _alldiv');
	}
	if (a === I64_MIN && b === -1n) {
		return I64_MIN;
	}
	return BigInt.asIntN(64, a / b);
}

export function allrem(dividend: bigint, divisor: bigint): bigint {
	const a = BigInt.asIntN(64, dividend);
	const b = BigInt.asIntN(64, divisor);
	if (b === 0n) {
		throw new RangeError('Division by zero in _allrem');
	}
	if (a === I64_MIN && b === -1n) {
		return 0n;
	}
	return BigInt.asIntN(64, a % b);
}

export function aulldiv(dividend: bigint, divisor: bigint): bigint {
	const a = BigInt.asUintN(64, dividend);
	const b = BigInt.asUintN(64, divisor);
	if (b === 0n) {
		throw new RangeError('Division by zero in _aulldiv');
	}
	return BigInt.asUintN(64, a / b);
}

export function aullrem(dividend: bigint, divisor: bigint): bigint {
	const a = BigInt.asUintN(64, dividend);
	const b = BigInt.asUintN(64, divisor);
	if (b === 0n) {
		throw new RangeError('Division by zero in _aullrem');
	}
	return BigInt.asUintN(64, a % b);
}

export function allshl(value: bigint, shift: number): bigint {
	const s = shift & 0xff;
	if (s >= 64) return 0n;
	return BigInt.asIntN(64, BigInt.asUintN(64, value) << BigInt(s));
}

export function allshr(value: bigint, shift: number): bigint {
	const a = BigInt.asIntN(64, value);
	const s = shift & 0xff;
	if (s >= 64) {
		return a < 0n ? -1n : 0n;
	}
	return BigInt.asIntN(64, a >> BigInt(s));
}

export function aullshr(value: bigint, shift: number): bigint {
	const a = BigInt.asUintN(64, value);
	const s = shift & 0xff;
	if (s >= 64) return 0n;
	return BigInt.asUintN(64, a >> BigInt(s));
}

export function alldvrm(dividend: bigint, divisor: bigint): { quotient: bigint; remainder: bigint } {
	return {
		quotient: alldiv(dividend, divisor),
		remainder: allrem(dividend, divisor),
	};
}

export function aulldvrm(dividend: bigint, divisor: bigint): { quotient: bigint; remainder: bigint } {
	return {
		quotient: aulldiv(dividend, divisor),
		remainder: aullrem(dividend, divisor),
	};
}

// =============================================================================
// Part 3: NtdllCrt (NTDLL Exported C-Runtime)
// =============================================================================

export type CrtFormatArg = number | bigint | string;
export type CrtCompareFn = (ptrA: number, ptrB: number) => number;

const INT32_MAX = 2147483647;
const INT32_MIN = -2147483648;
const UINT32_MAX = 0xffffffff;

function digitValue(ch: number): number {
	if (ch >= 0x30 && ch <= 0x39) return ch - 0x30;
	if (ch >= 0x41 && ch <= 0x5a) return ch - 0x41 + 10;
	if (ch >= 0x61 && ch <= 0x7a) return ch - 0x61 + 10;
	return -1;
}

function formatPrintfString(
	mem: LdrCrtMemory,
	fmt: string,
	args: readonly CrtFormatArg[],
	isWideFmt: boolean,
): string {
	let out = '';
	let argIdx = 0;
	const nextArg = (): CrtFormatArg => (argIdx < args.length ? args[argIdx++] : 0);

	const readNarrowAt = (ptr: number): string => {
		if (ptr === 0) return '(null)';
		let s = '';
		let p = ptr >>> 0;
		for (let i = 0; i < 65536; i++) {
			const b = mem.readU8(p++);
			if (b === 0) break;
			s += String.fromCharCode(b);
		}
		return s;
	};

	const readWideAt = (ptr: number): string => {
		if (ptr === 0) return '(null)';
		let s = '';
		let p = ptr >>> 0;
		for (let i = 0; i < 65536; i++) {
			const w = mem.readU16(p);
			p = (p + 2) >>> 0;
			if (w === 0) break;
			s += String.fromCharCode(w);
		}
		return s;
	};

	let i = 0;
	while (i < fmt.length) {
		const ch = fmt[i];
		if (ch !== '%') {
			out += ch;
			i++;
			continue;
		}
		i++; // consume '%'
		if (i < fmt.length && fmt[i] === '%') {
			out += '%';
			i++;
			continue;
		}

		// Flags
		let leftAlign = false;
		let forceSign = false;
		let spaceSign = false;
		let zeroPad = false;
		let altForm = false;
		while (i < fmt.length) {
			const f = fmt[i];
			if (f === '-') leftAlign = true;
			else if (f === '+') forceSign = true;
			else if (f === ' ') spaceSign = true;
			else if (f === '0') zeroPad = true;
			else if (f === '#') altForm = true;
			else break;
			i++;
		}

		// Width
		let width = 0;
		if (i < fmt.length && fmt[i] === '*') {
			width = Number(nextArg()) | 0;
			if (width < 0) {
				leftAlign = true;
				width = -width;
			}
			i++;
		} else {
			while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') {
				width = width * 10 + (fmt.charCodeAt(i) - 48);
				i++;
			}
		}

		// Precision
		let hasPrecision = false;
		let precision = 0;
		if (i < fmt.length && fmt[i] === '.') {
			hasPrecision = true;
			i++;
			if (i < fmt.length && fmt[i] === '*') {
				const p = Number(nextArg()) | 0;
				if (p < 0) {
					hasPrecision = false;
				} else {
					precision = p;
				}
				i++;
			} else {
				while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') {
					precision = precision * 10 + (fmt.charCodeAt(i) - 48);
					i++;
				}
			}
		}

		// Length modifier
		let lenMod = '';
		if (fmt.startsWith('I64', i)) {
			lenMod = 'I64';
			i += 3;
		} else if (fmt.startsWith('I32', i)) {
			lenMod = 'I32';
			i += 3;
		} else if (fmt.startsWith('ll', i)) {
			lenMod = 'll';
			i += 2;
		} else if (fmt.startsWith('hh', i)) {
			lenMod = 'hh';
			i += 2;
		} else if (i < fmt.length && (fmt[i] === 'l' || fmt[i] === 'h' || fmt[i] === 'w' || fmt[i] === 'z' || fmt[i] === 'I')) {
			lenMod = fmt[i];
			i++;
		}

		if (i >= fmt.length) break;
		const spec = fmt[i++];
		const is64 = lenMod === 'll' || lenMod === 'I64';

		const applyWidth = (signPrefix: string, body: string, numeric: boolean): string => {
			const total = signPrefix.length + body.length;
			if (width <= total) return signPrefix + body;
			const padCount = width - total;
			if (leftAlign) {
				return signPrefix + body + ' '.repeat(padCount);
			}
			if (zeroPad && numeric && !hasPrecision) {
				return signPrefix + '0'.repeat(padCount) + body;
			}
			return ' '.repeat(padCount) + signPrefix + body;
		};

		if (spec === 'd' || spec === 'i') {
			const raw = nextArg();
			const val = is64
				? BigInt.asIntN(64, typeof raw === 'bigint' ? raw : BigInt(Math.trunc(Number(raw))))
				: BigInt(Number(raw) | 0);
			const neg = val < 0n;
			let digits = (neg ? -val : val).toString(10);
			if (hasPrecision && precision === 0 && val === 0n) {
				digits = '';
			} else if (hasPrecision && digits.length < precision) {
				digits = '0'.repeat(precision - digits.length) + digits;
			}
			const prefix = neg ? '-' : forceSign ? '+' : spaceSign ? ' ' : '';
			out += applyWidth(prefix, digits, true);
		} else if (spec === 'u' || spec === 'o' || spec === 'x' || spec === 'X') {
			const raw = nextArg();
			let uval: bigint;
			if (is64) {
				uval = BigInt.asUintN(64, typeof raw === 'bigint' ? raw : BigInt(Math.trunc(Number(raw))));
			} else if (typeof raw === 'bigint') {
				uval = BigInt.asUintN(32, raw);
			} else {
				uval = BigInt(Number(raw) >>> 0);
			}
			const base = spec === 'u' ? 10 : spec === 'o' ? 8 : 16;
			let digits = uval.toString(base);
			if (spec === 'X') digits = digits.toUpperCase();
			if (hasPrecision && precision === 0 && uval === 0n) {
				digits = '';
			} else if (hasPrecision && digits.length < precision) {
				digits = '0'.repeat(precision - digits.length) + digits;
			}
			let prefix = '';
			if (altForm && uval !== 0n) {
				if (spec === 'x') prefix = '0x';
				else if (spec === 'X') prefix = '0X';
				else if (spec === 'o' && !digits.startsWith('0')) prefix = '0';
			}
			out += applyWidth(prefix, digits, true);
		} else if (spec === 'p') {
			const raw = nextArg();
			const uval =
				typeof raw === 'bigint'
					? BigInt.asUintN(32, raw)
					: BigInt(Number(raw) >>> 0);
			const digits = uval.toString(16).toUpperCase().padStart(8, '0');
			out += applyWidth('', digits, false);
		} else if (spec === 's' || spec === 'S') {
			const raw = nextArg();
			let text: string;
			if (typeof raw === 'string') {
				text = raw;
			} else {
				const ptr = Number(raw) >>> 0;
				let useWide: boolean;
				if (lenMod === 'l' || lenMod === 'w') {
					useWide = true;
				} else if (lenMod === 'h') {
					useWide = false;
				} else if (spec === 's') {
					useWide = isWideFmt;
				} else {
					// %S is opposite of format string width in MSVC/NTDLL.
					useWide = !isWideFmt;
				}
				text = useWide ? readWideAt(ptr) : readNarrowAt(ptr);
			}
			if (hasPrecision && text.length > precision) {
				text = text.slice(0, precision);
			}
			out += applyWidth('', text, false);
		} else if (spec === 'c' || spec === 'C') {
			const raw = nextArg();
			let chStr: string;
			if (typeof raw === 'string') {
				chStr = raw.length > 0 ? raw[0] : '\0';
			} else {
				const code = Number(raw) >>> 0;
				const useWide =
					lenMod === 'l' || lenMod === 'w'
						? true
						: lenMod === 'h'
							? false
							: spec === 'c'
								? isWideFmt
								: !isWideFmt;
				chStr = String.fromCharCode(useWide ? code & 0xffff : code & 0xff);
			}
			out += applyWidth('', chStr, false);
		} else {
			out += '%' + spec;
		}
	}

	return out;
}

export class NtdllCrt {
	readonly mem: LdrCrtMemory;

	constructor(mem: LdrCrtMemory) {
		this.mem = mem;
	}

	// -------------------------------------------------------------------------
	// Memory operations
	// -------------------------------------------------------------------------

	memcpy(dst: number, src: number, count: number): number {
		const d = dst >>> 0;
		const s = src >>> 0;
		const n = count >>> 0;
		if (n === 0 || d === s) return d;
		const bytes = this.mem.readBytes(s, n);
		this.mem.writeBytes(d, bytes);
		return d;
	}

	memmove(dst: number, src: number, count: number): number {
		const d = dst >>> 0;
		const s = src >>> 0;
		const n = count >>> 0;
		if (n === 0 || d === s) return d;
		// readBytes returns a detached copy, safely handling overlapping ranges.
		const bytes = this.mem.readBytes(s, n);
		this.mem.writeBytes(d, bytes);
		return d;
	}

	memset(dst: number, val: number, count: number): number {
		const d = dst >>> 0;
		const n = count >>> 0;
		const b = val & 0xff;
		if (n === 0) return d;
		const fill = new Uint8Array(n);
		if (b !== 0) fill.fill(b);
		this.mem.writeBytes(d, fill);
		return d;
	}

	memcmp(buf1: number, buf2: number, count: number): number {
		let p1 = buf1 >>> 0;
		let p2 = buf2 >>> 0;
		const n = count >>> 0;
		for (let i = 0; i < n; i++) {
			const a = this.mem.readU8(p1++);
			const b = this.mem.readU8(p2++);
			if (a !== b) return a - b;
		}
		return 0;
	}

	memchr(buf: number, ch: number, count: number): number {
		let p = buf >>> 0;
		const target = ch & 0xff;
		const n = count >>> 0;
		for (let i = 0; i < n; i++) {
			if (this.mem.readU8(p) === target) return p >>> 0;
			p = (p + 1) >>> 0;
		}
		return 0;
	}

	// -------------------------------------------------------------------------
	// Character classification & case conversion
	// -------------------------------------------------------------------------

	tolower(ch: number): number {
		const c = ch & 0xff;
		return c >= 0x41 && c <= 0x5a ? c + 32 : c;
	}

	toupper(ch: number): number {
		const c = ch & 0xff;
		return c >= 0x61 && c <= 0x7a ? c - 32 : c;
	}

	towlower(ch: number): number {
		const c = ch & 0xffff;
		if (c >= 0x41 && c <= 0x5a) return c + 32;
		if (c >= 0x80) {
			const lower = String.fromCharCode(c).toLowerCase();
			if (lower.length === 1) return lower.charCodeAt(0);
		}
		return c;
	}

	towupper(ch: number): number {
		const c = ch & 0xffff;
		if (c >= 0x61 && c <= 0x7a) return c - 32;
		if (c >= 0x80) {
			const upper = String.fromCharCode(c).toUpperCase();
			if (upper.length === 1) return upper.charCodeAt(0);
		}
		return c;
	}

	isdigit(ch: number): number {
		const c = ch & 0xff;
		return c >= 0x30 && c <= 0x39 ? 1 : 0;
	}

	isxdigit(ch: number): number {
		const c = ch & 0xff;
		return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66) ? 1 : 0;
	}

	isalpha(ch: number): number {
		const c = ch & 0xff;
		return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) ? 1 : 0;
	}

	isalnum(ch: number): number {
		return this.isalpha(ch) || this.isdigit(ch) ? 1 : 0;
	}

	isspace(ch: number): number {
		const c = ch & 0xff;
		return c === 0x20 || (c >= 0x09 && c <= 0x0d) ? 1 : 0;
	}

	// -------------------------------------------------------------------------
	// Narrow string operations
	// -------------------------------------------------------------------------

	strlen(str: number): number {
		let p = str >>> 0;
		let len = 0;
		while (this.mem.readU8(p) !== 0) {
			p = (p + 1) >>> 0;
			len++;
		}
		return len;
	}

	strnlen(str: number, maxCount: number): number {
		let p = str >>> 0;
		const limit = maxCount >>> 0;
		let len = 0;
		while (len < limit && this.mem.readU8(p) !== 0) {
			p = (p + 1) >>> 0;
			len++;
		}
		return len;
	}

	strcmp(s1: number, s2: number): number {
		let p1 = s1 >>> 0;
		let p2 = s2 >>> 0;
		for (;;) {
			const a = this.mem.readU8(p1++);
			const b = this.mem.readU8(p2++);
			if (a !== b || a === 0) return a - b;
		}
	}

	strncmp(s1: number, s2: number, count: number): number {
		let p1 = s1 >>> 0;
		let p2 = s2 >>> 0;
		const n = count >>> 0;
		for (let i = 0; i < n; i++) {
			const a = this.mem.readU8(p1++);
			const b = this.mem.readU8(p2++);
			if (a !== b || a === 0) return a - b;
		}
		return 0;
	}

	_stricmp(s1: number, s2: number): number {
		let p1 = s1 >>> 0;
		let p2 = s2 >>> 0;
		for (;;) {
			const a = this.tolower(this.mem.readU8(p1++));
			const b = this.tolower(this.mem.readU8(p2++));
			if (a !== b || a === 0) return a - b;
		}
	}

	_strnicmp(s1: number, s2: number, count: number): number {
		let p1 = s1 >>> 0;
		let p2 = s2 >>> 0;
		const n = count >>> 0;
		for (let i = 0; i < n; i++) {
			const a = this.tolower(this.mem.readU8(p1++));
			const b = this.tolower(this.mem.readU8(p2++));
			if (a !== b || a === 0) return a - b;
		}
		return 0;
	}

	strcpy(dst: number, src: number): number {
		let d = dst >>> 0;
		let s = src >>> 0;
		for (;;) {
			const b = this.mem.readU8(s++);
			this.mem.writeU8(d++, b);
			if (b === 0) break;
		}
		return dst >>> 0;
	}

	strncpy(dst: number, src: number, count: number): number {
		let d = dst >>> 0;
		let s = src >>> 0;
		const n = count >>> 0;
		let ended = false;
		for (let i = 0; i < n; i++) {
			if (!ended) {
				const b = this.mem.readU8(s++);
				this.mem.writeU8(d++, b);
				if (b === 0) ended = true;
			} else {
				this.mem.writeU8(d++, 0);
			}
		}
		return dst >>> 0;
	}

	strcat(dst: number, src: number): number {
		const d = dst >>> 0;
		const end = (d + this.strlen(d)) >>> 0;
		this.strcpy(end, src);
		return d;
	}

	strncat(dst: number, src: number, count: number): number {
		const d = dst >>> 0;
		let out = (d + this.strlen(d)) >>> 0;
		let s = src >>> 0;
		const n = count >>> 0;
		for (let i = 0; i < n; i++) {
			const b = this.mem.readU8(s++);
			if (b === 0) break;
			this.mem.writeU8(out++, b);
		}
		this.mem.writeU8(out, 0);
		return d;
	}

	strchr(str: number, ch: number): number {
		let p = str >>> 0;
		const target = ch & 0xff;
		for (;;) {
			const b = this.mem.readU8(p);
			if (b === target) return p >>> 0;
			if (b === 0) return 0;
			p = (p + 1) >>> 0;
		}
	}

	strrchr(str: number, ch: number): number {
		let p = str >>> 0;
		const target = ch & 0xff;
		let last = 0;
		for (;;) {
			const b = this.mem.readU8(p);
			if (b === target) last = p >>> 0;
			if (b === 0) return last;
			p = (p + 1) >>> 0;
		}
	}

	strstr(haystack: number, needle: number): number {
		const h = haystack >>> 0;
		const n = needle >>> 0;
		const first = this.mem.readU8(n);
		if (first === 0) return h;
		let p = h;
		for (;;) {
			const b = this.mem.readU8(p);
			if (b === 0) return 0;
			if (b === first) {
				let i = 1;
				for (;;) {
					const nb = this.mem.readU8((n + i) >>> 0);
					if (nb === 0) return p >>> 0;
					const hb = this.mem.readU8((p + i) >>> 0);
					if (hb !== nb) break;
					i++;
				}
			}
			p = (p + 1) >>> 0;
		}
	}

	// -------------------------------------------------------------------------
	// Wide (UTF-16LE) string operations
	// -------------------------------------------------------------------------

	wcslen(str: number): number {
		let p = str >>> 0;
		let len = 0;
		while (this.mem.readU16(p) !== 0) {
			p = (p + 2) >>> 0;
			len++;
		}
		return len;
	}

	wcsnlen(str: number, maxCount: number): number {
		let p = str >>> 0;
		const limit = maxCount >>> 0;
		let len = 0;
		while (len < limit && this.mem.readU16(p) !== 0) {
			p = (p + 2) >>> 0;
			len++;
		}
		return len;
	}

	wcscmp(s1: number, s2: number): number {
		let p1 = s1 >>> 0;
		let p2 = s2 >>> 0;
		for (;;) {
			const a = this.mem.readU16(p1);
			const b = this.mem.readU16(p2);
			p1 = (p1 + 2) >>> 0;
			p2 = (p2 + 2) >>> 0;
			if (a !== b || a === 0) return a - b;
		}
	}

	wcsncmp(s1: number, s2: number, count: number): number {
		let p1 = s1 >>> 0;
		let p2 = s2 >>> 0;
		const n = count >>> 0;
		for (let i = 0; i < n; i++) {
			const a = this.mem.readU16(p1);
			const b = this.mem.readU16(p2);
			p1 = (p1 + 2) >>> 0;
			p2 = (p2 + 2) >>> 0;
			if (a !== b || a === 0) return a - b;
		}
		return 0;
	}

	_wcsicmp(s1: number, s2: number): number {
		let p1 = s1 >>> 0;
		let p2 = s2 >>> 0;
		for (;;) {
			const a = this.towlower(this.mem.readU16(p1));
			const b = this.towlower(this.mem.readU16(p2));
			p1 = (p1 + 2) >>> 0;
			p2 = (p2 + 2) >>> 0;
			if (a !== b || a === 0) return a - b;
		}
	}

	_wcsnicmp(s1: number, s2: number, count: number): number {
		let p1 = s1 >>> 0;
		let p2 = s2 >>> 0;
		const n = count >>> 0;
		for (let i = 0; i < n; i++) {
			const a = this.towlower(this.mem.readU16(p1));
			const b = this.towlower(this.mem.readU16(p2));
			p1 = (p1 + 2) >>> 0;
			p2 = (p2 + 2) >>> 0;
			if (a !== b || a === 0) return a - b;
		}
		return 0;
	}

	wcscpy(dst: number, src: number): number {
		let d = dst >>> 0;
		let s = src >>> 0;
		for (;;) {
			const w = this.mem.readU16(s);
			s = (s + 2) >>> 0;
			this.mem.writeU16(d, w);
			d = (d + 2) >>> 0;
			if (w === 0) break;
		}
		return dst >>> 0;
	}

	wcsncpy(dst: number, src: number, count: number): number {
		let d = dst >>> 0;
		let s = src >>> 0;
		const n = count >>> 0;
		let ended = false;
		for (let i = 0; i < n; i++) {
			if (!ended) {
				const w = this.mem.readU16(s);
				s = (s + 2) >>> 0;
				this.mem.writeU16(d, w);
				d = (d + 2) >>> 0;
				if (w === 0) ended = true;
			} else {
				this.mem.writeU16(d, 0);
				d = (d + 2) >>> 0;
			}
		}
		return dst >>> 0;
	}

	wcscat(dst: number, src: number): number {
		const d = dst >>> 0;
		const end = (d + this.wcslen(d) * 2) >>> 0;
		this.wcscpy(end, src);
		return d;
	}

	wcsncat(dst: number, src: number, count: number): number {
		const d = dst >>> 0;
		let out = (d + this.wcslen(d) * 2) >>> 0;
		let s = src >>> 0;
		const n = count >>> 0;
		for (let i = 0; i < n; i++) {
			const w = this.mem.readU16(s);
			s = (s + 2) >>> 0;
			if (w === 0) break;
			this.mem.writeU16(out, w);
			out = (out + 2) >>> 0;
		}
		this.mem.writeU16(out, 0);
		return d;
	}

	wcschr(str: number, ch: number): number {
		let p = str >>> 0;
		const target = ch & 0xffff;
		for (;;) {
			const w = this.mem.readU16(p);
			if (w === target) return p >>> 0;
			if (w === 0) return 0;
			p = (p + 2) >>> 0;
		}
	}

	wcsrchr(str: number, ch: number): number {
		let p = str >>> 0;
		const target = ch & 0xffff;
		let last = 0;
		for (;;) {
			const w = this.mem.readU16(p);
			if (w === target) last = p >>> 0;
			if (w === 0) return last;
			p = (p + 2) >>> 0;
		}
	}

	wcsstr(haystack: number, needle: number): number {
		const h = haystack >>> 0;
		const n = needle >>> 0;
		const first = this.mem.readU16(n);
		if (first === 0) return h;
		let p = h;
		for (;;) {
			const w = this.mem.readU16(p);
			if (w === 0) return 0;
			if (w === first) {
				let i = 1;
				for (;;) {
					const nw = this.mem.readU16((n + i * 2) >>> 0);
					if (nw === 0) return p >>> 0;
					const hw = this.mem.readU16((p + i * 2) >>> 0);
					if (hw !== nw) break;
					i++;
				}
			}
			p = (p + 2) >>> 0;
		}
	}

	// -------------------------------------------------------------------------
	// Numeric parsing & conversion
	// -------------------------------------------------------------------------

	private parseInteger(
		str: number,
		wide: boolean,
		endPtrAddr: number,
		radix: number,
		signed: boolean,
		bits: 32 | 64,
	): bigint {
		const step = wide ? 2 : 1;
		const readChar = (addr: number): number => (wide ? this.mem.readU16(addr) : this.mem.readU8(addr));
		let p = str >>> 0;

		while (this.isspace(readChar(p))) {
			p = (p + step) >>> 0;
		}

		let neg = false;
		const signCh = readChar(p);
		if (signCh === 0x2d) {
			neg = true;
			p = (p + step) >>> 0;
		} else if (signCh === 0x2b) {
			p = (p + step) >>> 0;
		}

		let base = radix | 0;
		if (base === 0) {
			const c0 = readChar(p);
			if (c0 === 0x30) {
				const c1 = readChar((p + step) >>> 0);
				if (c1 === 0x78 || c1 === 0x58) {
					base = 16;
					p = (p + step * 2) >>> 0;
				} else {
					base = 8;
				}
			} else {
				base = 10;
			}
		} else if (base === 16) {
			const c0 = readChar(p);
			const c1 = readChar((p + step) >>> 0);
			if (c0 === 0x30 && (c1 === 0x78 || c1 === 0x58)) {
				p = (p + step * 2) >>> 0;
			}
		}

		if (base < 2 || base > 36) {
			if (endPtrAddr !== 0) this.mem.writeU32(endPtrAddr >>> 0, str >>> 0);
			return 0n;
		}

		const bigBase = BigInt(base);
		let acc = 0n;
		let anyDigit = false;
		for (;;) {
			const dv = digitValue(readChar(p));
			if (dv < 0 || dv >= base) break;
			anyDigit = true;
			acc = acc * bigBase + BigInt(dv);
			p = (p + step) >>> 0;
		}

		if (endPtrAddr !== 0) {
			this.mem.writeU32(endPtrAddr >>> 0, anyDigit ? p >>> 0 : str >>> 0);
		}
		if (!anyDigit) return 0n;

		if (bits === 64) {
			if (signed) {
				const val = neg ? -acc : acc;
				const max64 = 0x7fff_ffff_ffff_ffffn;
				if (val > max64) return max64;
				if (val < I64_MIN) return I64_MIN;
				return val;
			}
			const u = neg ? BigInt.asUintN(64, -acc) : acc;
			return u > U64_MASK ? U64_MASK : u;
		}

		if (signed) {
			const val = neg ? -acc : acc;
			if (val > BigInt(INT32_MAX)) return BigInt(INT32_MAX);
			if (val < BigInt(INT32_MIN)) return BigInt(INT32_MIN);
			return val;
		}

		if (acc > BigInt(UINT32_MAX)) {
			return BigInt(UINT32_MAX);
		}
		return neg ? BigInt((-Number(acc)) >>> 0) : acc;
	}

	atoi(str: number): number {
		return Number(this.parseInteger(str, false, 0, 10, true, 32)) | 0;
	}

	atol(str: number): number {
		return this.atoi(str);
	}

	_atoi64(str: number): bigint {
		return this.parseInteger(str, false, 0, 10, true, 64);
	}

	_wtoi(str: number): number {
		return Number(this.parseInteger(str, true, 0, 10, true, 32)) | 0;
	}

	_wtol(str: number): number {
		return this._wtoi(str);
	}

	strtol(str: number, endPtrAddr: number, radix: number): number {
		return Number(this.parseInteger(str, false, endPtrAddr, radix, true, 32)) | 0;
	}

	strtoul(str: number, endPtrAddr: number, radix: number): number {
		return Number(this.parseInteger(str, false, endPtrAddr, radix, false, 32)) >>> 0;
	}

	wcstol(str: number, endPtrAddr: number, radix: number): number {
		return Number(this.parseInteger(str, true, endPtrAddr, radix, true, 32)) | 0;
	}

	wcstoul(str: number, endPtrAddr: number, radix: number): number {
		return Number(this.parseInteger(str, true, endPtrAddr, radix, false, 32)) >>> 0;
	}

	private writeNarrowString(buf: number, text: string): number {
		let p = buf >>> 0;
		for (let i = 0; i < text.length; i++) {
			this.mem.writeU8(p++, text.charCodeAt(i) & 0xff);
		}
		this.mem.writeU8(p, 0);
		return buf >>> 0;
	}

	private writeWideString(buf: number, text: string): number {
		let p = buf >>> 0;
		for (let i = 0; i < text.length; i++) {
			this.mem.writeU16(p, text.charCodeAt(i) & 0xffff);
			p = (p + 2) >>> 0;
		}
		this.mem.writeU16(p, 0);
		return buf >>> 0;
	}

	_itoa(value: number, buf: number, radix: number): number {
		const base = radix >= 2 && radix <= 36 ? radix | 0 : 10;
		const text = base === 10 ? (value | 0).toString(10) : (value >>> 0).toString(base);
		return this.writeNarrowString(buf, text);
	}

	_itow(value: number, buf: number, radix: number): number {
		const base = radix >= 2 && radix <= 36 ? radix | 0 : 10;
		const text = base === 10 ? (value | 0).toString(10) : (value >>> 0).toString(base);
		return this.writeWideString(buf, text);
	}

	_ultoa(value: number, buf: number, radix: number): number {
		const base = radix >= 2 && radix <= 36 ? radix | 0 : 10;
		return this.writeNarrowString(buf, (value >>> 0).toString(base));
	}

	_ultow(value: number, buf: number, radix: number): number {
		const base = radix >= 2 && radix <= 36 ? radix | 0 : 10;
		return this.writeWideString(buf, (value >>> 0).toString(base));
	}

	// -------------------------------------------------------------------------
	// Formatting: sprintf / _snprintf / _vsnprintf / swprintf / _snwprintf / _vsnwprintf
	// -------------------------------------------------------------------------

	private readNarrowFormat(fmt: number | string): string {
		if (typeof fmt === 'string') return fmt;
		let s = '';
		let p = fmt >>> 0;
		for (let i = 0; i < 65536; i++) {
			const b = this.mem.readU8(p++);
			if (b === 0) break;
			s += String.fromCharCode(b);
		}
		return s;
	}

	private readWideFormat(fmt: number | string): string {
		if (typeof fmt === 'string') return fmt;
		let s = '';
		let p = fmt >>> 0;
		for (let i = 0; i < 65536; i++) {
			const w = this.mem.readU16(p);
			p = (p + 2) >>> 0;
			if (w === 0) break;
			s += String.fromCharCode(w);
		}
		return s;
	}

	_vsnprintf(buf: number, count: number, fmt: number | string, args: readonly CrtFormatArg[]): number {
		const formatted = formatPrintfString(this.mem, this.readNarrowFormat(fmt), args, false);
		const limit = count >>> 0;
		if (buf === 0 || limit === 0) {
			return formatted.length;
		}
		if (formatted.length < limit) {
			this.writeNarrowString(buf, formatted);
			return formatted.length;
		}
		// MSVC/NTDLL _vsnprintf writes exactly `count` bytes without NUL when length >= count,
		// returning count if length === count and -1 if truncated.
		let p = buf >>> 0;
		for (let i = 0; i < limit; i++) {
			this.mem.writeU8(p++, formatted.charCodeAt(i) & 0xff);
		}
		return formatted.length === limit ? limit : -1;
	}

	_snprintf(buf: number, count: number, fmt: number | string, ...args: CrtFormatArg[]): number {
		return this._vsnprintf(buf, count, fmt, args);
	}

	sprintf(buf: number, fmt: number | string, ...args: CrtFormatArg[]): number {
		const formatted = formatPrintfString(this.mem, this.readNarrowFormat(fmt), args, false);
		this.writeNarrowString(buf, formatted);
		return formatted.length;
	}

	_vsnwprintf(buf: number, count: number, fmt: number | string, args: readonly CrtFormatArg[]): number {
		const formatted = formatPrintfString(this.mem, this.readWideFormat(fmt), args, true);
		const limit = count >>> 0;
		if (buf === 0 || limit === 0) {
			return formatted.length;
		}
		if (formatted.length < limit) {
			this.writeWideString(buf, formatted);
			return formatted.length;
		}
		let p = buf >>> 0;
		for (let i = 0; i < limit; i++) {
			this.mem.writeU16(p, formatted.charCodeAt(i) & 0xffff);
			p = (p + 2) >>> 0;
		}
		return formatted.length === limit ? limit : -1;
	}

	_snwprintf(buf: number, count: number, fmt: number | string, ...args: CrtFormatArg[]): number {
		return this._vsnwprintf(buf, count, fmt, args);
	}

	swprintf(buf: number, fmt: number | string, ...args: CrtFormatArg[]): number {
		const formatted = formatPrintfString(this.mem, this.readWideFormat(fmt), args, true);
		this.writeWideString(buf, formatted);
		return formatted.length;
	}

	// -------------------------------------------------------------------------
	// Algorithms: qsort / bsearch
	// -------------------------------------------------------------------------

	qsort(base: number, num: number, size: number, compare: CrtCompareFn): void {
		const b = base >>> 0;
		const n = num >>> 0;
		const elemSize = size >>> 0;
		if (n <= 1 || elemSize === 0) return;

		// Sort indices via JS stable Timsort while comparing guest element addresses,
		// then write the reordered bytes back in one contiguous pass.
		const indices = new Uint32Array(n);
		for (let i = 0; i < n; i++) indices[i] = i;

		const sorted = Array.from(indices).sort((ia, ib) => {
			const addrA = (b + ia * elemSize) >>> 0;
			const addrB = (b + ib * elemSize) >>> 0;
			return compare(addrA, addrB);
		});

		const totalBytes = n * elemSize;
		const snapshot = this.mem.readBytes(b, totalBytes);
		const reordered = new Uint8Array(totalBytes);
		for (let i = 0; i < n; i++) {
			const srcOff = sorted[i] * elemSize;
			reordered.set(snapshot.subarray(srcOff, srcOff + elemSize), i * elemSize);
		}
		this.mem.writeBytes(b, reordered);
	}

	bsearch(key: number, base: number, num: number, size: number, compare: CrtCompareFn): number {
		const k = key >>> 0;
		const b = base >>> 0;
		const elemSize = size >>> 0;
		let lo = 0;
		let hi = (num >>> 0) - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >>> 1;
			const midAddr = (b + mid * elemSize) >>> 0;
			const cmp = compare(k, midAddr);
			if (cmp === 0) return midAddr;
			if (cmp < 0) hi = mid - 1;
			else lo = mid + 1;
		}
		return 0;
	}

	// -------------------------------------------------------------------------
	// 64-bit x86 MSVC/NTDLL math intrinsics
	// -------------------------------------------------------------------------

	_allmul(a: bigint, b: bigint): bigint {
		return allmul(a, b);
	}

	_alldiv(dividend: bigint, divisor: bigint): bigint {
		return alldiv(dividend, divisor);
	}

	_allrem(dividend: bigint, divisor: bigint): bigint {
		return allrem(dividend, divisor);
	}

	_aulldiv(dividend: bigint, divisor: bigint): bigint {
		return aulldiv(dividend, divisor);
	}

	_aullrem(dividend: bigint, divisor: bigint): bigint {
		return aullrem(dividend, divisor);
	}

	_allshl(value: bigint, shift: number): bigint {
		return allshl(value, shift);
	}

	_allshr(value: bigint, shift: number): bigint {
		return allshr(value, shift);
	}

	_aullshr(value: bigint, shift: number): bigint {
		return aullshr(value, shift);
	}

	_alldvrm(dividend: bigint, divisor: bigint): { quotient: bigint; remainder: bigint } {
		return alldvrm(dividend, divisor);
	}

	_aulldvrm(dividend: bigint, divisor: bigint): { quotient: bigint; remainder: bigint } {
		return aulldvrm(dividend, divisor);
	}
}
