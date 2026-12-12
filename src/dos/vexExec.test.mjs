// Known-answer tests for the shared VEX executor (src/dos/vexExec.ts) and the MXCSR-exact
// floating point helpers (src/dos/simdFp.ts), on a minimal 64-bit or 32-bit host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { vexExecute } from './vexExec.ts';

class Host {
	constructor(mode64 = true) {
		this.mode64 = mode64;
		this.vlo = new Uint8Array(256);
		this.vhi = new Uint8Array(256);
		this.vhiBase = 0;
		this.vhiStride = 16;
		this.mxcsr = 0x1F80;
		this.regs = new BigUint64Array(16);
		this.flags = 0;
		this.code = [];
		this.pc = 0;
		this.mem = new Uint8Array(4096);
		this.ea = 0;
	}
	load(bytes) {
		this.code = bytes;
		this.pc = 0;
	}
	avxUsable() { return true; }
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
	decodeVsib(modrm) {
		const sib = this.fetch8();
		this.ea = Number(this.regs[sib & 7]);
		if ((modrm >> 6) === 1) this.ea += (this.fetch8() << 24) >> 24;
		return sib;
	}
	memRead(off, dst, d, len) { dst.set(this.mem.subarray(this.ea + off, this.ea + off + len), d); }
	memWrite(off, src, s, len) { this.mem.set(src.subarray(s, s + len), this.ea + off); }
	memLinear() { return this.ea; }
	fault(v) { throw new Error(`fault ${v}`); }
	simdFault() { throw new Error('fault 19'); }
	run(hex) {
		const b = hex.split(' ').map((x) => parseInt(x, 16));
		this.load(b);
		this.pc = 2;
		vexExecute(this, b[0], b[1]);
		assert.equal(this.pc, b.length, 'instruction length');
	}
	f32(r, i) { return new Float32Array(this.vlo.buffer, r * 16, 4)[i]; }
	setF32(r, vals) { new Float32Array(this.vlo.buffer, r * 16, 4).set(vals); }
	f64(r, i) { return new Float64Array(this.vlo.buffer, r * 16, 2)[i]; }
	setF64(r, vals) { new Float64Array(this.vlo.buffer, r * 16, 2).set(vals); }
	u32(r, i) { return new Uint32Array(this.vlo.buffer, r * 16, 4)[i]; }
	setU32(r, vals) { new Uint32Array(this.vlo.buffer, r * 16, 4).set(vals); }
	hiU32(r, i) { return new Uint32Array(this.vhi.buffer, r * 16, 4)[i]; }
	setHiU32(r, vals) { new Uint32Array(this.vhi.buffer, r * 16, 4).set(vals); }
}

test('moves: vmovdqu ymm load and store, 128-bit writes clear the upper half', () => {
	const h = new Host();
	for (let i = 0; i < 32; i++) h.mem[0x100 + i] = i + 1;
	h.regs[0] = 0x100n;
	h.run('c5 fe 6f 08'); // vmovdqu ymm1, [rax]
	assert.equal(h.u32(1, 0), 0x04030201);
	assert.equal(h.hiU32(1, 3), 0x201F1E1D);
	h.regs[0] = 0x200n;
	h.run('c5 fe 7f 08'); // vmovdqu [rax], ymm1
	assert.deepEqual(Array.from(h.mem.subarray(0x200, 0x220)), Array.from(h.mem.subarray(0x100, 0x120)));
	h.run('c5 f9 6f d1'); // vmovdqa xmm2, xmm1
	h.setHiU32(2, [1, 2, 3, 4]);
	h.run('c5 f9 6f d1');
	assert.equal(h.hiU32(2, 0), 0);
	h.run('c5 f8 77'); // vzeroupper
	assert.equal(h.hiU32(1, 3), 0);
	assert.equal(h.u32(1, 0), 0x04030201);
});

test('moves: vmovaps faults on a misaligned operand, vmovss merges', () => {
	const h = new Host();
	h.regs[0] = 0x104n;
	assert.throws(() => h.run('c5 f8 28 00'), /fault 13/);
	h.setF32(1, [1, 2, 3, 4]);
	h.setF32(2, [9, 8, 7, 6]);
	h.run('c5 f2 10 c2'); // vmovss xmm0, xmm1, xmm2
	assert.deepEqual([h.f32(0, 0), h.f32(0, 1), h.f32(0, 2), h.f32(0, 3)], [9, 2, 3, 4]);
});

test('float: vaddps sets PE, rounding control changes the result', () => {
	const h = new Host();
	h.setF32(1, [1, 1, 1, 1]);
	h.setU32(2, [0x33800000, 0, 0, 0]); // 2^-24: half an ulp of 1.0
	h.run('c5 f0 58 c2'); // vaddps xmm0, xmm1, xmm2
	assert.equal(h.u32(0, 0), 0x3F800000);
	assert.equal(h.mxcsr, 0x1FA0);
	h.mxcsr = 0x5F80; // round up
	h.run('c5 f0 58 c2');
	assert.equal(h.u32(0, 0), 0x3F800001);
});

test('float: invalid operation gives the negative QNaN indefinite, SNaN is quieted', () => {
	const h = new Host();
	h.setU32(1, [0x7F800000, 0x7F800001, 0, 0]);
	h.setU32(2, [0xFF800000, 0x3F800000, 0, 0]);
	h.run('c5 f0 58 c2');
	assert.equal(h.u32(0, 0), 0xFFC00000);
	assert.equal(h.u32(0, 1), 0x7FC00001);
	assert.equal(h.mxcsr & 0x3F, 1);
});

test('float: unmasked exception raises #XM and leaves the destination', () => {
	const h = new Host();
	h.mxcsr = 0x1F80 & ~0x200; // unmask ZE
	h.setF64(1, [1, 1]);
	h.setF64(2, [0, 1]);
	h.setF64(0, [5, 5]);
	assert.throws(() => h.run('c5 f1 5e c2'), /fault 19/); // vdivpd xmm0, xmm1, xmm2
	assert.equal(h.f64(0, 0), 5);
	assert.equal(h.mxcsr & 0x3F, 4);
});

test('float: vsqrtsd and vcvttss2si', () => {
	const h = new Host();
	h.setF64(2, [2, 0]);
	h.run('c5 f3 51 c2'); // vsqrtsd xmm0, xmm1, xmm2
	assert.equal(h.f64(0, 0), Math.SQRT2);
	h.setU32(11, [0x00108222, 0, 0, 0]);
	h.mxcsr = 0x1F80;
	h.run('c4 81 7a 2c cb'); // vcvttss2si ecx, xmm11
	assert.equal(h.regs[1], 0n);
	assert.equal(h.mxcsr, 0x1FA0);
});

test('fma: single rounding for vfmadd231sd', () => {
	const h = new Host();
	const a = 1 + 2 ** -30;
	h.setF64(1, [a, 0]);
	h.setF64(2, [a, 0]);
	h.setF64(0, [-1, 0]);
	h.run('c4 e2 f1 b9 c2'); // vfmadd231sd xmm0, xmm1, xmm2
	assert.equal(h.f64(0, 0), 2 ** -29 + 2 ** -60);
});

test('integer: vpaddusb ymm, vpshufb lanes, vpmovmskb', () => {
	const h = new Host();
	h.setU32(1, [0xFF01FF01, 0, 0, 0]);
	h.setHiU32(1, [0x80, 0, 0, 0]);
	h.setU32(2, [0x01010101, 0, 0, 0]);
	h.setHiU32(2, [0x80, 0, 0, 0]);
	h.run('c5 f5 dc c2'); // vpaddusb ymm0, ymm1, ymm2
	assert.equal(h.u32(0, 0), 0xFF02FF02);
	assert.equal(h.hiU32(0, 0), 0xFF);
	h.run('c5 fd d7 c0'); // vpmovmskb eax, ymm0
	assert.equal(h.regs[0], 0x1000An);
});

test('integer: vpsravd and vpermq', () => {
	const h = new Host();
	h.setU32(1, [0x80000000, 0x80000000, 16, 0]);
	h.setU32(2, [4, 40, 2, 0]);
	h.run('c4 e2 71 46 c2'); // vpsravd xmm0, xmm1, xmm2
	assert.deepEqual([h.u32(0, 0), h.u32(0, 1), h.u32(0, 2)], [0xF8000000, 0xFFFFFFFF, 4]);
	h.setU32(3, [1, 2, 3, 4]);
	h.setHiU32(3, [5, 6, 7, 8]);
	h.run('c4 e3 fd 00 c3 1b'); // vpermq ymm0, ymm3, 0x1b
	assert.deepEqual([h.u32(0, 0), h.u32(0, 2), h.hiU32(0, 0), h.hiU32(0, 2)], [7, 5, 3, 1]);
});

test('integer: vpgatherdd clears the mask as it completes', () => {
	const h = new Host();
	for (let i = 0; i < 64; i++) h.mem[0x400 + i] = i;
	h.regs[0] = 0x400n;
	h.setU32(1, [0, 4, 8, 12]); // indices
	h.setU32(2, [0x80000000, 0, 0x80000000, 0]); // mask
	h.run('c4 e2 69 90 04 88'); // vpgatherdd xmm0, [rax+xmm1*4], xmm2
	assert.equal(h.u32(0, 0), 0x03020100);
	assert.equal(h.u32(0, 2), 0x23222120);
	assert.equal(h.u32(2, 0) | h.u32(2, 2), 0);
});

test('bmi: andn, bextr, pdep, pext, mulx, rorx', () => {
	const h = new Host();
	h.regs[1] = 0xF0F0n;
	h.regs[2] = 0xFF00n;
	h.run('c4 e2 70 f2 c2'); // andn eax, ecx, edx
	assert.equal(h.regs[0], 0x0F00n);
	h.regs[2] = 0x0804n; // start 4, length 8
	h.regs[1] = 0x12345n;
	h.run('c4 e2 68 f7 c1'); // bextr eax, ecx, edx
	assert.equal(h.regs[0], 0x34n);
	h.regs[1] = 0b101n;
	h.regs[2] = 0b11010n;
	h.run('c4 e2 73 f5 c2'); // pdep eax, ecx, edx
	assert.equal(h.regs[0], 0b10010n);
	h.run('c4 e2 72 f5 c2'); // pext eax, ecx, edx
	assert.equal(h.regs[0], 0b0n);
	h.regs[2] = 0xFFFFFFFFFFFFFFFFn;
	h.regs[1] = 2n;
	h.run('c4 e2 fb f6 c1'); // mulx rax, rax, rcx: high half wins
	assert.equal(h.regs[0], 1n);
	h.regs[1] = 0x12345678n;
	h.run('c4 e3 7b f0 c1 08'); // rorx eax, ecx, 8
	assert.equal(h.regs[0], 0x78123456n);
});

test('f16c: vcvtps2ph and back', () => {
	const h = new Host();
	h.setF32(1, [1, -2.5, 65504, 1e6]);
	h.run('c4 e3 79 1d c8 00'); // vcvtps2ph xmm0, xmm1, 0
	assert.deepEqual([h.u32(0, 0), h.u32(0, 1)], [0xC1003C00, 0x7C007BFF]);
	h.run('c4 e2 79 13 d0'); // vcvtph2ps xmm2, xmm0
	assert.deepEqual([h.f32(2, 0), h.f32(2, 1), h.f32(2, 2), h.f32(2, 3)], [1, -2.5, 65504, Infinity]);
});
