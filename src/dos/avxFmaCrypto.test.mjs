import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	VEX_MAP_0F,
	VEX_MAP_0F38,
	VEX_MAP_0F3A,
	VEX_PP_NONE,
	VEX_PP_66,
	VEX_PP_F3,
	VEX_PP_F2,
	decodeVex2,
	decodeVex3,
	YmmBank,
	andn32,
	andn64,
	bextr32,
	bextr64,
	blsi32,
	blsi64,
	blsmsk32,
	blsmsk64,
	blsr32,
	blsr64,
	bzhi32,
	bzhi64,
	mulx32,
	mulx64,
	pdep32,
	pdep64,
	pext32,
	pext64,
	rorx32,
	rorx64,
	sarx32,
	sarx64,
	shlx32,
	shlx64,
	shrx32,
	shrx64,
	adcx32,
	adcx64,
	adox32,
	adox64,
	bswap16,
	bswap32,
	bswap64,
	halfToFloat32,
	float32ToHalf,
	vcvtph2ps,
	vcvtps2ph,
	fma32,
	fma64,
	vfmadd132ps,
	vfmadd213ps,
	vfmadd231ps,
	vfmadd132pd,
	vfmadd213pd,
	vfmadd231pd,
	vfmadd132ss,
	vfmadd231sd,
	vfmsub213ps,
	vfnmadd231pd,
	vfnmsub132ps,
	vfmaddsub213ps,
	vfmsubadd231pd,
	vaddps,
	vsubps,
	vmulps,
	vdivps,
	vsqrtps,
	vminps,
	vmaxps,
	vaddpd,
	vsqrtpd,
	vandps,
	vandnps,
	vorps,
	vxorps,
	vpaddb,
	vpaddw,
	vpaddd,
	vpaddq,
	vpsubd,
	vpcmpeqd,
	vpcmpgtd,
	vpshufb,
	vpsllvd,
	vpsrlvd,
	vpsravd,
	vbroadcastss,
	vbroadcastsd,
	vbroadcastf128,
	vpbroadcastb,
	vpbroadcastw,
	vpbroadcastq,
	vperm2f128,
	vpermd,
	vpermq,
	vpermilps,
	vpermilpd,
	vinsertf128,
	vextractf128,
	vtestps,
	vtestpd,
	vblendvps,
	vblendvpd,
	vpblendvb,
	aesenc,
	aesenclast,
	aesdec,
	aesdeclast,
	aesimc,
	aeskeygenassist,
	pclmulqdq,
	sha1rnds4,
	sha1nexte,
	sha1msg1,
	sha1msg2,
	sha256rnds2,
	sha256msg1,
	sha256msg2,
} from './avxFmaCrypto.ts';

function hexToBytes(hex) {
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) {
		out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

function bytesToHex(bytes) {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function u32Vec(values) {
	const out = new Uint8Array(values.length * 4);
	const dv = new DataView(out.buffer);
	values.forEach((v, i) => dv.setUint32(i * 4, v >>> 0, true));
	return out;
}

function readU32Vec(bytes) {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const out = [];
	for (let i = 0; i < bytes.length; i += 4) {
		out.push(dv.getUint32(i, true));
	}
	return out;
}

function f32Vec(values) {
	const out = new Uint8Array(values.length * 4);
	const dv = new DataView(out.buffer);
	values.forEach((v, i) => dv.setFloat32(i * 4, v, true));
	return out;
}

function readF32Vec(bytes) {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const out = [];
	for (let i = 0; i < bytes.length; i += 4) {
		out.push(dv.getFloat32(i, true));
	}
	return out;
}

function f64Vec(values) {
	const out = new Uint8Array(values.length * 8);
	const dv = new DataView(out.buffer);
	values.forEach((v, i) => dv.setFloat64(i * 8, v, true));
	return out;
}

function readF64Vec(bytes) {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const out = [];
	for (let i = 0; i < bytes.length; i += 8) {
		out.push(dv.getFloat64(i, true));
	}
	return out;
}

function u64Vec(values) {
	const out = new Uint8Array(values.length * 8);
	const dv = new DataView(out.buffer);
	values.forEach((v, i) => dv.setBigUint64(i * 8, BigInt.asUintN(64, v), true));
	return out;
}

function readU64Vec(bytes) {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const out = [];
	for (let i = 0; i < bytes.length; i += 8) {
		out.push(dv.getBigUint64(i, true));
	}
	return out;
}

test('VEX2 and VEX3 prefix decoding', () => {
	// C5 F8: R~=1 (R=0), vvvv~=1111 (vvvv=0), L=0, pp=00
	assert.deepEqual(decodeVex2(0xf8), {
		map: VEX_MAP_0F,
		pp: VEX_PP_NONE,
		L: 0,
		W: 0,
		vvvv: 0,
		R: 0,
		X: 0,
		B: 0,
	});

	// C5 2D: 0b0_0101_1_01 -> R~=0 (R=1), vvvv~=0101 (vvvv=10), L=1, pp=01 (66)
	assert.deepEqual(decodeVex2(0x2d), {
		map: VEX_MAP_0F,
		pp: VEX_PP_66,
		L: 1,
		W: 0,
		vvvv: 10,
		R: 1,
		X: 0,
		B: 0,
	});

	// C4 42 E6: b1=0b010_00010 (R=1,X=0,B=1,map=2), b2=0b1_1100_1_10 (W=1,vvvv=3,L=1,pp=2/F3)
	assert.deepEqual(decodeVex3(0x42, 0xe6), {
		map: VEX_MAP_0F38,
		pp: VEX_PP_F3,
		L: 1,
		W: 1,
		vvvv: 3,
		R: 1,
		X: 0,
		B: 1,
	});

	// C4 03 7F: b1=0b000_00011 (R=1,X=1,B=1,map=3), b2=0b0_1111_1_11 (W=0,vvvv=0,L=1,pp=3/F2)
	assert.deepEqual(decodeVex3(0x03, 0x7f), {
		map: VEX_MAP_0F3A,
		pp: VEX_PP_F2,
		L: 1,
		W: 0,
		vvvv: 0,
		R: 1,
		X: 1,
		B: 1,
	});
});

test('YmmBank upper-128 zeroing, vzeroupper and vzeroall', () => {
	const bank = new YmmBank();
	assert.equal(bank.data.length, 512);

	const ones32 = new Uint8Array(32).fill(0xaa);
	bank.setYmmBytes(3, ones32);
	bank.setYmmBytes(15, ones32);
	assert.equal(bank.getYmmBytes(3)[31], 0xaa);

	// 128-bit VEX destination write zeros upper 128 bits automatically.
	const low16 = new Uint8Array(16).fill(0x55);
	bank.writeVexDest(3, 0, low16);
	const ymm3 = bank.getYmmBytes(3);
	assert.ok(ymm3.subarray(0, 16).every((b) => b === 0x55));
	assert.ok(ymm3.subarray(16, 32).every((b) => b === 0));

	// vzeroupper clears upper 128 bits of all YMM registers while keeping low 128 bits.
	bank.vzeroupper();
	const ymm15 = bank.getYmmBytes(15);
	assert.ok(ymm15.subarray(0, 16).every((b) => b === 0xaa));
	assert.ok(ymm15.subarray(16, 32).every((b) => b === 0));

	// vzeroall clears every byte.
	bank.vzeroall();
	assert.ok(bank.data.every((b) => b === 0));
});

test('BMI1: andn, bextr, blsi, blsmsk, blsr (32-bit and 64-bit)', () => {
	const a32 = andn32(0x0f0f0f0f, 0xffffffff);
	assert.equal(a32.result, 0xf0f0f0f0);
	assert.equal(a32.zf, false);
	assert.equal(a32.sf, true);
	assert.equal(a32.cf, false);
	assert.equal(a32.of, false);

	const a64 = andn64(0xffffffffffffffffn, 0x123456789abcdef0n);
	assert.equal(a64.result, 0n);
	assert.equal(a64.zf, true);
	assert.equal(a64.sf, false);

	// BEXTR: start=8, len=12 -> control = (12 << 8) | 8 = 0x0c08
	const bx32 = bextr32(0x12345678, 0x0c08);
	assert.equal(bx32.result, 0x456);
	assert.equal(bx32.zf, false);

	const bx64 = bextr64(0xfedcba9876543210n, 0x1020n); // start=32, len=16
	assert.equal(bx64.result, 0xba98n);

	// BLSI: isolate lowest set bit
	const si32 = blsi32(0x00001230);
	assert.equal(si32.result, 0x10);
	assert.equal(si32.cf, true);
	assert.equal(si32.zf, false);

	const siZero = blsi64(0n);
	assert.equal(siZero.result, 0n);
	assert.equal(siZero.cf, false);
	assert.equal(siZero.zf, true);

	// BLSMSK
	const sm32 = blsmsk32(0x00000020);
	assert.equal(sm32.result, 0x3f);
	assert.equal(sm32.cf, false);
	assert.equal(sm32.zf, false);

	const smZero = blsmsk32(0);
	assert.equal(smZero.result, 0xffffffff);
	assert.equal(smZero.cf, true);
	assert.equal(smZero.sf, true);
	assert.equal(smZero.zf, false);

	// BLSR
	const sr64 = blsr64(0x8000000000000000n);
	assert.equal(sr64.result, 0n);
	assert.equal(sr64.zf, true);
	assert.equal(sr64.cf, false);
	assert.equal(blsr64(0n).cf, true);
});

test('BMI2, ADX, and MOVBE', () => {
	// BZHI
	const bz32 = bzhi32(0xffffffff, 12);
	assert.equal(bz32.result, 0xfff);
	assert.equal(bz32.cf, false);
	const bz32Sat = bzhi32(0xdeadbeef, 32);
	assert.equal(bz32Sat.result, 0xdeadbeef);
	assert.equal(bz32Sat.cf, true);

	const bz64 = bzhi64(0xffffffffffffffffn, 40n);
	assert.equal(bz64.result, 0xffffffffffn);
	assert.equal(bz64.cf, false);

	// MULX
	assert.deepEqual(mulx32(0xffffffff, 0xffffffff), { lo: 1, hi: 0xfffffffe });
	assert.deepEqual(mulx64(0xffffffffffffffffn, 0xffffffffffffffffn), {
		lo: 1n,
		hi: 0xfffffffffffffffen,
	});

	// PDEP / PEXT
	assert.equal(pdep32(0b1011, 0b10101010), 0b10001010);
	assert.equal(pext32(0b10001010, 0b10101010), 0b1011);
	const mask64 = 0x5555555555555555n;
	const deposited = pdep64(0xdeadbeefn, mask64);
	assert.equal(pext64(deposited, mask64), 0xdeadbeefn);

	// RORX / SARX / SHLX / SHRX
	assert.equal(rorx32(0x12345678, 8), 0x78123456);
	assert.equal(rorx64(0x0123456789abcdefn, 16), 0xcdef0123456789abn);
	assert.equal(sarx32(0x80000000, 4), 0xf8000000);
	assert.equal(sarx64(0x8000000000000000n, 4), 0xf800000000000000n);
	assert.equal(shlx32(0x12345678, 4), 0x23456780);
	assert.equal(shrx32(0x80000000, 4), 0x08000000);
	assert.equal(shlx64(1n, 63), 0x8000000000000000n);
	assert.equal(shrx64(0x8000000000000000n, 63), 1n);

	// ADX: two independent carry chains running interleaved
	let cf = false;
	let of = false;
	const c0 = adcx64(0xffffffffffffffffn, 5n, cf);
	cf = c0.cf;
	const o0 = adox64(0x8000000000000000n, 0x8000000000000000n, of);
	of = o0.of;
	assert.equal(c0.result, 4n);
	assert.equal(cf, true);
	assert.equal(o0.result, 0n);
	assert.equal(of, true);

	const c1 = adcx64(10n, 20n, cf);
	const o1 = adox64(100n, 200n, of);
	assert.equal(c1.result, 31n);
	assert.equal(c1.cf, false);
	assert.equal(o1.result, 301n);
	assert.equal(o1.of, false);

	assert.deepEqual(adcx32(0xffffffff, 1, false), { result: 0, cf: true });
	assert.deepEqual(adox32(0xffffffff, 0, true), { result: 0, of: true });

	// MOVBE byte swaps
	assert.equal(bswap16(0x1234), 0x3412);
	assert.equal(bswap32(0x12345678), 0x78563412);
	assert.equal(bswap64(0x0123456789abcdefn), 0xefcdab8967452301n);
});

test('AVX and AVX2 256-bit arithmetic, integer, permute, broadcast, test and blend', () => {
	const a = f32Vec([1, 2, 3, 4, 5, 6, 7, 8]);
	const b = f32Vec([8, 7, 6, 5, 4, 3, 2, 1]);
	assert.deepEqual(readF32Vec(vaddps(a, b)), [9, 9, 9, 9, 9, 9, 9, 9]);
	assert.deepEqual(readF32Vec(vsubps(a, b)), [-7, -5, -3, -1, 1, 3, 5, 7]);
	assert.deepEqual(readF32Vec(vmulps(a, b)), [8, 14, 18, 20, 20, 18, 14, 8]);
	assert.deepEqual(readF32Vec(vdivps(f32Vec([4, 9, 16, 25, 36, 49, 64, 81]), f32Vec([2, 3, 4, 5, 6, 7, 8, 9]))), [2, 3, 4, 5, 6, 7, 8, 9]);
	assert.deepEqual(readF32Vec(vsqrtps(f32Vec([4, 9, 16, 25, 36, 49, 64, 81]))), [2, 3, 4, 5, 6, 7, 8, 9]);
	assert.deepEqual(readF32Vec(vminps(a, b)), [1, 2, 3, 4, 4, 3, 2, 1]);
	assert.deepEqual(readF32Vec(vmaxps(a, b)), [8, 7, 6, 5, 5, 6, 7, 8]);

	const ad = f64Vec([1.5, 4.0, 9.0, 16.0]);
	const bd = f64Vec([2.5, 5.0, 7.0, 9.0]);
	assert.deepEqual(readF64Vec(vaddpd(ad, bd)), [4, 9, 16, 25]);
	assert.deepEqual(readF64Vec(vsqrtpd(vaddpd(ad, bd))), [2, 3, 4, 5]);

	const x = u32Vec([0xf0f0f0f0, 0x0f0f0f0f, 1, 2, 3, 4, 5, 6]);
	const y = u32Vec([0x0ff00ff0, 0x0ff00ff0, 1, 5, 3, 2, 5, 1]);
	assert.equal(readU32Vec(vandps(x, y))[0], 0x00f000f0);
	assert.equal(readU32Vec(vandnps(x, y))[0], 0x0f000f00);
	assert.equal(readU32Vec(vorps(x, y))[0], 0xfff0fff0);
	assert.equal(readU32Vec(vxorps(x, y))[0], 0xff00ff00);

	assert.deepEqual(readU32Vec(vpaddd(u32Vec([1, 2, 3, 4, 5, 6, 7, 8]), u32Vec([10, 20, 30, 40, 50, 60, 70, 80]))), [11, 22, 33, 44, 55, 66, 77, 88]);
	assert.deepEqual(readU32Vec(vpsubd(u32Vec([10, 20, 30, 40, 50, 60, 70, 80]), u32Vec([1, 2, 3, 4, 5, 6, 7, 8]))), [9, 18, 27, 36, 45, 54, 63, 72]);
	assert.deepEqual(readU32Vec(vpcmpeqd(u32Vec([1, 2, 3, 4, 5, 6, 7, 8]), u32Vec([1, 9, 3, 9, 5, 9, 7, 9]))), [0xffffffff, 0, 0xffffffff, 0, 0xffffffff, 0, 0xffffffff, 0]);
	assert.deepEqual(readU32Vec(vpcmpgtd(u32Vec([5, -1, 10, -10, 0, 1, 2, 3]), u32Vec([1, 0, 10, -20, -1, 2, 1, 3]))), [0xffffffff, 0, 0, 0xffffffff, 0xffffffff, 0, 0xffffffff, 0]);

	// Byte / word / qword integer add
	assert.equal(vpaddb(new Uint8Array(32).fill(200), new Uint8Array(32).fill(100))[0], 44);
	assert.equal(vpaddw(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2))[0], 3);
	assert.deepEqual(readU64Vec(vpaddq(u64Vec([1n, 2n, 3n, 4n]), u64Vec([10n, 20n, 30n, 40n]))), [11n, 22n, 33n, 44n]);

	// VPSHUFB (per 128-bit lane)
	const shufSrc = new Uint8Array(32);
	for (let i = 0; i < 32; i++) shufSrc[i] = i;
	const shufCtrl = new Uint8Array(32);
	shufCtrl[0] = 15;
	shufCtrl[1] = 0x80; // zeroed
	shufCtrl[16] = 15;
	shufCtrl[17] = 0x80;
	const shufOut = vpshufb(shufSrc, shufCtrl);
	assert.equal(shufOut[0], 15);
	assert.equal(shufOut[1], 0);
	assert.equal(shufOut[16], 31);
	assert.equal(shufOut[17], 0);

	// Variable shifts
	assert.deepEqual(readU32Vec(vpsllvd(u32Vec([1, 1, 1, 1, 1, 1, 1, 1]), u32Vec([0, 1, 2, 3, 4, 31, 32, 64]))), [1, 2, 4, 8, 16, 0x80000000, 0, 0]);
	assert.deepEqual(readU32Vec(vpsrlvd(u32Vec([0x80000000, 0x80000000, 16, 16, 1, 1, 1, 1]), u32Vec([1, 31, 2, 32, 0, 1, 2, 3]))), [0x40000000, 1, 4, 0, 1, 0, 0, 0]);
	assert.deepEqual(readU32Vec(vpsravd(u32Vec([0x80000000, 0x80000000, 0x7fffffff, 0, 0, 0, 0, 0]), u32Vec([4, 32, 32, 0, 0, 0, 0, 0]))), [0xf8000000, 0xffffffff, 0, 0, 0, 0, 0, 0]);

	// Broadcasts
	assert.deepEqual(readF32Vec(vbroadcastss(f32Vec([3.5]), true)), [3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5]);
	assert.deepEqual(readF64Vec(vbroadcastsd(f64Vec([2.25]))), [2.25, 2.25, 2.25, 2.25]);
	const lane128 = u32Vec([11, 22, 33, 44]);
	assert.deepEqual(readU32Vec(vbroadcastf128(lane128)), [11, 22, 33, 44, 11, 22, 33, 44]);
	assert.equal(vpbroadcastb(new Uint8Array([0x7b]), true).every((v) => v === 0x7b), true);
	assert.equal(vpbroadcastw(new Uint8Array([0x34, 0x12]), true)[31], 0x12);
	assert.deepEqual(readU64Vec(vpbroadcastq(u64Vec([0x1122334455667788n]), true)), [
		0x1122334455667788n,
		0x1122334455667788n,
		0x1122334455667788n,
		0x1122334455667788n,
	]);

	// Permutes, insert, extract
	const pA = u32Vec([1, 2, 3, 4, 5, 6, 7, 8]);
	const pB = u32Vec([9, 10, 11, 12, 13, 14, 15, 16]);
	assert.deepEqual(readU32Vec(vperm2f128(pA, pB, 0x31)), [5, 6, 7, 8, 13, 14, 15, 16]);
	assert.deepEqual(readU32Vec(vperm2f128(pA, pB, 0x82)), [9, 10, 11, 12, 0, 0, 0, 0]);
	assert.deepEqual(readU32Vec(vpermd(u32Vec([7, 6, 5, 4, 3, 2, 1, 0]), pA)), [8, 7, 6, 5, 4, 3, 2, 1]);
	assert.deepEqual(readU64Vec(vpermq(u64Vec([10n, 20n, 30n, 40n]), 0x1b)), [40n, 30n, 20n, 10n]);
	assert.deepEqual(readU32Vec(vpermilps(pA, 0x1b)), [4, 3, 2, 1, 8, 7, 6, 5]);
	assert.deepEqual(readU64Vec(vpermilpd(u64Vec([1n, 2n, 3n, 4n]), 0b0101)), [2n, 1n, 4n, 3n]);

	const ins = vinsertf128(pA, u32Vec([99, 98, 97, 96]), 1);
	assert.deepEqual(readU32Vec(ins), [1, 2, 3, 4, 99, 98, 97, 96]);
	assert.deepEqual(readU32Vec(vextractf128(ins, 1)), [99, 98, 97, 96]);

	// VTESTPS / VTESTPD and blends
	assert.deepEqual(vtestps(f32Vec([-1, 1, 1, 1]), f32Vec([-1, 1, 1, 1])), {
		zf: false,
		cf: true,
		sf: false,
		of: false,
	});
	assert.deepEqual(vtestpd(f64Vec([1, 1]), f64Vec([-1, 1])), {
		zf: true,
		cf: false,
		sf: false,
		of: false,
	});
	assert.deepEqual(
		readF32Vec(vblendvps(f32Vec([1, 2, 3, 4]), f32Vec([10, 20, 30, 40]), f32Vec([1, -1, 0, -0.5]))),
		[1, 20, 3, 40]
	);
	assert.deepEqual(
		readF64Vec(vblendvpd(f64Vec([1, 2]), f64Vec([10, 20]), f64Vec([-1, 1]))),
		[10, 2]
	);
	const bm = new Uint8Array(16);
	bm[0] = 0x80;
	bm[1] = 0x7f;
	const bRes = vpblendvb(new Uint8Array(16).fill(1), new Uint8Array(16).fill(2), bm);
	assert.equal(bRes[0], 2);
	assert.equal(bRes[1], 1);
});

test('FMA3 exact single-rounding for fma32, fma64 and vector/scalar ops', () => {
	// fma64 catastrophic cancellation: (1 + 2^-27)^2 - (1 + 2^-26) = 2^-54 exactly.
	// Naive (a * b) + c rounds a * b to 1 + 2^-26 and returns 0.
	const onePlusEps = 1 + 2 ** -27;
	assert.equal(onePlusEps * onePlusEps - (1 + 2 ** -26), 0);
	assert.equal(fma64(onePlusEps, onePlusEps, -(1 + 2 ** -26)), 2 ** -54);

	// fma64 intermediate overflow avoidance: 1e308 * 2 - 1e308 = 1e308 (naive overflows to Infinity).
	assert.equal(1e308 * 2 - 1e308, Infinity);
	assert.equal(fma64(1e308, 2, -1e308), 1e308);

	// fma32 catastrophic cancellation: (1 + 2^-12)^2 - (1 + 2^-11) = 2^-24 exactly.
	const f32OnePlus = Math.fround(1 + 2 ** -12);
	const f32Cancel = Math.fround(-(1 + 2 ** -11));
	assert.equal(Math.fround(Math.fround(f32OnePlus * f32OnePlus) + f32Cancel), 0);
	assert.equal(fma32(f32OnePlus, f32OnePlus, f32Cancel), Math.fround(2 ** -24));

	// fma32 double-rounding trap: exact sum is slightly above a binary32 midpoint.
	// a = 1 + 2^-23, b = 1 + 2^-23, p = 1 + 2^-22 + 2^-46; c = 2^-24 - 2^-22 = -3 * 2^-24
	// exact = 1 + 2^-24 + 2^-46 (strictly above midpoint 1 + 2^-24, so must round UP to 1 + 2^-23).
	const a32 = Math.fround(1 + 2 ** -23);
	const c32 = Math.fround(-(3 * 2 ** -24));
	assert.equal(fma32(a32, a32, c32), Math.fround(1 + 2 ** -23));

	// Vector & scalar FMA3 operand orders (132, 213, 231) and variants.
	const v1 = f32Vec([2, 3, 4, 5]);
	const v2 = f32Vec([10, 20, 30, 40]);
	const v3 = f32Vec([100, 200, 300, 400]);
	assert.deepEqual(readF32Vec(vfmadd132ps(v1, v2, v3)), [210, 620, 1230, 2040]);
	assert.deepEqual(readF32Vec(vfmadd213ps(v1, v2, v3)), [120, 260, 420, 600]);
	assert.deepEqual(readF32Vec(vfmadd231ps(v1, v2, v3)), [1002, 4003, 9004, 16005]);
	assert.deepEqual(readF32Vec(vfmsub213ps(v1, v2, v3)), [-80, -140, -180, -200]);
	assert.deepEqual(readF32Vec(vfnmsub132ps(v1, v2, v3)), [-210, -620, -1230, -2040]);
	assert.deepEqual(readF32Vec(vfmaddsub213ps(v1, v2, v3)), [-80, 260, -180, 600]);

	const d1 = f64Vec([2, 3]);
	const d2 = f64Vec([10, 20]);
	const d3 = f64Vec([100, 200]);
	assert.deepEqual(readF64Vec(vfmadd132pd(d1, d2, d3)), [210, 620]);
	assert.deepEqual(readF64Vec(vfmadd213pd(d1, d2, d3)), [120, 260]);
	assert.deepEqual(readF64Vec(vfmadd231pd(d1, d2, d3)), [1002, 4003]);
	assert.deepEqual(readF64Vec(vfnmadd231pd(d1, d2, d3)), [-998, -3997]);
	assert.deepEqual(readF64Vec(vfmsubadd231pd(d1, d2, d3)), [1002, 3997]);

	// Scalar FMA preserves upper lanes of op1.
	assert.deepEqual(readF32Vec(vfmadd132ss(v1, v2, v3)), [210, 3, 4, 5]);
	assert.deepEqual(readF64Vec(vfmadd231sd(d1, d2, d3)), [1002, 3]);
});

test('F16C binary16 <-> binary32 conversions (subnormals, normals, Inf, NaN, round-trip)', () => {
	// Special values
	assert.ok(Object.is(halfToFloat32(0x0000), 0));
	assert.ok(Object.is(halfToFloat32(0x8000), -0));
	assert.equal(halfToFloat32(0x3c00), 1.0);
	assert.equal(halfToFloat32(0xbc00), -1.0);
	assert.equal(halfToFloat32(0x7bff), 65504);
	assert.equal(halfToFloat32(0x0400), 2 ** -14); // smallest normal
	assert.equal(halfToFloat32(0x0001), 2 ** -24); // smallest subnormal
	assert.equal(halfToFloat32(0x03ff), 1023 * 2 ** -24); // largest subnormal
	assert.equal(halfToFloat32(0x7c00), Infinity);
	assert.equal(halfToFloat32(0xfc00), -Infinity);
	assert.ok(Number.isNaN(halfToFloat32(0x7e00)));
	assert.ok(Number.isNaN(halfToFloat32(0x7c01)));

	// Exact round-trip for every non-NaN 16-bit half-float (all 63488 finite + Inf values).
	for (let h = 0; h <= 0xffff; h++) {
		const exp = (h >>> 10) & 0x1f;
		const frac = h & 0x3ff;
		if (exp === 31 && frac !== 0) {
			const f = halfToFloat32(h);
			assert.ok(Number.isNaN(f));
			const back = float32ToHalf(f, 0);
			assert.equal((back >>> 10) & 0x1f, 31);
			assert.notEqual(back & 0x3ff, 0);
			continue;
		}
		const f = halfToFloat32(h);
		const back = float32ToHalf(f, 0);
		assert.equal(back, h, `round-trip failed for half 0x${h.toString(16)}`);
	}

	// Vector VCVTPH2PS and VCVTPS2PH (256-bit)
	const hVec = new Uint8Array(16);
	const hv = new DataView(hVec.buffer);
	[0x0000, 0x3c00, 0x4000, 0xc200, 0x0001, 0x0400, 0x7bff, 0x7c00].forEach((h, i) =>
		hv.setUint16(i * 2, h, true)
	);
	const fVec = vcvtph2ps(hVec, true);
	assert.equal(fVec.length, 32);
	assert.deepEqual(readF32Vec(fVec), [0, 1, 2, -3, 2 ** -24, 2 ** -14, 65504, Infinity]);
	assert.deepEqual(vcvtps2ph(fVec, 0), hVec);
});

test('AES-NI: full NIST FIPS-197 AES-128 key expansion, encryption, and decryption', () => {
	// FIPS-197 Appendix C.1 AES-128 test vector
	const key0 = hexToBytes('000102030405060708090a0b0c0d0e0f');
	const plaintext = hexToBytes('00112233445566778899aabbccddeeff');
	const expectedCiphertext = '69c4e0d86a7b0430d8cdb78070b4c55a';

	// Standard Intel AES-NI AES-128 key expansion helper using AESKEYGENASSIST.
	function expandKey128Step(prevKey, rcon) {
		const assist = aeskeygenassist(prevKey, rcon);
		const k = prevKey.slice();
		for (let step = 0; step < 3; step++) {
			const shifted = new Uint8Array(16);
			shifted.set(k.subarray(0, 12), 4);
			for (let i = 0; i < 16; i++) k[i] ^= shifted[i];
		}
		for (let i = 0; i < 16; i++) {
			k[i] ^= assist[12 + (i & 3)];
		}
		return k;
	}

	const rcons = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];
	const encKeys = [key0];
	for (const rc of rcons) {
		encKeys.push(expandKey128Step(encKeys[encKeys.length - 1], rc));
	}

	// Encrypt: initial AddRoundKey, 9x AESENC, 1x AESENCLAST
	let state = new Uint8Array(16);
	for (let i = 0; i < 16; i++) state[i] = plaintext[i] ^ encKeys[0][i];
	for (let r = 1; r <= 9; r++) {
		state = aesenc(state, encKeys[r]);
	}
	state = aesenclast(state, encKeys[10]);
	assert.equal(bytesToHex(state), expectedCiphertext);

	// Decrypt: Equivalent Inverse Cipher using AESIMC on middle round keys, 9x AESDEC, 1x AESDECLAST
	let dec = new Uint8Array(16);
	for (let i = 0; i < 16; i++) dec[i] = state[i] ^ encKeys[10][i];
	for (let r = 9; r >= 1; r--) {
		dec = aesdec(dec, aesimc(encKeys[r]));
	}
	dec = aesdeclast(dec, encKeys[0]);
	assert.equal(bytesToHex(dec), bytesToHex(plaintext));
});

test('PCLMULQDQ exact GF(2) carry-less multiplication', () => {
	// In GF(2), (sum_{i=0}^{63} x^i)^2 = sum_{i=0}^{63} x^{2i} = 0x5555...5555 in both halves.
	const allOnes = u64Vec([0xffffffffffffffffn, 0x0000000000000003n]);
	const sq = pclmulqdq(allOnes, allOnes, 0x00);
	assert.deepEqual(readU64Vec(sq), [0x5555555555555555n, 0x5555555555555555n]);

	// imm8 = 0x11 selects high qwords: (x + 1) * (x + 1) = x^2 + 1 = 0b101 = 5
	const hiProd = pclmulqdq(allOnes, allOnes, 0x11);
	assert.deepEqual(readU64Vec(hiProd), [5n, 0n]);

	// imm8 = 0x01 (a_hi * b_lo) and 0x10 (a_lo * b_hi):
	// (x + 1) * (x^63 + ... + 1) = x^64 + 1 -> lo = 1, hi = 1
	assert.deepEqual(readU64Vec(pclmulqdq(allOnes, allOnes, 0x01)), [1n, 1n]);
	assert.deepEqual(readU64Vec(pclmulqdq(allOnes, allOnes, 0x10)), [1n, 1n]);
});

test('SHA-NI: full NIST FIPS 180-4 SHA-256("abc")', () => {
	const K256 = [
		0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
		0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
		0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
		0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
		0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
		0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
		0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
		0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
	];

	// Padded 512-bit block for "abc" (24 bits = 0x18).
	const block = new Uint8Array(64);
	block[0] = 0x61;
	block[1] = 0x62;
	block[2] = 0x63;
	block[3] = 0x80;
	block[63] = 24;

	const bv = new DataView(block.buffer);
	const msg = [
		u32Vec([bv.getUint32(0, false), bv.getUint32(4, false), bv.getUint32(8, false), bv.getUint32(12, false)]),
		u32Vec([bv.getUint32(16, false), bv.getUint32(20, false), bv.getUint32(24, false), bv.getUint32(28, false)]),
		u32Vec([bv.getUint32(32, false), bv.getUint32(36, false), bv.getUint32(40, false), bv.getUint32(44, false)]),
		u32Vec([bv.getUint32(48, false), bv.getUint32(52, false), bv.getUint32(56, false), bv.getUint32(60, false)]),
	];

	// Initial SHA-256 state:
	// state0 = [F, E, B, A] (dword 0..3), state1 = [H, G, D, C] (dword 0..3)
	const H0 = [
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
		0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
	];
	let state0 = u32Vec([H0[5], H0[4], H0[1], H0[0]]);
	let state1 = u32Vec([H0[7], H0[6], H0[3], H0[2]]);

	function run4Rounds(wVec, kOff) {
		const w = readU32Vec(wVec);
		const wk0 = u32Vec([w[0] + K256[kOff], w[1] + K256[kOff + 1], 0, 0]);
		state1 = sha256rnds2(state1, state0, wk0);
		const wk1 = u32Vec([w[2] + K256[kOff + 2], w[3] + K256[kOff + 3], 0, 0]);
		state0 = sha256rnds2(state0, state1, wk1);
	}

	function nextMsgQuad(m0, m1, m2, m3) {
		// m0 = [W0..W3], m1 = [W4..W7], m2 = [W8..W11], m3 = [W12..W15]
		// Need W9..W12 = palignr(m3, m2, 4) -> [m2[1], m2[2], m2[3], m3[0]]
		const r2 = readU32Vec(m2);
		const r3 = readU32Vec(m3);
		const w9to12 = u32Vec([r2[1], r2[2], r2[3], r3[0]]);
		const t1 = sha256msg1(m0, m1);
		const t2 = vpaddd(t1, w9to12);
		return sha256msg2(t2, m3);
	}

	for (let r = 0; r < 64; r += 4) {
		run4Rounds(msg[0], r);
		if (r + 16 < 64) {
			const next = nextMsgQuad(msg[0], msg[1], msg[2], msg[3]);
			msg[0] = msg[1];
			msg[1] = msg[2];
			msg[2] = msg[3];
			msg[3] = next;
		} else {
			msg.shift();
		}
	}

	const s0 = readU32Vec(state0); // [F, E, B, A]
	const s1 = readU32Vec(state1); // [H, G, D, C]
	const digestWords = [
		(H0[0] + s0[3]) >>> 0,
		(H0[1] + s0[2]) >>> 0,
		(H0[2] + s1[3]) >>> 0,
		(H0[3] + s1[2]) >>> 0,
		(H0[4] + s0[1]) >>> 0,
		(H0[5] + s0[0]) >>> 0,
		(H0[6] + s1[1]) >>> 0,
		(H0[7] + s1[0]) >>> 0,
	];
	const digestHex = digestWords.map((w) => w.toString(16).padStart(8, '0')).join('');
	assert.equal(digestHex, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('SHA-NI: full NIST FIPS 180-4 SHA-1("abc")', () => {
	const block = new Uint8Array(64);
	block[0] = 0x61;
	block[1] = 0x62;
	block[2] = 0x63;
	block[3] = 0x80;
	block[63] = 24;

	const bv = new DataView(block.buffer);
	// SHA-1 XMM message registers store W0 in dword 3 down to W3 in dword 0.
	const msg = [
		u32Vec([bv.getUint32(12, false), bv.getUint32(8, false), bv.getUint32(4, false), bv.getUint32(0, false)]),
		u32Vec([bv.getUint32(28, false), bv.getUint32(24, false), bv.getUint32(20, false), bv.getUint32(16, false)]),
		u32Vec([bv.getUint32(44, false), bv.getUint32(40, false), bv.getUint32(36, false), bv.getUint32(32, false)]),
		u32Vec([bv.getUint32(60, false), bv.getUint32(56, false), bv.getUint32(52, false), bv.getUint32(48, false)]),
	];

	const H0 = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
	// abcd = [D, C, B, A] (dword 0..3)
	let abcd = u32Vec([H0[3], H0[2], H0[1], H0[0]]);
	// e0 = [0, 0, 0, E] (E in dword 3)
	let e0 = u32Vec([0, 0, 0, H0[4]]);

	// Expand all 20 quads (80 words) using sha1msg1 + vpxor + sha1msg2
	for (let i = 4; i < 20; i++) {
		const t1 = sha1msg1(msg[i - 4], msg[i - 3]);
		const t2 = vxorps(t1, msg[i - 2]);
		msg.push(sha1msg2(t2, msg[i - 1]));
	}

	// First 4 rounds add initial E into msg[0] dword 3.
	let e1 = vpaddd(e0, msg[0]);
	let prevAbcd = abcd;
	abcd = sha1rnds4(abcd, e1, 0);

	for (let i = 1; i < 20; i++) {
		const nextE = sha1nexte(prevAbcd, msg[i]);
		prevAbcd = abcd;
		abcd = sha1rnds4(abcd, nextE, Math.floor(i / 5));
	}

	// Final E is rol32(prevAbcd.A, 30) added to H0[4].
	const finalE = readU32Vec(sha1nexte(prevAbcd, u32Vec([0, 0, 0, H0[4]])))[3];
	const finalAbcd = readU32Vec(abcd);
	const digestWords = [
		(H0[0] + finalAbcd[3]) >>> 0,
		(H0[1] + finalAbcd[2]) >>> 0,
		(H0[2] + finalAbcd[1]) >>> 0,
		(H0[3] + finalAbcd[0]) >>> 0,
		finalE,
	];
	const digestHex = digestWords.map((w) => w.toString(16).padStart(8, '0')).join('');
	assert.equal(digestHex, 'a9993e364706816aba3e25717850c26c9cd0d89d');
});
