// Loader hook for rust/crates/vibe-crt-num (public/vibedos-wasm/vibe-crt-num.wasm).
// Flag default: ON. Opt out with VIBE_CRT_NUM_WASM=0 (Node) or
// globalThis.VIBE_CRT_NUM_WASM = false. The TypeScript parseIntCore/parseFloatCore
// in crtString.ts stay in place until installCrtNumWasm(wasmBytes) is called.

import { setCrtNumWasm, type CrtNumWasmImpl, type ParsedIntResult } from './crtString';

interface Exports {
	memory: WebAssembly.Memory;
	crt_alloc(len: number): number;
	crt_free(ptr: number, len: number): void;
	crt_strtoint(s: number, base: number, kind: number, out: number): number;
	crt_strtod(s: number, out: number): number;
}

export function crtNumWasmEnabled(): boolean {
	const g = globalThis as { VIBE_CRT_NUM_WASM?: unknown; process?: { env?: Record<string, string | undefined> } };
	if (g.VIBE_CRT_NUM_WASM === false || g.process?.env?.VIBE_CRT_NUM_WASM === '0') return false;
	return true;
}

function bindCrtNumExports(x: Exports): CrtNumWasmImpl {
	// One scratch region, reused: 16 bytes of result followed by the string (grown on demand).
	let cap = 0;
	let base = 0;
	const withString = <T>(b: Uint8Array, f: (s: number, out: number) => T): { r: T; out: DataView } => {
		if (b.length + 1 > cap) {
			if (base !== 0) x.crt_free(base, 16 + cap);
			cap = Math.max(256, (b.length + 1) * 2);
			base = x.crt_alloc(16 + cap);
		}
		const mem = new Uint8Array(x.memory.buffer);
		mem.set(b, base + 16);
		mem[base + 16 + b.length] = 0;
		const r = f(base + 16, base);
		return { r, out: new DataView(x.memory.buffer, base, 16) };
	};
	return {
		parseInt(b, base, signed, bits): ParsedIntResult {
			const kind = (bits === 32 ? 0 : 2) + (signed ? 0 : 1);
			const { out } = withString(b, (s, o) => x.crt_strtoint(s, base, kind, o));
			const raw = out.getBigUint64(0, true);
			const value = signed ? BigInt.asIntN(64, raw) : raw;
			return { value, endIndex: out.getUint32(8, true), overflow: out.getUint32(12, true) !== 0, negative: false };
		},
		parseFloat(b) {
			const { out } = withString(b, (s, o) => x.crt_strtod(s, o));
			return { value: out.getFloat64(0, true), endIndex: out.getUint32(8, true), overflow: out.getUint32(12, true) !== 0 };
		},
	};
}

export function createCrtNumWasm(bytes: BufferSource): CrtNumWasmImpl {
	const x = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports as unknown as Exports;
	return bindCrtNumExports(x);
}

let installed = false;
let failureWarned = false;

export function isCrtNumWasmReady(): boolean {
	return installed;
}

export function resetCrtNumWasmForTest(): void {
	installed = false;
	failureWarned = false;
	setCrtNumWasm(null);
}

export function installCrtNumWasm(bytes: BufferSource, force = false): boolean {
	if (!force && !crtNumWasmEnabled()) return false;
	setCrtNumWasm(createCrtNumWasm(bytes));
	installed = true;
	failureWarned = false;
	return true;
}

export async function initCrtNumWasmFromUrl(
	url = '/vibedos-wasm/vibe-crt-num.wasm',
): Promise<boolean> {
	if (!crtNumWasmEnabled()) return false;
	if (installed) return true;
	try {
		const res = await fetch(url);
		if (!res.ok) {
			if (!failureWarned) {
				failureWarned = true;
				console.warn(`[vibe-crt-num.wasm] HTTP ${res.status} loading ${url}, falling back to TS`);
			}
			return false;
		}
		if (
			typeof WebAssembly.instantiateStreaming === 'function' &&
			res.headers?.get?.('content-type')?.includes('application/wasm')
		) {
			const { instance } = await WebAssembly.instantiateStreaming(res, {});
			setCrtNumWasm(bindCrtNumExports(instance.exports as unknown as Exports));
			installed = true;
			failureWarned = false;
			return true;
		}
		const bytes = await res.arrayBuffer();
		const { instance } = await WebAssembly.instantiate(bytes, {});
		setCrtNumWasm(bindCrtNumExports(instance.exports as unknown as Exports));
		installed = true;
		failureWarned = false;
		return true;
	} catch (err) {
		if (!failureWarned) {
			failureWarned = true;
			const msg = err instanceof Error ? err.message : String(err);
			console.warn(`[vibe-crt-num.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
		}
		return false;
	}
}

export function uninstallCrtNumWasm(): void {
	installed = false;
	setCrtNumWasm(null);
}
