// Feature-flagged loader for public/vibedos-wasm/vibe-regf.wasm.
// Flag: localStorage['vibebox.regfWasm'] (default ON; set to '0' to opt out).

import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';

export const REGF_WASM_FLAG = 'vibebox.regfWasm';
export const DEFAULT_REGF_WASM_URL = '/vibedos-wasm/vibe-regf.wasm';

export interface RegfWasmExports {
	memory: WebAssembly.Memory;
	regf_get_version(): number;
	regf_buf_ptr(): number;
	regf_buf_cap(): number;
	regf_set_buf_len(len: number): number;
	regf_offsets_ptr(): number;
	regf_data_ptr(): number;
	regf_header_out_ptr(): number;
	regf_cell_out_ptr(): number;
	regf_nk_out_ptr(): number;
	regf_vk_out_ptr(): number;
	regf_get_skipped_cells(): number;
	regf_is_hive(): number;
	regf_parse_header(): number;
	regf_get_cell_payload(cellOffset: number): number;
	regf_read_nk(cellOffset: number): number;
	regf_collect_subkey_offsets(listCellOffset: number): number;
	regf_read_vk(cellOffset: number): number;
	regf_decode_dword_le(dataLen: number): number;
	regf_decode_dword_be(dataLen: number): number;
}

export function isRegfWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(REGF_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

let cachedExports: RegfWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<RegfWasmExports> | null = null;

export function getRegfWasmExports(): RegfWasmExports | null {
	return cachedExports;
}

export async function loadRegfWasmFromBytes(bytes: BufferSource): Promise<RegfWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	const exports = instance.exports as unknown as RegfWasmExports;
	cachedExports = exports;
	return exports;
}

export function loadRegfWasm(
	url = DEFAULT_REGF_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<RegfWasmExports> {
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;

	const pending = (async (): Promise<RegfWasmExports> => {
		const manifest = await loadWasmManifest(resolveUrl);
		const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
		const res = await fetch(resolved);
		if (!res.ok) {
			throw new Error(`Failed to fetch ${resolved}: HTTP ${res.status}`);
		}
		if (!cachedModule) {
			const bytes = await res.arrayBuffer();
			cachedModule = await WebAssembly.compile(bytes);
		}
		const instance = await WebAssembly.instantiate(cachedModule, {});
		const exports = instance.exports as unknown as RegfWasmExports;
		cachedExports = exports;
		return exports;
	})();

	loadPromise = pending;
	pending.catch(() => {
		if (loadPromise === pending) loadPromise = null;
	});
	return pending;
}

export interface WasmRegfHeader {
	primarySeq: number;
	secondarySeq: number;
	lastWrittenFiletime: bigint;
	majorVersion: number;
	minorVersion: number;
	fileType: number;
	fileFormat: number;
	rootCellOffset: number;
	hiveBinsDataSize: number;
	clusteringFactor: number;
	fileName: string;
}

export interface WasmRegfNk {
	flags: number;
	lastWrittenFiletime: bigint;
	subkeysCount: number;
	subkeysListOffset: number;
	valuesCount: number;
	valuesListOffset: number;
	name: string;
}

export interface WasmRegfVk {
	rawType: number;
	flags: number;
	name: string;
	rawBytes: Uint8Array;
	skipped: boolean;
}

function readAscii(mem: Uint8Array, offset: number, length: number): string {
	let out = '';
	for (let i = 0; i < length; i++) out += String.fromCharCode(mem[offset + i]);
	return out;
}

function readUtf16Le(mem: Uint8Array, offset: number, byteLength: number, stopAtNull: boolean): string {
	let out = '';
	for (let i = 0; i + 1 < byteLength; i += 2) {
		const code = mem[offset + i] | (mem[offset + i + 1] << 8);
		if (stopAtNull && code === 0) break;
		out += String.fromCharCode(code);
	}
	return out;
}

export class RegfWasmParser {
	readonly exports: RegfWasmExports;

	constructor(exports: RegfWasmExports) {
		this.exports = exports;
	}

	loadHive(bytes: Uint8Array): boolean {
		const cap = this.exports.regf_buf_cap();
		if (bytes.byteLength > cap) return false;
		const ptr = this.exports.regf_buf_ptr() >>> 0;
		new Uint8Array(this.exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
		this.exports.regf_set_buf_len(bytes.byteLength);
		return true;
	}

	isHive(): boolean {
		return this.exports.regf_is_hive() !== 0;
	}

	parseHeader(): WasmRegfHeader | null {
		if (this.exports.regf_parse_header() === 0) return null;
		const mem = new Uint8Array(this.exports.memory.buffer);
		const dv = new DataView(this.exports.memory.buffer);
		const p = this.exports.regf_header_out_ptr() >>> 0;
		const bufPtr = this.exports.regf_buf_ptr() >>> 0;
		const lo = BigInt(dv.getUint32(p + 8, true));
		const hi = BigInt(dv.getUint32(p + 12, true));
		const fileNameOff = dv.getUint32(p + 44, true);
		const fileNameMax = dv.getUint32(p + 48, true);
		return {
			primarySeq: dv.getUint32(p + 0, true),
			secondarySeq: dv.getUint32(p + 4, true),
			lastWrittenFiletime: lo | (hi << 32n),
			majorVersion: dv.getUint32(p + 16, true),
			minorVersion: dv.getUint32(p + 20, true),
			fileType: dv.getUint32(p + 24, true),
			fileFormat: dv.getUint32(p + 28, true),
			rootCellOffset: dv.getUint32(p + 32, true),
			hiveBinsDataSize: dv.getUint32(p + 36, true),
			clusteringFactor: dv.getUint32(p + 40, true),
			fileName: readUtf16Le(mem, bufPtr + fileNameOff, fileNameMax, true),
		};
	}

	readNk(cellOffset: number): WasmRegfNk | null {
		if (this.exports.regf_read_nk(cellOffset >>> 0) === 0) return null;
		const mem = new Uint8Array(this.exports.memory.buffer);
		const dv = new DataView(this.exports.memory.buffer);
		const p = this.exports.regf_nk_out_ptr() >>> 0;
		const bufPtr = this.exports.regf_buf_ptr() >>> 0;
		const lo = BigInt(dv.getUint32(p + 4, true));
		const hi = BigInt(dv.getUint32(p + 8, true));
		const nameOff = dv.getUint32(p + 28, true);
		const nameLen = dv.getUint32(p + 32, true);
		const isAscii = dv.getUint32(p + 36, true) !== 0;
		const name =
			nameLen > 0
				? isAscii
					? readAscii(mem, bufPtr + nameOff, nameLen)
					: readUtf16Le(mem, bufPtr + nameOff, nameLen, false)
				: '';
		return {
			flags: dv.getUint32(p + 0, true),
			lastWrittenFiletime: lo | (hi << 32n),
			subkeysCount: dv.getUint32(p + 12, true),
			subkeysListOffset: dv.getUint32(p + 16, true),
			valuesCount: dv.getUint32(p + 20, true),
			valuesListOffset: dv.getUint32(p + 24, true),
			name,
		};
	}

	collectSubkeyOffsets(listCellOffset: number): number[] {
		const count = this.exports.regf_collect_subkey_offsets(listCellOffset >>> 0) >>> 0;
		const ptr = this.exports.regf_offsets_ptr() >>> 0;
		const dv = new DataView(this.exports.memory.buffer);
		const out: number[] = [];
		for (let i = 0; i < count; i++) {
			out.push(dv.getUint32(ptr + i * 4, true));
		}
		return out;
	}

	readVk(cellOffset: number): WasmRegfVk | null {
		const ok = this.exports.regf_read_vk(cellOffset >>> 0) !== 0;
		const mem = new Uint8Array(this.exports.memory.buffer);
		const dv = new DataView(this.exports.memory.buffer);
		const p = this.exports.regf_vk_out_ptr() >>> 0;
		const skipped = dv.getUint32(p + 28, true) !== 0;
		if (!ok) return null;
		const bufPtr = this.exports.regf_buf_ptr() >>> 0;
		const dataPtr = this.exports.regf_data_ptr() >>> 0;
		const nameOff = dv.getUint32(p + 8, true);
		const nameLen = dv.getUint32(p + 12, true);
		const isAscii = dv.getUint32(p + 16, true) !== 0;
		const dataLen = dv.getUint32(p + 20, true);
		const inScratch = dv.getUint32(p + 24, true) !== 0;
		const name =
			nameLen > 0
				? isAscii
					? readAscii(mem, bufPtr + nameOff, nameLen)
					: readUtf16Le(mem, bufPtr + nameOff, nameLen, false)
				: '';
		const rawBytes = inScratch && dataLen > 0 ? mem.slice(dataPtr, dataPtr + dataLen) : new Uint8Array(0);
		return {
			rawType: dv.getUint32(p + 0, true),
			flags: dv.getUint32(p + 4, true),
			name,
			rawBytes,
			skipped,
		};
	}

	getSkippedCells(): number {
		return this.exports.regf_get_skipped_cells() >>> 0;
	}
}
