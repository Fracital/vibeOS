// Real PE32 (i386) image and multi-DLL loader for the x86-32 Win32 HRT kernel runner.
// Maps headers and sections into GuestMemory, zeroes BSS, applies .reloc base
// relocations, parses export tables (including forwarded exports) and .rsrc resources,
// resolves guest-to-guest DLL imports recursively, and patches remaining IAT entries
// with synthetic HRT thunk addresses in 0xF100_0000..0xF1FF_FFFF.

import { parsePeImage, PeParseError } from '../pe';
import { PeMachine, type PeImageInfo } from '../types';
import {
	alignUp,
	DEFAULT_IMAGE_BASE,
	DYNAMIC_ALLOC_BASE,
	GuestMemory,
	HLE_THUNK_BASE,
	HLE_THUNK_LIMIT,
	HLE_THUNK_STRIDE,
	PAGE_SIZE,
	STACK_LIMIT,
	STACK_TOP,
} from './memory';
import { ResourceTable } from './resources';
import { getLoadedPeStubRegistry, getPeStubRegistry, type PeStubRegistry } from '../peStubPack';

const IMAGE_DIRECTORY_ENTRY_EXPORT = 0;
const IMAGE_DIRECTORY_ENTRY_IMPORT = 1;
const IMAGE_DIRECTORY_ENTRY_BASERELOC = 5;
const IMAGE_DIRECTORY_ENTRY_TLS = 9;

const IMAGE_REL_BASED_ABSOLUTE = 0;
const IMAGE_REL_BASED_HIGH = 1;
const IMAGE_REL_BASED_LOW = 2;
const IMAGE_REL_BASED_HIGHLOW = 3;
const IMAGE_REL_BASED_DIR64 = 10;

const MIN_MODULE_BASE = 0x0030_0000;
const LOW_FIXED_EXE_BASE = 0x0001_0000;

// DLLs that always route to HRT thunks instead of loading guest x86 binaries
// (for example ANGLE/SwiftShader/D3DCompiler/Supermium runtime shims).
export const HLE_OVERRIDE_DLLS = new Set<string>([
	'libegl.dll',
	'libglesv2.dll',
	'vk_swiftshader.dll',
	'd3dcompiler_47.dll',
	'chrome_elf.dll',
	'progwrp.dll',
	'ffmpeg.dll',
]);

// Stateless pure leaf CRT functions that can be HRT-interposed even when a guest
// msvcrt.dll is loaded, avoiding slow byte-by-byte guest x86 string/memory loops.
const HLE_INTERPOSED_CRT_FUNCS = new Set<string>([
	'memcpy',
	'memmove',
	'memset',
	'memcmp',
	'memchr',
	'strlen',
	'wcslen',
	'strcpy',
	'wcscpy',
	'strcmp',
	'wcscmp',
	'strchr',
	'wcschr',
]);

export interface HleThunkEntry {
	id: number;
	thunkAddr: number;
	dllName: string;
	funcName: string;
	ordinal: number | null;
}

export class HleImportRegistry {
	private nextId = 0;
	private readonly byKey = new Map<string, HleThunkEntry>();
	private readonly entries: HleThunkEntry[] = [];

	private makeKey(dllName: string, funcName: string, ordinal: number | null): string {
		const normDll = dllName.toLowerCase();
		if (ordinal !== null) {
			return `${normDll}!#${ordinal}`;
		}
		return `${normDll}!${funcName}`;
	}

	register(dllName: string, funcName: string, ordinal: number | null = null): HleThunkEntry {
		const key = this.makeKey(dllName, funcName, ordinal);
		const existing = this.byKey.get(key);
		if (existing) return existing;

		const id = this.nextId++;
		const thunkAddr = (HLE_THUNK_BASE + id * HLE_THUNK_STRIDE) >>> 0;
		if (thunkAddr >= HLE_THUNK_LIMIT) {
			throw new Error('HRT import thunk address space exhausted');
		}
		const entry: HleThunkEntry = {
			id,
			thunkAddr,
			dllName: dllName.toLowerCase(),
			funcName,
			ordinal,
		};
		this.byKey.set(key, entry);
		this.entries[id] = entry;
		return entry;
	}

	getThunkIndex(thunkAddr: number): number {
		const addr = thunkAddr >>> 0;
		if (addr < HLE_THUNK_BASE || addr >= HLE_THUNK_LIMIT) return -1;
		const offset = (addr - HLE_THUNK_BASE) >>> 0;
		// Allow +2 Win32 hotpatch prologue jumps within the 4-byte thunk slot.
		const idx = offset >>> 2;
		return idx < this.entries.length ? idx : -1;
	}

	getThunkCount(): number {
		return this.entries.length;
	}

	resolve(thunkAddr: number): HleThunkEntry | null {
		const idx = this.getThunkIndex(thunkAddr);
		return idx >= 0 ? (this.entries[idx] ?? null) : null;
	}

	resolveByName(dllName: string, funcName: string, ordinal: number | null = null): HleThunkEntry | null {
		return this.byKey.get(this.makeKey(dllName, funcName, ordinal)) ?? null;
	}

	list(): HleThunkEntry[] {
		return this.entries.slice();
	}
}

export interface ParsedExports {
	dllName: string;
	ordinalBase: number;
	byName: Map<string, number>;
	byOrdinal: Map<number, number>;
	forwarded: Map<string, string>;
	forwardedByOrdinal: Map<number, string>;
}

export interface ResolvedImportRecord {
	dllName: string;
	funcName: string;
	ordinal: number | null;
	iatAddr: number;
	thunkAddr: number;
	// set when no guest DLL file supplied the import and PeStubRegistry lists the export
	stub?: boolean;
}

// how ModuleLoader satisfied each IAT slot it patched
export interface ImportResolutionStats {
	// export of a guest DLL loaded from a real file, or a CRT data export
	guest: number;
	// HRT thunk for a system DLL export that PeStubRegistry lists
	stub: number;
	// HRT thunk with no stub evidence: pack not loaded yet, ordinal import, API set,
	// or an export the pack's partial export list does not carry
	hle: number;
	// HRT thunk for a DLL that is neither on disk nor in PeStubRegistry
	unknownDll: number;
	// DLL loaded from a file, but the export was missing, so it fell back to an HRT thunk
	guestMissing: number;
}

let stubWarmRequested = false;

// starts the one shared pack download in a browser; Node callers (tests, tooling)
// install the registry themselves with setPeStubRegistry, so nothing is fetched there
function warmPeStubRegistry(): void {
	if (stubWarmRequested || getLoadedPeStubRegistry()) return;
	stubWarmRequested = true;
	if (typeof window === 'undefined' || typeof fetch !== 'function') return;
	void getPeStubRegistry().catch(() => null);
}

export interface ParsedTlsDirectory {
	tlsDataStart: number;
	tlsDataEnd: number;
	tlsIndexAddr: number;
	tlsCallbacksAddr: number;
	tlsZeroFillSize: number;
	characteristics: number;
}

export interface LoadedPeImage {
	info: PeImageInfo;
	loadBase: number;
	sizeOfImage: number;
	entryPoint: number;
	stackTop: number;
	stackLimit: number;
	relocationsApplied: number;
	resolvedImports: ResolvedImportRecord[];
	exports?: ParsedExports;
	resources?: ResourceTable | null;
	tls?: ParsedTlsDirectory | null;
}

export interface LoadedModule {
	name: string;
	loadBase: number;
	sizeOfImage: number;
	entryPoint: number;
	info: PeImageInfo;
	exports: ParsedExports;
	resources: ResourceTable | null;
	tls?: ParsedTlsDirectory | null;
	dllMainRva?: number;
	isDll: boolean;
	relocationsApplied: number;
	resolvedImports: ResolvedImportRecord[];
}

export interface LoadPeOptions {
	preferredBase?: number;
	pid?: number;
	tid?: number;
}

export type DllFileResolver = (dllName: string) => Uint8Array | null;

export interface DllMainEntry {
	hModule: number;
	entryPoint: number;
	name: string;
}

export interface LoadDllResult {
	module: LoadedModule;
	dllMains: DllMainEntry[];
}

export interface LoadExeResult {
	module: LoadedModule;
	loadedImage: LoadedPeImage;
	dllMains: DllMainEntry[];
}

function createEmptyExports(): ParsedExports {
	return {
		dllName: '',
		ordinalBase: 1,
		byName: new Map<string, number>(),
		byOrdinal: new Map<number, number>(),
		forwarded: new Map<string, string>(),
		forwardedByOrdinal: new Map<number, string>(),
	};
}

export function parseExportTable(
	mem: GuestMemory,
	imageBase: number,
	pe: PeImageInfo,
): ParsedExports {
	const result = createEmptyExports();
	const exportDir = pe.dataDirectories[IMAGE_DIRECTORY_ENTRY_EXPORT];
	if (!exportDir || exportDir.virtualAddress === 0 || exportDir.size < 40) {
		return result;
	}

	const baseAddr = imageBase >>> 0;
	const dirRva = exportDir.virtualAddress >>> 0;
	const dirEndRva = (dirRva + exportDir.size) >>> 0;
	const dirAddr = (baseAddr + dirRva) >>> 0;
	if (!mem.isMapped(dirAddr, 40)) {
		return result;
	}

	const nameRva = mem.readU32(dirAddr + 12);
	const ordinalBase = mem.readU32(dirAddr + 16);
	const numberOfFunctions = mem.readU32(dirAddr + 20);
	const numberOfNames = mem.readU32(dirAddr + 24);
	const addressOfFunctionsRva = mem.readU32(dirAddr + 28);
	const addressOfNamesRva = mem.readU32(dirAddr + 32);
	const addressOfNameOrdinalsRva = mem.readU32(dirAddr + 36);

	result.ordinalBase = ordinalBase;
	if (nameRva > 0) {
		result.dllName = mem.readCString((baseAddr + nameRva) >>> 0);
	}

	const u32 = mem.u32;
	const u16 = mem.u16;
	const eatAddr = (baseAddr + addressOfFunctionsRva) >>> 0;
	const maxFuncs = Math.min(numberOfFunctions, 65536);
	if (addressOfFunctionsRva > 0 && mem.isMapped(eatAddr, maxFuncs * 4)) {
		const eatIdx = eatAddr >>> 2;
		const eatAligned = (eatAddr & 3) === 0;
		for (let i = 0; i < maxFuncs; i++) {
			const funcRva = eatAligned ? u32[eatIdx + i] : mem.readU32(eatAddr + i * 4);
			if (funcRva === 0) continue;
			const ordinal = (ordinalBase + i) >>> 0;

			if (funcRva >= dirRva && funcRva < dirEndRva) {
				const forwardTarget = mem.readCString((baseAddr + funcRva) >>> 0);
				if (forwardTarget.length > 0) {
					result.forwardedByOrdinal.set(ordinal, forwardTarget);
				}
			} else {
				result.byOrdinal.set(ordinal, (baseAddr + funcRva) >>> 0);
			}
		}
	}

	const namesAddr = (baseAddr + addressOfNamesRva) >>> 0;
	const ordinalsAddr = (baseAddr + addressOfNameOrdinalsRva) >>> 0;
	const maxNames = Math.min(numberOfNames, 65536);
	if (
		addressOfNamesRva > 0 &&
		addressOfNameOrdinalsRva > 0 &&
		mem.isMapped(namesAddr, maxNames * 4) &&
		mem.isMapped(ordinalsAddr, maxNames * 2)
	) {
		const namesIdx = namesAddr >>> 2;
		const namesAligned = (namesAddr & 3) === 0;
		const ordsIdx = ordinalsAddr >>> 1;
		const ordsAligned = (ordinalsAddr & 1) === 0;
		for (let i = 0; i < maxNames; i++) {
			const symNameRva = namesAligned ? u32[namesIdx + i] : mem.readU32(namesAddr + i * 4);
			const ordIndex = ordsAligned ? u16[ordsIdx + i] : mem.readU16(ordinalsAddr + i * 2);
			if (symNameRva === 0) continue;
			const symName = mem.readCString((baseAddr + symNameRva) >>> 0);
			if (symName.length === 0) continue;

			const ordinal = (ordinalBase + ordIndex) >>> 0;
			const fwd = result.forwardedByOrdinal.get(ordinal);
			if (fwd !== undefined) {
				result.forwarded.set(symName, fwd);
			} else {
				const va = result.byOrdinal.get(ordinal);
				if (va !== undefined) {
					result.byName.set(symName, va);
				}
			}
		}
	}

	return result;
}

export function parseTlsDirectory(
	mem: GuestMemory,
	imageBase: number,
	pe: PeImageInfo,
): ParsedTlsDirectory | null {
	const tlsDir = pe.dataDirectories[IMAGE_DIRECTORY_ENTRY_TLS];
	const minSize = pe.isPe32Plus ? 40 : 24;
	if (!tlsDir || tlsDir.virtualAddress === 0 || tlsDir.size < minSize) {
		return null;
	}
	const dirAddr = ((imageBase >>> 0) + (tlsDir.virtualAddress >>> 0)) >>> 0;
	if (!mem.isMapped(dirAddr, minSize)) {
		return null;
	}
	if (pe.isPe32Plus) {
		return {
			tlsDataStart: Number(mem.readU64(dirAddr + 0) & 0xffff_ffffn) >>> 0,
			tlsDataEnd: Number(mem.readU64(dirAddr + 8) & 0xffff_ffffn) >>> 0,
			tlsIndexAddr: Number(mem.readU64(dirAddr + 16) & 0xffff_ffffn) >>> 0,
			tlsCallbacksAddr: Number(mem.readU64(dirAddr + 24) & 0xffff_ffffn) >>> 0,
			tlsZeroFillSize: mem.readU32(dirAddr + 32),
			characteristics: mem.readU32(dirAddr + 36),
		};
	}
	return {
		tlsDataStart: mem.readU32(dirAddr + 0),
		tlsDataEnd: mem.readU32(dirAddr + 4),
		tlsIndexAddr: mem.readU32(dirAddr + 8),
		tlsCallbacksAddr: mem.readU32(dirAddr + 12),
		tlsZeroFillSize: mem.readU32(dirAddr + 16),
		characteristics: mem.readU32(dirAddr + 20),
	};
}

function mapPeSections(
	bytes: Uint8Array,
	info: PeImageInfo,
	mem: GuestMemory,
	loadBase: number,
	alignedImageSize: number,
): void {
	const highMapped = mem.isHighMapped(loadBase, alignedImageSize);
	if (!highMapped) {
		mem.ensureCapacity(loadBase + alignedImageSize);
	}
	mem.zero(loadBase, alignedImageSize);

	const headerLen = Math.min(info.sizeOfHeaders, bytes.length);
	if (headerLen > 0) {
		mem.writeBytes(loadBase, bytes.subarray(0, headerLen));
	}

	for (const sec of info.sections) {
		const dest = (loadBase + sec.virtualAddress) >>> 0;
		const span = Math.max(sec.virtualSize, sec.sizeOfRawData);
		if (span > 0) {
			if (!highMapped) {
				mem.ensureCapacity(dest + span);
			}
			mem.zero(dest, span);
		}
		if (sec.pointerToRawData > 0 && sec.sizeOfRawData > 0 && sec.pointerToRawData < bytes.length) {
			const maxRaw = sec.virtualSize > 0 ? Math.min(sec.sizeOfRawData, sec.virtualSize) : sec.sizeOfRawData;
			const copyLen = Math.min(maxRaw, bytes.length - sec.pointerToRawData);
			if (copyLen > 0) {
				mem.writeBytes(dest, bytes.subarray(sec.pointerToRawData, sec.pointerToRawData + copyLen));
			}
		}
	}
}

// A resource-only image (an en-US\<module>.mui satellite) mapped as LoadLibraryEx with
// LOAD_LIBRARY_AS_DATAFILE maps it: sections in place at a fresh image range, no imports, no
// relocations, no entry point. FindResource on the owning module returns pointers into it.
export function mapResourceDataFile(bytes: Uint8Array, mem: GuestMemory): { base: number; resources: ResourceTable } | null {
	let info: PeImageInfo;
	try {
		info = parsePeImage(bytes);
	} catch {
		return null;
	}
	const size = alignUp(Math.max(info.sizeOfImage, PAGE_SIZE), PAGE_SIZE);
	const base = mem.allocateImageBase(size);
	mapPeSections(bytes, info, mem, base, size);
	const resources = ResourceTable.fromPeImage(mem, base, info);
	return resources ? { base, resources } : null;
}

function applyRelocations(
	mem: GuestMemory,
	loadBase: number,
	preferredBase: bigint,
	info: PeImageInfo,
): number {
	let relocationsApplied = 0;
	const delta64 = BigInt(loadBase >>> 0) - preferredBase;
	const delta = Number(BigInt.asIntN(32, delta64)) | 0;
	const relocDir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_BASERELOC];
	if (delta64 === 0n || !relocDir || relocDir.virtualAddress === 0 || relocDir.size === 0) {
		return 0;
	}

	const relocStart = (loadBase + relocDir.virtualAddress) >>> 0;
	const relocEnd = (relocStart + relocDir.size) >>> 0;
	let cursor = relocStart;

	while (cursor + 8 <= relocEnd && mem.isMapped(cursor, 8)) {
		const pageRva = mem.readU32(cursor);
		const blockSize = mem.readU32(cursor + 4);
		if (blockSize < 8 || cursor + blockSize > relocEnd) break;
		const entryCount = (blockSize - 8) >>> 1;

		for (let i = 0; i < entryCount; i++) {
			const entry = mem.readU16(cursor + 8 + i * 2);
			const type = entry >>> 12;
			const offset = entry & 0x0fff;
			if (type === IMAGE_REL_BASED_ABSOLUTE) {
				continue;
			}
			const patchAddr = (loadBase + pageRva + offset) >>> 0;
			if (type === IMAGE_REL_BASED_DIR64) {
				const orig = mem.readU64(patchAddr);
				mem.writeU64(patchAddr, (orig + delta64) & 0xffff_ffff_ffff_ffffn);
				relocationsApplied++;
			} else if (type === IMAGE_REL_BASED_HIGHLOW) {
				const orig = mem.readU32(patchAddr);
				mem.writeU32(patchAddr, (orig + delta) >>> 0);
				relocationsApplied++;
			} else if (type === IMAGE_REL_BASED_HIGH) {
				const orig = mem.readU16(patchAddr);
				mem.writeU16(patchAddr, (orig + ((delta >>> 16) & 0xffff)) & 0xffff);
				relocationsApplied++;
			} else if (type === IMAGE_REL_BASED_LOW) {
				const orig = mem.readU16(patchAddr);
				mem.writeU16(patchAddr, (orig + (delta & 0xffff)) & 0xffff);
				relocationsApplied++;
			}
		}

		cursor += blockSize;
	}

	if (relocationsApplied > 0) {
		mem.notifyCodeWrite(loadBase, info.sizeOfImage);
	}
	return relocationsApplied;
}

function normalizeModuleName(rawName: string): string {
	const slashIdx = Math.max(rawName.lastIndexOf('/'), rawName.lastIndexOf('\\'));
	const base = slashIdx >= 0 ? rawName.slice(slashIdx + 1) : rawName;
	return base.trim().toLowerCase();
}

const CRT_DATA_EXPORT_SIZES: Readonly<Record<string, number>> = {
	_adjust_fdiv: 4,
	_fmode: 4,
	_commode: 4,
	__mb_cur_max: 4,
	__lc_codepage: 4,
	__lc_collate_cp: 4,
	__lc_clike: 4,
	__lc_handle: 24,
	__setlc_active: 4,
	__unguarded_readlc_active: 4,
	_acmdln: 4,
	_wcmdln: 4,
	_environ: 4,
	_wenviron: 4,
	_pgmptr: 4,
	_wpgmptr: 4,
	__argc: 4,
	__argv: 4,
	__wargv: 4,
	__initenv: 4,
	__winitenv: 4,
	_osplatform: 4,
	_osver: 4,
	_winmajor: 4,
	_winminor: 4,
	_winver: 4,
	_daylight: 4,
	_dstbias: 4,
	_timezone: 4,
	_tzname: 8,
	_fileinfo: 4,
	_aexit_rtn: 4,
	_HUGE: 8,
	_iob: 640,
	_pctype: 4,
	_pwctype: 4,
	_ctype: 514,
	_wctype: 514,
	_mbctype: 260,
	_mbcasemap: 260,
	_sys_nerr: 4,
	_sys_errlist: 4,
	__badioinfo: 64,
	__pioinfo: 256,
};

function initCrtCtypeTable(mem: GuestMemory, tableAddr: number): void {
	// Standard MSVC ctype bitmasks:
	// _UPPER=0x01, _LOWER=0x02, _DIGIT=0x04, _SPACE=0x08,
	// _PUNCT=0x10, _CONTROL=0x20, _BLANK=0x40, _HEX=0x80
	// Table has 257 uint16 entries; index 0 is EOF (-1), index 1..256 are 0..255.
	mem.writeU16(tableAddr, 0);
	for (let c = 0; c < 256; c++) {
		let mask = 0;
		if (c >= 0x41 && c <= 0x5a) mask |= 0x01; // A-Z
		if (c >= 0x61 && c <= 0x7a) mask |= 0x02; // a-z
		if (c >= 0x30 && c <= 0x39) mask |= 0x04 | 0x80; // 0-9 + hex
		if ((c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66)) mask |= 0x80; // A-F, a-f
		if (c === 0x20 || (c >= 0x09 && c <= 0x0d)) mask |= 0x08; // whitespace
		if (c === 0x20 || c === 0x09) mask |= 0x40; // blank
		if (c <= 0x1f || c === 0x7f) mask |= 0x20; // control
		if (
			(c >= 0x21 && c <= 0x2f) ||
			(c >= 0x3a && c <= 0x40) ||
			(c >= 0x5b && c <= 0x60) ||
			(c >= 0x7b && c <= 0x7e)
		) {
			mask |= 0x10; // punct
		}
		mem.writeU16(tableAddr + (c + 1) * 2, mask);
	}
}

export class ModuleLoader {
	readonly mem: GuestMemory;
	readonly imports: HleImportRegistry;
	readonly modulesByName = new Map<string, LoadedModule>();
	readonly modulesByHandle = new Map<number, LoadedModule>();
	private readonly crtDataAddrs = new Map<string, number>();
	readonly importStats: ImportResolutionStats = { guest: 0, stub: 0, hle: 0, unknownDll: 0, guestMissing: 0 };
	// DLL names imported by some module that are neither on disk nor in PeStubRegistry
	readonly unknownImportDlls = new Set<string>();
	private stubRegistryOverride: PeStubRegistry | null | undefined = undefined;

	constructor(mem: GuestMemory, imports: HleImportRegistry) {
		this.mem = mem;
		this.imports = imports;
		warmPeStubRegistry();
	}

	// pins the registry for this loader (tests); undefined goes back to the shared singleton
	setPeStubRegistry(registry: PeStubRegistry | null | undefined): void {
		this.stubRegistryOverride = registry;
	}

	private stubRegistry(): PeStubRegistry | null {
		return this.stubRegistryOverride !== undefined ? this.stubRegistryOverride : getLoadedPeStubRegistry();
	}

	// classifies an HRT thunk import of a DLL that no guest file supplied; reads the
	// registry only when it is already in memory so the load path never waits on it
	private classifyHleImport(
		registry: PeStubRegistry | null,
		dllKnown: boolean,
		exportNames: ReadonlyMap<string, unknown> | undefined,
		normDll: string,
		funcName: string,
		ordinal: number | null,
	): boolean {
		if (!registry || normDll.startsWith('api-ms-') || normDll.startsWith('ext-ms-')) {
			this.importStats.hle++;
			return false;
		}
		if (!dllKnown) {
			this.importStats.unknownDll++;
			this.unknownImportDlls.add(normDll);
			return false;
		}

		// pack ordinals are positions in its sorted export list, not real ordinals
		// (comctl32 #17 there is DPA_Clone, not InitCommonControls), so ordinal imports get no stub evidence
		if (ordinal === null && exportNames !== undefined && exportNames.has(funcName)) {
			this.importStats.stub++;
			return true;
		}
		this.importStats.hle++;
		return false;
	}

	private overlapsLoadedModule(base: number, size: number): boolean {
		const end = (base + size) >>> 0;
		for (const mod of this.modulesByHandle.values()) {
			const modEnd = (mod.loadBase + mod.sizeOfImage) >>> 0;
			if (base < modEnd && end > mod.loadBase) {
				return true;
			}
		}
		return false;
	}

	private chooseLoadBase(
		preferredBase: number,
		alignedImageSize: number,
		hasRelocations = true,
		allowLowFixedBase = false,
	): number {
		const pref = preferredBase >>> 0;
		const fitsLowFixedBase =
			allowLowFixedBase &&
			!hasRelocations &&
			pref >= LOW_FIXED_EXE_BASE &&
			pref + alignedImageSize <= STACK_LIMIT &&
			!this.overlapsLoadedModule(pref, alignedImageSize);
		if (fitsLowFixedBase) {
			// Fixed-base PE32 EXEs with no .reloc (such as WinCE 2.0 Explorem.exe and filesys.exe
			// at 0x00010000) sit below STACK_LIMIT and cannot be rebased.
			return pref;
		}

		const fitsInMemory =
			pref >= MIN_MODULE_BASE &&
			pref + alignedImageSize <= this.mem.maxBytes &&
			!this.overlapsLoadedModule(pref, alignedImageSize);

		if (fitsInMemory) {
			if (pref >= DYNAMIC_ALLOC_BASE) {
				// Reserve in GuestMemory's virtual allocator so HeapAlloc/VirtualAlloc do not collide.
				const reserved = this.mem.virtualAlloc(pref, alignedImageSize);
				if (reserved !== 0 && !this.overlapsLoadedModule(reserved, alignedImageSize)) {
					return reserved;
				}
			} else {
				// If a large EXE (e.g. GIMP, VLC, Inkscape, > 4 MiB at 0x00400000) extends past
				// DYNAMIC_ALLOC_BASE (0x00800000), reserve the overlapping tail in VirtualAlloc
				// so subsequently loaded DLLs never overwrite the EXE's upper sections (.idata/.rsrc).
				const end = (pref + alignedImageSize) >>> 0;
				if (end > DYNAMIC_ALLOC_BASE) {
					this.mem.virtualAlloc(DYNAMIC_ALLOC_BASE, (end - DYNAMIC_ALLOC_BASE) >>> 0);
				}
				return pref;
			}
		}

		// Non-relocatable high-base system images (such as cmd.exe at 0x4AD00000) cannot be rebased;
		// map their preferred VA range via GuestMemory high-region translation.
		if (
			!hasRelocations &&
			pref >= MIN_MODULE_BASE &&
			pref + alignedImageSize <= HLE_THUNK_BASE &&
			!this.overlapsLoadedModule(pref, alignedImageSize) &&
			this.mem.mapHighRegion(pref, alignedImageSize)
		) {
			return pref;
		}

		// Rebase into a guaranteed free virtual allocation inside GuestMemory that does not overlap
		// any already-loaded module.
		let rebased = this.mem.virtualAlloc(0, alignedImageSize);
		if (rebased !== 0 && this.overlapsLoadedModule(rebased, alignedImageSize)) {
			let highEnd = DYNAMIC_ALLOC_BASE;
			for (const mod of this.modulesByHandle.values()) {
				const modEnd = alignUp((mod.loadBase + mod.sizeOfImage) >>> 0, 0x10000);
				if (modEnd < HLE_THUNK_BASE && modEnd > highEnd) highEnd = modEnd;
			}
			rebased = this.mem.virtualAlloc(highEnd, alignedImageSize);
		}
		if (rebased === 0) {
			throw new Error(
				`Failed to allocate ${alignedImageSize} bytes for rebased PE module (preferred 0x${pref.toString(16)})`,
			);
		}
		return rebased;
	}

	getModule(nameOrHandle: string | number): LoadedModule | null {
		if (typeof nameOrHandle === 'number') {
			return this.modulesByHandle.get(nameOrHandle >>> 0) ?? null;
		}
		const norm = normalizeModuleName(nameOrHandle);
		const exact = this.modulesByName.get(norm);
		if (exact) return exact;
		if (!norm.includes('.')) {
			return this.modulesByName.get(`${norm}.dll`) ?? null;
		}
		return null;
	}

	listModules(): LoadedModule[] {
		return [...this.modulesByHandle.values()];
	}

	registerExistingModule(name: string, loaded: LoadedPeImage): LoadedModule {
		const normName = normalizeModuleName(name);
		const existing = this.modulesByHandle.get(loaded.loadBase >>> 0);
		if (existing) return existing;

		const exports = loaded.exports ?? parseExportTable(this.mem, loaded.loadBase, loaded.info);
		const resources =
			loaded.resources !== undefined
				? loaded.resources
				: ResourceTable.fromPeImage(this.mem, loaded.loadBase, loaded.info);
		const tls =
			loaded.tls !== undefined
				? loaded.tls
				: parseTlsDirectory(this.mem, loaded.loadBase, loaded.info);

		const mod: LoadedModule = {
			name: normName,
			loadBase: loaded.loadBase >>> 0,
			sizeOfImage: loaded.sizeOfImage,
			entryPoint: loaded.entryPoint >>> 0,
			info: loaded.info,
			exports,
			resources,
			tls,
			dllMainRva: loaded.info.isDll && loaded.info.entryPointRva !== 0 ? loaded.info.entryPointRva : undefined,
			isDll: loaded.info.isDll,
			relocationsApplied: loaded.relocationsApplied,
			resolvedImports: loaded.resolvedImports,
		};
		this.modulesByName.set(normName, mod);
		this.modulesByHandle.set(mod.loadBase, mod);
		return mod;
	}

	loadExe(
		name: string,
		bytes: Uint8Array,
		fileResolver?: DllFileResolver,
		options: LoadPeOptions = {},
	): LoadExeResult {
		const dllMains: DllMainEntry[] = [];
		const mod = this.loadModuleInternal(name, bytes, fileResolver, options, dllMains, false);
		if (mod.info.isPe32Plus) {
			this.mem.initTebPeb64(mod.loadBase, options.pid ?? 1200, options.tid ?? 1204);
		} else {
			this.mem.initTebPeb(mod.loadBase, options.pid ?? 1200, options.tid ?? 1204);
		}

		const loadedImage: LoadedPeImage = {
			info: mod.info,
			loadBase: mod.loadBase,
			sizeOfImage: mod.sizeOfImage,
			entryPoint: mod.entryPoint,
			stackTop: STACK_TOP,
			stackLimit: STACK_LIMIT,
			relocationsApplied: mod.relocationsApplied,
			resolvedImports: mod.resolvedImports,
			exports: mod.exports,
			resources: mod.resources,
			tls: mod.tls,
		};

		return { module: mod, loadedImage, dllMains };
	}

	loadDll(
		name: string,
		bytes: Uint8Array,
		fileResolver?: DllFileResolver,
		options: LoadPeOptions = {},
	): LoadDllResult {
		const normName = normalizeModuleName(name);
		const existing = this.getModule(normName);
		if (existing) {
			return { module: existing, dllMains: [] };
		}

		const dllMains: DllMainEntry[] = [];
		const mod = this.loadModuleInternal(normName, bytes, fileResolver, options, dllMains, true);
		return { module: mod, dllMains };
	}

	private loadModuleInternal(
		rawName: string,
		bytes: Uint8Array,
		fileResolver: DllFileResolver | undefined,
		options: LoadPeOptions,
		dllMains: DllMainEntry[],
		treatAsDll: boolean,
	): LoadedModule {
		const normName = normalizeModuleName(rawName);
		const info = parsePeImage(bytes);

		const isPe32 = info.machine === PeMachine.I386 && !info.isPe32Plus;
		const isPe64 = info.machine === PeMachine.AMD64 && info.isPe32Plus;
		if (!isPe32 && !isPe64) {
			throw new PeParseError(
				`Unsupported PE architecture for HRT: ${info.machineName} (expected i386 PE32 or AMD64 PE32+)`,
			);
		}

		const preferredBase64 = info.imageBase;
		const defaultBase32 =
			preferredBase64 > 0xffff_ffffn ? DEFAULT_IMAGE_BASE : (Number(preferredBase64) >>> 0);
		const requestedBase =
			options.preferredBase !== undefined ? options.preferredBase >>> 0 : defaultBase32;
		const alignedImageSize = alignUp(Math.max(info.sizeOfImage, PAGE_SIZE), PAGE_SIZE);
		const relocDir = info.dataDirectories[5];
		const hasRelocations = !!(relocDir && relocDir.virtualAddress !== 0 && relocDir.size > 0);
		const isDll = info.isDll || treatAsDll;
		const loadBase = this.chooseLoadBase(requestedBase, alignedImageSize, hasRelocations, isPe32 && !isDll);

		mapPeSections(bytes, info, this.mem, loadBase, alignedImageSize);
		const relocationsApplied = applyRelocations(this.mem, loadBase, preferredBase64, info);
		const exports = parseExportTable(this.mem, loadBase, info);
		const resources = ResourceTable.fromPeImage(this.mem, loadBase, info);
		const tls = parseTlsDirectory(this.mem, loadBase, info);

		const dllMainRva = isDll && info.entryPointRva !== 0 ? info.entryPointRva : undefined;
		const entryPoint = info.entryPointRva !== 0 ? (loadBase + info.entryPointRva) >>> 0 : 0;

		const resolvedImports: ResolvedImportRecord[] = [];
		const mod: LoadedModule = {
			name: normName,
			loadBase,
			sizeOfImage: alignedImageSize,
			entryPoint,
			info,
			exports,
			resources,
			tls,
			dllMainRva,
			isDll,
			relocationsApplied,
			resolvedImports,
		};

		// Register before resolving imports to break circular DLL dependency cycles.
		this.modulesByName.set(normName, mod);
		this.modulesByHandle.set(loadBase, mod);
		if (exports.dllName.length > 0) {
			const exportNorm = normalizeModuleName(exports.dllName);
			if (!this.modulesByName.has(exportNorm)) {
				this.modulesByName.set(exportNorm, mod);
			}
		}

		this.resolveModuleImports(mod, fileResolver, dllMains);

		if (isDll && dllMainRva !== undefined) {
			dllMains.push({
				hModule: loadBase,
				entryPoint,
				name: normName,
			});
		}

		return mod;
	}

	private resolveModuleImports(
		mod: LoadedModule,
		fileResolver: DllFileResolver | undefined,
		dllMains: DllMainEntry[],
	): void {
		const importDir = mod.info.dataDirectories[IMAGE_DIRECTORY_ENTRY_IMPORT];
		if (!importDir || importDir.virtualAddress === 0) return;

		let descAddr = (mod.loadBase + importDir.virtualAddress) >>> 0;
		for (let d = 0; d < 256; d++, descAddr += 20) {
			if (!this.mem.isMapped(descAddr, 20)) break;
			const originalFirstThunk = this.mem.readU32(descAddr + 0);
			const timeDateStamp = this.mem.readU32(descAddr + 4);
			const forwarderChain = this.mem.readU32(descAddr + 8);
			const nameRva = this.mem.readU32(descAddr + 12);
			const firstThunk = this.mem.readU32(descAddr + 16);

			if (
				originalFirstThunk === 0 &&
				timeDateStamp === 0 &&
				forwarderChain === 0 &&
				nameRva === 0 &&
				firstThunk === 0
			) {
				break;
			}

			const dllName = this.mem.readCString((mod.loadBase + nameRva) >>> 0);
			const normImportDll = normalizeModuleName(dllName);
			const isMsvcrtImport = normImportDll === 'msvcrt.dll';
			const lookupRva = originalFirstThunk !== 0 ? originalFirstThunk : firstThunk;
			if (lookupRva === 0 || firstThunk === 0) continue;

			// Attempt to load secondary guest DLL before falling back to HRT thunks,
			// unless the DLL is in the HRT-override list.
			const forceHle = HLE_OVERRIDE_DLLS.has(normImportDll);
			let guestTarget = forceHle ? null : this.getModule(dllName);
			if (!guestTarget && !forceHle && fileResolver) {
				const dllBytes = fileResolver(dllName);
				if (dllBytes && dllBytes.byteLength >= 0x40) {
					guestTarget = this.loadModuleInternal(dllName, dllBytes, fileResolver, {}, dllMains, true);
				}
			}

			let lookupAddr = (mod.loadBase + lookupRva) >>> 0;
			let iatAddr = (mod.loadBase + firstThunk) >>> 0;
			const isPe32Plus = mod.info.isPe32Plus;
			const thunkStride = isPe32Plus ? 8 : 4;

			// one registry lookup per descriptor; only DLLs with no guest file consult it
			const stubRegistry = guestTarget || forceHle ? null : this.stubRegistry();
			const stubDllKnown = stubRegistry !== null && stubRegistry.getEntry(normImportDll) !== undefined;
			const stubExports = stubDllKnown ? stubRegistry.getExportNameTable(normImportDll) : undefined;

			for (let t = 0; t < 65536; t++, lookupAddr += thunkStride, iatAddr += thunkStride) {
				let funcName: string;
				let ordinal: number | null = null;
				if (isPe32Plus) {
					const thunkVal64 = this.mem.readU64(lookupAddr);
					if (thunkVal64 === 0n) break;
					if ((thunkVal64 & 0x8000_0000_0000_0000n) !== 0n) {
						ordinal = Number(thunkVal64 & 0xffffn);
						funcName = `Ordinal#${ordinal}`;
					} else {
						const hintNameRva = Number(thunkVal64 & 0x7fff_ffffn) >>> 0;
						funcName = this.mem.readCString((mod.loadBase + hintNameRva + 2) >>> 0);
					}
				} else {
					const thunkVal = this.mem.readU32(lookupAddr);
					if (thunkVal === 0) break;
					if ((thunkVal & 0x8000_0000) !== 0) {
						ordinal = thunkVal & 0xffff;
						funcName = `Ordinal#${ordinal}`;
					} else {
						funcName = this.mem.readCString((mod.loadBase + thunkVal + 2) >>> 0);
					}
				}

				const interposeCrtLeaf =
					isMsvcrtImport && ordinal === null && HLE_INTERPOSED_CRT_FUNCS.has(funcName);

				let resolvedAddr: number | null = null;
				const dataSize = ordinal === null ? CRT_DATA_EXPORT_SIZES[funcName] : undefined;
				if (dataSize !== undefined && (isMsvcrtImport || normImportDll === 'crtdll.dll' || normImportDll.startsWith('msvcr') || normImportDll.startsWith('ucrtbase'))) {
					let dataAddr = this.crtDataAddrs.get(funcName);
					if (dataAddr === undefined) {
						const allocBytes = isPe32Plus && (funcName === '_pctype' || funcName === '_pwctype') ? 8 : dataSize;
						dataAddr = this.mem.heapAlloc(allocBytes, true);
						if (funcName === '__mb_cur_max') {
							this.mem.writeU32(dataAddr, 1);
						} else if (funcName === '_osplatform') {
							this.mem.writeU32(dataAddr, 2); // VER_PLATFORM_WIN32_NT
						} else if (funcName === '_winmajor') {
							this.mem.writeU32(dataAddr, 5);
						} else if (funcName === '_winminor') {
							this.mem.writeU32(dataAddr, 1);
						} else if (funcName === '_winver') {
							this.mem.writeU32(dataAddr, 0x0501);
						} else if (funcName === '_osver') {
							this.mem.writeU32(dataAddr, 2600);
						} else if (funcName === '_HUGE') {
							this.mem.writeF64(dataAddr, Number.POSITIVE_INFINITY);
						} else if (funcName === '_ctype' || funcName === '_wctype') {
							initCrtCtypeTable(this.mem, dataAddr);
						} else if (funcName === '_pctype' || funcName === '_pwctype') {
							const tableAddr = this.mem.heapAlloc(514, true);
							initCrtCtypeTable(this.mem, tableAddr);
							// _pctype points to entry for char 0 (tableAddr + 2) so _pctype[-1] is EOF.
							const ptrVal = (tableAddr + 2) >>> 0;
							if (isPe32Plus) {
								this.mem.writeU64(dataAddr, BigInt(ptrVal));
							} else {
								this.mem.writeU32(dataAddr, ptrVal);
							}
						}
						this.crtDataAddrs.set(funcName, dataAddr);
					}
					resolvedAddr = dataAddr;
				}
				if (resolvedAddr === null && guestTarget && !interposeCrtLeaf) {
					resolvedAddr = this.resolveExportInternal(
						guestTarget,
						ordinal !== null ? ordinal : funcName,
						fileResolver,
						dllMains,
						0,
					);
				}

				if (resolvedAddr !== null) {
					if (isPe32Plus) {
						const addr64 = resolvedAddr > 0xffff_ffff ? BigInt(resolvedAddr) : BigInt(resolvedAddr >>> 0);
						this.mem.writeU64(iatAddr, addr64);
					} else {
						this.mem.writeU32(iatAddr, resolvedAddr);
					}
					mod.resolvedImports.push({
						dllName: normalizeModuleName(dllName),
						funcName,
						ordinal,
						iatAddr,
						thunkAddr: resolvedAddr,
					});
					this.importStats.guest++;
				} else {
					const entry = this.imports.register(dllName, funcName, ordinal);
					if (isPe32Plus) {
						this.mem.writeU64(iatAddr, BigInt(entry.thunkAddr >>> 0));
					} else {
						this.mem.writeU32(iatAddr, entry.thunkAddr);
					}
					let stub = false;
					if (guestTarget) {
						if (!interposeCrtLeaf) this.importStats.guestMissing++;
						else this.importStats.hle++;
					} else {
						stub = this.classifyHleImport(stubRegistry, stubDllKnown, stubExports, normImportDll, funcName, ordinal);
					}
					const record: ResolvedImportRecord = {
						dllName: entry.dllName,
						funcName: entry.funcName,
						ordinal: entry.ordinal,
						iatAddr,
						thunkAddr: entry.thunkAddr,
					};
					if (stub) record.stub = true;
					mod.resolvedImports.push(record);
				}
			}
		}
	}

	resolveExport(
		moduleNameOrHandle: string | number,
		nameOrOrdinal: string | number,
		fileResolver?: DllFileResolver,
	): number | null {
		const mod = this.getModule(moduleNameOrHandle);
		if (mod) {
			return this.resolveExportInternal(mod, nameOrOrdinal, fileResolver, null, 0);
		}

		// Fall back to HRT thunk registration for system DLL names not mapped as guest DLLs.
		if (typeof moduleNameOrHandle === 'string') {
			const normDll = normalizeModuleName(moduleNameOrHandle);
			const dllWithExt = normDll.includes('.') ? normDll : `${normDll}.dll`;
			if (typeof nameOrOrdinal === 'number') {
				const ord = nameOrOrdinal & 0xffff;
				return this.imports.register(dllWithExt, `Ordinal#${ord}`, ord).thunkAddr;
			}
			return this.imports.register(dllWithExt, nameOrOrdinal, null).thunkAddr;
		}

		return null;
	}

	private resolveExportInternal(
		mod: LoadedModule,
		nameOrOrdinal: string | number,
		fileResolver: DllFileResolver | undefined,
		dllMains: DllMainEntry[] | null,
		depth: number,
	): number | null {
		if (depth > 8) return null;

		let forwardTarget: string | undefined;
		if (typeof nameOrOrdinal === 'number') {
			const ord = nameOrOrdinal >>> 0;
			const direct = mod.exports.byOrdinal.get(ord);
			if (direct !== undefined) return direct;
			forwardTarget = mod.exports.forwardedByOrdinal.get(ord);
		} else {
			const direct = mod.exports.byName.get(nameOrOrdinal);
			if (direct !== undefined) return direct;
			forwardTarget = mod.exports.forwarded.get(nameOrOrdinal);
		}

		if (!forwardTarget) return null;

		// Forwarded export format: "TARGETDLL.ExportName" or "TARGETDLL.#Ordinal"
		const dotIdx = forwardTarget.lastIndexOf('.');
		if (dotIdx <= 0 || dotIdx >= forwardTarget.length - 1) return null;

		const rawTargetDll = forwardTarget.slice(0, dotIdx);
		const targetSym = forwardTarget.slice(dotIdx + 1);
		const targetDll = rawTargetDll.includes('.') ? rawTargetDll : `${rawTargetDll}.dll`;

		let targetQuery: string | number = targetSym;
		let targetOrdinal: number | null = null;
		if (targetSym.startsWith('#')) {
			const parsed = Number.parseInt(targetSym.slice(1), 10);
			if (Number.isFinite(parsed)) {
				targetQuery = parsed;
				targetOrdinal = parsed;
			}
		}

		const normTargetDll = normalizeModuleName(targetDll);
		const forceTargetHle = HLE_OVERRIDE_DLLS.has(normTargetDll);
		let targetMod = forceTargetHle ? null : this.getModule(targetDll);
		if (!targetMod && !forceTargetHle && fileResolver) {
			const dllBytes = fileResolver(targetDll);
			if (dllBytes && dllBytes.byteLength >= 0x40) {
				const collector = dllMains ?? [];
				targetMod = this.loadModuleInternal(targetDll, dllBytes, fileResolver, {}, collector, true);
			}
		}

		if (targetMod) {
			const resolved = this.resolveExportInternal(
				targetMod,
				targetQuery,
				fileResolver,
				dllMains,
				depth + 1,
			);
			if (resolved !== null) return resolved;
		}

		// Forwarded to an HRT-implemented system DLL (for example NTDLL.RtlAllocateHeap).
		const funcName = targetOrdinal !== null ? `Ordinal#${targetOrdinal}` : targetSym;
		return this.imports.register(targetDll, funcName, targetOrdinal).thunkAddr;
	}
}

export function loadPe32(
	bytes: Uint8Array,
	mem: GuestMemory,
	imports: HleImportRegistry,
	options: LoadPeOptions = {},
): LoadedPeImage {
	const info = parsePeImage(bytes);
	const isPe32 = info.machine === PeMachine.I386 && !info.isPe32Plus;
	const isPe64 = info.machine === PeMachine.AMD64 && info.isPe32Plus;

	if (!isPe32 && !isPe64) {
		throw new PeParseError(
			`Unsupported PE architecture for HRT: ${info.machineName} (expected i386 PE32 or AMD64 PE32+)`,
		);
	}

	const preferredBase64 = info.imageBase;
	const defaultBase32 =
		preferredBase64 > 0xffff_ffffn ? DEFAULT_IMAGE_BASE : (Number(preferredBase64) >>> 0);
	const loadBase = (options.preferredBase !== undefined ? options.preferredBase : defaultBase32) >>> 0;
	const alignedImageSize = alignUp(Math.max(info.sizeOfImage, PAGE_SIZE), PAGE_SIZE);

	mapPeSections(bytes, info, mem, loadBase, alignedImageSize);
	const relocationsApplied = applyRelocations(mem, loadBase, preferredBase64, info);

	// Walk Import Directory Table and patch guest IAT with synthetic HRT thunk addresses
	const resolvedImports: ResolvedImportRecord[] = [];
	const importDir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_IMPORT];
	if (importDir && importDir.virtualAddress > 0) {
		let descAddr = (loadBase + importDir.virtualAddress) >>> 0;
		const thunkStride = info.isPe32Plus ? 8 : 4;
		for (let d = 0; d < 256; d++, descAddr += 20) {
			const originalFirstThunk = mem.readU32(descAddr + 0);
			const timeDateStamp = mem.readU32(descAddr + 4);
			const forwarderChain = mem.readU32(descAddr + 8);
			const nameRva = mem.readU32(descAddr + 12);
			const firstThunk = mem.readU32(descAddr + 16);

			if (
				originalFirstThunk === 0 &&
				timeDateStamp === 0 &&
				forwarderChain === 0 &&
				nameRva === 0 &&
				firstThunk === 0
			) {
				break;
			}

			const dllName = mem.readCString((loadBase + nameRva) >>> 0);
			const lookupRva = originalFirstThunk !== 0 ? originalFirstThunk : firstThunk;
			if (lookupRva === 0 || firstThunk === 0) continue;

			let lookupAddr = (loadBase + lookupRva) >>> 0;
			let iatAddr = (loadBase + firstThunk) >>> 0;

			for (let t = 0; t < 65536; t++, lookupAddr += thunkStride, iatAddr += thunkStride) {
				let funcName: string;
				let ordinal: number | null = null;
				if (info.isPe32Plus) {
					const thunkVal64 = mem.readU64(lookupAddr);
					if (thunkVal64 === 0n) break;
					if ((thunkVal64 & 0x8000_0000_0000_0000n) !== 0n) {
						ordinal = Number(thunkVal64 & 0xffffn);
						funcName = `Ordinal#${ordinal}`;
					} else {
						const hintNameRva = Number(thunkVal64 & 0x7fff_ffffn) >>> 0;
						funcName = mem.readCString((loadBase + hintNameRva + 2) >>> 0);
					}
				} else {
					const thunkVal = mem.readU32(lookupAddr);
					if (thunkVal === 0) break;
					if ((thunkVal & 0x8000_0000) !== 0) {
						ordinal = thunkVal & 0xffff;
						funcName = `Ordinal#${ordinal}`;
					} else {
						// Hint (2 bytes) + null-terminated ASCII name
						funcName = mem.readCString((loadBase + thunkVal + 2) >>> 0);
					}
				}

				const entry = imports.register(dllName, funcName, ordinal);
				if (info.isPe32Plus) {
					mem.writeU64(iatAddr, BigInt(entry.thunkAddr >>> 0));
				} else {
					mem.writeU32(iatAddr, entry.thunkAddr);
				}
				resolvedImports.push({
					dllName: entry.dllName,
					funcName: entry.funcName,
					ordinal: entry.ordinal,
					iatAddr,
					thunkAddr: entry.thunkAddr,
				});
			}
		}
	}

	const exports = parseExportTable(mem, loadBase, info);
	const resources = ResourceTable.fromPeImage(mem, loadBase, info);
	const tls = parseTlsDirectory(mem, loadBase, info);

	// Initialize TEB and PEB
	if (info.isPe32Plus) {
		mem.initTebPeb64(loadBase, options.pid ?? 1200, options.tid ?? 1204);
	} else {
		mem.initTebPeb(loadBase, options.pid ?? 1200, options.tid ?? 1204);
	}

	return {
		info,
		loadBase,
		sizeOfImage: alignedImageSize,
		entryPoint: (loadBase + info.entryPointRva) >>> 0,
		stackTop: STACK_TOP,
		stackLimit: STACK_LIMIT,
		relocationsApplied,
		resolvedImports,
		exports,
		resources,
		tls,
	};
}

export const loadPe64 = loadPe32;
