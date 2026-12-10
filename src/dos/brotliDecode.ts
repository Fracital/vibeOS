// Wraps the vendored Google Brotli RFC 7932 reference JS decoder (MIT license)
// in src/dos/brotliDecodeVendor.js (upstream: https://github.com/google/brotli, js/decode.js).
import { BrotliDecode } from './brotliDecodeVendor.js';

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
	const signed = new Int8Array(input.buffer, input.byteOffset, input.byteLength);
	const decoded = BrotliDecode(signed);
	return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
}
