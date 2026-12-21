// Feature-flagged loader for public/vibedos-wasm/vibe-registry.wasm.
// Port of pure binary/string codecs, value formatting/parsing, and path normalization
// from src/nt/registry.ts to standalone Rust WASM.
// Live registry tree state, lazy hive callbacks (RegLazySource), and fs I/O stay in TS.
// Flag: localStorage['vibebox.registryWasm'] (default ON; set to '0' to opt out).

import { RegValueType, type RegHiveName, type RegValue } from '../types';
import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';

export const REGISTRY_WASM_FLAG = 'vibebox.registryWasm';
export const DEFAULT_REGISTRY_WASM_URL = '/vibedos-wasm/vibe-registry.wasm';

const HIVE_BY_ID: RegHiveName[] = ['HKLM', 'HKCU', 'HKCR', 'HKU'];

export interface RegistryWasmExports {
	memory: WebAssembly.Memory;
	reg_get_version(): number;
	reg_in_bytes_ptr(): number;
	reg_out_bytes_ptr(): number;
	reg_in_u16_ptr(): number;
	reg_out_u16_ptr(): number;
	reg_segments_ptr(): number;
	reg_multi_items_ptr(): number;
	reg_path_out_ptr(): number;
	reg_parsed_out_ptr(): number;
	reg_escape_string(inLen: number): number;
	reg_unescape_string(inLen: number): number;
	reg_utf16le_encode(inLen: number): number;
	reg_utf16le_decode(inLen: number): number;
	reg_encode_multi_sz(inLen: number): number;
	reg_decode_multi_sz(inLen: number): number;
	reg_bytes_to_hex_csv(inLen: number): number;
	reg_hex_csv_to_bytes(inLen: number): number;
	reg_normalize_path(inLen: number): number;
	reg_format_value(
		valType: number,
		inLen: number,
		dwordVal: number,
		qwordLo: number,
		qwordHi: number,
	): number;
	reg_parse_value_literal(inLen: number): number;
	reg_type_name_id(valType: number): number;
	reg_bench_normalize_batch(inLen: number, count: number): number;
	reg_bench_format_batch(valType: number, inLen: number, dwordVal: number, count: number): number;
}

export function isRegistryWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(REGISTRY_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

let cachedExports: RegistryWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<RegistryWasmExports> | null = null;

export function getRegistryWasmExports(): RegistryWasmExports | null {
	return cachedExports;
}

export async function loadRegistryWasmFromBytes(bytes: BufferSource): Promise<RegistryWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	const exports = instance.exports as unknown as RegistryWasmExports;
	cachedExports = exports;
	return exports;
}

export function loadRegistryWasm(
	url = DEFAULT_REGISTRY_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<RegistryWasmExports> {
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;

	const pending = (async (): Promise<RegistryWasmExports> => {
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
		const exports = instance.exports as unknown as RegistryWasmExports;
		cachedExports = exports;
		return exports;
	})();

	loadPromise = pending;
	pending.catch(() => {
		if (loadPromise === pending) loadPromise = null;
	});
	return pending;
}

function writeU16(exports: RegistryWasmExports, str: string): number {
	const ptr = exports.reg_in_u16_ptr() >>> 0;
	const view = new Uint16Array(exports.memory.buffer, ptr, str.length);
	for (let i = 0; i < str.length; i++) {
		view[i] = str.charCodeAt(i);
	}
	return str.length;
}

function readU16(exports: RegistryWasmExports, off: number, len: number): string {
	const ptr = exports.reg_out_u16_ptr() >>> 0;
	const view = new Uint16Array(exports.memory.buffer, ptr + off * 2, len);
	let out = '';
	for (let i = 0; i < len; i++) {
		out += String.fromCharCode(view[i]);
	}
	return out;
}

function writeBytes(exports: RegistryWasmExports, bytes: Uint8Array): number {
	const ptr = exports.reg_in_bytes_ptr() >>> 0;
	new Uint8Array(exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
	return bytes.byteLength;
}

function readBytes(exports: RegistryWasmExports, len: number): Uint8Array {
	const ptr = exports.reg_out_bytes_ptr() >>> 0;
	return new Uint8Array(exports.memory.buffer).slice(ptr, ptr + len);
}

export class RegistryWasmCodec {
	readonly exports: RegistryWasmExports;

	constructor(exports: RegistryWasmExports) {
		this.exports = exports;
	}

	escapeRegString(value: string): string {
		const n = writeU16(this.exports, value);
		const outLen = this.exports.reg_escape_string(n) >>> 0;
		return readU16(this.exports, 0, outLen);
	}

	unescapeRegString(raw: string): string {
		const n = writeU16(this.exports, raw);
		const outLen = this.exports.reg_unescape_string(n) >>> 0;
		return readU16(this.exports, 0, outLen);
	}

	utf16LeEncode(str: string): Uint8Array {
		const n = writeU16(this.exports, str);
		const outLen = this.exports.reg_utf16le_encode(n) >>> 0;
		return readBytes(this.exports, outLen);
	}

	utf16LeDecode(bytes: Uint8Array): string {
		const n = writeBytes(this.exports, bytes);
		const outLen = this.exports.reg_utf16le_decode(n) >>> 0;
		return readU16(this.exports, 0, outLen);
	}

	encodeMultiSz(items: string[]): Uint8Array {
		const joined = items.join('\0') + '\0';
		const n = writeU16(this.exports, joined);
		const outLen = this.exports.reg_encode_multi_sz(n) >>> 0;
		return readBytes(this.exports, outLen);
	}

	decodeMultiSz(bytes: Uint8Array): string[] {
		const n = writeBytes(this.exports, bytes);
		const count = this.exports.reg_decode_multi_sz(n) >>> 0;
		const spansPtr = this.exports.reg_multi_items_ptr() >>> 0;
		const dv = new DataView(this.exports.memory.buffer);
		const out: string[] = [];
		for (let i = 0; i < count; i++) {
			const off = dv.getUint32(spansPtr + i * 8, true);
			const len = dv.getUint32(spansPtr + i * 8 + 4, true);
			out.push(readU16(this.exports, off, len));
		}
		return out;
	}

	bytesToHexCsv(bytes: Uint8Array): string {
		const n = writeBytes(this.exports, bytes);
		const outLen = this.exports.reg_bytes_to_hex_csv(n) >>> 0;
		return readU16(this.exports, 0, outLen);
	}

	hexCsvToBytes(csv: string): Uint8Array {
		const n = writeU16(this.exports, csv);
		const outLen = this.exports.reg_hex_csv_to_bytes(n) >>> 0;
		return readBytes(this.exports, outLen);
	}

	normalizeRegistryPath(rawPath: string): { hive: RegHiveName; segments: string[] } | null {
		const n = writeU16(this.exports, rawPath);
		if (this.exports.reg_normalize_path(n) === 0) return null;
		const dv = new DataView(this.exports.memory.buffer);
		const p = this.exports.reg_path_out_ptr() >>> 0;
		const hiveId = dv.getUint32(p + 4, true);
		const segCount = dv.getUint32(p + 8, true);
		const segsPtr = this.exports.reg_segments_ptr() >>> 0;
		const segments: string[] = [];
		for (let i = 0; i < segCount; i++) {
			const off = dv.getUint32(segsPtr + i * 8, true);
			const len = dv.getUint32(segsPtr + i * 8 + 4, true);
			segments.push(readU16(this.exports, off, len));
		}
		return { hive: HIVE_BY_ID[hiveId], segments };
	}

	formatRegValue(value: RegValue): string {
		let outLen = 0;
		switch (value.type) {
			case RegValueType.REG_SZ:
			case RegValueType.REG_EXPAND_SZ: {
				const n = writeU16(this.exports, value.data);
				outLen = this.exports.reg_format_value(value.type, n, 0, 0, 0) >>> 0;
				break;
			}
			case RegValueType.REG_DWORD: {
				outLen = this.exports.reg_format_value(value.type, 0, value.data >>> 0, 0, 0) >>> 0;
				break;
			}
			case RegValueType.REG_QWORD: {
				const lo = Number(value.data & 0xffffffffn) >>> 0;
				const hi = Number((value.data >> 32n) & 0xffffffffn) >>> 0;
				outLen = this.exports.reg_format_value(value.type, 0, 0, lo, hi) >>> 0;
				break;
			}
			case RegValueType.REG_MULTI_SZ: {
				const joined = value.data.join('\0') + '\0';
				const n = writeU16(this.exports, joined);
				outLen = this.exports.reg_format_value(value.type, n, 0, 0, 0) >>> 0;
				break;
			}
			case RegValueType.REG_BINARY:
			case RegValueType.REG_NONE: {
				const n = writeBytes(this.exports, value.data);
				outLen = this.exports.reg_format_value(value.type, n, 0, 0, 0) >>> 0;
				break;
			}
		}
		return readU16(this.exports, 0, outLen);
	}

	parseRegValueLiteral(rhs: string): RegValue | null {
		const n = writeU16(this.exports, rhs);
		if (this.exports.reg_parse_value_literal(n) === 0) return null;
		const dv = new DataView(this.exports.memory.buffer);
		const p = this.exports.reg_parsed_out_ptr() >>> 0;
		const valType = dv.getUint32(p + 4, true);
		const dwordVal = dv.getUint32(p + 8, true);
		const qwordLo = BigInt(dv.getUint32(p + 12, true));
		const qwordHi = BigInt(dv.getUint32(p + 16, true));
		const outLen = dv.getUint32(p + 20, true);

		switch (valType) {
			case RegValueType.REG_SZ:
				return { type: RegValueType.REG_SZ, data: readU16(this.exports, 0, outLen) };
			case RegValueType.REG_EXPAND_SZ:
				return { type: RegValueType.REG_EXPAND_SZ, data: readU16(this.exports, 0, outLen) };
			case RegValueType.REG_DWORD:
				return { type: RegValueType.REG_DWORD, data: dwordVal >>> 0 };
			case RegValueType.REG_QWORD:
				return { type: RegValueType.REG_QWORD, data: qwordLo | (qwordHi << 32n) };
			case RegValueType.REG_MULTI_SZ: {
				const spansPtr = this.exports.reg_multi_items_ptr() >>> 0;
				const items: string[] = [];
				for (let i = 0; i < outLen; i++) {
					const off = dv.getUint32(spansPtr + i * 8, true);
					const len = dv.getUint32(spansPtr + i * 8 + 4, true);
					items.push(readU16(this.exports, off, len));
				}
				return { type: RegValueType.REG_MULTI_SZ, data: items };
			}
			case RegValueType.REG_BINARY:
				return { type: RegValueType.REG_BINARY, data: readBytes(this.exports, outLen) };
			case RegValueType.REG_NONE:
				return { type: RegValueType.REG_NONE, data: readBytes(this.exports, outLen) };
			default:
				return null;
		}
	}
}
