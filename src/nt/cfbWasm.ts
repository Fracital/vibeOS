// Default-on loader for public/vibedos-wasm/vibe-cfb.wasm (rust/crates/vibe-cfb-wasm).
// Port of the OLE2 Compound File Binary (CFB v3/v4) header, DIFAT, FAT, MiniFAT,
// directory, and stream parser in src/nt/msiexec.ts.
// Default: ON. Opt out via localStorage['vibebox.cfbWasm'] === '0' or
// globalThis.__VIBE_CFB_WASM__ = false.

import { loadWasmManifest, resolveVersionedWasmUrl } from './x86hle/wasmManifest';
import type { CfbDirectoryEntry, CfbDocument, CfbHeader } from './msiexec';

export const CFB_WASM_FLAG = 'vibebox.cfbWasm';
export const DEFAULT_CFB_WASM_URL = '/vibedos-wasm/vibe-cfb.wasm';

const ERR_NONE = 0;
const ERR_TOO_SMALL = 1;
const ERR_BAD_SIGNATURE = 2;
const ERR_BAD_BYTE_ORDER = 3;
const ERR_CAPACITY_EXCEEDED = 4;

export interface VibeCfbWasmExports {
	memory: WebAssembly.Memory;
	cfb_get_version: () => number;
	cfb_buf_ptr: () => number;
	cfb_buf_cap: () => number;
	cfb_header_out_ptr: () => number;
	cfb_entries_out_ptr: () => number;
	cfb_dir_buf_ptr: () => number;
	cfb_stream_pool_ptr: () => number;
	cfb_parse: (len: number) => number;
}

export type WasmCfbParseResult =
	| { ok: true; document: CfbDocument }
	| { ok: false; errorMessage: string };

let cachedExports: VibeCfbWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<VibeCfbWasmExports | null> | null = null;
let wasmEnabled = true;
let failureWarned = false;

export function setCfbWasmEnabled(enabled: boolean): void {
	wasmEnabled = enabled;
}

export function isCfbWasmEnabled(): boolean {
	const g = globalThis as { __VIBE_CFB_WASM__?: boolean };
	if (g.__VIBE_CFB_WASM__ === false) return false;
	if (g.__VIBE_CFB_WASM__ === true) return true;
	try {
		if (typeof localStorage !== 'undefined' && localStorage.getItem(CFB_WASM_FLAG) === '0') {
			return false;
		}
	} catch {
		// ignore restricted storage access
	}
	return wasmEnabled;
}

export function isCfbWasmReady(): boolean {
	return cachedExports !== null;
}

export function getCfbWasmExports(): VibeCfbWasmExports | null {
	if (!isCfbWasmEnabled()) return null;
	return cachedExports;
}

export function resetCfbWasmForTest(): void {
	cachedExports = null;
	cachedModule = null;
	loadPromise = null;
	wasmEnabled = true;
	failureWarned = false;
}

export async function initCfbWasmFromBytes(bytes: BufferSource): Promise<VibeCfbWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	cachedExports = instance.exports as unknown as VibeCfbWasmExports;
	failureWarned = false;
	return cachedExports;
}

export async function initCfbWasmFromUrl(
	url = DEFAULT_CFB_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<VibeCfbWasmExports | null> {
	if (!isCfbWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	if (loadPromise) return loadPromise;
	loadPromise = (async (): Promise<VibeCfbWasmExports | null> => {
		try {
			const manifest = await loadWasmManifest(resolveUrl);
			const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
			const res = await fetch(resolved);
			if (!res.ok) {
				if (!failureWarned) {
					failureWarned = true;
					console.warn(`[vibe-cfb.wasm] HTTP ${res.status} loading ${resolved}, falling back to TS`);
				}
				return null;
			}
			if (
				typeof WebAssembly.instantiateStreaming === 'function' &&
				res.headers?.get?.('content-type')?.includes('application/wasm')
			) {
				const { instance } = await WebAssembly.instantiateStreaming(res, {});
				cachedExports = instance.exports as unknown as VibeCfbWasmExports;
				failureWarned = false;
				return cachedExports;
			}
			return await initCfbWasmFromBytes(await res.arrayBuffer());
		} catch (err) {
			if (!failureWarned) {
				failureWarned = true;
				const msg = err instanceof Error ? err.message : String(err);
				console.warn(`[vibe-cfb.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
			}
			return null;
		} finally {
			loadPromise = null;
		}
	})();
	return loadPromise;
}

export function wasmParseCfb(
	bytes: Uint8Array,
	decodeMsiName: (raw: string) => string,
): WasmCfbParseResult | null {
	const ex = getCfbWasmExports();
	if (!ex) return null;
	const cap = ex.cfb_buf_cap() >>> 0;
	if (bytes.byteLength > cap) return null;

	const bufPtr = ex.cfb_buf_ptr() >>> 0;
	new Uint8Array(ex.memory.buffer, bufPtr, bytes.byteLength).set(bytes);
	const err = ex.cfb_parse(bytes.byteLength >>> 0) >>> 0;

	const hdrPtr = ex.cfb_header_out_ptr() >>> 0;
	const h = new Uint32Array(ex.memory.buffer, hdrPtr, 15);

	if (err !== ERR_NONE) {
		if (err === ERR_CAPACITY_EXCEEDED) return null;
		const arg = h[14];
		if (err === ERR_TOO_SMALL) return { ok: false, errorMessage: 'CFB buffer too small (< 512 bytes)' };
		if (err === ERR_BAD_SIGNATURE) return { ok: false, errorMessage: 'Invalid OLE Compound File Binary signature' };
		if (err === ERR_BAD_BYTE_ORDER) {
			return { ok: false, errorMessage: `Unsupported CFB byte order: 0x${arg.toString(16)}` };
		}
		return null;
	}

	const header: CfbHeader = {
		majorVersion: h[0],
		minorVersion: h[1],
		sectorSize: h[2],
		miniSectorSize: h[3],
		fatSectorCount: h[4],
		firstDirSector: h[5],
		miniStreamCutoff: h[6],
		firstMiniFatSector: h[7],
		miniFatSectorCount: h[8],
		firstDifatSector: h[9],
		difatSectorCount: h[10],
	};

	const entryCount = h[11];
	const entries: CfbDirectoryEntry[] = new Array(entryCount);
	const streams = new Map<string, Uint8Array>();

	if (entryCount > 0) {
		const entView = new Uint32Array(ex.memory.buffer, ex.cfb_entries_out_ptr() >>> 0, entryCount * 9);
		const dirBase = ex.cfb_dir_buf_ptr() >>> 0;
		const dirU16 = new Uint16Array(ex.memory.buffer, dirBase);
		const poolBase = ex.cfb_stream_pool_ptr() >>> 0;
		const poolU8 = new Uint8Array(ex.memory.buffer, poolBase);

		for (let i = 0; i < entryCount; i++) {
			const eb = i * 9;
			const index = entView[eb];
			const nameDirOff = entView[eb + 1];
			const charCount = entView[eb + 2];
			const objectType = entView[eb + 3];
			const startSector = entView[eb + 4];
			const sizeLo = entView[eb + 5];
			const sizeHi = entView[eb + 6];
			const payloadOff = entView[eb + 7];
			const payloadLen = entView[eb + 8];

			let name = '';
			const u16Start = nameDirOff >>> 1;
			for (let c = 0; c < charCount; c++) {
				name += String.fromCharCode(dirU16[u16Start + c]);
			}
			const decodedMsiName = decodeMsiName(name);
			const streamSize = sizeHi * 0x100000000 + sizeLo;

			entries[i] = {
				index,
				name,
				decodedMsiName,
				objectType,
				startSector,
				streamSize,
			};

			if (objectType === 2) {
				const data = poolU8.slice(payloadOff, payloadOff + payloadLen);
				streams.set(decodedMsiName, data);
				if (name !== decodedMsiName) {
					streams.set(name, data);
				}
			}
		}
	}

	return { ok: true, document: { header, entries, streams } };
}
