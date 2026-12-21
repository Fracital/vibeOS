// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-crypto.wasm
// Default-ON, opt-out via localStorage['vibebox.cryptoWasm'] === '0'.

export const CRYPTO_WASM_FLAG = 'vibebox.cryptoWasm';
export const DEFAULT_CRYPTO_WASM_URL = '/vibedos-wasm/vibe-crypto.wasm';

export interface CryptoWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	crypto_version: () => number;
	crypto_in_ptr: () => number;
	crypto_key_ptr: () => number;
	crypto_out_ptr: () => number;
	crypto_tlv_ptr: () => number;
	crypto_sha256: (len: number) => number;
	crypto_sha1: (len: number) => number;
	crypto_md5: (len: number) => number;
	crypto_hmac_sha256: (keyLen: number, msgLen: number) => number;
	crypto_parse_der_tlv: (len: number) => number;
}

let cachedExports: CryptoWasmExports | null = null;

export function isCryptoWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(CRYPTO_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetCryptoWasmForTest(): void { cachedExports = null; }

export async function initCryptoWasmFromBytes(bytes: BufferSource): Promise<CryptoWasmExports | null> {
	if (!isCryptoWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-crypto.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as CryptoWasmExports;
	return cachedExports;
}

export async function initCryptoWasmFromUrl(url: string = DEFAULT_CRYPTO_WASM_URL): Promise<CryptoWasmExports | null> {
	if (!isCryptoWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initCryptoWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getCryptoWasmExports(): CryptoWasmExports | null { return cachedExports; }
