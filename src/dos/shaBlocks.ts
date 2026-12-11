// Synchronous SHA-1 and SHA-256 compression over whole 64-byte blocks with caller-held chaining
// state, the shape of SymCrypt's Sha1AppendBlocks / Sha256AppendBlocks. Guest HLE handlers run
// inside one CPU instruction, so WebCrypto (async, one-shot) cannot stand in for them.

const K256 = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export const SHA1_INIT = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
export const SHA256_INIT = new Uint32Array([
	0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const w = new Uint32Array(80);

// Compresses `blocks` 64-byte blocks of data starting at `off` into h[0..7].
export function sha256Blocks(h: Uint32Array, data: Uint8Array, off: number, blocks: number): void {
	let a0 = h[0], b0 = h[1], c0 = h[2], d0 = h[3], e0 = h[4], f0 = h[5], g0 = h[6], h0 = h[7];
	for (let blk = 0; blk < blocks; blk++) {
		const p = off + blk * 64;
		for (let i = 0; i < 16; i++) {
			const q = p + i * 4;
			w[i] = ((data[q] << 24) | (data[q + 1] << 16) | (data[q + 2] << 8) | data[q + 3]) >>> 0;
		}
		for (let i = 16; i < 64; i++) {
			const x = w[i - 15];
			const y = w[i - 2];
			const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
			const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}
		let a = a0, b = b0, c = c0, d = d0, e = e0, f = f0, g = g0, hh = h0;
		for (let i = 0; i < 64; i++) {
			const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
			const ch = (e & f) ^ (~e & g);
			const t1 = (hh + S1 + ch + K256[i] + w[i]) | 0;
			const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const t2 = (S0 + maj) | 0;
			hh = g;
			g = f;
			f = e;
			e = (d + t1) | 0;
			d = c;
			c = b;
			b = a;
			a = (t1 + t2) | 0;
		}
		a0 = (a0 + a) | 0;
		b0 = (b0 + b) | 0;
		c0 = (c0 + c) | 0;
		d0 = (d0 + d) | 0;
		e0 = (e0 + e) | 0;
		f0 = (f0 + f) | 0;
		g0 = (g0 + g) | 0;
		h0 = (h0 + hh) | 0;
	}
	h[0] = a0;
	h[1] = b0;
	h[2] = c0;
	h[3] = d0;
	h[4] = e0;
	h[5] = f0;
	h[6] = g0;
	h[7] = h0;
}

// Compresses `blocks` 64-byte blocks of data starting at `off` into h[0..4].
export function sha1Blocks(h: Uint32Array, data: Uint8Array, off: number, blocks: number): void {
	let a0 = h[0], b0 = h[1], c0 = h[2], d0 = h[3], e0 = h[4];
	for (let blk = 0; blk < blocks; blk++) {
		const p = off + blk * 64;
		for (let i = 0; i < 16; i++) {
			const q = p + i * 4;
			w[i] = ((data[q] << 24) | (data[q + 1] << 16) | (data[q + 2] << 8) | data[q + 3]) >>> 0;
		}
		for (let i = 16; i < 80; i++) {
			const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
			w[i] = ((x << 1) | (x >>> 31)) >>> 0;
		}
		let a = a0, b = b0, c = c0, d = d0, e = e0;
		for (let i = 0; i < 80; i++) {
			let f: number;
			let k: number;
			if (i < 20) {
				f = (b & c) | (~b & d);
				k = 0x5a827999;
			} else if (i < 40) {
				f = b ^ c ^ d;
				k = 0x6ed9eba1;
			} else if (i < 60) {
				f = (b & c) | (b & d) | (c & d);
				k = 0x8f1bbcdc;
			} else {
				f = b ^ c ^ d;
				k = 0xca62c1d6;
			}
			const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
			e = d;
			d = c;
			c = (b << 30) | (b >>> 2);
			b = a;
			a = t;
		}
		a0 = (a0 + a) | 0;
		b0 = (b0 + b) | 0;
		c0 = (c0 + c) | 0;
		d0 = (d0 + d) | 0;
		e0 = (e0 + e) | 0;
	}
	h[0] = a0;
	h[1] = b0;
	h[2] = c0;
	h[3] = d0;
	h[4] = e0;
}
