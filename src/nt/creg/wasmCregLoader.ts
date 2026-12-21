// Feature-flagged loader for public/vibedos-wasm/vibe-creg.wasm.
// Port of pure binary RGKN/RGDB parsing in src/nt/cregParser.ts to standalone Rust WASM.
// Flag: localStorage['vibebox.cregWasm'] (default ON; set to '0' to opt out).

import { RegValueType, type RegValue } from '../types';
import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';

export const CREG_WASM_FLAG = 'vibebox.cregWasm';
export const DEFAULT_CREG_WASM_URL = '/vibedos-wasm/vibe-creg.wasm';

const ERROR_MESSAGES: Record<number, string> = {
	1: 'Invalid Windows 9x registry file: missing CREG signature',
	2: 'Invalid Windows 9x registry file: missing CREG signature',
	3: 'Invalid Windows 9x registry file: missing RGKN block',
	4: 'CREG record hash table capacity exceeded',
};

export interface CregWasmExports {
	memory: WebAssembly.Memory;
	creg_get_version(): number;
	creg_buf_ptr(): number;
	creg_buf_cap(): number;
	creg_set_buf_len(len: number): number;
	creg_is_hive(): number;
	creg_parse_header(): number;
	creg_get_error_code(): number;
	creg_root_offset(): number;
	creg_index_records(): number;
	creg_get_record_count(): number;
	creg_records_out_ptr(): number;
	creg_children(entry: number): number;
	creg_children_out_ptr(): number;
	creg_values(entry: number): number;
	creg_values_out_ptr(): number;
	creg_parse_batch(count: number): number;
}

export function isCregWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(CREG_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

let cachedExports: CregWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<CregWasmExports> | null = null;

export function getCregWasmExports(): CregWasmExports | null {
	return cachedExports;
}

export async function loadCregWasmFromBytes(bytes: BufferSource): Promise<CregWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	const exports = instance.exports as unknown as CregWasmExports;
	cachedExports = exports;
	return exports;
}

export function loadCregWasm(
	url = DEFAULT_CREG_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<CregWasmExports> {
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;

	const pending = (async (): Promise<CregWasmExports> => {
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
		const exports = instance.exports as unknown as CregWasmExports;
		cachedExports = exports;
		return exports;
	})();

	loadPromise = pending;
	pending.catch(() => {
		if (loadPromise === pending) loadPromise = null;
	});
	return pending;
}

function readLatin1(mem: Uint8Array, offset: number, length: number): string {
	let out = '';
	for (let i = 0; i < length; i++) {
		out += String.fromCharCode(mem[offset + i]);
	}
	return out;
}

export class CregWasmParser {
	readonly exports: CregWasmExports;
	rootOffset = 0xffffffff;

	constructor(exports: CregWasmExports) {
		this.exports = exports;
	}

	loadHive(bytes: Uint8Array): boolean {
		const cap = this.exports.creg_buf_cap() >>> 0;
		if (bytes.byteLength > cap) return false;
		const ptr = this.exports.creg_buf_ptr() >>> 0;
		new Uint8Array(this.exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
		this.exports.creg_set_buf_len(bytes.byteLength >>> 0);
		return true;
	}

	isCregHive(bytes?: Uint8Array): boolean {
		if (bytes && !this.loadHive(bytes)) return false;
		return this.exports.creg_is_hive() !== 0;
	}

	parseAndIndex(bytes?: Uint8Array): { rootOffset: number; recordCount: number } {
		if (bytes && !this.loadHive(bytes)) {
			throw new Error(`CREG hive exceeds WASM buffer capacity (${this.exports.creg_buf_cap()} bytes)`);
		}
		if (this.exports.creg_index_records() === 0) {
			const code = this.exports.creg_get_error_code() >>> 0;
			throw new Error(ERROR_MESSAGES[code] ?? `CREG parse error code ${code}`);
		}
		this.rootOffset = this.exports.creg_root_offset() >>> 0;
		return {
			rootOffset: this.rootOffset,
			recordCount: this.exports.creg_get_record_count() >>> 0,
		};
	}

	children(entry: number): Array<{ name: string; offset: number }> {
		const count = this.exports.creg_children(entry >>> 0) >>> 0;
		const mem = new Uint8Array(this.exports.memory.buffer);
		const dv = new DataView(this.exports.memory.buffer);
		const bufPtr = this.exports.creg_buf_ptr() >>> 0;
		const ptr = this.exports.creg_children_out_ptr() >>> 0;
		const out: Array<{ name: string; offset: number }> = [];
		for (let i = 0; i < count; i++) {
			const off = ptr + i * 12;
			const nameOff = dv.getUint32(off + 0, true);
			const nameLen = dv.getUint32(off + 4, true);
			const childOffset = dv.getUint32(off + 8, true);
			out.push({
				name: readLatin1(mem, bufPtr + nameOff, nameLen),
				offset: childOffset,
			});
		}
		return out;
	}

	values(entry: number): Array<{ name: string; value: RegValue }> {
		const count = this.exports.creg_values(entry >>> 0) >>> 0;
		const mem = new Uint8Array(this.exports.memory.buffer);
		const dv = new DataView(this.exports.memory.buffer);
		const bufPtr = this.exports.creg_buf_ptr() >>> 0;
		const ptr = this.exports.creg_values_out_ptr() >>> 0;
		const out: Array<{ name: string; value: RegValue }> = [];
		for (let i = 0; i < count; i++) {
			const off = ptr + i * 28;
			const decodedType = dv.getUint32(off + 4, true);
			const nameOff = dv.getUint32(off + 8, true);
			const nameLen = dv.getUint32(off + 12, true);
			const dataOff = dv.getUint32(off + 16, true);
			const dataLen = dv.getUint32(off + 20, true);
			const extra = dv.getUint32(off + 24, true);
			const name = readLatin1(mem, bufPtr + nameOff, nameLen);
			let value: RegValue;
			if (decodedType === RegValueType.REG_SZ || decodedType === RegValueType.REG_EXPAND_SZ) {
				value = { type: decodedType, data: readLatin1(mem, bufPtr + dataOff, dataLen) } as RegValue;
			} else if (decodedType === RegValueType.REG_DWORD) {
				value = { type: RegValueType.REG_DWORD, data: extra >>> 0 };
			} else if (decodedType === RegValueType.REG_MULTI_SZ) {
				const items =
					extra !== 0
						? readLatin1(mem, bufPtr + dataOff, dataLen)
								.split('\0')
								.filter(Boolean)
						: [];
				value = { type: RegValueType.REG_MULTI_SZ, data: items };
			} else {
				value = { type: RegValueType.REG_BINARY, data: mem.slice(bufPtr + dataOff, bufPtr + dataOff + dataLen) };
			}
			out.push({ name, value });
		}
		return out;
	}
}
