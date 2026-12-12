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
	X87MmxUnit,
	readFloat80,
	writeFloat80,
	readBcd80,
	writeBcd80,
	X87_CW_RESET,
	X87_TW_RESET,
	X87_SW_IE,
	X87_SW_ZE,
	X87_SW_C0,
	X87_SW_C1,
	X87_SW_C2,
	X87_SW_C3,
	EFLAGS_CF,
	EFLAGS_PF,
	EFLAGS_ZF,
} = await import('./x87Mmx.ts');

function makeMem(size = 256) {
	const buf = new Uint8Array(size);
	return {
		buf,
		view: new DataView(buf.buffer),
		at(base = 0) {
			return {
				readBytes(offset, length) {
					return buf.subarray(base + offset, base + offset + length);
				},
				writeBytes(offset, data) {
					buf.set(data, base + offset);
				},
			};
		},
	};
}

function modrmReg(reg, rm) {
	return 0xC0 | ((reg & 7) << 3) | (rm & 7);
}

function modrmMem(reg) {
	return (reg & 7) << 3;
}

test('80-bit extended float round-trip: normals, subnormals, +/-0, +/-Inf, NaN', () => {
	const values = [
		0,
		-0,
		1,
		-1,
		0.5,
		-3.141592653589793,
		1e-300,
		1e300,
		Number.MAX_VALUE,
		Number.MIN_VALUE, // smallest positive float64 subnormal (2^-1074)
		-Number.MIN_VALUE,
		2.225073858507201e-308, // largest float64 subnormal
		2.2250738585072014e-308, // smallest float64 normal
		Infinity,
		-Infinity,
	];

	for (const v of values) {
		const bytes = writeFloat80(v);
		assert.equal(bytes.length, 10);
		const back = readFloat80(bytes);
		assert.ok(Object.is(back, v), `round-trip mismatch for ${v}: got ${back}`);
	}

	const nanBytes = writeFloat80(NaN);
	assert.ok(Number.isNaN(readFloat80(nanBytes)), 'NaN must round-trip as NaN');

	// Verify 80-bit exponent overflow/underflow to float64 Inf/0
	const huge = new Uint8Array(10);
	const hv = new DataView(huge.buffer);
	hv.setBigUint64(0, 0x8000000000000000n, true);
	hv.setUint16(8, 16383 + 2000, true); // 2^2000 > float64 max
	assert.equal(readFloat80(huge), Infinity);

	const tiny = new Uint8Array(10);
	const tv = new DataView(tiny.buffer);
	tv.setBigUint64(0, 0x8000000000000000n, true);
	tv.setUint16(8, 0x8000 | (16383 - 2000), true); // -2^-2000 underflows to -0
	assert.ok(Object.is(readFloat80(tiny), -0));

	// Verify known 80-bit constant 1.0: mant=0x8000000000000000, exp=0x3FFF
	const one = writeFloat80(1.0);
	const ov = new DataView(one.buffer);
	assert.equal(ov.getBigUint64(0, true), 0x8000000000000000n);
	assert.equal(ov.getUint16(8, true), 0x3FFF);
});

test('x87 constants and transcendentals: FLDPI, FSIN, FCOS, FSINCOS, FPTAN, FPATAN, FSQRT, FYL2X, F2XM1, FYL2XP1', () => {
	const fpu = new X87MmxUnit();
	assert.equal(fpu.cw, X87_CW_RESET);
	assert.equal(fpu.tw, X87_TW_RESET);

	// FLDPI -> ST(0) = pi
	fpu.execX87(0xD9, 0xEB);
	assert.ok(Math.abs(fpu.getSt(0) - Math.PI) < 1e-15);

	// Divide by 6 to test sin(pi/6) = 0.5, cos(pi/6) = sqrt(3)/2
	const mem = makeMem();
	mem.view.setFloat64(0, 6.0, true);
	fpu.execX87(0xDC, modrmMem(6), { mem: mem.at(0) }); // FDIV m64fp
	// Duplicate ST(0) via FLD ST(0)
	fpu.execX87(0xD9, 0xC0);
	fpu.execX87(0xD9, 0xFE); // FSIN
	assert.ok(Math.abs(fpu.getSt(0) - 0.5) < 1e-15);
	fpu.pop();

	// FCOS on pi/6
	fpu.execX87(0xD9, 0xC0);
	fpu.execX87(0xD9, 0xFF); // FCOS
	assert.ok(Math.abs(fpu.getSt(0) - Math.sqrt(3) / 2) < 1e-15);
	fpu.pop();

	// FSINCOS on pi/6 -> ST(0)=cos, ST(1)=sin
	fpu.execX87(0xD9, 0xFB);
	assert.ok(Math.abs(fpu.getSt(0) - Math.sqrt(3) / 2) < 1e-15);
	assert.ok(Math.abs(fpu.getSt(1) - 0.5) < 1e-15);
	fpu.pop();
	fpu.pop();

	// FSQRT(2)
	fpu.push(2.0);
	fpu.execX87(0xD9, 0xFA);
	assert.ok(Math.abs(fpu.getSt(0) - Math.SQRT2) < 1e-15);
	fpu.pop();

	// FYL2X: y=3, x=8 -> 3 * log2(8) = 9
	fpu.push(3.0);
	fpu.push(8.0);
	fpu.execX87(0xD9, 0xF1);
	assert.ok(Math.abs(fpu.getSt(0) - 9.0) < 1e-15);
	fpu.pop();

	// FYL2XP1: y=2, x=3 -> 2 * log2(4) = 4
	fpu.push(2.0);
	fpu.push(3.0);
	fpu.execX87(0xD9, 0xF9);
	assert.ok(Math.abs(fpu.getSt(0) - 4.0) < 1e-15);
	fpu.pop();

	// F2XM1: 2^0.5 - 1
	fpu.push(0.5);
	fpu.execX87(0xD9, 0xF0);
	assert.ok(Math.abs(fpu.getSt(0) - (Math.SQRT2 - 1)) < 1e-15);
	fpu.pop();

	// FPTAN(pi/4) -> ST(0)=1, ST(1)=tan(pi/4)=1
	fpu.push(Math.PI / 4);
	fpu.execX87(0xD9, 0xF2);
	assert.equal(fpu.getSt(0), 1.0);
	assert.ok(Math.abs(fpu.getSt(1) - 1.0) < 1e-15);
	// FPATAN(1, 1) -> pi/4
	fpu.execX87(0xD9, 0xF3);
	assert.ok(Math.abs(fpu.getSt(0) - Math.PI / 4) < 1e-15);
	fpu.pop();

	// Remaining constants: FLD1, FLDZ, FLDL2E, FLDL2T, FLDLG2, FLDLN2
	fpu.execX87(0xD9, 0xE8); assert.equal(fpu.pop(), 1.0);
	fpu.execX87(0xD9, 0xEE); assert.equal(fpu.pop(), 0.0);
	fpu.execX87(0xD9, 0xEA); assert.ok(Math.abs(fpu.pop() - Math.LOG2E) < 1e-15);
	fpu.execX87(0xD9, 0xE9); assert.ok(Math.abs(fpu.pop() - Math.log2(10)) < 1e-15);
	fpu.execX87(0xD9, 0xEC); assert.ok(Math.abs(fpu.pop() - Math.log10(2)) < 1e-15);
	fpu.execX87(0xD9, 0xED); assert.ok(Math.abs(fpu.pop() - Math.LN2) < 1e-15);
});

test('x87 FCOMI/FCOMIP/FUCOMI/FUCOMIP and FCMOVcc', () => {
	const fpu = new X87MmxUnit();

	// ST(1) = 10, ST(0) = 5 -> ST(0) < ST(1): cf=1, zf=0, pf=0
	fpu.push(10);
	fpu.push(5);
	let res = fpu.execX87(0xDB, modrmReg(6, 1)); // FCOMI ST(0), ST(1)
	assert.deepEqual(res.flags, { zf: false, pf: false, cf: true });

	// FCMOVB ST(0), ST(1) with CF=1 should copy 10 into ST(0)
	fpu.execX87(0xDA, modrmReg(0, 1), { eflags: EFLAGS_CF });
	assert.equal(fpu.getSt(0), 10);

	// Now ST(0) === ST(1) -> FCOMI: zf=1, pf=0, cf=0
	res = fpu.execX87(0xDB, modrmReg(6, 1));
	assert.deepEqual(res.flags, { zf: true, pf: false, cf: false });

	// Push 20 -> ST(0)=20, ST(1)=10 -> FCOMIP: zf=0, pf=0, cf=0 and pops 20
	fpu.push(20);
	res = fpu.execX87(0xDF, modrmReg(6, 1)); // FCOMIP ST(0), ST(1)
	assert.deepEqual(res.flags, { zf: false, pf: false, cf: false });
	assert.equal(fpu.getSt(0), 10);

	// FCMOVNE when ZF=0 should move, when ZF=1 should not
	fpu.push(99);
	fpu.execX87(0xDB, modrmReg(1, 1), { eflags: EFLAGS_ZF }); // ZF=1 -> no move
	assert.equal(fpu.getSt(0), 99);
	fpu.execX87(0xDB, modrmReg(1, 1), { eflags: 0 }); // ZF=0 -> move ST(1)=10
	assert.equal(fpu.getSt(0), 10);

	// Unordered NaN: FUCOMI does not set IE, returns zf=pf=cf=true
	fpu.fnclex();
	fpu.push(NaN);
	res = fpu.execX87(0xDB, modrmReg(5, 1)); // FUCOMI ST(0), ST(1)
	assert.deepEqual(res.flags, { zf: true, pf: true, cf: true });
	assert.equal(fpu.sw & X87_SW_IE, 0);

	// FCMOVU with PF=1 copies ST(1)=10 over NaN
	fpu.execX87(0xDA, modrmReg(3, 1), { eflags: EFLAGS_PF });
	assert.equal(fpu.getSt(0), 10);

	// Ordered FCOMI with NaN sets IE
	fpu.push(NaN);
	res = fpu.execX87(0xDB, modrmReg(6, 1));
	assert.deepEqual(res.flags, { zf: true, pf: true, cf: true });
	assert.notEqual(fpu.sw & X87_SW_IE, 0);
});

test('x87 FISTTP (SSE3 truncating) vs FISTP (CW rounding) for m16/m32/m64', () => {
	const fpu = new X87MmxUnit();
	const mem = makeMem();

	// Set CW rounding mode to round-up (+Inf, RC=2 -> bits 10..11 = 0x0800)
	fpu.cw = (X87_CW_RESET & ~0x0C00) | 0x0800;

	// FISTP m32int of 2.1 with RC=ceil -> 3
	fpu.push(2.1);
	fpu.execX87(0xDB, modrmMem(3), { mem: mem.at(0) });
	assert.equal(mem.view.getInt32(0, true), 3);

	// FISTTP m32int of 2.9 with RC=ceil -> MUST truncate to 2
	fpu.push(2.9);
	fpu.execX87(0xDB, modrmMem(1), { mem: mem.at(0) });
	assert.equal(mem.view.getInt32(0, true), 2);

	// FISTTP m16int of -7.9 -> truncates toward zero to -7
	fpu.push(-7.9);
	fpu.execX87(0xDF, modrmMem(1), { mem: mem.at(8) });
	assert.equal(mem.view.getInt16(8, true), -7);

	// FISTTP m64int of -123456789012.75 -> -123456789012n
	fpu.push(-123456789012.75);
	fpu.execX87(0xDD, modrmMem(1), { mem: mem.at(16) });
	assert.equal(mem.view.getBigInt64(16, true), -123456789012n);

	// FILD m64int reads it back
	fpu.execX87(0xDF, modrmMem(5), { mem: mem.at(16) });
	assert.equal(fpu.pop(), -123456789012);
});

test('x87 FBLD / FBSTP 80-bit packed BCD', () => {
	const fpu = new X87MmxUnit();
	const mem = makeMem();

	// Positive 12-digit integer
	fpu.push(123456789012);
	fpu.execX87(0xDF, modrmMem(6), { mem: mem.at(0) }); // FBSTP
	assert.equal(mem.buf[0], 0x12);
	assert.equal(mem.buf[1], 0x90);
	assert.equal(mem.buf[2], 0x78);
	assert.equal(mem.buf[3], 0x56);
	assert.equal(mem.buf[4], 0x34);
	assert.equal(mem.buf[5], 0x12);
	assert.equal(mem.buf[9], 0x00);

	fpu.execX87(0xDF, modrmMem(4), { mem: mem.at(0) }); // FBLD
	assert.equal(fpu.pop(), 123456789012);

	// Negative integer with rounding (CW nearest even: -9876.6 -> -9877)
	fpu.push(-9876.6);
	fpu.execX87(0xDF, modrmMem(6), { mem: mem.at(16) });
	assert.equal(mem.buf[16], 0x77);
	assert.equal(mem.buf[17], 0x98);
	assert.equal(mem.buf[25], 0x80);

	fpu.execX87(0xDF, modrmMem(4), { mem: mem.at(16) });
	assert.equal(fpu.pop(), -9877);

	// Negative zero preserves sign bit 0x80
	const negZero = new Uint8Array(10);
	assert.equal(writeBcd80(-0, X87_CW_RESET, negZero), true);
	assert.equal(negZero[9], 0x80);
	assert.ok(Object.is(readBcd80(negZero), -0));

	// Out of range sets IE and writes packed BCD indefinite (00..00 C0 FF FF)
	fpu.fnclex();
	fpu.push(1e20);
	fpu.execX87(0xDF, modrmMem(6), { mem: mem.at(32) });
	assert.notEqual(fpu.sw & X87_SW_IE, 0);
	assert.equal(mem.buf[39], 0xC0);
	assert.equal(mem.buf[40], 0xFF);
	assert.equal(mem.buf[41], 0xFF);
});

test('x87 arithmetic, FPREM/FPREM1, FXTRACT, FSCALE, FXAM, and FNSAVE/FRSTOR', () => {
	const fpu = new X87MmxUnit();
	const mem = makeMem();

	// 0xDC / 0xDE register reversed SUB/DIV:
	// Push 10 (ST(1)), push 3 (ST(0))
	fpu.push(10);
	fpu.push(3);
	// 0xDE E9 = FSUBP ST(1), ST(0) => ST(1) = ST(1) - ST(0) = 7, pop
	fpu.execX87(0xDE, 0xE9);
	assert.equal(fpu.pop(), 7);

	// Push 10 (ST(1)), push 3 (ST(0))
	fpu.push(10);
	fpu.push(3);
	// 0xDE E1 = FSUBRP ST(1), ST(0) => ST(1) = ST(0) - ST(1) = -7, pop
	fpu.execX87(0xDE, 0xE1);
	assert.equal(fpu.pop(), -7);

	// FPREM vs FPREM1 on 5.5 / 2.0:
	// FPREM: trunc(2.75)=2, rem = 1.5
	fpu.push(2.0);
	fpu.push(5.5);
	fpu.execX87(0xD9, 0xF8);
	assert.equal(fpu.getSt(0), 1.5);
	fpu.pop();
	// FPREM1: nearest-even(2.75)=3, rem = -0.5
	fpu.push(5.5);
	fpu.execX87(0xD9, 0xF5);
	assert.equal(fpu.getSt(0), -0.5);
	fpu.pop();
	fpu.pop();

	// FXTRACT(12.0) -> ST(1)=3 (exponent), ST(0)=1.5 (significand)
	fpu.push(12.0);
	fpu.execX87(0xD9, 0xF4);
	assert.equal(fpu.getSt(0), 1.5);
	assert.equal(fpu.getSt(1), 3.0);
	// FSCALE -> 1.5 * 2^3 = 12.0
	fpu.execX87(0xD9, 0xFD);
	assert.equal(fpu.getSt(0), 12.0);
	fpu.pop();
	fpu.pop();

	// FXAM on -Infinity -> C3=0, C2=1, C1=1, C0=1
	fpu.push(-Infinity);
	fpu.execX87(0xD9, 0xE5);
	assert.equal(fpu.sw & (X87_SW_C3 | X87_SW_C2 | X87_SW_C1 | X87_SW_C0), X87_SW_C2 | X87_SW_C1 | X87_SW_C0);
	fpu.pop();

	// FNSAVE + FRSTOR round-trip (32-bit protected mode, 108 bytes)
	fpu.fninit();
	fpu.push(42.5);
	fpu.push(-1.25);
	fpu.execX87(0xDD, modrmMem(6), { mem: mem.at(0), is32Bit: true, isProtected: true }); // FNSAVE
	// FNSAVE reinitializes the FPU
	assert.equal(fpu.tw, X87_TW_RESET);
	assert.equal(fpu.top, 0);

	// FRSTOR restores stack and tags
	fpu.execX87(0xDD, modrmMem(4), { mem: mem.at(0), is32Bit: true, isProtected: true });
	assert.equal(fpu.getSt(0), -1.25);
	assert.equal(fpu.getSt(1), 42.5);

	// FNSTSW AX (0xDF 0xE0)
	const swRes = fpu.execX87(0xDF, 0xE0);
	assert.equal(swRes.ax, fpu.getStatusWord());
});

test('MMX PADDSW, PMADDWD, PSHUFW, PMOVMSKB, shifts, pack/unpack, and EMMS', () => {
	const u = new X87MmxUnit();

	// PADDSW (0F ED): signed 16-bit saturating add
	u.mmI16[0] = 30000; u.mmI16[1] = -30000; u.mmI16[2] = 100; u.mmI16[3] = -50;
	u.mmI16[4] = 10000; u.mmI16[5] = -10000; u.mmI16[6] = 200; u.mmI16[7] = 50;
	u.execMmx(0xED, modrmReg(0, 1)); // PADDSW MM0, MM1
	assert.equal(u.mmI16[0], 32767);
	assert.equal(u.mmI16[1], -32768);
	assert.equal(u.mmI16[2], 300);
	assert.equal(u.mmI16[3], 0);
	// Executing MMX marks x87 tag word all-valid (0x0000)
	assert.equal(u.tw, 0x0000);

	// PMADDWD (0F F5): [2, 3, -4, 5] * [10, 20, 30, 40] -> [20+60=80, -120+200=80]
	u.mmI16[8] = 2; u.mmI16[9] = 3; u.mmI16[10] = -4; u.mmI16[11] = 5; // MM2
	u.mmI16[12] = 10; u.mmI16[13] = 20; u.mmI16[14] = 30; u.mmI16[15] = 40; // MM3
	u.execMmx(0xF5, modrmReg(2, 3)); // PMADDWD MM2, MM3
	assert.equal(u.mmI32[4], 80);
	assert.equal(u.mmI32[5], 80);

	// PSHUFW (0F 70): reverse 4 words of MM3 [10, 20, 30, 40] -> [40, 30, 20, 10] with imm8 = 0x1B (00 01 10 11)
	u.execMmx(0x70, modrmReg(4, 3), { imm8: 0x1B }); // PSHUFW MM4, MM3, 0x1B
	assert.deepEqual([u.mmU16[16], u.mmU16[17], u.mmU16[18], u.mmU16[19]], [40, 30, 20, 10]);

	// PMOVMSKB (0F D7): sign bits of 8 bytes in MM5
	u.mmU8.set([0x80, 0x01, 0xFF, 0x7F, 0x81, 0x00, 0x90, 0x02], 5 * 8);
	const maskRes = u.execMmx(0xD7, modrmReg(0, 5));
	// Bits 0, 2, 4, 6 set -> 0b01010101 = 0x55
	assert.equal(maskRes.gpr32, 0x55);

	// PEXTRW / PINSRW
	u.execMmx(0xC4, modrmReg(6, 0), { gpr32: 0xBEEF, imm8: 2 }); // PINSRW MM6, 0xBEEF, 2
	const ext = u.execMmx(0xC5, modrmReg(0, 6), { imm8: 2 });     // PEXTRW r32, MM6, 2
	assert.equal(ext.gpr32, 0xBEEF);

	// PSADBW (0F F6)
	u.mmU8.set([10, 20, 30, 40, 50, 60, 70, 80], 0);
	u.mmU8.set([12, 18, 35, 35, 50, 60, 70, 79], 8);
	u.execMmx(0xF6, modrmReg(0, 1)); // |2|+|2|+|5|+|5|+0+0+0+|1| = 15
	assert.equal(u.mmU64[0], 15n);

	// PACKUSWB (0F 67): pack 8 signed words from MM0 and MM1 into 8 unsigned bytes
	u.mmI16[0] = -10; u.mmI16[1] = 0; u.mmI16[2] = 128; u.mmI16[3] = 500;
	u.mmI16[4] = 255; u.mmI16[5] = -1; u.mmI16[6] = 42; u.mmI16[7] = 1000;
	u.execMmx(0x67, modrmReg(0, 1));
	assert.deepEqual(Array.from(u.mmU8.subarray(0, 8)), [0, 0, 128, 255, 255, 0, 42, 255]);

	// Immediate shift PSRAW MM0, 4 (0F 71 /4)
	u.mmI16[0] = -16; u.mmI16[1] = 32; u.mmI16[2] = -1; u.mmI16[3] = 0x7FFF;
	u.execMmx(0x71, modrmReg(4, 0), { imm8: 4 });
	assert.deepEqual([u.mmI16[0], u.mmI16[1], u.mmI16[2], u.mmI16[3]], [-1, 2, -1, 0x07FF]);

	// EMMS (0F 77) resets tag word to 0xFFFF
	u.execMmx(0x77);
	assert.equal(u.tw, X87_TW_RESET);
});

test('MMX MOVD/MOVQ memory, logic, comparisons, min/max, avg, unpack', () => {
	const u = new X87MmxUnit();
	const mem = makeMem();

	// MOVD MM0, r32 (zero-extends to 64-bit)
	u.mmU64[0] = 0xFFFFFFFFFFFFFFFFn;
	u.execMmx(0x6E, modrmReg(0, 0), { gpr32: 0x12345678 });
	assert.equal(u.mmU64[0], 0x0000000012345678n);

	// MOVD r32, MM0
	assert.equal(u.execMmx(0x7E, modrmReg(0, 0)).gpr32, 0x12345678);

	// MOVQ mem64, MM0 & MOVQ MM1, mem64
	u.mmU64[0] = 0x0123456789ABCDEFn;
	u.execMmx(0x7F, modrmMem(0), { mem: mem.at(0) });
	u.execMmx(0x6F, modrmMem(1), { mem: mem.at(0) });
	assert.equal(u.mmU64[1], 0x0123456789ABCDEFn);

	// PXOR MM1, MM1 -> 0
	u.execMmx(0xEF, modrmReg(1, 1));
	assert.equal(u.mmU64[1], 0n);

	// PCMPEQB / PCMPGTB
	u.mmI8.set([1, -2, 3, -4, 5, 6, 7, 8], 0);
	u.mmI8.set([1, -5, 4, -4, 0, 6, 9, 8], 8);
	u.execMmx(0x64, modrmReg(0, 1)); // PCMPGTB MM0, MM1: -2>-5, 5>0
	assert.deepEqual(Array.from(u.mmU8.subarray(0, 8)), [0, 0xFF, 0, 0, 0xFF, 0, 0, 0]);

	// PAVGB / PMINUB / PMAXUB
	u.mmU8.set([10, 200, 0, 255, 50, 50, 1, 2], 0);
	u.mmU8.set([20, 100, 1, 255, 51, 50, 3, 4], 8);
	u.execMmx(0xE0, modrmReg(0, 1)); // PAVGB
	assert.deepEqual(Array.from(u.mmU8.subarray(0, 8)), [15, 150, 1, 255, 51, 50, 2, 3]);

	// PUNPCKLBW
	u.mmU8.set([1, 2, 3, 4, 5, 6, 7, 8], 0);
	u.mmU8.set([10, 20, 30, 40, 50, 60, 70, 80], 8);
	u.execMmx(0x60, modrmReg(0, 1));
	assert.deepEqual(Array.from(u.mmU8.subarray(0, 8)), [1, 10, 2, 20, 3, 30, 4, 40]);
});

const { Cpu16 } = await import('./cpu16.ts');
const { DosMemory } = await import('./memory.ts');

test('Cpu16 executes x87 0xD8..0xDF math, 64-bit MMX PACKUSWB/PUNPCKHBW, and FXSAVE/FXRSTOR', () => {
	const mem = new DosMemory({ memoryMb: 2 });
	const cpu = new Cpu16(mem);
	cpu.reset();
	cpu.jit.enabled = false;
	// 16-bit real mode at 0000:1000, data at 0000:2000
	cpu.cs = 0;
	cpu.ds = 0;
	cpu.es = 0;
	cpu.ss = 0;
	cpu.eip = 0x1000;
	cpu.esp = 0x3000;

	// Store float64 operands at 0x2000 (4195835.0) and 0x2008 (3145727.0)
	// Exact Pentium FDIV errata test sequence used by NT/ReactOS KiIsNpxErrataPresent:
	//   FNINIT
	//   FLD qword [0x2000]   (DD 06 00 20)
	//   FDIV qword [0x2008]  (DC 36 08 20)
	//   FMUL qword [0x2008]  (DC 0E 08 20)
	//   FLD qword [0x2000]   (DD 06 00 20)
	//   FSUBRP st(1), st(0)  (DE E1)
	//   FISTP dword [0x2010] (DB 1E 10 20)
	const f64 = new ArrayBuffer(16);
	const dv = new DataView(f64);
	dv.setFloat64(0, 4195835.0, true);
	dv.setFloat64(8, 3145727.0, true);
	const fBytes = new Uint8Array(f64);
	for (let i = 0; i < 16; i++) mem.write8(0x2000 + i, fBytes[i]);
	mem.write32(0x2010, 0xDEADBEEF);

	// Also test 64-bit MMX PACKUSWB (0F 67 C1) and PUNPCKHBW (0F 68 D3)
	// Load MM0 = [10, 20, 30, 40] (4 x i16) from 0x2020, MM1 = [50, 60, 70, 80] from 0x2028
	const w0 = [10, 20, 30, 40];
	const w1 = [50, 60, 70, 80];
	for (let i = 0; i < 4; i++) {
		mem.write16(0x2020 + i * 2, w0[i]);
		mem.write16(0x2028 + i * 2, w1[i]);
	}
	// Load MM2 = [1,2,3,4,5,6,7,8] from 0x2030, MM3 = [11,12,13,14,15,16,17,18] from 0x2038
	for (let i = 0; i < 8; i++) {
		mem.write8(0x2030 + i, i + 1);
		mem.write8(0x2038 + i, i + 11);
	}

	const code = [
		0xDB, 0xE3,                         // FNINIT
		0xDD, 0x06, 0x00, 0x20,             // FLD qword [0x2000]
		0xDC, 0x36, 0x08, 0x20,             // FDIV qword [0x2008]
		0xDC, 0x0E, 0x08, 0x20,             // FMUL qword [0x2008]
		0xDD, 0x06, 0x00, 0x20,             // FLD qword [0x2000]
		0xDE, 0xE1,                         // FSUBRP st(1), st(0)
		0xDB, 0x1E, 0x10, 0x20,             // FISTP dword [0x2010]
		0xDD, 0x06, 0x00, 0x20,             // FLD qword [0x2000] (leave 4195835.0 on ST0)
		0x0F, 0xAE, 0x06, 0x00, 0x21,       // FXSAVE [0x2100] (16-byte aligned)
		0xDB, 0xE3,                         // FNINIT (wipe ST0)
		0x0F, 0xAE, 0x0E, 0x00, 0x21,       // FXRSTOR [0x2100] (restore ST0)
		0xDB, 0x1E, 0x14, 0x20,             // FISTP dword [0x2014] (must be 4195835)
		0x0F, 0x6F, 0x06, 0x20, 0x20,       // MOVQ mm0, [0x2020]
		0x0F, 0x6F, 0x0E, 0x28, 0x20,       // MOVQ mm1, [0x2028]
		0x0F, 0x67, 0xC1,                   // PACKUSWB mm0, mm1
		0x0F, 0x7F, 0x06, 0x40, 0x20,       // MOVQ [0x2040], mm0
		0x0F, 0x6F, 0x16, 0x30, 0x20,       // MOVQ mm2, [0x2030]
		0x0F, 0x6F, 0x1E, 0x38, 0x20,       // MOVQ mm3, [0x2038]
		0x0F, 0x68, 0xD3,                   // PUNPCKHBW mm2, mm3
		0x0F, 0x7F, 0x16, 0x48, 0x20,       // MOVQ [0x2048], mm2
		0x0F, 0x77,                         // EMMS
		0xF4,                               // HLT
	];
	for (let i = 0; i < code.length; i++) mem.write8(0x1000 + i, code[i]);

	for (let i = 0; i < 40 && !cpu.halted; i++) cpu.step();
	assert.equal(cpu.halted, true);

	// KiIsNpxErrataPresent result: (4195835 / 3145727) * 3145727 - 4195835 == 0
	assert.equal(mem.read32(0x2010), 0);
	// FXSAVE/FXRSTOR preserved ST0 == 4195835
	assert.equal(mem.read32(0x2014), 4195835);
	// 64-bit MMX PACKUSWB must pack mm1 into bytes 4..7 (not zeroed by 128-bit SSE2)
	const packed = [];
	for (let i = 0; i < 8; i++) packed.push(mem.read8(0x2040 + i));
	assert.deepEqual(packed, [10, 20, 30, 40, 50, 60, 70, 80]);
	// 64-bit MMX PUNPCKHBW must interleave bytes 4..7 of mm2 and mm3
	const unpacked = [];
	for (let i = 0; i < 8; i++) unpacked.push(mem.read8(0x2048 + i));
	assert.deepEqual(unpacked, [5, 15, 6, 16, 7, 17, 8, 18]);
});

test('Cpu16 XSAVE/XRSTOR syncs live x87 and SSE state across Windows 7 KiTrap07 FFREE+FILD+XRSTOR sequence', () => {
	const mem = new DosMemory({ memoryMb: 2 });
	const cpu = new Cpu16(mem);
	cpu.reset();
	cpu.jit.enabled = false;
	cpu.cs = 0;
	cpu.ds = 0;
	cpu.es = 0;
	cpu.ss = 0;
	cpu.eip = 0x1000;
	cpu.esp = 0x3000;
	// Enable CR4.OSXSAVE (bit 18) and XCR0 = x87 | SSE | AVX (0x7)
	cpu.mmu.setCr4(cpu.mmu.cr4 | (1 << 18));
	cpu.xsaveState.xcr0 = 7n;

	// Put 800 and 600 at 0x2000 and 0x2004, and 1.25f at 0x2008, 1e7f at 0x200C
	mem.write32(0x2000, 800);
	mem.write32(0x2004, 600);
	const fbuf = new ArrayBuffer(8);
	const fdv = new DataView(fbuf);
	fdv.setFloat32(0, 1.25, true);
	fdv.setFloat32(4, 1e7, true);
	const fb = new Uint8Array(fbuf);
	for (let i = 0; i < 8; i++) mem.write8(0x2008 + i, fb[i]);

	// Pre-populate live XMM0 and x87 ST0, then XSAVE to 64-byte aligned 0x2400
	cpu.simd.setXmmU32(0, 0, 0x11223344);
	cpu.simd.setXmmU32(0, 1, 0x55667788);
	cpu.simd.setXmmU32(0, 2, 0x99AABBCC);
	cpu.simd.setXmmU32(0, 3, 0xDDEEFF00);
	cpu.eax = 7;
	cpu.edx = 0;

	// Save clean empty x87 + XMM0 state to 0x2400 via XSAVE, then run 10 iterations of
	// Windows 7 nt!KiTrap07 (FFREE ST(7); FILD dword [0x2400]; XRSTOR [0x2400]) to prove
	// XRSTOR restores x87 TW=0xFFFF and TOP=0 instead of leaking tags into stack overflow.
	const code = [
		0xDB, 0xE3,                         // FNINIT
		0x0F, 0xAE, 0x26, 0x00, 0x24,       // XSAVE [0x2400]
		// Clobber XMM0 via XRSTOR later; here clobber x87 with FFREE ST(7) + FILD + XRSTOR
		0xDD, 0xC7,                         // FFREE ST(7)
		0xDB, 0x06, 0x00, 0x24,             // FILD dword [0x2400]
		0x0F, 0xAE, 0x2E, 0x00, 0x24,       // XRSTOR [0x2400]
		// AUTHUI.dll+0x1abbd aspect-ratio comparison:
		0xDB, 0x06, 0x00, 0x20,             // FILD dword [0x2000] (800)
		0xDA, 0x36, 0x04, 0x20,             // FIDIV dword [0x2004] (600) -> 1.3333333
		0xD8, 0x26, 0x08, 0x20,             // FSUB dword [0x2008] (1.25) -> 0.0833333
		0xD9, 0x06, 0x0C, 0x20,             // FLD dword [0x200C] (1e7) -> ST0=1e7, ST1=0.0833333
		0xDE, 0xD9,                         // FCOMPP (1e7 > 0.0833333 -> C3=0, C2=0, C0=0)
		0xDF, 0xE0,                         // FNSTSW AX
		0xF4,                               // HLT
	];
	for (let i = 0; i < code.length; i++) mem.write8(0x1000 + i, code[i]);

	// Step FNINIT + XSAVE first
	cpu.step();
	cpu.step();
	// Clobber live XMM0 before XRSTOR
	cpu.simd.setXmmU32(0, 0, 0xDEADBEEF);
	cpu.simd.setXmmU32(0, 1, 0xDEADBEEF);
	// Run the rest (FFREE + FILD + XRSTOR + AUTHUI sequence + HLT)
	for (let i = 0; i < 30 && !cpu.halted; i++) cpu.step();
	assert.equal(cpu.halted, true);

	// XRSTOR must have restored XMM0
	assert.equal(cpu.simd.getXmmU32(0, 0), 0x11223344);
	assert.equal(cpu.simd.getXmmU32(0, 1), 0x55667788);
	assert.equal(cpu.simd.getXmmU32(0, 2), 0x99AABBCC);
	assert.equal(cpu.simd.getXmmU32(0, 3), 0xDDEEFF00);
	// x87 stack must be clean (TW = 0xFFFF, TOP = 0) and FCOMPP must report 1e7 > 0.0833333 (AH & 0x41 === 0)
	assert.equal(cpu.x87.tw, X87_TW_RESET);
	assert.equal(cpu.x87.top, 0);
	assert.equal(((cpu.ax >>> 8) & 0x41), 0);
});

// known answers from the exact rounding rules (precision and rounding control, C1 as the
// round-up indicator, stack faults, unmasked exceptions)
test('x87 exception flags, C1 and precision control on arithmetic', () => {
	const fpu = new X87MmxUnit();
	const mem = makeMem();
	const flags = () => fpu.getStatusWord() & 0x3F;
	const c1 = () => (fpu.getStatusWord() & X87_SW_C1) !== 0;
	mem.view.setFloat64(0, 0.2, true);

	// 0.1 + 0.2 needs 54 bits: exact at 64-bit precision, rounded up at 53
	fpu.cw = 0x37F;
	fpu.push(0.1);
	fpu.execX87(0xDC, modrmMem(0), { mem: mem.at(0) });
	assert.equal(flags(), 0);
	assert.equal(c1(), false);
	fpu.fninit();
	fpu.cw = 0x27F;
	fpu.push(0.1);
	fpu.execX87(0xDC, modrmMem(0), { mem: mem.at(0) });
	assert.equal(flags(), 0x20);
	assert.equal(c1(), true);
	assert.equal(fpu.getSt(0), 0.30000000000000004);

	// 1 / 3 at 64 bits: AAAA...AAAA with a tail above one half rounds up; toward zero it does not
	fpu.fninit();
	fpu.push(3);
	fpu.push(1);
	fpu.execX87(0xD8, modrmReg(6, 1));
	assert.equal(flags(), 0x20);
	assert.equal(c1(), true);
	fpu.fninit();
	fpu.cw = 0xF7F;
	fpu.push(3);
	fpu.push(1);
	fpu.execX87(0xD8, modrmReg(6, 1));
	assert.equal(flags(), 0x20);
	assert.equal(c1(), false);

	// single precision control rounds 1/3 to 24 bits
	fpu.fninit();
	fpu.cw = 0x07F;
	fpu.push(3);
	fpu.push(1);
	fpu.execX87(0xD8, modrmReg(6, 1));
	assert.equal(fpu.getSt(0), Math.fround(1 / 3));

	// zero divide and invalid
	fpu.fninit();
	fpu.push(0);
	fpu.push(1);
	fpu.execX87(0xD8, modrmReg(6, 1));
	assert.equal(flags(), X87_SW_ZE);
	assert.equal(fpu.getSt(0), Infinity);
	fpu.fninit();
	fpu.push(-1);
	fpu.execX87(0xD9, 0xFA);
	assert.equal(flags(), X87_SW_IE);
	const ext = fpu.stBytes80(0);
	assert.deepEqual(Array.from(ext), [0, 0, 0, 0, 0, 0, 0, 0xC0, 0xFF, 0xFF]);

	// an unmasked zero divide leaves the destination, sets ES and B
	fpu.fninit();
	fpu.cw = 0x37B;
	fpu.push(0);
	fpu.push(1);
	fpu.execX87(0xD8, modrmReg(6, 1));
	assert.equal(fpu.getStatusWord() & 0x8084, 0x8084);
	assert.equal(fpu.getSt(0), 1);
});

test('x87 stack faults, FLDCW reserved bits and compares', () => {
	const fpu = new X87MmxUnit();
	const mem = makeMem();
	// FADD ST(0), ST(1) on an empty stack: IE and SF, C1 clear, indefinite in ST(0)
	fpu.execX87(0xD8, modrmReg(0, 1));
	assert.equal(fpu.getStatusWord() & 0x2FF, 0x41);
	assert.equal(fpu.getTag(fpu.physIndex(0)), 2);
	// FLD1 onto a full stack: IE, SF and C1
	fpu.fninit();
	for (let i = 0; i < 8; i++) fpu.push(i);
	fpu.execX87(0xD9, 0xE8);
	assert.equal(fpu.getStatusWord() & 0x2FF, 0x241);
	// FLDCW keeps bit 6 set and masks bits 13..15
	fpu.fninit();
	mem.view.setUint16(0, 0xFFFF, true);
	fpu.execX87(0xD9, modrmMem(5), { mem: mem.at(0) });
	assert.equal(fpu.cw, 0x1F7F);
	mem.view.setUint16(0, 0x0000, true);
	fpu.execX87(0xD9, modrmMem(5), { mem: mem.at(0) });
	assert.equal(fpu.cw, 0x0040);
	// FCOM signals invalid on a quiet NaN, FUCOM does not
	fpu.fninit();
	fpu.push(NaN);
	fpu.push(1);
	fpu.execX87(0xD8, modrmReg(2, 1));
	assert.equal(fpu.getStatusWord() & (X87_SW_C3 | X87_SW_C2 | X87_SW_C0 | 0x3F), X87_SW_C3 | X87_SW_C2 | X87_SW_C0 | X87_SW_IE);
	fpu.fnclex();
	fpu.execX87(0xDD, modrmReg(4, 1));
	assert.equal(fpu.getStatusWord() & 0x3F, 0);
});

test('x87 stores: FST m32 underflow, FISTP out of range, FLD/FSTP m80 keeps 64-bit significands', () => {
	const fpu = new X87MmxUnit();
	const mem = makeMem();
	// 1e-40 is below the single normal range and not a single: UE and PE
	fpu.push(1e-40);
	fpu.execX87(0xD9, modrmMem(2), { mem: mem.at(0) });
	assert.equal(fpu.getStatusWord() & 0x3F, 0x30);
	assert.equal(mem.view.getFloat32(0, true), Math.fround(1e-40));
	// FISTP m16 of 40000: IE, the integer indefinite, popped
	fpu.fninit();
	fpu.push(40000);
	fpu.execX87(0xDF, modrmMem(3), { mem: mem.at(0) });
	assert.equal(fpu.getStatusWord() & 0x3F, X87_SW_IE);
	assert.equal(mem.view.getUint16(0, true), 0x8000);
	assert.equal(fpu.top, 0);
	// with IE unmasked nothing is stored and nothing popped
	fpu.fninit();
	fpu.cw = 0x37E;
	mem.view.setUint16(0, 0x1234, true);
	fpu.push(40000);
	fpu.execX87(0xDF, modrmMem(3), { mem: mem.at(0) });
	assert.equal(mem.view.getUint16(0, true), 0x1234);
	assert.equal(fpu.top, 7);
	assert.equal(fpu.getStatusWord() & 0x8081, 0x8081);
	// FIST rounds with RC and reports C1 when it rounded up: 2.5 to nearest even is 2, up is 3
	fpu.fninit();
	fpu.push(2.5);
	fpu.execX87(0xDB, modrmMem(2), { mem: mem.at(0) });
	assert.equal(mem.view.getInt32(0, true), 2);
	assert.equal(fpu.getStatusWord() & (0x3F | X87_SW_C1), 0x20);
	fpu.cw = 0xB7F;
	fpu.execX87(0xDB, modrmMem(2), { mem: mem.at(0) });
	assert.equal(mem.view.getInt32(0, true), 3);
	assert.equal(fpu.getStatusWord() & X87_SW_C1, X87_SW_C1);
	// an 80-bit value with a full 64-bit significand survives FLD m80 / FSTP m80
	fpu.fninit();
	const img = [0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF, 0xFF, 0x3F];
	mem.buf.set(img, 16);
	fpu.execX87(0xDB, modrmMem(5), { mem: mem.at(16) });
	fpu.execX87(0xDB, modrmMem(7), { mem: mem.at(32) });
	assert.deepEqual(Array.from(mem.buf.subarray(32, 42)), img);
});
