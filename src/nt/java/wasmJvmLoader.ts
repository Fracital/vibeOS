// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-jvm.wasm
// Default-ON, opt-out via localStorage['vibebox.jvmWasm'] === '0'.

export const JVM_WASM_FLAG = 'vibebox.jvmWasm';
export const DEFAULT_JVM_WASM_URL = '/vibedos-wasm/vibe-jvm.wasm';

export interface JvmWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	jvm_version: () => number;
	jvm_in_ptr: () => number;
	jvm_hdr_ptr: () => number;
	jvm_opcode_len: (op: number) => number;
	jvm_parse_class_header: (len: number) => number;
	jvm_exec_int: (len: number) => number;
}

let cachedExports: JvmWasmExports | null = null;

export function isJvmWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(JVM_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetJvmWasmForTest(): void { cachedExports = null; }

export async function initJvmWasmFromBytes(bytes: BufferSource): Promise<JvmWasmExports | null> {
	if (!isJvmWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-jvm.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as JvmWasmExports;
	return cachedExports;
}

export async function initJvmWasmFromUrl(url: string = DEFAULT_JVM_WASM_URL): Promise<JvmWasmExports | null> {
	if (!isJvmWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initJvmWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getJvmWasmExports(): JvmWasmExports | null { return cachedExports; }
