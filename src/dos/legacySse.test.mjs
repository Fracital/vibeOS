// Known-answer tests for the legacy (non-VEX) SSE3, SSSE3, SSE4, AES-NI, PCLMULQDQ, SHA and
// MMX forms that run on the shared VEX lane code (legacyExecute in src/dos/vexExec.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyExecute } from './vexExec.ts';
import { sha256Blocks, SHA256_INIT } from './shaBlocks.ts';

class Host {
	constructor() {
		this.mode64 = true;
		this.vlo = new Uint8Array(256);
		this.vhi = new Uint8Array(256);
		this.vhiBase = 0;
		this.vhiStride = 16;
		this.mm = new Uint8Array(64);
		this.mmxEntered = 0;
		this.mxcsr = 0x1F80;
		this.regs = new BigUint64Array(16);
		this.flags = 0;
		this.code = [];
		this.pc = 0;
		this.mem = new Uint8Array(4096);
		this.ea = 0;
	}
	avxUsable() { return true; }
	legacyUsable() { return true; }
	mmxEnter() { this.mmxEntered++; }
	cr0Ts() { return false; }
	getMxcsr() { return this.mxcsr; }
	setMxcsr(v) { this.mxcsr = v; }
	gpr32(r) { return Number(this.regs[r] & 0xFFFFFFFFn); }
	setGpr32(r, v) { this.regs[r] = BigInt(v >>> 0); }
	gpr64(r) { return this.regs[r]; }
	setGpr64(r, v) { this.regs[r] = v; }
	getFlags() { return this.flags; }
	setFlags(v) { this.flags = v; }
	fetch8() { return this.code[this.pc++]; }
	// tests use [rax] / [rax+disp8] only
	decodeMem(modrm) {
		this.ea = Number(this.regs[modrm & 7]);
		if ((modrm >> 6) === 1) this.ea += (this.fetch8() << 24) >> 24;
	}
	decodeVsib() { throw new Error('no vsib'); }
	useRdi() { throw new Error('no rdi'); }
	memRead(off, dst, d, len) { dst.set(this.mem.subarray(this.ea + off, this.ea + off + len), d); }
	memWrite(off, src, s, len) { this.mem.set(src.subarray(s, s + len), this.ea + off); }
	memLinear() { return this.ea; }
	fault(v) { throw new Error(`fault ${v}`); }
	simdFault() { throw new Error('fault 19'); }
	// map 1/2/3, opcode, mandatory prefix as VEX.pp, then ModRM onwards as hex
	run(map, op, pfx, hex, rex = 0) {
		this.code = hex.split(' ').map((x) => parseInt(x, 16));
		this.pc = 0;
		legacyExecute(this, map, op, pfx, rex);
		assert.equal(this.pc, this.code.length, 'instruction length');
	}
	// xmm register as a 128-bit big-endian hex string, the way manuals print it
	getX(r) { return Array.from(this.vlo.subarray(r * 16, r * 16 + 16)).reverse().map((b) => b.toString(16).padStart(2, '0')).join(''); }
	setX(r, hex) {
		for (let i = 0; i < 16; i++) this.vlo[r * 16 + i] = parseInt(hex.substr(30 - 2 * i, 2), 16);
	}
	getMm(r) { return Array.from(this.mm.subarray(r * 8, r * 8 + 8)).reverse().map((b) => b.toString(16).padStart(2, '0')).join(''); }
	setMm(r, hex) {
		for (let i = 0; i < 8; i++) this.mm[r * 8 + i] = parseInt(hex.substr(14 - 2 * i, 2), 16);
	}
}

test('ssse3: pshufb xmm keeps ymm bits 255:128, misaligned m128 is #GP', () => {
	const h = new Host();
	h.setX(1, '0f0e0d0c0b0a09080706050403020100');
	h.setX(2, '000102030405060708090a0b0c0d0e8f');
	h.vhi.fill(0xAA, 16, 32);
	h.run(2, 0x00, 1, 'ca');
	assert.equal(h.getX(1), '000102030405060708090a0b0c0d0e00');
	assert.ok(h.vhi.subarray(16, 32).every((b) => b === 0xAA));
	h.regs[0] = 0x108n;
	assert.throws(() => h.run(2, 0x00, 1, '08'), /fault 13/);
	h.regs[0] = 0x100n;
	h.run(2, 0x00, 1, '08');
});

test('ssse3: MMX pshufb, phaddw, palignr and pabsw switch to MMX state', () => {
	const h = new Host();
	h.setMm(0, '0706050403020100');
	h.setMm(1, '8000000102030407');
	h.run(2, 0x00, 0, 'c1');
	assert.equal(h.getMm(0), '0000000102030407');
	h.setMm(2, '0004000300020001');
	h.setMm(3, '7fff000100100020');
	h.run(2, 0x01, 0, 'd3');
	assert.equal(h.getMm(2), '8000003000070003');
	h.setMm(4, '1716151413121110');
	h.setMm(5, '0706050403020100');
	h.run(3, 0x0F, 0, 'e5 03');
	assert.equal(h.getMm(4), '1211100706050403');
	h.setMm(6, '8000ffff00057ffe');
	h.run(2, 0x1D, 0, 'f6');
	assert.equal(h.getMm(6), '8000000100057ffe');
	assert.equal(h.mmxEntered, 4);
});

test('sse4.1: pmovzxbw, ptest, pblendvb on xmm0, roundss, pextrd', () => {
	const h = new Host();
	h.setX(1, 'ffeeddccbbaa99887766554433221100');
	h.run(2, 0x30, 1, 'd1');
	assert.equal(h.getX(2), '00770066005500440033002200110000');
	h.setX(3, '00000000000000000000000000000001');
	h.setX(4, '00000000000000000000000000000002');
	h.run(2, 0x17, 1, 'dc');
	assert.equal(h.flags & 0x41, 0x40);
	h.setX(0, '80000000000000000000000000000080');
	h.setX(5, '11111111111111111111111111111111');
	h.setX(6, '22222222222222222222222222222222');
	h.run(2, 0x10, 1, 'ee');
	assert.equal(h.getX(5), '22111111111111111111111111111122');
	// roundss xmm7, xmm1, 0 (nearest even): 2.5 -> 2.0, and PE is set
	h.setX(1, '00000000000000000000000040200000');
	h.setX(7, '3f8000003f8000003f8000003f800000');
	h.run(3, 0x0A, 1, 'f9 00');
	assert.equal(h.getX(7), '3f8000003f8000003f80000040000000');
	assert.equal(h.mxcsr & 0x20, 0x20);
	h.setX(2, '44444444333333332222222211111111');
	h.run(3, 0x16, 1, 'd3 02');
	assert.equal(h.regs[3], 0x33333333n);
});

test('sse4.2: pcmpistri takes an unaligned m128 and finds the first match', () => {
	const h = new Host();
	h.setX(0, '00000000000000000000000000006463');
	const s = 'abcdefgh';
	for (let i = 0; i < 16; i++) h.mem[0x101 + i] = i < s.length ? s.charCodeAt(i) : 0;
	h.regs[0] = 0x101n;
	h.run(3, 0x63, 1, '00 00');
	assert.equal(h.regs[1], 2n);
});

test('aes-ni: aesenc and aesenclast match the Intel white paper vectors', () => {
	const h = new Host();
	h.setX(1, '7b5b54657374566563746f725d53475d');
	h.setX(2, '48692853686179295b477565726f6e5d');
	h.run(2, 0xDC, 1, 'ca');
	assert.equal(h.getX(1), 'a8311c2f9fdba3c58b104b58ded7e595');
	h.setX(1, '7b5b54657374566563746f725d53475d');
	h.run(2, 0xDD, 1, 'ca');
	assert.equal(h.getX(1), 'c7fb881e938c5964177ec42553fdc611');
});

test('pclmulqdq: every immediate against a bitwise carry-less product', () => {
	const h = new Host();
	const a = ['7b5b546573745665', '63746f725d53475d'];
	const b = ['4869285368617929', '5b477565726f6e5d'];
	const clmul = (x, y) => {
		let r = 0n;
		for (let i = 0n; i < 64n; i++) if ((y >> i) & 1n) r ^= x << i;
		return r.toString(16).padStart(32, '0');
	};
	for (const imm of [0x00, 0x01, 0x10, 0x11]) {
		h.setX(1, a.join(''));
		h.setX(2, b.join(''));
		h.run(3, 0x44, 1, `ca ${imm.toString(16)}`);
		const x = BigInt('0x' + a[(imm & 1) ? 0 : 1]);
		const y = BigInt('0x' + b[(imm & 0x10) ? 0 : 1]);
		assert.equal(h.getX(1), clmul(x, y), `imm ${imm}`);
	}
});

test('sha: sha256rnds2 over a whole block equals the software compression', () => {
	const K = [
		0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
		0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
		0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
		0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
		0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
		0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
		0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
		0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
	];
	const block = new Uint8Array(64);
	block.set([0x61, 0x62, 0x63, 0x80]);
	block[63] = 24;
	const ror = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0;
	const w = new Uint32Array(64);
	for (let i = 0; i < 16; i++) w[i] = ((block[4 * i] << 24) | (block[4 * i + 1] << 16) | (block[4 * i + 2] << 8) | block[4 * i + 3]) >>> 0;
	for (let i = 16; i < 64; i++) {
		const s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
		const s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
		w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
	}
	const [a, b, c, d, e, f, g, hh] = SHA256_INIT;
	const h = new Host();
	const dv = new DataView(h.vlo.buffer);
	// xmm1 = ABEF, xmm2 = CDGH, dwords from high to low
	const set4 = (r, x3, x2, x1, x0) => { dv.setUint32(r * 16, x0, true); dv.setUint32(r * 16 + 4, x1, true); dv.setUint32(r * 16 + 8, x2, true); dv.setUint32(r * 16 + 12, x3, true); };
	set4(1, a, b, e, f);
	set4(2, c, d, g, hh);
	for (let i = 0; i < 64; i += 2) {
		set4(0, 0, 0, (w[i + 1] + K[i + 1]) >>> 0, (w[i] + K[i]) >>> 0);
		// sha256rnds2 xmm2, xmm1 (with xmm0), then swap the roles
		h.run(2, 0xCB, 0, 'd1');
		const t = h.vlo.slice(16, 32);
		h.vlo.copyWithin(16, 32, 48);
		h.vlo.set(t, 32);
	}
	const want = new Uint32Array(SHA256_INIT);
	sha256Blocks(want, block, 0, 1);
	const got = [dv.getUint32(28, true), dv.getUint32(24, true), dv.getUint32(44, true), dv.getUint32(40, true),
		dv.getUint32(20, true), dv.getUint32(16, true), dv.getUint32(36, true), dv.getUint32(32, true)];
	for (let i = 0; i < 8; i++) assert.equal((SHA256_INIT[i] + got[i]) >>> 0, want[i], `word ${i}`);
});

test('sse3 and conversions: haddps, movshdup, lddqu, cvtps2pi, cvtpi2pd', () => {
	const h = new Host();
	h.setX(1, '4080000040400000400000003f800000');
	h.setX(2, '4100000040e0000040c0000040a00000');
	h.run(1, 0x7C, 3, 'ca');
	assert.equal(h.getX(1), '417000004130000040e0000040400000');
	h.setX(3, '44444444333333332222222211111111');
	h.run(1, 0x16, 2, 'e3');
	assert.equal(h.getX(4), '44444444444444442222222222222222');
	for (let i = 0; i < 16; i++) h.mem[0x203 + i] = i;
	h.regs[0] = 0x203n;
	h.run(1, 0xF0, 3, '28');
	assert.equal(h.getX(5), '0f0e0d0c0b0a09080706050403020100');
	// cvtps2pi mm1, xmm6: 2.5 -> 2 (nearest even), -1.5 -> -2
	h.setX(6, '0000000000000000bfc0000040200000');
	h.run(1, 0x2D, 0, 'ce');
	assert.equal(h.getMm(1), 'fffffffe00000002');
	h.setMm(2, 'ffffffff00000007');
	h.setX(7, '00000000000000000000000000000000');
	h.vhi.fill(0x55, 7 * 16, 8 * 16);
	h.run(1, 0x2A, 1, 'fa');
	assert.equal(h.getX(7), 'bff0000000000000401c000000000000');
	assert.ok(h.vhi.subarray(7 * 16, 8 * 16).every((x) => x === 0x55));
});

test('opcodes without a legacy form stay #UD', () => {
	const h = new Host();
	assert.throws(() => h.run(2, 0x0C, 1, 'c1'), /fault 6/);
	assert.throws(() => h.run(3, 0x04, 1, 'c1 00'), /fault 6/);
	assert.throws(() => h.run(2, 0x00, 3, 'c1'), /fault 6/);
});
