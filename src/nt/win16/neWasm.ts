// Default-on loader for public/vibedos-wasm/vibe-ne.wasm (rust/crates/vibe-ne-wasm).
// Port of the 16-bit Windows NE (0x454E) binary parser and relocation patcher in
// src/nt/win16/neLoader.ts.
// Default: ON. Opt out via localStorage['vibebox.neWasm'] === '0' or
// globalThis.__VIBE_NE_WASM__ = false.

import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';
import type {
	NeEntry,
	NeHeader,
	NeImage,
	NeNameEntry,
	NeRelocation,
	NeResourceEntry,
	NeResourceGroup,
	NeSegment,
} from './neLoader';

export const NE_WASM_FLAG = 'vibebox.neWasm';
export const DEFAULT_NE_WASM_URL = '/vibedos-wasm/vibe-ne.wasm';

const SEG_FLAG_DATA = 0x0001;
const SEG_FLAG_RELOCINFO = 0x0100;

const RELOC_TARGET_INTERNALREF = 0;
const RELOC_TARGET_IMPORTORDINAL = 1;
const RELOC_TARGET_IMPORTNAME = 2;
const RELOC_TARGET_OSFIXUP = 3;

const ERR_NONE = 0;
const ERR_TOO_SMALL = 1;
const ERR_BAD_DOS_MAGIC = 2;
const ERR_BAD_LFANEW = 3;
const ERR_BAD_NE_SIG = 4;
const ERR_TRUNCATED_SEG_TABLE = 5;
const ERR_CAPACITY_EXCEEDED = 6;

const RESOURCE_TYPE_NAMES: Readonly<Record<number, string>> = {
	1: 'RT_CURSOR',
	2: 'RT_BITMAP',
	3: 'RT_ICON',
	4: 'RT_MENU',
	5: 'RT_DIALOG',
	6: 'RT_STRING',
	7: 'RT_FONTDIR',
	8: 'RT_FONT',
	9: 'RT_ACCELERATOR',
	10: 'RT_RCDATA',
	12: 'RT_GROUP_CURSOR',
	14: 'RT_GROUP_ICON',
	16: 'RT_VERSION',
};

export interface VibeNeWasmExports {
	memory: WebAssembly.Memory;
	ne_get_version: () => number;
	ne_buf_ptr: () => number;
	ne_buf_cap: () => number;
	ne_header_out_ptr: () => number;
	ne_module_refs_out_ptr: () => number;
	ne_names_out_ptr: () => number;
	ne_segments_out_ptr: () => number;
	ne_relocs_out_ptr: () => number;
	ne_entries_out_ptr: () => number;
	ne_res_groups_out_ptr: () => number;
	ne_res_entries_out_ptr: () => number;
	ne_is_ne_binary: (len: number) => number;
	ne_parse_image: (len: number) => number;
	ne_patch_relocation: (
		memLen: number,
		offset: number,
		sourceType: number,
		additive: number,
		targetSel: number,
		targetOff: number,
	) => number;
	ne_find_entry_by_ordinal?: (ordinal: number) => number;
	ne_find_int_resource?: (typeId: number, resId: number) => number;
}

export type WasmNeParseResult =
	| { ok: true; image: NeImage }
	| { ok: false; errorMessage: string };

let cachedExports: VibeNeWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<VibeNeWasmExports | null> | null = null;
let wasmEnabled = true;
let failureWarned = false;

export function setNeWasmEnabled(enabled: boolean): void {
	wasmEnabled = enabled;
}

export function isNeWasmEnabled(): boolean {
	const g = globalThis as { __VIBE_NE_WASM__?: boolean };
	if (g.__VIBE_NE_WASM__ === false) return false;
	if (g.__VIBE_NE_WASM__ === true) return true;
	try {
		if (typeof localStorage !== 'undefined' && localStorage.getItem(NE_WASM_FLAG) === '0') {
			return false;
		}
	} catch {
		// ignore restricted storage access
	}
	return wasmEnabled;
}

export function isNeWasmReady(): boolean {
	return cachedExports !== null;
}

export function getNeWasmExports(): VibeNeWasmExports | null {
	if (!isNeWasmEnabled()) return null;
	return cachedExports;
}

export function resetNeWasmForTest(): void {
	cachedExports = null;
	cachedModule = null;
	cachedMemBuf = null;
	cachedU8 = null;
	cachedU32 = null;
	loadPromise = null;
	wasmEnabled = true;
	failureWarned = false;
}

export async function initNeWasmFromBytes(bytes: BufferSource): Promise<VibeNeWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	cachedExports = instance.exports as unknown as VibeNeWasmExports;
	failureWarned = false;
	return cachedExports;
}

export async function initNeWasmFromUrl(
	url = DEFAULT_NE_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<VibeNeWasmExports | null> {
	if (!isNeWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	if (loadPromise) return loadPromise;
	loadPromise = (async (): Promise<VibeNeWasmExports | null> => {
		try {
			const manifest = await loadWasmManifest(resolveUrl);
			const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
			const res = await fetch(resolved);
			if (!res.ok) {
				if (!failureWarned) {
					failureWarned = true;
					console.warn(`[vibe-ne.wasm] HTTP ${res.status} loading ${resolved}, falling back to TS`);
				}
				return null;
			}
			if (
				typeof WebAssembly.instantiateStreaming === 'function' &&
				res.headers?.get?.('content-type')?.includes('application/wasm')
			) {
				const { instance } = await WebAssembly.instantiateStreaming(res, {});
				cachedExports = instance.exports as unknown as VibeNeWasmExports;
				failureWarned = false;
				return cachedExports;
			}
			return await initNeWasmFromBytes(await res.arrayBuffer());
		} catch (err) {
			if (!failureWarned) {
				failureWarned = true;
				const msg = err instanceof Error ? err.message : String(err);
				console.warn(`[vibe-ne.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
			}
			return null;
		} finally {
			loadPromise = null;
		}
	})();
	return loadPromise;
}

const latin1Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('latin1') : null;

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
	if (length === 0) return '';
	const end = Math.min(bytes.byteLength, offset + length);
	const len = end - offset;
	if (len <= 0) return '';
	if (len <= 12) {
		let out = '';
		for (let i = offset; i < end; i++) out += String.fromCharCode(bytes[i]);
		return out;
	}
	if (latin1Decoder) {
		return latin1Decoder.decode(bytes.subarray(offset, end));
	}
	let out = '';
	for (let i = offset; i < end; i++) out += String.fromCharCode(bytes[i]);
	return out;
}

// Cached typed-array views over WASM linear memory (invalidated if memory grows/detaches).
let cachedMemBuf: ArrayBufferLike | null = null;
let cachedU8: Uint8Array | null = null;
let cachedU32: Uint32Array | null = null;

function ensureMemViews(ex: VibeNeWasmExports): { u8: Uint8Array; u32: Uint32Array } {
	const buf = ex.memory.buffer;
	if (buf !== cachedMemBuf || !cachedU8 || !cachedU32) {
		cachedMemBuf = buf;
		cachedU8 = new Uint8Array(buf);
		cachedU32 = new Uint32Array(buf);
	}
	return { u8: cachedU8, u32: cachedU32 };
}

export function wasmIsNeBinary(bytes: Uint8Array): boolean | undefined {
	const ex = getNeWasmExports();
	if (!ex) return undefined;
	const cap = ex.ne_buf_cap() >>> 0;
	if (bytes.byteLength > cap) return undefined;
	const bufPtr = ex.ne_buf_ptr() >>> 0;
	const { u8 } = ensureMemViews(ex);
	u8.set(bytes, bufPtr);
	return (ex.ne_is_ne_binary(bytes.byteLength >>> 0) >>> 0) !== 0;
}

export function wasmParseNeImage(bytes: Uint8Array): WasmNeParseResult | null {
	const ex = getNeWasmExports();
	if (!ex) return null;
	const cap = ex.ne_buf_cap() >>> 0;
	if (bytes.byteLength > cap) return null;

	const bufPtr = ex.ne_buf_ptr() >>> 0;
	const { u8, u32 } = ensureMemViews(ex);
	u8.set(bytes, bufPtr);
	const err = ex.ne_parse_image(bytes.byteLength >>> 0) >>> 0;

	const hOff = (ex.ne_header_out_ptr() >>> 0) >>> 2;

	if (err !== ERR_NONE) {
		if (err === ERR_CAPACITY_EXCEEDED) return null;
		const arg = u32[hOff + 41];
		if (err === ERR_TOO_SMALL) return { ok: false, errorMessage: 'File too small for MZ header' };
		if (err === ERR_BAD_DOS_MAGIC) return { ok: false, errorMessage: 'Missing MZ signature' };
		if (err === ERR_BAD_LFANEW) {
			return { ok: false, errorMessage: `Invalid e_lfanew offset 0x${arg.toString(16)}` };
		}
		if (err === ERR_BAD_NE_SIG) return { ok: false, errorMessage: 'Missing NE (0x454E) signature' };
		if (err === ERR_TRUNCATED_SEG_TABLE) {
			return { ok: false, errorMessage: `Truncated segment table at segment ${arg}` };
		}
		return null;
	}

	const header: NeHeader = {
		neOffset: u32[hOff],
		linkerVersion: u32[hOff + 1],
		linkerRevision: u32[hOff + 2],
		entryTableOffset: u32[hOff + 3],
		entryTableLength: u32[hOff + 4],
		crc: u32[hOff + 5],
		programFlags: u32[hOff + 6],
		appFlags: u32[hOff + 7],
		isDll: u32[hOff + 8] !== 0,
		autoDataSegment: u32[hOff + 9],
		initialHeapSize: u32[hOff + 10],
		initialStackSize: u32[hOff + 11],
		initialIp: u32[hOff + 12],
		initialCs: u32[hOff + 13],
		initialSp: u32[hOff + 14],
		initialSs: u32[hOff + 15],
		segmentCount: u32[hOff + 16],
		moduleRefCount: u32[hOff + 17],
		nonResidentNameTableSize: u32[hOff + 18],
		segmentTableOffset: u32[hOff + 19],
		resourceTableOffset: u32[hOff + 20],
		residentNameTableOffset: u32[hOff + 21],
		moduleRefTableOffset: u32[hOff + 22],
		importedNamesTableOffset: u32[hOff + 23],
		nonResidentNameTableFileOffset: u32[hOff + 24],
		movableEntryCount: u32[hOff + 25],
		alignShift: u32[hOff + 26],
		resourceSegmentCount: u32[hOff + 27],
		targetOs: u32[hOff + 28],
		otherFlags: u32[hOff + 29],
		expectedWindowsVersionMajor: u32[hOff + 30],
		expectedWindowsVersionMinor: u32[hOff + 31],
	};

	const parsedModRefs = u32[hOff + 32];
	const parsedResNames = u32[hOff + 33];
	const parsedNonResNames = u32[hOff + 34];
	const parsedSegs = u32[hOff + 35];
	const parsedRelocs = u32[hOff + 36];
	const parsedEntries = u32[hOff + 37];
	const parsedResGroups = u32[hOff + 38];
	const parsedResEntries = u32[hOff + 39];

	// 1. Module refs
	const moduleRefs: string[] = new Array(parsedModRefs);
	if (parsedModRefs > 0) {
		const modOff = (ex.ne_module_refs_out_ptr() >>> 0) >>> 2;
		for (let i = 0; i < parsedModRefs; i++) {
			const base = modOff + i * 2;
			moduleRefs[i] = readAscii(bytes, u32[base], u32[base + 1]).toUpperCase();
		}
	}

	// 2. Resident & non-resident names
	const residentNames: NeNameEntry[] = new Array(parsedResNames);
	const nonResidentNames: NeNameEntry[] = new Array(parsedNonResNames);
	const totalNames = parsedResNames + parsedNonResNames;
	if (totalNames > 0) {
		const nameOff = (ex.ne_names_out_ptr() >>> 0) >>> 2;
		for (let i = 0; i < parsedResNames; i++) {
			const base = nameOff + i * 3;
			residentNames[i] = {
				name: readAscii(bytes, u32[base], u32[base + 1]),
				ordinal: u32[base + 2],
			};
		}
		for (let i = 0; i < parsedNonResNames; i++) {
			const base = nameOff + (parsedResNames + i) * 3;
			nonResidentNames[i] = {
				name: readAscii(bytes, u32[base], u32[base + 1]),
				ordinal: u32[base + 2],
			};
		}
	}

	const moduleName = residentNames.find((e) => e.ordinal === 0)?.name ?? '';
	const description = nonResidentNames.find((e) => e.ordinal === 0)?.name ?? '';

	// 3. Segments & relocations
	const segments: NeSegment[] = new Array(parsedSegs);
	if (parsedSegs > 0) {
		const segOff = (ex.ne_segments_out_ptr() >>> 0) >>> 2;
		const relocOff = parsedRelocs > 0 ? (ex.ne_relocs_out_ptr() >>> 0) >>> 2 : 0;

		for (let i = 0; i < parsedSegs; i++) {
			const sb = segOff + i * 8;
			const index = u32[sb];
			const sectorOffset = u32[sb + 1];
			const fileOffset = u32[sb + 2] | 0;
			const dataLength = u32[sb + 3];
			const flags = u32[sb + 4];
			const minAllocSize = u32[sb + 5];
			const relocStart = u32[sb + 6];
			const relocCount = u32[sb + 7];

			const data =
				fileOffset > 0 && dataLength > 0 && fileOffset + dataLength <= bytes.byteLength
					? bytes.slice(fileOffset, fileOffset + dataLength)
					: new Uint8Array(0);

			const relocations: NeRelocation[] = new Array(relocCount);
			if (relocCount > 0) {
				for (let r = 0; r < relocCount; r++) {
					const rb = relocOff + (relocStart + r) * 8;
					const sourceType = u32[rb];
					const targetType = u32[rb + 1];
					const additive = u32[rb + 2] !== 0;
					const offset = u32[rb + 3];
					const field1 = u32[rb + 4];
					const field2 = u32[rb + 5];

					if (targetType === RELOC_TARGET_INTERNALREF) {
						relocations[r] = {
							sourceType,
							targetType,
							additive,
							offset,
							segmentNumber: field1 & 0xff,
							targetOffset: field2,
						};
					} else if (targetType === RELOC_TARGET_IMPORTORDINAL) {
						relocations[r] = {
							sourceType,
							targetType,
							additive,
							offset,
							moduleIndex: field1,
							moduleName: moduleRefs[field1 - 1] ?? `MOD_${field1}`,
							ordinal: field2,
						};
					} else if (targetType === RELOC_TARGET_IMPORTNAME) {
						relocations[r] = {
							sourceType,
							targetType,
							additive,
							offset,
							moduleIndex: field1,
							moduleName: moduleRefs[field1 - 1] ?? `MOD_${field1}`,
							procName: readAscii(bytes, u32[rb + 6], u32[rb + 7]),
						};
					} else if (targetType === RELOC_TARGET_OSFIXUP) {
						relocations[r] = {
							sourceType,
							targetType,
							additive,
							offset,
							osFixupType: field1,
						};
					} else {
						relocations[r] = { sourceType, targetType, additive, offset };
					}
				}
			}

			segments[i] = {
				index,
				sectorOffset,
				fileOffset,
				dataLength,
				flags,
				isData: (flags & SEG_FLAG_DATA) !== 0,
				hasRelocations: (flags & SEG_FLAG_RELOCINFO) !== 0,
				minAllocSize,
				data,
				relocations,
			};
		}
	}

	// 4. Entries
	const entries: NeEntry[] = new Array(parsedEntries);
	if (parsedEntries > 0) {
		const entOff = (ex.ne_entries_out_ptr() >>> 0) >>> 2;
		for (let i = 0; i < parsedEntries; i++) {
			const eb = entOff + i * 5;
			const kindCode = u32[eb + 1];
			entries[i] = {
				ordinal: u32[eb],
				kind: kindCode === 1 ? 'movable' : kindCode === 2 ? 'constant' : 'fixed',
				flags: u32[eb + 2],
				segmentNumber: u32[eb + 3],
				offset: u32[eb + 4],
			};
		}
	}

	// 5. Resources
	const resources: NeResourceGroup[] = new Array(parsedResGroups);
	if (parsedResGroups > 0) {
		const grpOff = (ex.ne_res_groups_out_ptr() >>> 0) >>> 2;
		const reOff = parsedResEntries > 0 ? (ex.ne_res_entries_out_ptr() >>> 0) >>> 2 : 0;

		for (let g = 0; g < parsedResGroups; g++) {
			const gb = grpOff + g * 5;
			const isIntType = u32[gb] !== 0;
			const typeIdOrOff = u32[gb + 1];
			const typeLen = u32[gb + 2];
			const entryStart = u32[gb + 3];
			const entryCount = u32[gb + 4];

			let typeId: number | string;
			let typeName: string;
			if (isIntType) {
				typeId = typeIdOrOff;
				typeName = RESOURCE_TYPE_NAMES[typeIdOrOff] ?? `RT_${typeIdOrOff}`;
			} else {
				const s = readAscii(bytes, typeIdOrOff, typeLen);
				typeId = s;
				typeName = s;
			}

			const groupEntries: NeResourceEntry[] = new Array(entryCount);
			if (entryCount > 0) {
				for (let e = 0; e < entryCount; e++) {
					const eb = reOff + (entryStart + e) * 6;
					const isIntId = u32[eb] !== 0;
					const idOrOff = u32[eb + 1];
					const idLen = u32[eb + 2];
					const fileOffset = u32[eb + 3] | 0;
					const length = u32[eb + 4] | 0;
					const flags = u32[eb + 5];
					const id: number | string = isIntId ? idOrOff : readAscii(bytes, idOrOff, idLen);
					const data =
						fileOffset + length <= bytes.byteLength
							? bytes.slice(fileOffset, fileOffset + length)
							: new Uint8Array(0);
					groupEntries[e] = { id, fileOffset, length, flags, data };
				}
			}
			resources[g] = { typeId, typeName, entries: groupEntries };
		}
	}

	return {
		ok: true,
		image: {
			header,
			moduleName,
			description,
			segments,
			entries,
			residentNames,
			nonResidentNames,
			moduleRefs,
			resources,
		},
	};
}

export function wasmPatchNeRelocation(
	memory: Uint8Array,
	offset: number,
	sourceType: number,
	additive: boolean,
	targetSelector: number,
	targetOffset: number,
): boolean {
	const ex = getNeWasmExports();
	if (!ex) return false;
	const cap = ex.ne_buf_cap() >>> 0;
	if (memory.byteLength > cap) return false;
	const bufPtr = ex.ne_buf_ptr() >>> 0;
	const { u8 } = ensureMemViews(ex);
	u8.set(memory, bufPtr);
	ex.ne_patch_relocation(
		memory.byteLength >>> 0,
		offset >>> 0,
		sourceType >>> 0,
		additive ? 1 : 0,
		targetSelector >>> 0,
		targetOffset >>> 0,
	);
	memory.set(u8.subarray(bufPtr, bufPtr + memory.byteLength));
	return true;
}
