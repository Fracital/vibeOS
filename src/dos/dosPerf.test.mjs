import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine, DosMemory, Cpu16 } = await import('./vibeDos.ts');

function setupFlatPmode(mem, cpu, enablePaging) {
	const writeDesc = (addr, access, gran) => {
		mem.write16(addr + 0, 0xFFFF);
		mem.write16(addr + 2, 0x0000);
		mem.write8(addr + 4, 0x00);
		mem.write8(addr + 5, access);
		mem.write8(addr + 6, gran);
		mem.write8(addr + 7, 0x00);
	};
	writeDesc(0x1008, 0x9A, 0xCF);
	writeDesc(0x1010, 0x92, 0xCF);

	cpu.gdtr = { base: 0x1000, limit: 0x17 };

	if (enablePaging) {
		const pdAddr = 0x10000;
		const pt0Addr = 0x11000;
		mem.write32(pdAddr + 0, pt0Addr | 0x03);
		mem.write32(pdAddr + 512 * 4, pt0Addr | 0x03); // 0x80000000 -> 0x00000000
		for (let i = 0; i < 1024; i++) {
			mem.write32(pt0Addr + i * 4, (i << 12) | 0x03);
		}
		cpu.cr3 = pdAddr;
		cpu.cr0 = 0x80000011; // PG | ET | PE
	} else {
		cpu.cr0 = 0x00000011; // ET | PE
	}

	const flatCode = {
		selector: 0x08, base: 0, limit: 0xFFFFFFFF,
		access: 0x9A, granularity: 0xCF, is32: true, dpl: 0, present: true, type: 0x0A,
	};
	const flatData = {
		selector: 0x10, base: 0, limit: 0xFFFFFFFF,
		access: 0x92, granularity: 0xCF, is32: true, dpl: 0, present: true, type: 0x02,
	};
	cpu.setSegmentCache(1, flatCode);
	cpu.setSegmentCache(3, flatData);
	cpu.setSegmentCache(0, flatData);
	cpu.setSegmentCache(2, flatData);
}

function assertCpuEqual(interp, jit, label) {
	for (let r = 0; r < 8; r++) {
		assert.equal(
			jit.regs[r] >>> 0,
			interp.regs[r] >>> 0,
			`${label}: reg[${r}] mismatch (jit=0x${(jit.regs[r] >>> 0).toString(16)} vs interp=0x${(interp.regs[r] >>> 0).toString(16)})`,
		);
	}
	assert.equal(
		jit.eip >>> 0,
		interp.eip >>> 0,
		`${label}: EIP mismatch (jit=0x${(jit.eip >>> 0).toString(16)} vs interp=0x${(interp.eip >>> 0).toString(16)})`,
	);
	assert.equal(
		jit.eflags >>> 0,
		interp.eflags >>> 0,
		`${label}: EFLAGS mismatch (jit=0x${(jit.eflags >>> 0).toString(16)} vs interp=0x${(interp.eflags >>> 0).toString(16)})`,
	);
}

test('1. Lockstep 32-bit Protected Mode WASM JIT vs Interpreter (ALU, LEA, shifts, MOVZX/SX, PUSH/POP, CALL/RET, Jcc)', () => {
	// Program at 0x20000, data at 0x30000, stack at 0x40000:
	//   MOV EAX, 0x7FFFFFFE     (B8 FE FF FF 7F)
	//   MOV EBX, 0x00030000     (BB 00 00 03 00)
	//   MOV ECX, 5              (B9 05 00 00 00)
	//   MOV EDX, 0x12345678     (BA 78 56 34 12)
	//   ADD EAX, 5              (05 05 00 00 00) -> sets OF, SF
	//   ADC EDX, EAX            (11 C2)
	//   SUB EDX, 0x10           (83 EA 10)
	//   SBB EAX, 1              (83 D8 01)
	//   INC EAX                 (40) -> preserves CF
	//   DEC EDX                 (4A) -> preserves CF
	//   LEA ESI, [EBX + ECX*4 + 8] (8D 74 8B 08)
	//   MOV [ESI], EDX          (89 16)
	//   SHL EDX, 3              (C1 E2 03)
	//   SHR EAX, 1              (D1 E8)
	//   SAR EAX, CL             (D3 F8)
	//   NOT EDX                 (F7 D2)
	//   NEG EDX                 (F7 DA)
	//   MOVZX EDI, byte [ESI]   (0F B6 3E)
	//   MOVSX EBP, word [ESI]   (0F BF 2E)
	//   PUSH EAX                (50)
	//   POP ECX                 (59)
	//   CALL +5 (subroutine)    (E8 05 00 00 00)
	//   TEST EAX, EAX           (85 C0)
	//   JNZ +1                  (75 01)
	//   NOP                     (90)
	//   HLT                     (F4)
	// subroutine:
	//   XOR EAX, 0x55AA55AA     (35 AA 55 AA 55)
	//   RET                     (C3)
	const code = [
		0xB8, 0xFE, 0xFF, 0xFF, 0x7F,
		0xBB, 0x00, 0x00, 0x03, 0x00,
		0xB9, 0x05, 0x00, 0x00, 0x00,
		0xBA, 0x78, 0x56, 0x34, 0x12,
		0x05, 0x05, 0x00, 0x00, 0x00,
		0x11, 0xC2,
		0x83, 0xEA, 0x10,
		0x83, 0xD8, 0x01,
		0x40,
		0x4A,
		0x8D, 0x74, 0x8B, 0x08,
		0x89, 0x16,
		0xC1, 0xE2, 0x03,
		0xD1, 0xE8,
		0xD3, 0xF8,
		0xF7, 0xD2,
		0xF7, 0xDA,
		0x0F, 0xB6, 0x3E,
		0x0F, 0xBF, 0x2E,
		0x50,
		0x59,
		0xE8, 0x06, 0x00, 0x00, 0x00,
		0x85, 0xC0,
		0x75, 0x01,
		0x90,
		0xF4,
		// subroutine:
		0x35, 0xAA, 0x55, 0xAA, 0x55,
		0xC3,
	];

	const memInterp = new DosMemory({ memoryMb: 4 });
	const cpuInterp = new Cpu16(memInterp);
	cpuInterp.jit.enabled = false;
	setupFlatPmode(memInterp, cpuInterp, false);

	const memJit = new DosMemory({ memoryMb: 4 });
	const cpuJit = new Cpu16(memJit);
	cpuJit.jit.enabled = true;
	cpuJit.jit.hotThreshold = 1;
	setupFlatPmode(memJit, cpuJit, false);

	for (let i = 0; i < code.length; i++) {
		memInterp.write8(0x20000 + i, code[i]);
		memJit.write8(0x20000 + i, code[i]);
	}

	cpuInterp.eip = 0x20000;
	cpuInterp.esp = 0x40000;
	cpuJit.eip = 0x20000;
	cpuJit.esp = 0x40000;

	const nInterp = cpuInterp.run(1000);
	const nJit = cpuJit.run(1000);

	assert.equal(nJit, nInterp, 'instruction count mismatch');
	assertCpuEqual(cpuInterp, cpuJit, '32-bit PM lockstep');
	assert.equal(memJit.read32(0x30000 + 5 * 4 + 8), memInterp.read32(0x30000 + 5 * 4 + 8));
	assert.ok(cpuJit.jit.stats.compiledBlocks >= 1, 'expected at least 1 compiled 32-bit block');
	assert.ok(cpuJit.jit.stats.jitInstructions > 0, 'expected JIT instructions executed');
});

test('2. Lockstep 32-bit Protected Mode + 2-level Paging (NTLDR-style high-half) self-loop and throughput', () => {
	// 32-bit paged loop at 0x80020000 (phys 0x20000), data at 0x80030000 (phys 0x30000):
	const code = [
		0xB9, 0x00, 0x50, 0x01, 0x00, // MOV ECX, 86016
		0xBB, 0x00, 0x00, 0x03, 0x80, // MOV EBX, 0x80030000
		// loop:
		0x03, 0x03,                   // ADD EAX, [EBX]
		0x31, 0xC2,                   // XOR EDX, EAX
		0x83, 0xC2, 0x07,             // ADD EDX, 7
		0x89, 0x13,                   // MOV [EBX], EDX
		0x49,                         // DEC ECX
		0x75, 0xF4,                   // JNZ loop
		0xF4,                         // HLT
	];

	const memInterp = new DosMemory({ memoryMb: 8 });
	const cpuInterp = new Cpu16(memInterp);
	cpuInterp.jit.enabled = false;
	setupFlatPmode(memInterp, cpuInterp, true);

	const memJit = new DosMemory({ memoryMb: 8 });
	const cpuJit = new Cpu16(memJit);
	cpuJit.jit.enabled = true;
	setupFlatPmode(memJit, cpuJit, true);

	for (let i = 0; i < code.length; i++) {
		memInterp.write8(0x20000 + i, code[i]);
		memJit.write8(0x20000 + i, code[i]);
	}
	memInterp.write32(0x30000, 0x12345678);
	memJit.write32(0x30000, 0x12345678);

	cpuInterp.eip = 0x80020000; cpuInterp.eax = 1; cpuInterp.edx = 2; cpuInterp.esp = 0x80040000;
	cpuJit.eip = 0x80020000; cpuJit.eax = 1; cpuJit.edx = 2; cpuJit.esp = 0x80040000;

	const nInterp = cpuInterp.run(2_000_000);
	const t0 = performance.now();
	const nJit = cpuJit.run(2_000_000);
	const dt = performance.now() - t0;
	const mips = (nJit / (dt / 1000)) / 1e6;

	assert.equal(nJit, nInterp, 'paged loop instruction count mismatch');
	assertCpuEqual(cpuInterp, cpuJit, '32-bit paged loop lockstep');
	assert.equal(memJit.read32(0x30000), memInterp.read32(0x30000));
	assert.ok(cpuJit.jit.stats.compiledBlocks >= 1, 'expected paged loop block compiled');
	if (process.env.VIBEOS_PERF_ASSERT === '1') {
		assert.ok(mips > 30, `expected >30 MIPS on 32-bit paged loop, got ${mips.toFixed(2)} MIPS`);
	}
});

test('3. Lockstep 16-bit Real Mode ALU+Mem and LOOP self-loops (preserving upper 16 bits of GPRs)', () => {
	// 16-bit Real Mode at 0000:1000:
	//   MOV CX, 20000    (B9 20 4E)
	//   MOV BX, 0x2000   (BB 00 20)
	// loop:
	//   ADD AX, [BX]     (03 07)
	//   XOR DX, AX       (31 C2)
	//   MOV [BX], DX     (89 17)
	//   LOOP loop        (E2 F8)
	//   HLT              (F4)
	const code = [
		0xB9, 0x20, 0x4E,
		0xBB, 0x00, 0x20,
		0x03, 0x07,
		0x31, 0xC2,
		0x89, 0x17,
		0xE2, 0xF8,
		0xF4,
	];

	const memInterp = new DosMemory({ memoryMb: 4 });
	const cpuInterp = new Cpu16(memInterp);
	cpuInterp.jit.enabled = false;

	const memJit = new DosMemory({ memoryMb: 4 });
	const cpuJit = new Cpu16(memJit);
	cpuJit.jit.enabled = true;

	for (let i = 0; i < code.length; i++) {
		memInterp.write8(0x1000 + i, code[i]);
		memJit.write8(0x1000 + i, code[i]);
	}
	memInterp.write16(0x2000, 0xCAFE);
	memJit.write16(0x2000, 0xCAFE);

	// Put non-zero upper 16 bits in EAX/ECX/EDX to verify 16-bit ops preserve them!
	cpuInterp.eip = 0x1000; cpuInterp.eax = 0xDEAD0001; cpuInterp.ecx = 0xBEEF0000; cpuInterp.edx = 0x12340002;
	cpuJit.eip = 0x1000; cpuJit.eax = 0xDEAD0001; cpuJit.ecx = 0xBEEF0000; cpuJit.edx = 0x12340002;

	const nInterp = cpuInterp.run(500_000);
	const nJit = cpuJit.run(500_000);

	assert.equal(nJit, nInterp, '16-bit loop instruction count mismatch');
	assertCpuEqual(cpuInterp, cpuJit, '16-bit Real Mode lockstep');
	assert.equal(memJit.read16(0x2000), memInterp.read16(0x2000));
	assert.ok(cpuJit.jit.stats.compiledBlocks >= 1, 'expected 16-bit self-loop compiled');
});

test('4. Self-Modifying Code (SMC) invalidates compiled WASM JIT blocks cleanly', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const cpu = new Cpu16(mem);
	cpu.jit.hotThreshold = 1;
	setupFlatPmode(mem, cpu, false);

	// Loop at 0x20000:
	//   ADD EAX, 1    (83 C0 01)
	//   DEC ECX       (49)
	//   JNZ -6        (75 FA)
	//   HLT           (F4)
	const code = [0x83, 0xC0, 0x01, 0x49, 0x75, 0xFA, 0xF4];
	for (let i = 0; i < code.length; i++) mem.write8(0x20000 + i, code[i]);

	cpu.eip = 0x20000; cpu.eax = 0; cpu.ecx = 100; cpu.halted = false;
	cpu.run(1000);
	assert.equal(cpu.eax, 100);
	assert.ok(cpu.jit.stats.compiledBlocks >= 1);

	// Now overwrite immediate 0x01 with 0x05 (ADD EAX, 5) via DosMemory!
	mem.write8(0x20002, 0x05);
	cpu.eip = 0x20000; cpu.eax = 0; cpu.ecx = 100; cpu.halted = false;
	cpu.run(1000);
	assert.equal(cpu.eax, 500, 'SMC write must invalidate stale JIT block');
	assert.ok(cpu.jit.stats.cacheFlushes >= 1, 'expected SMC cache flush');
});

test('5. Real OS boot images (msdos4, freedos722, windows101) run cleanly with optimized CPU+MMU+JIT', () => {
	const images = [
		'scripts/v86/images/msdos4.img',
		'scripts/v86/images/freedos722.img',
		'scripts/v86/images/windows101.img',
	];
	for (const imgPath of images) {
		const bytes = new Uint8Array(readFileSync(imgPath));
		const vm = new VibeDosMachine({ memoryMb: 16 });
		assert.equal(vm.bootDiskImage(bytes, 0x00), true, `bootDiskImage failed for ${imgPath}`);
		let total = 0;
		for (let f = 0; f < 5; f++) {
			const res = vm.stepFrame(50000);
			total += res.executed;
		}
		assert.ok(total > 0, `expected executed instructions for ${imgPath}`);
	}
});
