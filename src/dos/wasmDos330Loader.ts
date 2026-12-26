// Strictly typed loader and fast-path helpers for MS-DOS 3.30 WASM core
// (`public/vibedos-wasm/vibe-dos330.wasm`).
// Default-ON, opt-out via localStorage['vibebox.dos330Wasm'] === '0'.

export const DOS330_WASM_FLAG = 'vibebox.dos330Wasm';
export const DEFAULT_DOS330_WASM_URL = '/vibedos-wasm/vibe-dos330.wasm';

export interface Dos330WasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	dos330_version: () => number;
	dos330_expected_version: () => number;
	dos330_in_ptr: () => number;
	dos330_in_cap: () => number;
	dos330_out_ptr: () => number;
	dos330_out_cap: () => number;
	dos330_disk_ptr: () => number;
	dos330_disk_cap: () => number;
	dos330_init: () => void;
	dos330_int21: (ax: number, bx: number, cx: number, dx: number) => number;
	dos330_reg: (idx: number) => number;
	dos330_build_psp: (topSeg: number, parentPid: number, envSeg: number) => number;
	dos330_largest_free_para: () => number;
	dos330_validate_boot_sector: (len: number) => number;
	dos330_parse_bpb: (len: number, drive: number, unit: number) => number;
	dos330_bpb_total_sectors: () => number;
	dos330_bpb_first_data_sector: () => number;
	dos330_bpb_is_fat12: () => number;
	dos330_dpb_max_cluster: () => number;
	dos330_format_floppy: (kb: number, phydrv: number) => number;
	dos330_sys_transfer: (phydrv: number) => number;
	dos330_fat_get: (fatLen: number, cluster: number, isFat12: number) => number;
	dos330_fat_set: (fatLen: number, cluster: number, value: number, isFat12: number) => number;
	dos330_to_83: (len: number) => number;
	dos330_parse_command: (len: number) => number;
	dos330_cmd_field: (idx: number) => number;
	dos330_chkdsk: (
		fatLen: number,
		dirOff: number,
		dirLen: number,
		maxCluster: number,
		isFat12: number
	) => number;
	dos330_chkdsk_field: (idx: number) => number;
	dos330_sort_lines: (len: number, reverse: number, colOffset: number) => number;
	dos330_mouse_inject: (x: number, y: number, buttons: number) => void;
	dos330_int33: (ax: number, bx: number, cx: number, dx: number) => number;
}

export interface Dos330Regs {
	ax: number;
	bx: number;
	cx: number;
	dx: number;
	cf: boolean;
}

export interface Dos330ParsedCommand {
	command: string;
	argCount: number;
	switchCount: number;
	hasPipe: boolean;
	redirKind: number;
	noEcho: boolean;
}

let cachedExports: Dos330WasmExports | null = null;

export function isDos330WasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(DOS330_WASM_FLAG) !== '0';
		}
	} catch {
		/* ignore */
	}
	return true;
}

export function resetDos330WasmForTest(): void {
	cachedExports = null;
}

export async function initDos330WasmFromBytes(bytes: BufferSource): Promise<Dos330WasmExports | null> {
	if (!isDos330WasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-dos330.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	const exports = inst.exports as Dos330WasmExports;
	exports.dos330_init();
	cachedExports = exports;
	return exports;
}

export async function initDos330WasmFromUrl(
	url: string = DEFAULT_DOS330_WASM_URL
): Promise<Dos330WasmExports | null> {
	if (!isDos330WasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initDos330WasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getDos330WasmExports(): Dos330WasmExports | null {
	return cachedExports;
}

export function dos330Int21(ax: number, bx = 0, cx = 0, dx = 0): Dos330Regs | null {
	if (!cachedExports) return null;
	const rax = cachedExports.dos330_int21(ax, bx, cx, dx);
	return {
		ax: rax & 0xffff,
		bx: cachedExports.dos330_reg(1) & 0xffff,
		cx: cachedExports.dos330_reg(2) & 0xffff,
		dx: cachedExports.dos330_reg(3) & 0xffff,
		cf: cachedExports.dos330_reg(4) !== 0,
	};
}

export function dos330Int33(ax: number, bx = 0, cx = 0, dx = 0): Dos330Regs | null {
	if (!cachedExports) return null;
	const rax = cachedExports.dos330_int33(ax, bx, cx, dx);
	return {
		ax: rax & 0xffff,
		bx: cachedExports.dos330_reg(1) & 0xffff,
		cx: cachedExports.dos330_reg(2) & 0xffff,
		dx: cachedExports.dos330_reg(3) & 0xffff,
		cf: false,
	};
}

export function dos330ParseCommand(line: string): Dos330ParsedCommand | null {
	if (!cachedExports) return null;
	const enc = new TextEncoder().encode(line);
	const len = Math.min(enc.length, cachedExports.dos330_in_cap());
	const mem = new Uint8Array(cachedExports.memory.buffer);
	mem.set(enc.subarray(0, len), cachedExports.dos330_in_ptr());
	cachedExports.dos330_parse_command(len);
	const start = cachedExports.dos330_cmd_field(0);
	const cmdLen = cachedExports.dos330_cmd_field(1);
	return {
		command: new TextDecoder().decode(enc.subarray(start, start + cmdLen)),
		argCount: cachedExports.dos330_cmd_field(2),
		switchCount: cachedExports.dos330_cmd_field(3),
		hasPipe: cachedExports.dos330_cmd_field(4) !== 0,
		redirKind: cachedExports.dos330_cmd_field(5),
		noEcho: cachedExports.dos330_cmd_field(6) !== 0,
	};
}

export function dos330SortLines(text: string, reverse = false, colOffset = 0): string | null {
	if (!cachedExports) return null;
	const enc = new TextEncoder().encode(text);
	const len = Math.min(enc.length, cachedExports.dos330_in_cap());
	const inPtr = cachedExports.dos330_in_ptr();
	const outPtr = cachedExports.dos330_out_ptr();
	new Uint8Array(cachedExports.memory.buffer).set(enc.subarray(0, len), inPtr);
	const outLen = cachedExports.dos330_sort_lines(len, reverse ? 1 : 0, colOffset);
	return new TextDecoder().decode(new Uint8Array(cachedExports.memory.buffer, outPtr, outLen));
}
