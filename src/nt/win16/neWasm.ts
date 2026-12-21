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

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
	let out = '';
	const end = Math.min(bytes.byteLength, offset + length);
	for (let i = offset; i < end; i++) {
		out += String.fromCharCode(bytes[i]);
	}
	return out;
}

export function wasmIsNeBinary(bytes: Uint8Array): boolean | undefined {
	const ex = getNeWasmExports();
	if (!ex) return undefined;
	const cap = ex.ne_buf_cap() >>> 0;
	if (bytes.byteLength > cap) return undefined;
	const bufPtr = ex.ne_buf_ptr() >>> 0;
	new Uint8Array(ex.memory.buffer, bufPtr, bytes.byteLength).set(bytes);
	return (ex.ne_is_ne_binary(bytes.byteLength >>> 0) >>> 0) !== 0;
}

export function wasmParseNeImage(bytes: Uint8Array): WasmNeParseResult | null {
	const ex = getNeWasmExports();
	if (!ex) return null;
	const cap = ex.ne_buf_cap() >>> 0;
	if (bytes.byteLength > cap) return null;

	const bufPtr = ex.ne_buf_ptr() >>> 0;
	new Uint8Array(ex.memory.buffer, bufPtr, bytes.byteLength).set(bytes);
	const err = ex.ne_parse_image(bytes.byteLength >>> 0) >>> 0;

	const hdrPtr = ex.ne_header_out_ptr() >>> 0;
	const h = new Uint32Array(ex.memory.buffer, hdrPtr, 42);

	if (err !== ERR_NONE) {
		if (err === ERR_CAPACITY_EXCEEDED) return null;
		const arg = h[41];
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
		neOffset: h[0],
		linkerVersion: h[1],
		linkerRevision: h[2],
		entryTableOffset: h[3],
		entryTableLength: h[4],
		crc: h[5],
		programFlags: h[6],
		appFlags: h[7],
		isDll: h[8] !== 0,
		autoDataSegment: h[9],
		initialHeapSize: h[10],
		initialStackSize: h[11],
		initialIp: h[12],
		initialCs: h[13],
		initialSp: h[14],
		initialSs: h[15],
		segmentCount: h[16],
		moduleRefCount: h[17],
		nonResidentNameTableSize: h[18],
		segmentTableOffset: h[19],
		resourceTableOffset: h[20],
		residentNameTableOffset: h[21],
		moduleRefTableOffset: h[22],
		importedNamesTableOffset: h[23],
		nonResidentNameTableFileOffset: h[24],
		movableEntryCount: h[25],
		alignShift: h[26],
		resourceSegmentCount: h[27],
		targetOs: h[28],
		otherFlags: h[29],
		expectedWindowsVersionMajor: h[30],
		expectedWindowsVersionMinor: h[31],
	};

	const parsedModRefs = h[32];
	const parsedResNames = h[33];
	const parsedNonResNames = h[34];
	const parsedSegs = h[35];
	const parsedRelocs = h[36];
	const parsedEntries = h[37];
	const parsedResGroups = h[38];
	const parsedResEntries = h[39];

	// 1. Module refs
	const moduleRefs: string[] = new Array(parsedModRefs);
	if (parsedModRefs > 0) {
		const modView = new Uint32Array(ex.memory.buffer, ex.ne_module_refs_out_ptr() >>> 0, parsedModRefs * 2);
		for (let i = 0; i < parsedModRefs; i++) {
			const base = i * 2;
			moduleRefs[i] = readAscii(bytes, modView[base], modView[base + 1]).toUpperCase();
		}
	}

	// 2. Resident & non-resident names
	const residentNames: NeNameEntry[] = new Array(parsedResNames);
	const nonResidentNames: NeNameEntry[] = new Array(parsedNonResNames);
	const totalNames = parsedResNames + parsedNonResNames;
	if (totalNames > 0) {
		const nameView = new Uint32Array(ex.memory.buffer, ex.ne_names_out_ptr() >>> 0, totalNames * 3);
		for (let i = 0; i < parsedResNames; i++) {
			const base = i * 3;
			residentNames[i] = {
				name: readAscii(bytes, nameView[base], nameView[base + 1]),
				ordinal: nameView[base + 2],
			};
		}
		for (let i = 0; i < parsedNonResNames; i++) {
			const base = (parsedResNames + i) * 3;
			nonResidentNames[i] = {
				name: readAscii(bytes, nameView[base], nameView[base + 1]),
				ordinal: nameView[base + 2],
			};
		}
	}

	const moduleName = residentNames.find((e) => e.ordinal === 0)?.name ?? '';
	const description = nonResidentNames.find((e) => e.ordinal === 0)?.name ?? '';

	// 3. Segments & relocations
	const segments: NeSegment[] = new Array(parsedSegs);
	if (parsedSegs > 0) {
		const segView = new Uint32Array(ex.memory.buffer, ex.ne_segments_out_ptr() >>> 0, parsedSegs * 8);
		const relocView =
			parsedRelocs > 0
				? new Uint32Array(ex.memory.buffer, ex.ne_relocs_out_ptr() >>> 0, parsedRelocs * 8)
				: null;

		for (let i = 0; i < parsedSegs; i++) {
			const sb = i * 8;
			const index = segView[sb];
			const sectorOffset = segView[sb + 1];
			const fileOffset = segView[sb + 2] | 0;
			const dataLength = segView[sb + 3];
			const flags = segView[sb + 4];
			const minAllocSize = segView[sb + 5];
			const relocStart = segView[sb + 6];
			const relocCount = segView[sb + 7];

			const data =
				fileOffset > 0 && dataLength > 0 && fileOffset + dataLength <= bytes.byteLength
					? bytes.slice(fileOffset, fileOffset + dataLength)
					: new Uint8Array(0);

			const relocations: NeRelocation[] = new Array(relocCount);
			if (relocView && relocCount > 0) {
				for (let r = 0; r < relocCount; r++) {
					const rb = (relocStart + r) * 8;
					const sourceType = relocView[rb];
					const targetType = relocView[rb + 1];
					const additive = relocView[rb + 2] !== 0;
					const offset = relocView[rb + 3];
					const field1 = relocView[rb + 4];
					const field2 = relocView[rb + 5];
					const procOff = relocView[rb + 6];
					const procLen = relocView[rb + 7];

					const reloc: NeRelocation = { sourceType, targetType, additive, offset };
					if (targetType === RELOC_TARGET_INTERNALREF) {
						reloc.segmentNumber = field1 & 0xff;
						reloc.targetOffset = field2;
					} else if (targetType === RELOC_TARGET_IMPORTORDINAL) {
						reloc.moduleIndex = field1;
						reloc.moduleName = moduleRefs[field1 - 1] ?? `MOD_${field1}`;
						reloc.ordinal = field2;
					} else if (targetType === RELOC_TARGET_IMPORTNAME) {
						reloc.moduleIndex = field1;
						reloc.moduleName = moduleRefs[field1 - 1] ?? `MOD_${field1}`;
						reloc.procName = readAscii(bytes, procOff, procLen);
					} else if (targetType === RELOC_TARGET_OSFIXUP) {
						reloc.osFixupType = field1;
					}
					relocations[r] = reloc;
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
		const entView = new Uint32Array(ex.memory.buffer, ex.ne_entries_out_ptr() >>> 0, parsedEntries * 5);
		for (let i = 0; i < parsedEntries; i++) {
			const eb = i * 5;
			const kindCode = entView[eb + 1];
			entries[i] = {
				ordinal: entView[eb],
				kind: kindCode === 1 ? 'movable' : kindCode === 2 ? 'constant' : 'fixed',
				flags: entView[eb + 2],
				segmentNumber: entView[eb + 3],
				offset: entView[eb + 4],
			};
		}
	}

	// 5. Resources
	const resources: NeResourceGroup[] = new Array(parsedResGroups);
	if (parsedResGroups > 0) {
		const grpView = new Uint32Array(ex.memory.buffer, ex.ne_res_groups_out_ptr() >>> 0, parsedResGroups * 5);
		const reView =
			parsedResEntries > 0
				? new Uint32Array(ex.memory.buffer, ex.ne_res_entries_out_ptr() >>> 0, parsedResEntries * 6)
				: null;

		for (let g = 0; g < parsedResGroups; g++) {
			const gb = g * 5;
			const isIntType = grpView[gb] !== 0;
			const typeIdOrOff = grpView[gb + 1];
			const typeLen = grpView[gb + 2];
			const entryStart = grpView[gb + 3];
			const entryCount = grpView[gb + 4];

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
			if (reView && entryCount > 0) {
				for (let e = 0; e < entryCount; e++) {
					const eb = (entryStart + e) * 6;
					const isIntId = reView[eb] !== 0;
					const idOrOff = reView[eb + 1];
					const idLen = reView[eb + 2];
					const fileOffset = reView[eb + 3] | 0;
					const length = reView[eb + 4] | 0;
					const flags = reView[eb + 5];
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
	const view = new Uint8Array(ex.memory.buffer, bufPtr, memory.byteLength);
	view.set(memory);
	ex.ne_patch_relocation(
		memory.byteLength >>> 0,
		offset >>> 0,
		sourceType >>> 0,
		additive ? 1 : 0,
		targetSelector >>> 0,
		targetOffset >>> 0,
	);
	memory.set(new Uint8Array(ex.memory.buffer, bufPtr, memory.byteLength));
	return true;
}
