// Strictly typed loader, fast-path helpers, and lazy utility loader for the
// real verbatim Microsoft MS-DOS v4.0 WASM suite (`public/vibedos-wasm/msdos-*.wasm`).
// Default-ON, opt-out via localStorage['vibebox.msdosWasm'] === '0'.

export const MSDOS_WASM_FLAG = 'vibebox.msdosWasm';

export const MSDOS_WASM_MODULES = {
	wasmAsm: '/vibedos-wasm/msdos-wasm-asm.wasm',
	incLib: '/vibedos-wasm/msdos-inc-lib.wasm',
	kstring: '/vibedos-wasm/msdos-kstring.wasm',
	fc: '/vibedos-wasm/msdos-fc.wasm',
	join: '/vibedos-wasm/msdos-join.wasm',
	subst: '/vibedos-wasm/msdos-subst.wasm',
	mem: '/vibedos-wasm/msdos-mem.wasm',
	replace: '/vibedos-wasm/msdos-replace.wasm',
	filesys: '/vibedos-wasm/msdos-filesys.wasm',
	backup: '/vibedos-wasm/msdos-backup.wasm',
	emm: '/vibedos-wasm/msdos-emm.wasm',
	mapdma: '/vibedos-wasm/msdos-mapdma.wasm',
	smartdrv: '/vibedos-wasm/msdos-smartdrv.wasm',
} as const;

export type MsdosWasmUtilityKey = Exclude<keyof typeof MSDOS_WASM_MODULES, 'wasmAsm'>;

export const DEFAULT_MSDOS_WASM_URL = MSDOS_WASM_MODULES.wasmAsm;

export interface MsdosAsmWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	__msdos_mk_fp: (seg: number, off: number) => number;
	__msdos_fp_seg: (linear: number) => number;
	__msdos_fp_off: (linear: number) => number;
	__msdos_pack_far: (seg: number, off: number) => number;
	_enable: () => void;
	_disable: () => void;
	__msdos_get_irq_enabled: () => number;
	__msdos_set_regs_ds: (val: number) => void;
	__msdos_set_regs_es: (val: number) => void;
	__msdos_get_regs_ds: () => number;
	__msdos_get_regs_es: () => number;
	outp: (port: number, val: number) => number;
	inp: (port: number) => number;
	__msdos_ror8: (val: number, shift: number) => number;
	__msdos_rol8: (val: number, shift: number) => number;
	__msdos_peekb: (addr: number) => number;
	__msdos_pokeb: (addr: number, val: number) => void;
	__msdos_get_version: () => number;
	__msdos_muldiv16: (a: number, b: number, c: number) => number;
}

export interface MsdosUtilityInstance {
	key: MsdosWasmUtilityKey;
	instance: WebAssembly.Instance;
	exports: WebAssembly.Exports;
	memory: WebAssembly.Memory;
}

let cachedAsmExports: MsdosAsmWasmExports | null = null;
const cachedUtilities = new Map<MsdosWasmUtilityKey, MsdosUtilityInstance>();

export function isMsdosWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(MSDOS_WASM_FLAG) !== '0';
		}
	} catch {
		/* ignore */
	}
	return true;
}

export function resetMsdosWasmForTest(): void {
	cachedAsmExports = null;
	cachedUtilities.clear();
}

export async function initMsdosWasmFromBytes(bytes: BufferSource): Promise<MsdosAsmWasmExports | null> {
	if (!isMsdosWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('msdos-wasm-asm.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedAsmExports = inst.exports as MsdosAsmWasmExports;
	return cachedAsmExports;
}

export async function initMsdosWasmFromUrl(url: string = DEFAULT_MSDOS_WASM_URL): Promise<MsdosAsmWasmExports | null> {
	if (!isMsdosWasmEnabled()) return null;
	if (cachedAsmExports) return cachedAsmExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initMsdosWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getMsdosWasmExports(): MsdosAsmWasmExports | null {
	return cachedAsmExports;
}

function makeDosUtilityImports(mod: WebAssembly.Module): { imports: WebAssembly.Imports; memory: WebAssembly.Memory } {
	const imports: WebAssembly.Imports = {};
	let memory = new WebAssembly.Memory({ initial: 16 });
	for (const imp of WebAssembly.Module.imports(mod)) {
		const modObj = (imports[imp.module] ??= {});
		if (imp.kind === 'function') {
			modObj[imp.name] = () => 0;
		} else if (imp.kind === 'memory') {
			modObj[imp.name] = memory;
		} else if (imp.kind === 'global') {
			modObj[imp.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
		}
	}
	return { imports, memory };
}

export async function loadMsdosUtilityWasmFromBytes(
	key: MsdosWasmUtilityKey,
	bytes: BufferSource
): Promise<MsdosUtilityInstance | null> {
	if (!isMsdosWasmEnabled()) return null;
	const hit = cachedUtilities.get(key);
	if (hit) return hit;
	const mod = await WebAssembly.compile(bytes);
	const { imports, memory: fallbackMem } = makeDosUtilityImports(mod);
	const instance = await WebAssembly.instantiate(mod, imports);
	const memory = (instance.exports.memory as WebAssembly.Memory | undefined) ?? fallbackMem;
	const entry: MsdosUtilityInstance = {
		key,
		instance,
		exports: instance.exports,
		memory,
	};
	cachedUtilities.set(key, entry);
	return entry;
}

export async function loadMsdosUtilityWasm(
	key: MsdosWasmUtilityKey,
	resolveUrl: (path: string) => string = (p) => p
): Promise<MsdosUtilityInstance | null> {
	if (!isMsdosWasmEnabled()) return null;
	const hit = cachedUtilities.get(key);
	if (hit) return hit;
	const url = resolveUrl(MSDOS_WASM_MODULES[key]);
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return loadMsdosUtilityWasmFromBytes(key, new Uint8Array(await res.arrayBuffer()));
}

// Fast-path helpers backed by zero-import msdos-wasm-asm.wasm with direct JS fallback.
export function msdosMkFp(seg: number, off: number): number {
	return cachedAsmExports ? cachedAsmExports.__msdos_mk_fp(seg, off) : (((seg & 0xffff) << 4) + (off & 0xffff)) >>> 0;
}

export function msdosFpSeg(linear: number): number {
	return cachedAsmExports ? cachedAsmExports.__msdos_fp_seg(linear) : (linear >>> 4) & 0xffff;
}

export function msdosFpOff(linear: number): number {
	return cachedAsmExports ? cachedAsmExports.__msdos_fp_off(linear) : linear & 0xf;
}

export function msdosMulDiv16(a: number, b: number, c: number): number {
	if (cachedAsmExports) return cachedAsmExports.__msdos_muldiv16(a, b, c);
	const div = c | 0;
	if (div === 0) return 0;
	return Math.trunc(((a | 0) * (b | 0)) / div) | 0;
}

export function msdosRor8(val: number, shift: number): number {
	if (cachedAsmExports) return cachedAsmExports.__msdos_ror8(val, shift);
	const v = val & 0xff;
	const s = shift & 7;
	return ((v >>> s) | (v << (8 - s))) & 0xff;
}

export function msdosRol8(val: number, shift: number): number {
	if (cachedAsmExports) return cachedAsmExports.__msdos_rol8(val, shift);
	const v = val & 0xff;
	const s = shift & 7;
	return ((v << s) | (v >>> (8 - s))) & 0xff;
}

export function msdosGetVersion(): number {
	return cachedAsmExports ? cachedAsmExports.__msdos_get_version() : 0x0004;
}

export function msdosOutp(port: number, val: number): number {
	return cachedAsmExports ? cachedAsmExports.outp(port, val) : val & 0xff;
}

export function msdosInp(port: number): number {
	return cachedAsmExports ? cachedAsmExports.inp(port) : 0;
}
