// Strictly typed loader and fast-path helpers for MS-DOS 6.00 WASM core
// (`public/vibedos-wasm/vibe-dos60.wasm`).
// Default-ON, opt-out via localStorage['vibebox.dos60Wasm'] === '0'.

export const DOS60_WASM_FLAG = 'vibebox.dos60Wasm';
export const DEFAULT_DOS60_WASM_URL = '/vibedos-wasm/vibe-dos60.wasm';

export interface Dos60WasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	dos60_version: () => number;
	dos60_expected_version: () => number;
	dos60_in_ptr: () => number;
	dos60_in_cap: () => number;
	dos60_out_ptr: () => number;
	dos60_out_cap: () => number;
	dos60_aux_ptr: () => number;
	dos60_init: () => void;
	dos60_reg: (idx: number) => number;
	dos60_int21: (ax: number, bx: number, cx: number, dx: number) => number;
	dos60_xms_call: (func: number, dx: number) => number;
	dos60_int67: (ax: number, bx: number, dx: number) => number;
	dos60_mrcf_compress: (len: number) => number;
	dos60_mrcf_decompress: (len: number) => number;
	dos60_mdfat_decode: (raw: number) => number;
	dos60_dblspace_revision: () => number;
	dos60_smartdrv_access: (drive: number, sector: number, isWrite: number) => number;
	dos60_smartdrv_stats: (idx: number) => number;
	dos60_smartdrv_commit_all: () => number;
	dos60_smartdrv_cache_drive: (drive: number, action: number) => number;
	dos60_memmaker_optimize: (convTotalParas: number, regCnt: number, modCnt: number) => number;
	dos60_dosshell_add_task: (len: number) => number;
	dos60_dosshell_switch_next: () => number;
	dos60_dosshell_task_count: () => number;
	dos60_wildcard_match: (patLen: number, textLen: number) => number;
	dos60_mouse_inject: (x: number, y: number, buttons: number) => void;
	dos60_int33: (ax: number, bx: number, cx: number, dx: number) => number;
}

export interface Dos60Regs {
	ax: number;
	bx: number;
	cx: number;
	dx: number;
	cf: boolean;
}

export interface SmartDrvStats {
	signature: number;
	version: number;
	hits: number;
	misses: number;
	dirty: number;
}

let cachedExports: Dos60WasmExports | null = null;

export function isDos60WasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(DOS60_WASM_FLAG) !== '0';
		}
	} catch {
		/* ignore */
	}
	return true;
}

export function resetDos60WasmForTest(): void {
	cachedExports = null;
}

export async function initDos60WasmFromBytes(bytes: BufferSource): Promise<Dos60WasmExports | null> {
	if (!isDos60WasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-dos60.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	const exports = inst.exports as Dos60WasmExports;
	exports.dos60_init();
	cachedExports = exports;
	return exports;
}

export async function initDos60WasmFromUrl(
	url: string = DEFAULT_DOS60_WASM_URL
): Promise<Dos60WasmExports | null> {
	if (!isDos60WasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initDos60WasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getDos60WasmExports(): Dos60WasmExports | null {
	return cachedExports;
}

export function dos60XmsCall(func: number, dx = 0): { ax: number; bx: number; dx: number } | null {
	if (!cachedExports) return null;
	const ax = cachedExports.dos60_xms_call(func, dx);
	return {
		ax: ax & 0xffff,
		bx: cachedExports.dos60_reg(1) & 0xffff,
		dx: cachedExports.dos60_reg(3) & 0xffff,
	};
}

export function dos60Int67(ax: number, bx = 0, dx = 0): { ax: number; bx: number; dx: number } | null {
	if (!cachedExports) return null;
	const rax = cachedExports.dos60_int67(ax, bx, dx);
	return {
		ax: rax & 0xffff,
		bx: cachedExports.dos60_reg(1) & 0xffff,
		dx: cachedExports.dos60_reg(3) & 0xffff,
	};
}

export function dos60MrcfCompress(input: Uint8Array): Uint8Array | null {
	if (!cachedExports) return null;
	const len = Math.min(input.length, cachedExports.dos60_in_cap());
	new Uint8Array(cachedExports.memory.buffer).set(input.subarray(0, len), cachedExports.dos60_in_ptr());
	const outLen = cachedExports.dos60_mrcf_compress(len);
	if (outLen === 0) return null;
	return new Uint8Array(cachedExports.memory.buffer, cachedExports.dos60_out_ptr(), outLen).slice();
}

export function dos60MrcfDecompress(input: Uint8Array): Uint8Array | null {
	if (!cachedExports) return null;
	const len = Math.min(input.length, cachedExports.dos60_in_cap());
	new Uint8Array(cachedExports.memory.buffer).set(input.subarray(0, len), cachedExports.dos60_in_ptr());
	const outLen = cachedExports.dos60_mrcf_decompress(len);
	if (outLen === 0) return null;
	return new Uint8Array(cachedExports.memory.buffer, cachedExports.dos60_out_ptr(), outLen).slice();
}

export function dos60GetSmartDrvStats(): SmartDrvStats | null {
	if (!cachedExports) return null;
	return {
		signature: cachedExports.dos60_smartdrv_stats(0),
		version: cachedExports.dos60_smartdrv_stats(1),
		hits: cachedExports.dos60_smartdrv_stats(2),
		misses: cachedExports.dos60_smartdrv_stats(3),
		dirty: cachedExports.dos60_smartdrv_stats(4),
	};
}

export function dos60WildcardMatch(pattern: string, text: string): boolean | null {
	if (!cachedExports) return null;
	const enc = new TextEncoder();
	const pb = enc.encode(pattern);
	const tb = enc.encode(text);
	const mem = new Uint8Array(cachedExports.memory.buffer);
	mem.set(pb, cachedExports.dos60_in_ptr());
	mem.set(tb, cachedExports.dos60_aux_ptr());
	return cachedExports.dos60_wildcard_match(pb.length, tb.length) !== 0;
}

export function dos60Int33(ax: number, bx = 0, cx = 0, dx = 0): Dos60Regs | null {
	if (!cachedExports) return null;
	const rax = cachedExports.dos60_int33(ax, bx, cx, dx);
	return {
		ax: rax & 0xffff,
		bx: cachedExports.dos60_reg(1) & 0xffff,
		cx: cachedExports.dos60_reg(2) & 0xffff,
		dx: cachedExports.dos60_reg(3) & 0xffff,
		cf: false,
	};
}
