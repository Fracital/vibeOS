// Feature-flagged loader for public/vibedos-wasm/vibe-pe.wasm.
// Port of PE32/PE32+ parser in src/nt/pe.ts to standalone Rust WASM.
// Flag: localStorage['vibebox.peWasm'] (default ON; set to '0' to opt out).

import { peMachineName, peSubsystemName, PeParseError } from '../pe';
import type { PeDataDirectory, PeImageInfo, PeImportDescriptor, PeSection } from '../types';
import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';

export const PE_WASM_FLAG = 'vibebox.peWasm';
export const DEFAULT_PE_WASM_URL = '/vibedos-wasm/vibe-pe.wasm';

const UNMAPPED_NAME = 0xffffffff;
const FUNC_KIND_ORDINAL = 1;

const ERROR_MESSAGES: Record<number, string> = {
	1: 'File too small to contain a valid DOS header',
	2: 'Invalid DOS magic',
	3: 'Invalid e_lfanew offset',
	4: 'Invalid PE signature',
	5: 'Invalid or truncated Optional Header',
	6: 'Unsupported Optional Header magic',
	7: 'PE32+ Optional Header too small',
	8: 'Truncated section header',
};

export interface PeWasmExports {
	memory: WebAssembly.Memory;
	pe_get_version(): number;
	pe_buf_ptr(): number;
	pe_buf_cap(): number;
	pe_set_buf_len(len: number): number;
	pe_is_binary(): number;
	pe_parse(): number;
	pe_parse_batch(count: number): number;
	pe_get_error_code(): number;
	pe_header_out_ptr(): number;
	pe_data_dirs_out_ptr(): number;
	pe_sections_out_ptr(): number;
	pe_imports_out_ptr(): number;
	pe_import_funcs_out_ptr(): number;
	pe_rva_to_file_offset(rva: number): number;
	pe_import_count(): number;
}

export function isPeWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(PE_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

let cachedExports: PeWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<PeWasmExports> | null = null;

export function getPeWasmExports(): PeWasmExports | null {
	return cachedExports;
}

export async function loadPeWasmFromBytes(bytes: BufferSource): Promise<PeWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	const exports = instance.exports as unknown as PeWasmExports;
	cachedExports = exports;
	return exports;
}

export function loadPeWasm(
	url = DEFAULT_PE_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<PeWasmExports> {
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;

	const pending = (async (): Promise<PeWasmExports> => {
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
		const exports = instance.exports as unknown as PeWasmExports;
		cachedExports = exports;
		return exports;
	})();

	loadPromise = pending;
	pending.catch(() => {
		if (loadPromise === pending) loadPromise = null;
	});
	return pending;
}

function readAscii(mem: Uint8Array, offset: number, length: number): string {
	let out = '';
	for (let i = 0; i < length; i++) {
		out += String.fromCharCode(mem[offset + i]);
	}
	return out;
}

export class PeWasmParser {
	readonly exports: PeWasmExports;

	constructor(exports: PeWasmExports) {
		this.exports = exports;
	}

	loadImage(bytes: Uint8Array): boolean {
		const cap = this.exports.pe_buf_cap() >>> 0;
		if (bytes.byteLength > cap) return false;
		const ptr = this.exports.pe_buf_ptr() >>> 0;
		new Uint8Array(this.exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
		this.exports.pe_set_buf_len(bytes.byteLength >>> 0);
		return true;
	}

	isPeBinary(bytes?: Uint8Array): boolean {
		if (bytes && !this.loadImage(bytes)) return false;
		return this.exports.pe_is_binary() !== 0;
	}

	rvaToFileOffset(rva: number): number | null {
		const off = this.exports.pe_rva_to_file_offset(rva >>> 0);
		return off >= 0 ? off : null;
	}

	parsePeImage(bytes?: Uint8Array): PeImageInfo {
		if (bytes && !this.loadImage(bytes)) {
			throw new PeParseError(`PE image exceeds WASM buffer capacity (${this.exports.pe_buf_cap()} bytes)`);
		}
		if (this.exports.pe_parse() === 0) {
			const code = this.exports.pe_get_error_code() >>> 0;
			throw new PeParseError(ERROR_MESSAGES[code] ?? `PE parse error code ${code}`);
		}

		const mem = new Uint8Array(this.exports.memory.buffer);
		const dv = new DataView(this.exports.memory.buffer);
		const h = this.exports.pe_header_out_ptr() >>> 0;
		const bufPtr = this.exports.pe_buf_ptr() >>> 0;

		const eLfanew = dv.getUint32(h + 0, true);
		const machine = dv.getUint32(h + 4, true);
		const numberOfSections = dv.getUint32(h + 8, true);
		const timeDateStamp = dv.getUint32(h + 12, true);
		const characteristics = dv.getUint32(h + 16, true);
		const isDll = dv.getUint32(h + 20, true) !== 0;
		const isExecutable = dv.getUint32(h + 24, true) !== 0;
		const isPe32Plus = dv.getUint32(h + 28, true) !== 0;
		const entryPointRva = dv.getUint32(h + 32, true);
		const imageBaseLo = BigInt(dv.getUint32(h + 36, true));
		const imageBaseHi = BigInt(dv.getUint32(h + 40, true));
		const imageBase = imageBaseLo | (imageBaseHi << 32n);
		const sectionAlignment = dv.getUint32(h + 44, true);
		const fileAlignment = dv.getUint32(h + 48, true);
		const majorOsVersion = dv.getUint32(h + 52, true);
		const minorOsVersion = dv.getUint32(h + 56, true);
		const sizeOfImage = dv.getUint32(h + 60, true);
		const sizeOfHeaders = dv.getUint32(h + 64, true);
		const subsystem = dv.getUint32(h + 68, true);
		const dllCharacteristics = dv.getUint32(h + 72, true);
		const dataDirCount = dv.getUint32(h + 76, true);
		const sectionCount = dv.getUint32(h + 80, true);
		const importCount = dv.getUint32(h + 84, true);

		const dirsPtr = this.exports.pe_data_dirs_out_ptr() >>> 0;
		const dataDirectories: PeDataDirectory[] = [];
		for (let i = 0; i < dataDirCount; i++) {
			const off = dirsPtr + i * 8;
			dataDirectories.push({
				virtualAddress: dv.getUint32(off, true),
				size: dv.getUint32(off + 4, true),
			});
		}

		const secsPtr = this.exports.pe_sections_out_ptr() >>> 0;
		const sections: PeSection[] = [];
		for (let i = 0; i < sectionCount; i++) {
			const off = secsPtr + i * 32;
			const nameLen = dv.getUint32(off + 28, true);
			sections.push({
				name: readAscii(mem, off, nameLen),
				virtualSize: dv.getUint32(off + 8, true),
				virtualAddress: dv.getUint32(off + 12, true),
				sizeOfRawData: dv.getUint32(off + 16, true),
				pointerToRawData: dv.getUint32(off + 20, true),
				characteristics: dv.getUint32(off + 24, true),
			});
		}

		const impsPtr = this.exports.pe_imports_out_ptr() >>> 0;
		const funcsPtr = this.exports.pe_import_funcs_out_ptr() >>> 0;
		const imports: PeImportDescriptor[] = [];
		for (let i = 0; i < importCount; i++) {
			const off = impsPtr + i * 20;
			const nameOff = dv.getUint32(off + 0, true);
			const nameLen = dv.getUint32(off + 4, true);
			const nameRva = dv.getUint32(off + 8, true);
			const funcStart = dv.getUint32(off + 12, true);
			const funcCount = dv.getUint32(off + 16, true);
			const dllName =
				nameOff === UNMAPPED_NAME
					? `<rva:0x${nameRva.toString(16)}>`
					: readAscii(mem, bufPtr + nameOff, nameLen);
			const functions: string[] = [];
			for (let j = 0; j < funcCount; j++) {
				const foff = funcsPtr + (funcStart + j) * 12;
				const kind = dv.getUint32(foff, true);
				const val = dv.getUint32(foff + 4, true);
				const len = dv.getUint32(foff + 8, true);
				if (kind === FUNC_KIND_ORDINAL) {
					functions.push(`Ordinal#${val}`);
				} else {
					functions.push(readAscii(mem, bufPtr + val, len));
				}
			}
			imports.push({ dllName, functions });
		}

		return {
			eLfanew,
			machine,
			machineName: peMachineName(machine),
			numberOfSections,
			timeDateStamp,
			characteristics,
			isDll,
			isExecutable,
			isPe32Plus,
			entryPointRva,
			imageBase,
			sectionAlignment,
			fileAlignment,
			majorOsVersion,
			minorOsVersion,
			sizeOfImage,
			sizeOfHeaders,
			subsystem,
			subsystemName: peSubsystemName(subsystem),
			dllCharacteristics,
			dataDirectories,
			sections,
			imports,
		};
	}
}
