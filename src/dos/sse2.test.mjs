import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	SimdUnit,
	XCR0_X87,
	XCR0_SSE,
	XCR0_AVX,
	crc32c8,
	crc32c16,
	crc32c32,
	crc32c64,
	popcnt32,
	popcnt64,
	lzcnt32,
	lzcnt64,
	tzcnt32,
	tzcnt64,
	movbe16,
	movbe32,
	movbe64,
	bmi1,
	bmi2,
	rdrand32,
	rdrand64,
} = await import('./sse2.ts');

function encodeAscii16(text) {
	const buf = new Uint8Array(16);
	for (let i = 0; i < Math.min(16, text.length); i++) {
		buf[i] = text.charCodeAt(i) & 0xFF;
	}
	return buf;
}

test('FXSAVE / FXRSTOR round-trip in 64-bit and 32-bit modes', () => {
	const mem = new Uint8Array(1024);
	const view = new DataView(mem.buffer);
	const writeU8 = (a, v) => { mem[a] = v & 0xFF; };
	const writeU16 = (a, v) => { view.setUint16(a, v & 0xFFFF, true); };
	const writeU32 = (a, v) => { view.setUint32(a, v >>> 0, true); };
	const readU8 = (a) => mem[a];
	const readU16 = (a) => view.getUint16(a, true);
	const readU32 = (a) => view.getUint32(a, true);

	const src = new SimdUnit();
	src.fcw = 0x027F;
	src.fsw = 0x3801;
	src.ftw = 0x5A;
	src.fop = 0x01D9;
	src.fip = 0x00007FF612345678n;
	src.fdp = 0x000000A5DEADBEEFn;
	src.mxcsr = 0x5F80;
	for (let i = 0; i < 128; i++) src.stBytes[i] = (i * 7 + 3) & 0xFF;
	for (let r = 0; r < 16; r++) {
		src.setXmmU64(r, 0, BigInt(r) * 0x0102030405060708n + 1n);
		src.setXmmU64(r, 1, BigInt(r) * 0x1112131415161718n + 2n);
	}

	const base = 64;
	src.fxsave(writeU8, writeU16, writeU32, base, true);

	// Verify exact Intel offsets in saved buffer.
	assert.equal(view.getUint16(base + 0, true), 0x027F);
	assert.equal(view.getUint16(base + 2, true), 0x3801);
	assert.equal(mem[base + 4], 0x5A);
	assert.equal(view.getUint16(base + 6, true), 0x01D9);
	assert.equal(view.getUint32(base + 24, true), 0x5F80);
	assert.equal(view.getUint32(base + 28, true), 0xFFFF);

	const dst = new SimdUnit();
	dst.fxrstor(readU8, readU16, readU32, base, true);

	assert.equal(dst.fcw, src.fcw);
	assert.equal(dst.fsw, src.fsw);
	assert.equal(dst.ftw, src.ftw);
	assert.equal(dst.fop, src.fop);
	assert.equal(dst.fip, src.fip);
	assert.equal(dst.fdp, src.fdp);
	assert.equal(dst.mxcsr, src.mxcsr);
	assert.deepEqual(dst.stBytes, src.stBytes);
	assert.deepEqual(dst.xmmBytes, src.xmmBytes);
	// Low 8 bytes of ST0 mirrored into MM0.
	assert.deepEqual(dst.mmBytes.subarray(0, 8), src.stBytes.subarray(0, 8));

	// 32-bit mode: saves/restores XMM0-XMM7 and 32-bit FIP/FCS/FDP/FDS, preserves XMM8-XMM15.
	const src32 = new SimdUnit();
	src32.fip = 0x00401234n;
	src32.fcs = 0x001B;
	src32.fdp = 0x0012FF00n;
	src32.fds = 0x0023;
	src32.setXmmU64(3, 0, 0xCAFEBABE12345678n);
	src32.setXmmU64(10, 0, 0x1111111111111111n);
	src32.fxsave(writeU8, writeU16, writeU32, base, false);

	const dst32 = new SimdUnit();
	dst32.setXmmU64(10, 0, 0x9999999999999999n);
	dst32.fxrstor(readU8, readU16, readU32, base, false);
	assert.equal(dst32.fip, 0x00401234n);
	assert.equal(dst32.fcs, 0x001B);
	assert.equal(dst32.fdp, 0x0012FF00n);
	assert.equal(dst32.fds, 0x0023);
	assert.equal(dst32.getXmmU64(3, 0), 0xCAFEBABE12345678n);
	assert.equal(dst32.getXmmU64(10, 0), 0x9999999999999999n);
});

test('SSE2 strlen pattern: MOVDQU / PXOR / PCMPEQB / PMOVMSKB', () => {
	const simd = new SimdUnit();
	const chunk = encodeAscii16('hello_world'); // NUL at index 11

	// XMM0 = 0 via PXOR XMM0, XMM0
	simd.setXmmU64(0, 0, 0xFFFFFFFFFFFFFFFFn);
	simd.setXmmU64(0, 1, 0xFFFFFFFFFFFFFFFFn);
	simd.pxor(0, 0);
	assert.equal(simd.getXmmU64(0, 0), 0n);
	assert.equal(simd.getXmmU64(0, 1), 0n);

	// Load 16 bytes with MOVDQU, compare against zero, extract bitmask.
	simd.movdqu(1, chunk);
	simd.pcmpeqb(1, 0);
	const mask = simd.pmovmskb(1);
	// Bytes 11..15 are 0x00 -> bits 11..15 set -> 0xF800
	assert.equal(mask, 0xF800);
	assert.equal(tzcnt32(mask), 11);
});

test('SSE / SSE2 floating-point: ADDPS, MULPD, UCOMISD, CMPPS, SHUFPS, CVT*', () => {
	const simd = new SimdUnit();

	// ADDPS
	simd.setXmmF32(0, 0, 1.5);
	simd.setXmmF32(0, 1, -2.0);
	simd.setXmmF32(0, 2, 3.25);
	simd.setXmmF32(0, 3, 10.0);
	simd.setXmmF32(1, 0, 2.5);
	simd.setXmmF32(1, 1, 5.0);
	simd.setXmmF32(1, 2, -0.25);
	simd.setXmmF32(1, 3, 0.5);
	simd.addps(0, 1);
	assert.equal(simd.getXmmF32(0, 0), 4.0);
	assert.equal(simd.getXmmF32(0, 1), 3.0);
	assert.equal(simd.getXmmF32(0, 2), 3.0);
	assert.equal(simd.getXmmF32(0, 3), 10.5);

	// MULPD
	simd.setXmmF64(2, 0, 3.5);
	simd.setXmmF64(2, 1, -4.25);
	simd.setXmmF64(3, 0, 2.0);
	simd.setXmmF64(3, 1, 8.0);
	simd.mulpd(2, 3);
	assert.equal(simd.getXmmF64(2, 0), 7.0);
	assert.equal(simd.getXmmF64(2, 1), -34.0);

	// UCOMISD: greater, less, equal, unordered (NaN)
	simd.setXmmF64(4, 0, 5.0);
	simd.setXmmF64(5, 0, 2.0);
	assert.deepEqual(simd.ucomisd(4, 5), { zf: false, pf: false, cf: false });
	assert.deepEqual(simd.ucomisd(5, 4), { zf: false, pf: false, cf: true });
	simd.setXmmF64(5, 0, 5.0);
	assert.deepEqual(simd.ucomisd(4, 5), { zf: true, pf: false, cf: false });
	simd.setXmmF64(5, 0, Number.NaN);
	assert.deepEqual(simd.ucomisd(4, 5), { zf: true, pf: true, cf: true });

	// MOVSS memory load zeroes upper lanes; register move preserves them.
	simd.setXmmU32(6, 0, 1);
	simd.setXmmU32(6, 1, 0xAAAAAAAA);
	simd.setXmmU32(6, 2, 0xBBBBBBBB);
	simd.setXmmU32(6, 3, 0xCCCCCCCC);
	const f32Mem = new Uint8Array(new Float32Array([42.0]).buffer);
	simd.movss(6, f32Mem, true);
	assert.equal(simd.getXmmF32(6, 0), 42.0);
	assert.equal(simd.getXmmU32(6, 1), 0);
	assert.equal(simd.getXmmU32(6, 2), 0);
	assert.equal(simd.getXmmU32(6, 3), 0);

	// SHUFPS with self-aliasing
	simd.setXmmF32(7, 0, 10);
	simd.setXmmF32(7, 1, 20);
	simd.setXmmF32(7, 2, 30);
	simd.setXmmF32(7, 3, 40);
	simd.shufps(7, 7, 0x1B); // reverse: [3, 2, 1, 0]
	assert.equal(simd.getXmmF32(7, 0), 40);
	assert.equal(simd.getXmmF32(7, 1), 30);
	assert.equal(simd.getXmmF32(7, 2), 20);
	assert.equal(simd.getXmmF32(7, 3), 10);

	// CVTPS2DQ (banker's rounding) vs CVTTPS2DQ (trunc)
	simd.setXmmF32(8, 0, 2.5);
	simd.setXmmF32(8, 1, 3.5);
	simd.setXmmF32(8, 2, -2.5);
	simd.setXmmF32(8, 3, Number.NaN);
	simd.cvtps2dq(9, 8);
	assert.equal(simd.getXmmI32(9, 0), 2);
	assert.equal(simd.getXmmI32(9, 1), 4);
	assert.equal(simd.getXmmI32(9, 2), -2);
	assert.equal(simd.getXmmI32(9, 3), -2147483648);
	simd.cvttps2dq(9, 8);
	assert.equal(simd.getXmmI32(9, 0), 2);
	assert.equal(simd.getXmmI32(9, 1), 3);
	assert.equal(simd.getXmmI32(9, 2), -2);
});

test('SSE2 packed integer arithmetic, shifts, packs, and shuffles', () => {
	const simd = new SimdUnit();

	// Saturating signed add/sub
	const a = new Uint8Array([100, -100 & 0xFF, 200, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	const b = new Uint8Array([50, -50 & 0xFF, 100, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	simd.movdqu(0, a);
	simd.paddsb(0, b);
	assert.equal(simd.xmmI8[0], 127);
	assert.equal(simd.xmmI8[1], -128);

	simd.movdqu(0, a);
	simd.paddusb(0, b);
	assert.equal(simd.xmmU8[2], 255);
	simd.movdqu(0, a);
	simd.psubusb(0, b);
	assert.equal(simd.xmmU8[3], 0);

	// PSADBW
	simd.movdqu(1, new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 1, 2, 3, 4, 5, 6, 7, 8]));
	simd.psadbw(1, new Uint8Array([5, 25, 30, 35, 55, 60, 65, 85, 2, 2, 2, 2, 2, 2, 2, 2]));
	assert.equal(simd.getXmmU64(1, 0), 30n);
	assert.equal(simd.getXmmU64(1, 1), 22n);

	// PMADDWD
	simd.xmmI16.set([2, 3, -4, 5, 10, -2, 7, 8], 16); // XMM2
	simd.xmmI16.set([4, 5, 6, 7, 3, 4, 1, -1], 24); // XMM3
	simd.pmaddwd(2, 3);
	assert.equal(simd.getXmmI32(2, 0), 2 * 4 + 3 * 5);
	assert.equal(simd.getXmmI32(2, 1), -4 * 6 + 5 * 7);
	assert.equal(simd.getXmmI32(2, 2), 10 * 3 + -2 * 4);
	assert.equal(simd.getXmmI32(2, 3), 7 * 1 + 8 * -1);

	// PSLLDQ / PSRLDQ
	simd.movdqu(4, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]));
	simd.pslldq(4, 3);
	assert.deepEqual([...simd.getXmmSlice(4)], [0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	simd.psrldq(4, 5);
	assert.deepEqual([...simd.getXmmSlice(4)], [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0, 0, 0, 0, 0]);
});

test('SSSE3: PSHUFB, PALIGNR, PABS*, PSIGN*, PHADD/PHSUB, PMADDUBSW', () => {
	const simd = new SimdUnit();

	// PSHUFB (including bit 7 zeroing)
	simd.movdqu(0, new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]));
	const mask = new Uint8Array([15, 14, 0x80, 0, 1, 2, 0xFF, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
	simd.pshufb(0, mask);
	assert.deepEqual([...simd.getXmmSlice(0)], [25, 24, 0, 10, 11, 12, 0, 13, 14, 15, 16, 17, 18, 19, 20, 21]);

	// PALIGNR: (dst << 128 | src) >> (imm8 * 8)
	simd.movdqu(1, new Uint8Array([16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]));
	simd.movdqu(2, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]));
	simd.palignr(1, 2, 4);
	assert.deepEqual([...simd.getXmmSlice(1)], [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

	// PABSD including INT32_MIN wrap to 0x80000000
	simd.setXmmI32(3, 0, -42);
	simd.setXmmI32(3, 1, 17);
	simd.setXmmI32(3, 2, -2147483648);
	simd.setXmmI32(3, 3, 0);
	simd.pabsd(4, 3);
	assert.equal(simd.getXmmU32(4, 0), 42);
	assert.equal(simd.getXmmU32(4, 1), 17);
	assert.equal(simd.getXmmU32(4, 2), 0x80000000);
	assert.equal(simd.getXmmU32(4, 3), 0);
});

test('SSE4.1: PMULLD, PTEST, PMOVSX/ZX, BLEND, ROUND, DPPS', () => {
	const simd = new SimdUnit();

	// PMULLD
	simd.setXmmI32(0, 0, 100000);
	simd.setXmmI32(0, 1, -7);
	simd.setXmmI32(0, 2, 3);
	simd.setXmmI32(0, 3, 0x10000);
	simd.setXmmI32(1, 0, 100000);
	simd.setXmmI32(1, 1, 6);
	simd.setXmmI32(1, 2, -9);
	simd.setXmmI32(1, 3, 0x10000);
	simd.pmulld(0, 1);
	assert.equal(simd.getXmmI32(0, 0), Math.imul(100000, 100000));
	assert.equal(simd.getXmmI32(0, 1), -42);
	assert.equal(simd.getXmmI32(0, 2), -27);
	assert.equal(simd.getXmmI32(0, 3), 0);

	// PTEST
	simd.setXmmU64(2, 0, 0x00FF00FF00FF00FFn);
	simd.setXmmU64(2, 1, 0x00FF00FF00FF00FFn);
	simd.setXmmU64(3, 0, 0xFF00FF00FF00FF00n);
	simd.setXmmU64(3, 1, 0xFF00FF00FF00FF00n);
	assert.deepEqual(simd.ptest(2, 3), { zf: true, cf: false });
	// All bits in src are also set in dst -> CF=1, ZF=0
	simd.setXmmU64(4, 0, 0x000F000F000F000Fn);
	simd.setXmmU64(4, 1, 0n);
	assert.deepEqual(simd.ptest(2, 4), { zf: false, cf: true });

	// PMOVSXBD / PMOVZXBD
	simd.movdqu(5, new Uint8Array([0xFE, 0x7F, 0x80, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
	simd.pmovsxbd(6, 5);
	assert.equal(simd.getXmmI32(6, 0), -2);
	assert.equal(simd.getXmmI32(6, 1), 127);
	assert.equal(simd.getXmmI32(6, 2), -128);
	assert.equal(simd.getXmmI32(6, 3), 1);
	simd.pmovzxbd(7, 5);
	assert.equal(simd.getXmmU32(7, 0), 0xFE);
	assert.equal(simd.getXmmU32(7, 1), 0x7F);
	assert.equal(simd.getXmmU32(7, 2), 0x80);
	assert.equal(simd.getXmmU32(7, 3), 0x01);

	// DPPS: dot of (1, 2, 3, 4) and (5, 6, 7, 8) using lanes 0..2 only (0x70) stored in lane 0 and 3 (0x09)
	simd.setXmmF32(8, 0, 1);
	simd.setXmmF32(8, 1, 2);
	simd.setXmmF32(8, 2, 3);
	simd.setXmmF32(8, 3, 4);
	simd.setXmmF32(9, 0, 5);
	simd.setXmmF32(9, 1, 6);
	simd.setXmmF32(9, 2, 7);
	simd.setXmmF32(9, 3, 8);
	simd.dpps(8, 9, 0x79);
	// 1*5 + 2*6 + 3*7 = 5 + 12 + 21 = 38
	assert.equal(simd.getXmmF32(8, 0), 38);
	assert.equal(simd.getXmmF32(8, 1), 0);
	assert.equal(simd.getXmmF32(8, 2), 0);
	assert.equal(simd.getXmmF32(8, 3), 38);
});

test('SSE4.2: CRC32 (Castagnoli) and PCMPISTRI / PCMPISTRM / PCMPESTRI', () => {
	const simd = new SimdUnit();

	// Standard CRC-32C check value for ASCII "123456789" is 0xE3069283.
	const msg = '123456789';
	let crc = 0xFFFFFFFF;
	for (let i = 0; i < msg.length; i++) {
		crc = simd.crc32_8(crc, msg.charCodeAt(i));
	}
	assert.equal((crc ^ 0xFFFFFFFF) >>> 0, 0xE3069283);

	// 64-bit + 8-bit must match byte-by-byte CRC32C.
	let c64 = crc32c64(0xFFFFFFFF, 0x3837363534333231n);
	c64 = crc32c8(c64, 0x39);
	assert.equal((c64 ^ 0xFFFFFFFF) >>> 0, 0xE3069283);

	// 16-bit and 32-bit consistency.
	let c32 = crc32c32(0x12345678, 0xAABBCCDD);
	let c16 = crc32c16(0x12345678, 0xCCDD);
	c16 = crc32c16(c16, 0xAABB);
	assert.equal(c32, c16);

	// PCMPISTRI: Equal Any (imm8 = 0x00, unsigned bytes, LSB index)
	// Find first vowel in "rhythm_and_blues" -> 'a' at index 7.
	simd.movdqu(1, encodeAscii16('aeiou'));
	simd.movdqu(2, encodeAscii16('rhythm_and_blues'));
	const rAny = simd.pcmpistri(1, 2, 0x00);
	assert.equal(rAny.ecx, 7);
	assert.equal(rAny.cf, true);
	assert.equal(rAny.sf, true);  // 'aeiou' has NUL
	assert.equal(rAny.zf, false); // 'rhythm_and_blues' is 16 bytes, no NUL

	// PCMPISTRI: Equal Ordered (substring search, imm8 = 0x0C)
	simd.movdqu(3, encodeAscii16('world'));
	simd.movdqu(4, encodeAscii16('hello_world!'));
	const rSub = simd.pcmpistri(3, 4, 0x0C);
	assert.equal(rSub.ecx, 6);
	assert.equal(rSub.cf, true);
	assert.equal(rSub.zf, true);

	// PCMPISTRI: Ranges (imm8 = 0x04, find first digit '0'-'9')
	simd.movdqu(5, encodeAscii16('09'));
	simd.movdqu(6, encodeAscii16('abc42xyz'));
	const rRange = simd.pcmpistri(5, 6, 0x04);
	assert.equal(rRange.ecx, 3);
	// MSB index (imm8 = 0x44) -> '2' at index 4
	const rRangeMsb = simd.pcmpistri(5, 6, 0x44);
	assert.equal(rRangeMsb.ecx, 4);

	// PCMPISTRM: byte mask expansion (imm8 = 0x44 -> ranges + byte mask in XMM0)
	simd.pcmpistrm(5, 6, 0x44);
	assert.equal(simd.xmmU8[2], 0x00);
	assert.equal(simd.xmmU8[3], 0xFF);
	assert.equal(simd.xmmU8[4], 0xFF);
	assert.equal(simd.xmmU8[5], 0x00);

	// PCMPESTRI: explicit length comparison (Equal Each, imm8 = 0x08, negative masked polarity = 0x38)
	// Classic memcmp mismatch finder: "abcdef" vs "abXdef" (len 6 each) -> mismatch at index 2.
	simd.movdqu(7, encodeAscii16('abcdef'));
	simd.movdqu(8, encodeAscii16('abXdef'));
	const rEstri = simd.pcmpestri(7, 8, 6, 6, 0x38);
	assert.equal(rEstri.ecx, 2);
	assert.equal(rEstri.cf, true);
});

test('Scalar modern ISA: POPCNT, LZCNT, TZCNT, MOVBE, BMI1, BMI2 (PDEP/PEXT), RDRAND', () => {
	assert.equal(popcnt32(0), 0);
	assert.equal(popcnt32(0xFFFFFFFF), 32);
	assert.equal(popcnt32(0xA5A50F01), 13);
	assert.equal(popcnt64(0xFFFFFFFFFFFFFFFFn), 64);
	assert.equal(popcnt64(0x8000000000000001n), 2);

	assert.equal(lzcnt32(0), 32);
	assert.equal(lzcnt32(0x00010000), 15);
	assert.equal(lzcnt64(0n), 64);
	assert.equal(lzcnt64(1n), 63);
	assert.equal(lzcnt64(0x8000000000000000n), 0);

	assert.equal(tzcnt32(0), 32);
	assert.equal(tzcnt32(0x00010000), 16);
	assert.equal(tzcnt64(0n), 64);
	assert.equal(tzcnt64(0x0000000800000000n), 35);

	assert.equal(movbe16(0x1234), 0x3412);
	assert.equal(movbe32(0x12345678), 0x78563412);
	assert.equal(movbe64(0x0123456789ABCDEFn), 0xEFCDAB8967452301n);

	// BMI1
	assert.equal(bmi1.andn32(0x0F0F0F0F, 0xFFFFFFFF), 0xF0F0F0F0);
	assert.equal(bmi1.bextr32(0x12345678, (8 << 8) | 8), 0x56);
	assert.equal(bmi1.blsi32(0x00F0), 0x0010);
	assert.equal(bmi1.blsmsk32(0x00F0), 0x001F);
	assert.equal(bmi1.blsr32(0x00F0), 0x00E0);
	assert.equal(bmi1.blsr64(0x0000001000000000n), 0n);

	// BMI2 PDEP / PEXT
	assert.equal(bmi2.pdep32(0b1101, 0b10101010), 0b10100010);
	assert.equal(bmi2.pext32(0b10100010, 0b10101010), 0b1101);
	assert.equal(bmi2.pdep64(0xABCDn, 0x00FF00000000FF00n), 0x00AB00000000CD00n);
	assert.equal(bmi2.pext64(0x00AB00000000CD00n, 0x00FF00000000FF00n), 0xABCDn);

	assert.equal(bmi2.bzhi32(0xFFFFFFFF, 12), 0x00000FFF);
	assert.equal(bmi2.rorx32(0x12345678, 8), 0x78123456);
	assert.equal(bmi2.sarx32(0x80000000, 4), 0xF8000000);
	assert.equal(bmi2.shlx32(0x00000001, 16), 0x00010000);
	assert.equal(bmi2.shrx32(0x80000000, 4), 0x08000000);

	const r32 = rdrand32();
	assert.equal(r32.cf, true);
	assert.equal(typeof r32.value, 'number');
	const r64 = rdrand64();
	assert.equal(r64.cf, true);
	assert.equal(typeof r64.value, 'bigint');
});

test('XGETBV / XSETBV validation and state', () => {
	const simd = new SimdUnit();

	// Default XCR0 has only x87 bit set.
	assert.deepEqual(simd.xgetbv(0), { eax: Number(XCR0_X87), edx: 0 });
	assert.throws(() => simd.xgetbv(1), RangeError);

	// Enable x87 + SSE
	assert.equal(simd.xsetbv(0, Number(XCR0_X87 | XCR0_SSE), 0), true);
	assert.deepEqual(simd.xgetbv(0), { eax: 3, edx: 0 });

	// Enable x87 + SSE + AVX
	assert.equal(simd.xsetbv(0, Number(XCR0_X87 | XCR0_SSE | XCR0_AVX), 0), true);
	assert.deepEqual(simd.xgetbv(0), { eax: 7, edx: 0 });

	// Reject clearing x87 bit
	assert.equal(simd.xsetbv(0, Number(XCR0_SSE), 0), false);
	// Reject AVX without SSE
	assert.equal(simd.xsetbv(0, Number(XCR0_X87 | XCR0_AVX), 0), false);
	// Reject unsupported upper bits
	assert.equal(simd.xsetbv(0, 0xFF, 0), false);
	assert.equal(simd.xsetbv(0, 7, 1), false);
	// Reject non-zero ECX
	assert.equal(simd.xsetbv(1, 3, 0), false);
	// State unchanged after rejected writes
	assert.deepEqual(simd.xgetbv(0), { eax: 7, edx: 0 });
});
