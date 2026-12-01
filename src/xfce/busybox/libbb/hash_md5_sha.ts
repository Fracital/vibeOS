// BusyBox 1.37.0, libbb/hash_md5_sha.c (GPL-2.0-or-later).
// Copyright (C) 2010 Denys Vlasenko
// MD5: Copyright (C) 1995-1999 Free Software Foundation, Inc.,
// 2001 Manuel Novoa III, 2003 Glenn L. McGrath, 2003 Erik Andersen.
// SHA256: released into the Public Domain by Ulrich Drepper.
// Ported for the build: MD5_SMALL 1, SHA256_HWACCEL off, no SHA1SUM,
// SHA512SUM or SHA3SUM (so sha_K holds the 32-bit upper halves and
// sha1_end () always ends a sha256 context). wasm32 is little endian.

export interface md5_ctx_t {
	wbuffer: Uint8Array;	// 64 bytes
	process_block: (ctx: md5_ctx_t) => void;
	total64: bigint;
	hash: Uint32Array;	// 4 elements for md5, 8 for sha256
}
export type sha256_ctx_t = md5_ctx_t;

export const new_md5_ctx = (): md5_ctx_t =>
	({ wbuffer: new Uint8Array(64), process_block: () => {}, total64: 0n, hash: new Uint32Array(8) });

const rotl32 = (x: number, n: number): number => ((x << n) | (x >>> (32 - n))) >>> 0;
const rotr32 = (x: number, n: number): number => ((x >>> n) | (x << (32 - n))) >>> 0;

// the buffer as the little endian uint32_t words the C code reads
const le32 = (b: Uint8Array, i: number): number => (b[i * 4] | (b[i * 4 + 1] << 8) | (b[i * 4 + 2] << 16) | (b[i * 4 + 3] << 24)) >>> 0;

function common64_end(ctx: md5_ctx_t, swap_needed: boolean): void {
	let bufpos = Number(ctx.total64 & 63n);
	ctx.wbuffer[bufpos++] = 0x80;
	// one or two blocks: the second when the bit count does not fit
	for (;;) {
		const remaining = 64 - bufpos;
		ctx.wbuffer.fill(0, bufpos);
		if (remaining >= 8) {
			const t = BigInt.asUintN(64, ctx.total64 << 3n);
			const v = new DataView(ctx.wbuffer.buffer, ctx.wbuffer.byteOffset);
			v.setBigUint64(64 - 8, t, !swap_needed);
		}
		ctx.process_block(ctx);
		if (remaining >= 8) break;
		bufpos = 0;
	}
}

const FF = (b: number, c: number, d: number): number => d ^ (b & (c ^ d));
const FG = (b: number, c: number, d: number): number => FF(d, b, c);
const FH = (b: number, c: number, d: number): number => b ^ c ^ d;
const FI = (b: number, c: number, d: number): number => c ^ (b | ~d);

const C_array = [
	0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee,
	0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
	0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
	0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
	0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa,
	0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
	0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
	0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
	0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
	0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
	0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x4881d05,
	0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
	0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039,
	0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
	0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
	0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];
const P_array = [
	1, 6, 11, 0, 5, 10, 15, 4, 9, 14, 3, 8, 13, 2, 7, 12,
	5, 8, 11, 14, 1, 4, 7, 10, 13, 0, 3, 6, 9, 12, 15, 2,
	0, 7, 14, 5, 12, 3, 10, 1, 8, 15, 6, 13, 4, 11, 2, 9,
];

// MD5_SMALL == 1: the rounds as loops over C_array and P_array. R holds
// A, B, C, D; OP's (a, b, c, d) are indexes into it, as the macro
// arguments name the variables.
function md5_process_block64(ctx: md5_ctx_t): void {
	const words: number[] = [];
	for (let i = 0; i < 16; i++) words.push(le32(ctx.wbuffer, i));
	const R = [ctx.hash[0], ctx.hash[1], ctx.hash[2], ctx.hash[3]];
	const A = 0, B = 1, C = 2, D = 3;
	let pc = 0, pp = 0, w = 0;
	const OP1 = (a: number, b: number, c: number, d: number, s: number, T: number): void => {
		R[a] = (R[a] + FF(R[b], R[c], R[d]) + words[w] + T) >>> 0;
		w++;
		R[a] = rotl32(R[a], s);
		R[a] = (R[a] + R[b]) >>> 0;
	};
	const OP = (f: (b: number, c: number, d: number) => number, a: number, b: number, c: number, d: number, k: number, s: number, T: number): void => {
		R[a] = (R[a] + f(R[b], R[c], R[d]) + words[k] + T) >>> 0;
		R[a] = rotl32(R[a], s);
		R[a] = (R[a] + R[b]) >>> 0;
	};
	for (let i = 0; i < 4; i++) {
		OP1(A, B, C, D, 7, C_array[pc++]);
		OP1(D, A, B, C, 12, C_array[pc++]);
		OP1(C, D, A, B, 17, C_array[pc++]);
		OP1(B, C, D, A, 22, C_array[pc++]);
	}
	for (let i = 0; i < 4; i++) {
		OP(FG, A, B, C, D, P_array[pp++], 5, C_array[pc++]);
		OP(FG, D, A, B, C, P_array[pp++], 9, C_array[pc++]);
		OP(FG, C, D, A, B, P_array[pp++], 14, C_array[pc++]);
		OP(FG, B, C, D, A, P_array[pp++], 20, C_array[pc++]);
	}
	for (let i = 0; i < 4; i++) {
		OP(FH, A, B, C, D, P_array[pp++], 4, C_array[pc++]);
		OP(FH, D, A, B, C, P_array[pp++], 11, C_array[pc++]);
		OP(FH, C, D, A, B, P_array[pp++], 16, C_array[pc++]);
		OP(FH, B, C, D, A, P_array[pp++], 23, C_array[pc++]);
	}
	for (let i = 0; i < 4; i++) {
		OP(FI, A, B, C, D, P_array[pp++], 6, C_array[pc++]);
		OP(FI, D, A, B, C, P_array[pp++], 10, C_array[pc++]);
		OP(FI, C, D, A, B, P_array[pp++], 15, C_array[pc++]);
		OP(FI, B, C, D, A, P_array[pp++], 21, C_array[pc++]);
	}
	ctx.hash[0] += R[A];
	ctx.hash[1] += R[B];
	ctx.hash[2] += R[C];
	ctx.hash[3] += R[D];
}

export function md5_begin(ctx: md5_ctx_t): void {
	ctx.hash[0] = 0x67452301;
	ctx.hash[1] = 0xefcdab89;
	ctx.hash[2] = 0x98badcfe;
	ctx.hash[3] = 0x10325476;
	ctx.total64 = 0n;
	ctx.process_block = md5_process_block64;
}

// used also for sha256
export function md5_hash(ctx: md5_ctx_t, buffer: Uint8Array, len: number): void {
	let bufpos = Number(ctx.total64 & 63n);
	let at = 0;
	ctx.total64 = BigInt.asUintN(64, ctx.total64 + BigInt(len));
	for (;;) {
		let remaining = 64 - bufpos;
		if (remaining > len) remaining = len;
		ctx.wbuffer.set(buffer.subarray(at, at + remaining), bufpos);
		len -= remaining;
		at += remaining;
		bufpos += remaining;
		// "if (bufpos != 64) break;" with bufpos left at 0 for the next block
		bufpos -= 64;
		if (bufpos !== 0) break;
		ctx.process_block(ctx);
	}
}

// RESBUF receives the 16 bytes of the digest, little endian
export function md5_end(ctx: md5_ctx_t, resbuf: Uint8Array): number {
	common64_end(ctx, false);
	const v = new DataView(resbuf.buffer, resbuf.byteOffset);
	for (let i = 0; i < 4; i++) v.setUint32(i * 4, ctx.hash[i], true);
	return 4 * 4;
}

const sha_K = [
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function sha256_process_block64(ctx: md5_ctx_t): void {
	const W = new Uint32Array(64);
	const Ch = (x: number, y: number, z: number): number => (x & y) ^ (~x & z);
	const Maj = (x: number, y: number, z: number): number => (x & y) ^ (x & z) ^ (y & z);
	const S0 = (x: number): number => rotr32(x, 2) ^ rotr32(x, 13) ^ rotr32(x, 22);
	const S1 = (x: number): number => rotr32(x, 6) ^ rotr32(x, 11) ^ rotr32(x, 25);
	const R0 = (x: number): number => rotr32(x, 7) ^ rotr32(x, 18) ^ (x >>> 3);
	const R1 = (x: number): number => rotr32(x, 17) ^ rotr32(x, 19) ^ (x >>> 10);
	const v = new DataView(ctx.wbuffer.buffer, ctx.wbuffer.byteOffset);
	let t;
	// SWAP_BE32 of the little endian words: the big endian reading
	for (t = 0; t < 16; ++t) W[t] = v.getUint32(t * 4, false);
	for (; t < 64; ++t) W[t] = R1(W[t - 2]) + W[t - 7] + R0(W[t - 15]) + W[t - 16];
	let a = ctx.hash[0], b = ctx.hash[1], c = ctx.hash[2], d = ctx.hash[3];
	let e = ctx.hash[4], f = ctx.hash[5], g = ctx.hash[6], h = ctx.hash[7];
	for (t = 0; t < 64; ++t) {
		const K_t = sha_K[t];
		const T1 = (h + S1(e) + Ch(e, f, g) + K_t + W[t]) >>> 0;
		const T2 = (S0(a) + Maj(a, b, c)) >>> 0;
		h = g;
		g = f;
		f = e;
		e = (d + T1) >>> 0;
		d = c;
		c = b;
		b = a;
		a = (T1 + T2) >>> 0;
	}
	ctx.hash[0] += a;
	ctx.hash[1] += b;
	ctx.hash[2] += c;
	ctx.hash[3] += d;
	ctx.hash[4] += e;
	ctx.hash[5] += f;
	ctx.hash[6] += g;
	ctx.hash[7] += h;
}

const init256 = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

export function sha256_begin(ctx: sha256_ctx_t): void {
	ctx.total64 = 0n;
	ctx.hash.set(init256);
	ctx.process_block = sha256_process_block64;
}

export const sha256_hash = md5_hash;

// sha1_end () as it ends a sha256 context: 8 big endian words
export function sha1_end(ctx: sha256_ctx_t, resbuf: Uint8Array): number {
	common64_end(ctx, true);
	const hash_size = 8;
	const v = new DataView(resbuf.buffer, resbuf.byteOffset);
	for (let i = 0; i < hash_size; ++i) v.setUint32(i * 4, ctx.hash[i], false);
	return hash_size * 4;
}

export const sha256_end = sha1_end;
