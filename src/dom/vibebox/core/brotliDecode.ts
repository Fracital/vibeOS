// Wraps the Rust WASM RFC 7932 Brotli decoder (public/vibedos-wasm/vibe-hot.wasm)
// with automatic fallback to the vendored Google Brotli JS reference decoder
// in src/dom/vibebox/core/brotliDecodeVendor.js (MIT license, upstream: google/brotli js/decode.js).
import { BrotliDecode } from './brotliDecodeVendor.js';
import { hotBrotliDecode } from './vibeHot';

export const VDS1_MAGIC_0 = 0x56;
export const VDS1_MAGIC_1 = 0x44;
export const VDS1_MAGIC_2 = 0x53;
export const VDS1_MAGIC_3 = 0x31;

export function isVds1Snapshot(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === VDS1_MAGIC_0 &&
		bytes[1] === VDS1_MAGIC_1 &&
		bytes[2] === VDS1_MAGIC_2 &&
		bytes[3] === VDS1_MAGIC_3
	);
}

export function brotliDecode(input: Uint8Array): Uint8Array {
	const fast = hotBrotliDecode(input);
	if (fast !== null) return fast;
	const signed = new Int8Array(input.buffer, input.byteOffset, input.byteLength);
	const decoded = BrotliDecode(signed);
	return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
}
