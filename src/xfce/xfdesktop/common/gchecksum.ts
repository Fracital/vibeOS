// GLib glib/gchecksum.c g_compute_checksum_for_string with G_CHECKSUM_MD5
// (RFC 1321), as a lowercase hex digest of the UTF-8 bytes.
// SPDX-License-Identifier: LGPL-2.1-or-later
// The thumbnail cache names files by the MD5 of the source URI, and
// WebCrypto has no MD5.

const shifts = [
	7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
	5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
	4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
	6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const constants = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function gComputeChecksumMd5(text: string | Uint8Array): string {
	const input = typeof text === 'string' ? new TextEncoder().encode(text) : text;
	const length = ((input.length + 8) >> 6) + 1 << 6;
	const bytes = new Uint8Array(length);
	bytes.set(input);
	bytes[input.length] = 0x80;
	const view = new DataView(bytes.buffer);
	const bits = input.length * 8;
	view.setUint32(length - 8, bits >>> 0, true);
	view.setUint32(length - 4, Math.floor(bits / 2 ** 32), true);
	let a0 = 0x67452301;
	let b0 = 0xefcdab89;
	let c0 = 0x98badcfe;
	let d0 = 0x10325476;
	for (let chunk = 0; chunk < length; chunk += 64) {
		let a = a0;
		let b = b0;
		let c = c0;
		let d = d0;
		for (let i = 0; i < 64; i++) {
			let f: number;
			let g: number;
			if (i < 16) {
				f = (b & c) | (~b & d);
				g = i;
			} else if (i < 32) {
				f = (d & b) | (~d & c);
				g = (5 * i + 1) % 16;
			} else if (i < 48) {
				f = b ^ c ^ d;
				g = (3 * i + 5) % 16;
			} else {
				f = c ^ (b | ~d);
				g = (7 * i) % 16;
			}
			const sum = (a + f + constants[i] + view.getUint32(chunk + g * 4, true)) >>> 0;
			a = d;
			d = c;
			c = b;
			b = (b + ((sum << shifts[i]) | (sum >>> (32 - shifts[i])))) >>> 0;
		}
		a0 = (a0 + a) >>> 0;
		b0 = (b0 + b) >>> 0;
		c0 = (c0 + c) >>> 0;
		d0 = (d0 + d) >>> 0;
	}
	const out = new DataView(new ArrayBuffer(16));
	out.setUint32(0, a0, true);
	out.setUint32(4, b0, true);
	out.setUint32(8, c0, true);
	out.setUint32(12, d0, true);
	return [...new Uint8Array(out.buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
