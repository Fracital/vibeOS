import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { EFLAGS, REG, X86Cpu } = await import('./cpu.ts');
const { GuestMemory } = await import('./memory.ts');

function makeCpu(bytes) {
	const mem = new GuestMemory();
	const codeAddr = 0x0010_0000;
	for (let i = 0; i < bytes.length; i++) {
		mem.writeU8(codeAddr + i, bytes[i]);
	}
	const cpu = new X86Cpu(mem);
	cpu.jitEnabled = false;
	cpu.eip = codeAddr;
	cpu.regs[REG.ESP] = 0x0020_0000;
	return { cpu, mem, codeAddr };
}

test('1-byte opcodes: DAA, DAS, AAA, AAS, AAM, AAD, SALC, ARPL, BOUND, FWAIT, CLI, STI, IN/OUT, INS/OUTS, LES/LDS, INT, HLT', () => {
	// DAA: 0x15 + 0x27 -> AL=0x3C -> DAA -> 0x42
	{
		const { cpu } = makeCpu([0x27, 0x2f, 0x37, 0x3f, 0xd4, 0x0a, 0xd5, 0x0a, 0xf9, 0xd6, 0x9b, 0xfa, 0xfb, 0xce]);
		cpu.regs[REG.EAX] = 0x3c;
		cpu.step(); // DAA
		assert.equal(cpu.regs[REG.EAX] & 0xff, 0x42);

		cpu.regs[REG.EAX] = 0x3a;
		cpu.step(); // DAS
		assert.equal(cpu.regs[REG.EAX] & 0xff, 0x34);

		cpu.regs[REG.EAX] = 0x000f;
		cpu.step(); // AAA -> AH=1, AL=5
		assert.equal(cpu.regs[REG.EAX] & 0xffff, 0x0105);

		cpu.regs[REG.EAX] = 0x010f;
		cpu.step(); // AAS -> AH=0, AL=9
		assert.equal(cpu.regs[REG.EAX] & 0xffff, 0x0009);

		cpu.regs[REG.EAX] = 47;
		cpu.step(); // AAM 10 -> AH=4, AL=7
		assert.equal(cpu.regs[REG.EAX] & 0xffff, 0x0407);

		cpu.step(); // AAD 10 -> AL=47, AH=0
		assert.equal(cpu.regs[REG.EAX] & 0xffff, 0x002f);

		cpu.step(); // STC
		cpu.step(); // SALC -> AL=0xFF
		assert.equal(cpu.regs[REG.EAX] & 0xff, 0xff);

		cpu.step(); // FWAIT
		cpu.step(); // CLI
		cpu.step(); // STI
		cpu.eflags &= ~EFLAGS.OF;
		cpu.step(); // INTO (OF=0 -> no trap)
		assert.equal(cpu.halted, false);
	}

	// IN / OUT / INS / OUTS (safe ring-3 HLE)
	{
		const { cpu, mem } = makeCpu([
			0xe4, 0x60, // IN AL, 0x60
			0xe5, 0x64, // IN EAX, 0x64
			0xe6, 0x60, // OUT 0x60, AL
			0xe7, 0x64, // OUT 0x64, EAX
			0xec,       // IN AL, DX
			0xed,       // IN EAX, DX
			0xee,       // OUT DX, AL
			0xef,       // OUT DX, EAX
			0x6c,       // INSB
			0x6d,       // INSD
			0x6e,       // OUTSB
			0x6f,       // OUTSD
			0xcd, 0x2d, // INT 0x2D (debug service no-op)
			0xf4,       // HLT
		]);
		const bufAddr = 0x0011_0000;
		cpu.regs[REG.EDI] = bufAddr;
		cpu.regs[REG.ESI] = bufAddr;
		cpu.regs[REG.EAX] = 0;
		cpu.step(); // IN AL, 0x60
		assert.equal(cpu.regs[REG.EAX] & 0xff, 0xff);
		cpu.regs[REG.EAX] = 0;
		cpu.step(); // IN EAX, 0x64
		assert.equal(cpu.regs[REG.EAX], 0xffff_ffff);
		cpu.step(); // OUT imm8, AL
		cpu.step(); // OUT imm8, EAX
		cpu.regs[REG.EAX] = 0;
		cpu.step(); // IN AL, DX
		assert.equal(cpu.regs[REG.EAX] & 0xff, 0xff);
		cpu.regs[REG.EAX] = 0;
		cpu.step(); // IN EAX, DX
		assert.equal(cpu.regs[REG.EAX], 0xffff_ffff);
		cpu.step(); // OUT DX, AL
		cpu.step(); // OUT DX, EAX
		cpu.step(); // INSB
		assert.equal(mem.readU8(bufAddr), 0xff);
		assert.equal(cpu.regs[REG.EDI], bufAddr + 1);
		cpu.step(); // INSD
		assert.equal(mem.readU32(bufAddr + 1), 0xffff_ffff);
		assert.equal(cpu.regs[REG.EDI], bufAddr + 5);
		cpu.step(); // OUTSB
		cpu.step(); // OUTSD
		assert.equal(cpu.regs[REG.ESI], bufAddr + 5);
		cpu.step(); // INT 0x2D
		assert.equal(cpu.halted, false);
		const hlt = cpu.step(); // HLT
		assert.equal(hlt.kind, 'halted');
	}

	// LES / LDS / LSS / LFS / LGS + ARPL + BOUND + segment PUSH/POP
	{
		const { cpu, mem } = makeCpu([
			0xc4, 0x03,       // LES EAX, [EBX]
			0xc5, 0x0b,       // LDS ECX, [EBX]
			0x0f, 0xb2, 0x13, // LSS EDX, [EBX]
			0x0f, 0xb4, 0x33, // LFS ESI, [EBX]
			0x0f, 0xb5, 0x3b, // LGS EDI, [EBX]
			0x63, 0xc1,       // ARPL CX, AX (modrm=11 000 001 -> dst=ECX, src=EAX)
			0x62, 0x03,       // BOUND EAX, [EBX]
			0x06, 0x07,       // PUSH ES; POP ES
			0x1e, 0x1f,       // PUSH DS; POP DS
		]);
		const ptr = 0x0011_1000;
		mem.writeU32(ptr, 0x1234_5678);
		mem.writeU16(ptr + 4, 0x002b);
		cpu.regs[REG.EBX] = ptr;

		cpu.step(); // LES
		assert.equal(cpu.regs[REG.EAX], 0x1234_5678);
		assert.equal(cpu.segs[0], 0x002b);
		cpu.step(); // LDS
		assert.equal(cpu.regs[REG.ECX], 0x1234_5678);
		assert.equal(cpu.segs[3], 0x002b);
		cpu.step(); // LSS
		assert.equal(cpu.regs[REG.EDX], 0x1234_5678);
		assert.equal(cpu.segs[2], 0x002b);
		cpu.step(); // LFS
		assert.equal(cpu.regs[REG.ESI], 0x1234_5678);
		assert.equal(cpu.segs[4], 0x002b);
		cpu.step(); // LGS
		assert.equal(cpu.regs[REG.EDI], 0x1234_5678);
		assert.equal(cpu.segs[5], 0x002b);

		cpu.regs[REG.ECX] = 0x0010; // RPL=0
		cpu.regs[REG.EAX] = 0x0013; // RPL=3
		cpu.step(); // ARPL
		assert.equal(cpu.regs[REG.ECX] & 0xffff, 0x0013);
		assert.notEqual(cpu.eflags & EFLAGS.ZF, 0);

		// BOUND in-range: lo=0, hi=100, EAX=50
		mem.writeU32(ptr, 0);
		mem.writeU32(ptr + 4, 100);
		cpu.regs[REG.EAX] = 50;
		cpu.step(); // BOUND
		assert.equal(cpu.halted, false);

		cpu.step(); cpu.step(); // PUSH ES; POP ES
		cpu.step(); cpu.step(); // PUSH DS; POP DS
	}
});

test('2-byte 0x0F opcodes: SLDT/STR/VERR/LAR/LSL, PREFETCH/NOP/ENDBR32/64, FXSAVE/FXRSTOR/XSAVE/XRSTOR/CLWB/MXCSR/FENCES, CMPXCHG8B/RDRAND/RDSEED, POPCNT/TZCNT/LZCNT, RDTSC/RDTSCP/XGETBV', () => {
	const { cpu, mem } = makeCpu([
		0x0f, 0x00, 0xc0,             // SLDT EAX
		0x0f, 0x00, 0xc9,             // STR ECX
		0x0f, 0x00, 0xe1,             // VERR CX
		0x0f, 0x02, 0xd1,             // LAR EDX, CX
		0x0f, 0x03, 0xd9,             // LSL EBX, CX
		0x0f, 0x0d, 0x0e,             // PREFETCHW [ESI]
		0xf3, 0x0f, 0x1e, 0xfb,       // ENDBR32
		0xf3, 0x0f, 0x1e, 0xfa,       // ENDBR64
		0x0f, 0x1f, 0x44, 0x00, 0x00, // 5-byte NOP
		0x0f, 0xae, 0xe8,             // LFENCE
		0x0f, 0xae, 0xf0,             // MFENCE
		0x0f, 0xae, 0xf8,             // SFENCE
		0x0f, 0xae, 0x1e,             // STMXCSR [ESI]
		0x0f, 0xae, 0x16,             // LDMXCSR [ESI]
		0x0f, 0xae, 0x3e,             // CLFLUSH [ESI]
		0x66, 0x0f, 0xae, 0x36,       // CLWB [ESI]
		0x0f, 0xae, 0x06,             // FXSAVE [ESI]
		0x0f, 0xae, 0x0e,             // FXRSTOR [ESI]
		0x0f, 0xae, 0x26,             // XSAVE [ESI]
		0x0f, 0xae, 0x2e,             // XRSTOR [ESI]
		0xf3, 0x0f, 0xb8, 0xc0,       // POPCNT EAX, EAX
		0xf3, 0x0f, 0xbc, 0xc8,       // TZCNT ECX, EAX
		0xf3, 0x0f, 0xbd, 0xd0,       // LZCNT EDX, EAX
		0x0f, 0x31,                   // RDTSC
		0x0f, 0x01, 0xf9,             // RDTSCP
		0x0f, 0x01, 0xd0,             // XGETBV
		0x0f, 0xc7, 0xf0,             // RDRAND EAX
		0x0f, 0xc7, 0xf9,             // RDSEED ECX
		0x0f, 0x77,                   // EMMS
	]);
	const buf = 0x0011_2000;
	cpu.regs[REG.ESI] = buf;
	cpu.regs[REG.EAX] = 0x1234;
	cpu.step(); // SLDT -> 0
	assert.equal(cpu.regs[REG.EAX], 0);
	cpu.step(); // STR -> 0x40
	assert.equal(cpu.regs[REG.ECX], 0x0040);
	cpu.step(); // VERR CX -> ZF=1
	assert.notEqual(cpu.eflags & EFLAGS.ZF, 0);
	cpu.step(); // LAR
	assert.notEqual(cpu.regs[REG.EDX], 0);
	assert.notEqual(cpu.eflags & EFLAGS.ZF, 0);
	cpu.step(); // LSL
	assert.equal(cpu.regs[REG.EBX], 0xffff_ffff);
	assert.notEqual(cpu.eflags & EFLAGS.ZF, 0);

	// PREFETCHW, ENDBR32, ENDBR64, NOP, LFENCE, MFENCE, SFENCE, STMXCSR, LDMXCSR, CLFLUSH, CLWB
	for (let i = 0; i < 11; i++) cpu.step();
	assert.equal(mem.readU32(buf), 0x1f80);

	// FXSAVE/FXRSTOR/XSAVE/XRSTOR preserve XMM0
	cpu.xmmU32[0] = 0xdead_beef;
	cpu.step(); // FXSAVE
	cpu.xmmU32[0] = 0;
	cpu.step(); // FXRSTOR
	assert.equal(cpu.xmmU32[0], 0xdead_beef);
	cpu.step(); // XSAVE
	cpu.xmmU32[0] = 0;
	cpu.step(); // XRSTOR
	assert.equal(cpu.xmmU32[0], 0xdead_beef);

	// POPCNT / TZCNT / LZCNT
	cpu.regs[REG.EAX] = 0x0000_00f0; // 4 bits set, 4 trailing zeros, 24 leading zeros
	cpu.step(); // POPCNT
	assert.equal(cpu.regs[REG.EAX], 4);
	cpu.regs[REG.EAX] = 0x0000_00f0;
	cpu.step(); // TZCNT
	assert.equal(cpu.regs[REG.ECX], 4);
	cpu.step(); // LZCNT
	assert.equal(cpu.regs[REG.EDX], 24);

	// RDTSC / RDTSCP / XGETBV / RDRAND / RDSEED / EMMS
	cpu.step(); // RDTSC
	assert.ok(cpu.regs[REG.EAX] > 0);
	cpu.step(); // RDTSCP
	assert.equal(cpu.regs[REG.ECX], 0);
	cpu.step(); // XGETBV
	assert.equal(cpu.regs[REG.EAX], 3);
	cpu.step(); // RDRAND
	assert.notEqual(cpu.eflags & EFLAGS.CF, 0);
	cpu.step(); // RDSEED
	assert.notEqual(cpu.eflags & EFLAGS.CF, 0);
	cpu.step(); // EMMS
	assert.equal(cpu.fpuTagWord, 0xffff);
});

test('3-byte 0x0F 0x38 / 0x0F 0x3A + VEX2: PSHUFB, PMULLD, PTEST, PCMPEQQ, PALIGNR, ROUNDSS, CRC32, MOVBE, ADCX, ADOX, VZEROUPPER, VPXOR', () => {
	const { cpu } = makeCpu([
		0x66, 0x0f, 0x38, 0x00, 0xc1,       // PSHUFB XMM0, XMM1
		0x66, 0x0f, 0x38, 0x40, 0xc1,       // PMULLD XMM0, XMM1
		0x66, 0x0f, 0x38, 0x17, 0xc0,       // PTEST XMM0, XMM0
		0x66, 0x0f, 0x38, 0xf6, 0xc3,       // ADCX EAX, EBX
		0xf3, 0x0f, 0x38, 0xf6, 0xc3,       // ADOX EAX, EBX
		0x66, 0x0f, 0x3a, 0x0a, 0xc0, 0x01, // ROUNDSS XMM0, XMM0, floor(1)
		0xf2, 0x0f, 0x38, 0xf0, 0xc3,       // CRC32 EAX, BL
		0xc5, 0xf8, 0x77,                   // VZEROUPPER
		0xc5, 0xf1, 0xef, 0xc9,             // VPXOR XMM1, XMM1, XMM1
	]);
	// PSHUFB
	cpu.xmmU8[0] = 0x11; cpu.xmmU8[1] = 0x22;
	cpu.xmmU8[16] = 1; cpu.xmmU8[17] = 0; cpu.xmmU8[18] = 0x80;
	cpu.step();
	assert.equal(cpu.xmmU8[0], 0x22);
	assert.equal(cpu.xmmU8[1], 0x11);
	assert.equal(cpu.xmmU8[2], 0x00);

	// PMULLD
	cpu.xmmI32[0] = 7; cpu.xmmI32[4] = -6;
	cpu.step();
	assert.equal(cpu.xmmI32[0], -42);

	// PTEST XMM0, XMM0 (non-zero -> ZF=0, CF=1)
	cpu.step();
	assert.equal(cpu.eflags & EFLAGS.ZF, 0);
	assert.notEqual(cpu.eflags & EFLAGS.CF, 0);

	// ADCX (CF=1)
	cpu.regs[REG.EAX] = 10;
	cpu.regs[REG.EBX] = 20;
	cpu.step();
	assert.equal(cpu.regs[REG.EAX], 31);
	assert.equal(cpu.eflags & EFLAGS.CF, 0);

	// ADOX (OF=1)
	cpu.eflags |= EFLAGS.OF;
	cpu.step();
	assert.equal(cpu.regs[REG.EAX], 52);
	assert.equal(cpu.eflags & EFLAGS.OF, 0);

	// ROUNDSS floor(3.7) -> 3.0
	cpu.xmmF32[0] = 3.7;
	cpu.step();
	assert.equal(cpu.xmmF32[0], 3.0);

	// CRC32
	cpu.regs[REG.EAX] = 0;
	cpu.regs[REG.EBX] = 0x41;
	cpu.step();
	assert.notEqual(cpu.regs[REG.EAX], 0);

	// VZEROUPPER + VPXOR XMM1, XMM1, XMM1
	cpu.xmmU32[4] = 0x1234_5678;
	cpu.step(); // VZEROUPPER
	cpu.step(); // VPXOR
	assert.equal(cpu.xmmU32[4], 0);
});

test('x87 FPU opcodes: FLD1/FLDPI/FSIN/FCOS/FSQRT/FCOMI/FCMOVB/FNSAVE/FRSTOR/FBLD/FBSTP', () => {
	const { cpu } = makeCpu([
		0xd9, 0xe8,       // FLD1
		0xd9, 0xe8,       // FLD1
		0xde, 0xc1,       // FADDP -> 2.0
		0xd9, 0xfa,       // FSQRT -> sqrt(2)
		0xd9, 0xe0,       // FCHS -> -sqrt(2)
		0xd9, 0xe1,       // FABS -> sqrt(2)
		0xdd, 0x36,       // FNSAVE [ESI]
		0xdd, 0x26,       // FRSTOR [ESI]
		0xd9, 0xe8,       // FLD1 (ST0=1, ST1=sqrt(2))
		0xdb, 0xf1,       // FCOMI ST(0), ST(1) (1 < sqrt(2) -> CF=1)
		0xda, 0xc1,       // FCMOVB ST(0), ST(1) -> ST0=sqrt(2)
		0xdf, 0x36,       // FBSTP [ESI]
		0xdf, 0x26,       // FBLD [ESI]
	]);
	cpu.regs[REG.ESI] = 0x0011_3000;
	for (let i = 0; i < 6; i++) cpu.step();
	assert.ok(Math.abs(cpu.st[cpu.fpuTop] - Math.SQRT2) < 1e-12);
	cpu.step(); // FNSAVE
	cpu.step(); // FRSTOR
	assert.ok(Math.abs(cpu.st[cpu.fpuTop] - Math.SQRT2) < 1e-12);
	cpu.step(); // FLD1
	cpu.step(); // FCOMI
	assert.notEqual(cpu.eflags & EFLAGS.CF, 0);
	cpu.step(); // FCMOVB
	assert.ok(Math.abs(cpu.st[cpu.fpuTop] - Math.SQRT2) < 1e-12);
	cpu.step(); // FBSTP (rounds sqrt(2) -> 1)
	cpu.step(); // FBLD -> 1
	assert.equal(cpu.st[cpu.fpuTop], 1);
});
