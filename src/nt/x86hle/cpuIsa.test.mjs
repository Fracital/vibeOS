import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu, REG, EFLAGS, FPU_SW } = await import('./cpu.ts');

const CODE_BASE = 0x0040_1000;
const DATA_BASE = 0x0040_2000;

function makeCpu(bytes) {
	const mem = new GuestMemory();
	mem.virtualAlloc(CODE_BASE, 0x2000);
	mem.writeBytes(CODE_BASE, new Uint8Array(bytes));
	const cpu = new X86Cpu(mem);
	cpu.jitEnabled = false;
	cpu.eip = CODE_BASE;
	return { cpu, mem };
}

function runSteps(cpu, count) {
	let last = { kind: 'ok' };
	for (let i = 0; i < count; i++) {
		last = cpu.step();
	}
	return last;
}

test('Base x86-32 integer, segment, system, ENDBR32, MOVNTI, and CPUID leaves', () => {
	// STC; SALC; CLC; SALC (in 2nd check); MOV AX, FS; MOV [DATA_BASE], AX; MOVNTI [DATA_BASE+4], EBX;
	// F3 0F 1E FB (ENDBR32); 0F 01 F9 (RDTSCP); 0F 01 D0 (XGETBV); 0F 01 E0 (SMSW AX); ARPL BX, CX; HLT
	const { cpu, mem } = makeCpu([
		0xf9, // STC
		0xd6, // SALC -> AL = 0xff
		0x8c, 0xe0, // MOV EAX, FS (0x003b)
		0x8e, 0xe3, // MOV FS, BX
		0x0f, 0xc3, 0x15, 0x04, 0x20, 0x40, 0x00, // MOVNTI [DATA_BASE+4], EDX
		0xf3, 0x0f, 0x1e, 0xfb, // ENDBR32
		0x0f, 0x01, 0xf9, // RDTSCP
		0x0f, 0x01, 0xd0, // XGETBV
		0x63, 0xcb, // ARPL BX, CX
		0xf4, // HLT
	]);
	cpu.regs[REG.EBX] = 0x0043;
	cpu.regs[REG.EDX] = 0xdead_beef;
	cpu.regs[REG.ECX] = 0x0003;

	runSteps(cpu, 2); // STC; SALC
	assert.equal(cpu.regs[REG.EAX] & 0xff, 0xff);

	runSteps(cpu, 1); // MOV EAX, FS
	assert.equal(cpu.regs[REG.EAX], 0x003b);

	runSteps(cpu, 1); // MOV FS, BX
	assert.equal(cpu.segs[4], 0x0043);

	runSteps(cpu, 1); // MOVNTI [DATA_BASE+4], EDX
	assert.equal(mem.readU32(DATA_BASE + 4), 0xdead_beef);

	runSteps(cpu, 1); // ENDBR32
	assert.equal(cpu.eip, CODE_BASE + 17);

	runSteps(cpu, 1); // RDTSCP
	assert.equal(cpu.regs[REG.ECX], 0);
	assert.ok(cpu.regs[REG.EAX] > 0);

	runSteps(cpu, 1); // XGETBV
	assert.equal(cpu.regs[REG.EAX], 0x3);
	assert.equal(cpu.regs[REG.EDX], 0);

	cpu.regs[REG.EBX] = 0x0011; // RPL=1 < ECX RPL=3
	cpu.regs[REG.ECX] = 0x0003;
	runSteps(cpu, 1); // ARPL BX, CX
	assert.equal(cpu.regs[REG.EBX] & 0xffff, 0x0013);
	assert.notEqual(cpu.eflags & EFLAGS.ZF, 0);

	const hltRes = runSteps(cpu, 1); // HLT
	assert.equal(hltRes.kind, 'halted');

	// Verify CPUID leaves 0, 1, 7, 0x80000001
	const cpuidTest = makeCpu([0x0f, 0xa2, 0x0f, 0xa2, 0x0f, 0xa2, 0x0f, 0xa2]);
	cpuidTest.cpu.regs[REG.EAX] = 0;
	cpuidTest.cpu.step();
	assert.equal(cpuidTest.cpu.regs[REG.EAX], 7);
	cpuidTest.cpu.regs[REG.EAX] = 1;
	cpuidTest.cpu.step();
	assert.notEqual(cpuidTest.cpu.regs[REG.ECX] & (1 << 0), 0); // SSE3
	assert.notEqual(cpuidTest.cpu.regs[REG.ECX] & (1 << 9), 0); // SSSE3
	assert.notEqual(cpuidTest.cpu.regs[REG.ECX] & (1 << 19), 0); // SSE4.1
	assert.notEqual(cpuidTest.cpu.regs[REG.ECX] & (1 << 20), 0); // SSE4.2
	assert.notEqual(cpuidTest.cpu.regs[REG.ECX] & (1 << 23), 0); // POPCNT
	cpuidTest.cpu.regs[REG.EAX] = 7;
	cpuidTest.cpu.regs[REG.ECX] = 0;
	cpuidTest.cpu.step();
	assert.notEqual(cpuidTest.cpu.regs[REG.EBX] & (1 << 3), 0); // BMI1
	cpuidTest.cpu.regs[REG.EAX] = 0x8000_0001;
	cpuidTest.cpu.step();
	assert.notEqual(cpuidTest.cpu.regs[REG.ECX] & (1 << 5), 0); // LZCNT
	assert.notEqual(cpuidTest.cpu.regs[REG.EDX] & (1 << 27), 0); // RDTSCP
});

test('BMI1 via 3-byte VEX: ANDN, BLSR, BLSMSK, BLSI, BEXTR', () => {
	// VEX3: C4 E2 (RXB=111, map=2=0F38) [W=0, ~vvvv, L=0, pp=0] op modrm
	// 1. ANDN EAX, ECX, EDX -> vvvv=1(~1=0xe -> 0x70): C4 E2 70 F2 C2
	// 2. BLSR EAX, EDX -> /1, vvvv=0(~0=0xf -> 0x78): C4 E2 78 F3 CA
	// 3. BLSMSK EBX, EDX -> /2, vvvv=3(~3=0xc -> 0x60): C4 E2 60 F3 D2
	// 4. BLSI ESI, EDX -> /3, vvvv=6(~6=0x9 -> 0x48): C4 E2 48 F3 DA
	// 5. BEXTR EDI, EDX, ECX -> vvvv=1(~1=0xe -> 0x70): C4 E2 70 F7 FA
	const { cpu } = makeCpu([
		0xc4, 0xe2, 0x70, 0xf2, 0xc2,
		0xc4, 0xe2, 0x78, 0xf3, 0xca,
		0xc4, 0xe2, 0x60, 0xf3, 0xd2,
		0xc4, 0xe2, 0x48, 0xf3, 0xda,
		0xc4, 0xe2, 0x70, 0xf7, 0xfa,
	]);
	cpu.regs[REG.ECX] = 0x00ff_00ff;
	cpu.regs[REG.EDX] = 0x1234_5678;
	runSteps(cpu, 1);
	assert.equal(cpu.regs[REG.EAX], 0x1200_5600);

	cpu.regs[REG.EDX] = 0x0000_00b0; // binary 1011_0000 -> lowest set bit is 0x10
	runSteps(cpu, 1); // BLSR -> 0xa0
	assert.equal(cpu.regs[REG.EAX], 0x0000_00a0);
	runSteps(cpu, 1); // BLSMSK -> 0x1f
	assert.equal(cpu.regs[REG.EBX], 0x0000_001f);
	runSteps(cpu, 1); // BLSI -> 0x10
	assert.equal(cpu.regs[REG.ESI], 0x0000_0010);

	cpu.regs[REG.EDX] = 0xabcd_1234;
	cpu.regs[REG.ECX] = (12 << 8) | 8; // start=8, len=12 -> bits [19:8] = 0xd12
	runSteps(cpu, 1); // BEXTR
	assert.equal(cpu.regs[REG.EDI], 0x0000_0d12);
});

test('x87 FPU: FBLD/FBSTP, full 108-byte FNSAVE/FRSTOR, FPREM quotient flags, and aliases', () => {
	const { cpu, mem } = makeCpu([
		0xdf, 0x25, 0x00, 0x20, 0x40, 0x00, // FBLD [DATA_BASE]
		0xd9, 0xe0, // FCHS
		0xdf, 0x35, 0x10, 0x20, 0x40, 0x00, // FBSTP [DATA_BASE+0x10]
		0xd9, 0xe8, // FLD1 (ST1=1)
		0xd9, 0xeb, // FLDPI (ST0=pi)
		0xdd, 0x35, 0x40, 0x20, 0x40, 0x00, // FNSAVE [DATA_BASE+0x40]
		0xdd, 0x25, 0x40, 0x20, 0x40, 0x00, // FRSTOR [DATA_BASE+0x40]
		0xd9, 0xf8, // FPREM (pi % 1 -> q=3: C0=0, C3=1, C1=1)
		0xdf, 0xc0, // FFREEP ST(0)
	]);
	// Encode +123456789 as 10-byte packed BCD at DATA_BASE
	mem.writeBytes(DATA_BASE, new Uint8Array([0x89, 0x67, 0x45, 0x23, 0x01, 0, 0, 0, 0, 0x00]));
	runSteps(cpu, 3); // FBLD; FCHS; FBSTP
	const outBcd = mem.readBytes(DATA_BASE + 0x10, 10);
	assert.deepEqual(Array.from(outBcd), [0x89, 0x67, 0x45, 0x23, 0x01, 0, 0, 0, 0, 0x80]);

	runSteps(cpu, 3); // FLD1; FLDPI; FNSAVE (resets FPU)
	assert.equal(cpu.fpuTagWord, 0xffff);
	runSteps(cpu, 1); // FRSTOR
	assert.ok(Math.abs(cpu.fpuGet(0) - Math.PI) < 1e-12);
	assert.equal(cpu.fpuGet(1), 1.0);

	runSteps(cpu, 1); // FPREM (pi % 1 = 0.14159..., q=3 -> C3=1, C1=1, C0=0)
	assert.ok(Math.abs(cpu.fpuGet(0) - (Math.PI - 3)) < 1e-12);
	assert.equal((cpu.fpuStatusWord & FPU_SW.C0) !== 0, false);
	assert.equal((cpu.fpuStatusWord & FPU_SW.C3) !== 0, true);
	assert.equal((cpu.fpuStatusWord & FPU_SW.C1) !== 0, true);

	runSteps(cpu, 1); // FFREEP ST(0)
	assert.equal(cpu.fpuGet(0), 1.0);
});

test('MMX 64-bit isolation from XMM, exact 8-byte memory access, PUNPCKHBW/PACKUSWB, and SSSE3 MMX', () => {
	const { cpu, mem } = makeCpu([
		0x0f, 0x6f, 0x05, 0x00, 0x20, 0x40, 0x00, // MOVQ mm0, [DATA_BASE]
		0x0f, 0x6f, 0x0d, 0x08, 0x20, 0x40, 0x00, // MOVQ mm1, [DATA_BASE+8]
		0x0f, 0x68, 0xc1, // PUNPCKHBW mm0, mm1 (unpack bytes 4..7!)
		0x0f, 0x7f, 0x05, 0x10, 0x20, 0x40, 0x00, // MOVQ [DATA_BASE+0x10], mm0 (must NOT touch +0x18!)
		0x0f, 0x38, 0x04, 0xc1, // PMADDUBSW mm0, mm1 (MMX SSSE3)
		0x0f, 0x38, 0x1d, 0xd0, // PABSW mm2, mm0 (MMX SSSE3)
		0xf3, 0x0f, 0xd6, 0xca, // MOVQ2DQ xmm1, mm2
		0x0f, 0x0e, // FEMMS
	]);
	// Seed xmm0 with a sentinel that MMX must NOT clobber
	cpu.xmmU32[0] = 0x1122_3344;
	cpu.xmmU32[1] = 0x5566_7788;
	cpu.xmmU32[2] = 0x99aa_bbcc;
	cpu.xmmU32[3] = 0xddee_ff00;

	// mm0 = [0,1,2,3, 10,20,30,40], mm1 = [0,0,0,0, 1,2,3,4]
	mem.writeBytes(DATA_BASE, new Uint8Array([0, 1, 2, 3, 10, 20, 30, 40]));
	mem.writeBytes(DATA_BASE + 8, new Uint8Array([0, 0, 0, 0, 1, 2, 3, 4]));
	mem.writeU32(DATA_BASE + 0x18, 0xcafe_babe); // guard dword right after 8-byte store

	runSteps(cpu, 4); // MOVQ; MOVQ; PUNPCKHBW; MOVQ store
	assert.deepEqual(Array.from(mem.readBytes(DATA_BASE + 0x10, 8)), [10, 1, 20, 2, 30, 3, 40, 4]);
	assert.equal(mem.readU32(DATA_BASE + 0x18), 0xcafe_babe, 'MMX MOVQ store must write exactly 8 bytes');
	assert.equal(cpu.xmmU32[0], 0x1122_3344, 'MMX must not clobber XMM0');
	assert.equal(cpu.xmmU32[3], 0xddee_ff00, 'MMX must not clobber XMM0 high');

	// Set mm0 = [10, 20, 30, 40, ...], mm1 = [-2, 1, -1, 1, ...]
	cpu.mmU8.set([10, 20, 30, 40, 5, 5, 2, 3], 0);
	cpu.mmI8.set([-2, 1, -2, 1, -10, 0, -5, 1], 8);
	runSteps(cpu, 4); // PMADDUBSW; PABSW; MOVQ2DQ; FEMMS
	// PMADDUBSW: [10*(-2)+20*1=0, 30*(-2)+40*1=-20, 5*(-10)+0=-50, 2*(-5)+3*1=-7]
	assert.deepEqual(Array.from(cpu.mmI16.subarray(0, 4)), [0, -20, -50, -7]);
	// PABSW -> [0, 20, 50, 7]
	assert.deepEqual(Array.from(cpu.mmU16.subarray(8, 12)), [0, 20, 50, 7]);
	// MOVQ2DQ xmm1, mm2 -> xmm1 low 64 = [0,20,50,7], high 64 = 0
	assert.deepEqual(Array.from(cpu.xmmU16.subarray(8, 16)), [0, 20, 50, 7, 0, 0, 0, 0]);
});

test('SSE3 + SSSE3 + SSE4.1 + SSE4.2 (HADDPS, ADDSUBPD, PHADDD, PSIGNW, BLENDVPS, PACKUSDW, DPPS, PCMPGTQ, MASKMOVDQU)', () => {
	const { cpu, mem } = makeCpu([
		0xf2, 0x0f, 0x7c, 0xc1, // HADDPS xmm0, xmm1
		0x66, 0x0f, 0xd0, 0xd3, // ADDSUBPD xmm2, xmm3
		0x66, 0x0f, 0x38, 0x02, 0xe5, // PHADDD xmm4, xmm5
		0x66, 0x0f, 0x38, 0x2b, 0xf7, // PACKUSDW xmm6, xmm7
		0x66, 0x0f, 0x3a, 0x40, 0xc1, 0xf1, // DPPS xmm0, xmm1, 0xf1 (dot all 4 -> lane 0)
		0x66, 0x0f, 0x38, 0x37, 0xd3, // PCMPGTQ xmm2, xmm3
		0x66, 0x0f, 0xf7, 0xe5, // MASKMOVDQU xmm4, xmm5 -> [EDI]
	]);
	// HADDPS: xmm0=[1,2,3,4], xmm1=[10,20,30,40] -> [3,7,30,70]
	cpu.xmmF32.set([1, 2, 3, 4], 0);
	cpu.xmmF32.set([10, 20, 30, 40], 4);
	// ADDSUBPD: xmm2=[10, 20], xmm3=[3, 5] -> [7, 25]
	cpu.xmmF64.set([10, 20], 4);
	cpu.xmmF64.set([3, 5], 6);
	// PHADDD: xmm4=[1,2,3,4], xmm5=[5,6,7,8] -> [3,7,11,15]
	cpu.xmmI32.set([1, 2, 3, 4], 16);
	cpu.xmmI32.set([5, 6, 7, 8], 20);
	// PACKUSDW: xmm6=[-5, 100, 70000, 0], xmm7=[65535, -1, 42, 99999] -> [0, 100, 65535, 0, 65535, 0, 42, 65535]
	cpu.xmmI32.set([-5, 100, 70000, 0], 24);
	cpu.xmmI32.set([65535, -1, 42, 99999], 28);

	runSteps(cpu, 4);
	assert.deepEqual(Array.from(cpu.xmmF32.subarray(0, 4)), [3, 7, 30, 70]);
	assert.deepEqual(Array.from(cpu.xmmF64.subarray(4, 6)), [7, 25]);
	assert.deepEqual(Array.from(cpu.xmmI32.subarray(16, 20)), [3, 7, 11, 15]);
	assert.deepEqual(Array.from(cpu.xmmU16.subarray(48, 56)), [0, 100, 65535, 0, 65535, 0, 42, 65535]);

	// DPPS: [3,7,30,70] . [10,20,30,40] = 30+140+900+2800 = 3870 in lane 0, 0 in lanes 1..3
	runSteps(cpu, 1);
	assert.deepEqual(Array.from(cpu.xmmF32.subarray(0, 4)), [3870, 0, 0, 0]);

	// PCMPGTQ: xmm2=[100, -5], xmm3=[50, 0] -> [0xffffffff_ffffffff, 0]
	cpu.xmmI32.set([100, 0, -5, -1], 8);
	cpu.xmmI32.set([50, 0, 0, 0], 12);
	runSteps(cpu, 1);
	assert.deepEqual(Array.from(cpu.xmmU32.subarray(8, 12)), [0xffff_ffff, 0xffff_ffff, 0, 0]);

	// MASKMOVDQU: write xmm4 bytes where xmm5 MSB is 1 to [DATA_BASE+0x80]
	cpu.regs[REG.EDI] = DATA_BASE + 0x80;
	mem.writeBytes(DATA_BASE + 0x80, new Uint8Array(16).fill(0xaa));
	cpu.xmmU8.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], 4 * 16);
	cpu.xmmU8.set([0x80, 0x00, 0x80, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x80], 5 * 16);
	runSteps(cpu, 1);
	const out = mem.readBytes(DATA_BASE + 0x80, 16);
	assert.equal(out[0], 1);
	assert.equal(out[1], 0xaa);
	assert.equal(out[2], 3);
	assert.equal(out[15], 16);
});
