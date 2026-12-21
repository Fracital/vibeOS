// Feature-flagged loader for public/vibedos-wasm/vibe-calc.wasm.
// Port of Windows XP Calculator (WINDOWS/system32/calc.exe) core engine in Rust.
// Flag: localStorage['vibebox.calcWasm'] (default ON; set to '0' to opt out).

import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';

export const CALC_WASM_FLAG = 'vibebox.calcWasm';
export const DEFAULT_CALC_WASM_URL = '/vibedos-wasm/vibe-calc.wasm';

export const CALC_OK = 0;
export const CALC_E_DIVIDEBYZERO = 0x80000001;
export const CALC_E_DOMAIN = 0x80000002;
export const CALC_E_INVALID = 0x80000007;

export const CALC_OP_ADD = 1;
export const CALC_OP_SUB = 2;
export const CALC_OP_MUL = 3;
export const CALC_OP_DIV = 4;
export const CALC_OP_MOD = 5;
export const CALC_OP_AND = 6;
export const CALC_OP_OR = 7;
export const CALC_OP_XOR = 8;
export const CALC_OP_LSH = 9;
export const CALC_OP_RSH = 10;

export interface CalcWasmExports {
	memory: WebAssembly.Memory;
	calc_get_version(): number;
	calc_reset(): void;
	calc_clear(): void;
	calc_set_radix(radix: number): void;
	calc_get_radix(): number;
	calc_set_bit_width(bitWidth: number): void;
	calc_get_bit_width(): number;
	calc_set_entry(val: bigint): void;
	calc_get_entry(): bigint;
	calc_get_accum(): bigint;
	calc_get_error(): number;
	calc_push_op(op: number): number;
	calc_equals(): number;
	calc_apply_unary(unary: number): number;
	calc_memory_clear(): void;
	calc_memory_store(): void;
	calc_memory_recall(): void;
	calc_memory_add(): void;
	calc_memory_sub(): void;
	calc_get_memory(): bigint;
	calc_display_ptr(): number;
	calc_display_len(): number;
	calc_format_i64(val: bigint, radix: number, bitWidth: number): number;
	calc_parse_display(ptr: number, len: number, radix: number, bitWidth: number): bigint;
	calc_eval_binary(op: number, a: bigint, b: bigint): bigint;
	calc_format_batch(start: bigint, count: number, radix: number, bitWidth: number): number;
}

export function isCalcWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(CALC_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

let cachedExports: CalcWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<CalcWasmExports> | null = null;

export function getCalcWasmExports(): CalcWasmExports | null {
	return cachedExports;
}

export async function loadCalcWasmFromBytes(bytes: BufferSource): Promise<CalcWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	const exports = instance.exports as unknown as CalcWasmExports;
	cachedExports = exports;
	return exports;
}

export function loadCalcWasm(
	url = DEFAULT_CALC_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<CalcWasmExports> {
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;

	const pending = (async (): Promise<CalcWasmExports> => {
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
		const exports = instance.exports as unknown as CalcWasmExports;
		cachedExports = exports;
		return exports;
	})();

	loadPromise = pending;
	pending.catch(() => {
		if (loadPromise === pending) loadPromise = null;
	});
	return pending;
}

const decoder = new TextDecoder();

export class CalcWasmEngine {
	readonly exports: CalcWasmExports;

	constructor(exports: CalcWasmExports) {
		this.exports = exports;
	}

	reset(): void {
		this.exports.calc_reset();
	}

	setRadix(radix: number): void {
		this.exports.calc_set_radix(radix >>> 0);
	}

	setBitWidth(bitWidth: number): void {
		this.exports.calc_set_bit_width(bitWidth >>> 0);
	}

	setEntry(val: bigint): void {
		this.exports.calc_set_entry(val);
	}

	getDisplay(): string {
		const ptr = this.exports.calc_display_ptr() >>> 0;
		const len = this.exports.calc_display_len() >>> 0;
		return decoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, len));
	}

	formatI64(val: bigint, radix: number, bitWidth: number): string {
		const len = this.exports.calc_format_i64(val, radix >>> 0, bitWidth >>> 0) >>> 0;
		const ptr = this.exports.calc_display_ptr() >>> 0;
		return decoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, len));
	}
}
