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
		mem.write32(pdAddr + 0, pt0Addr | 0x23); // Present | RW | Accessed
		mem.write32(pdAddr + 512 * 4, pt0Addr | 0x23); // 0x80000000 -> 0x00000000
		for (let i = 0; i < 1024; i++) {
			mem.write32(pt0Addr + i * 4, (i << 12) | 0x23);
		}
		cpu.cr3 = pdAddr;
		cpu.cr0 = 0x80000011; // PG | ET | PE
	} else {
		cpu.cr0 = 0x00000011; // ET | PE
	}
	// OSFXSR and OSXMMEXCPT, as an OS sets them before running SSE (SSE is #UD otherwise)
	cpu.cr4 = (cpu.cr4 | 0x600) >>> 0;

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

function writeIdtGate32(mem, idtBase, vec, selector, handlerEip) {
	const addr = (idtBase + vec * 8) >>> 0;
	mem.write16(addr + 0, handlerEip & 0xFFFF);
	mem.write16(addr + 2, selector & 0xFFFF);
	mem.write8(addr + 4, 0x00);
	mem.write8(addr + 5, 0x8E); // Present, DPL=0, 32-bit interrupt gate
	mem.write16(addr + 6, (handlerEip >>> 16) & 0xFFFF);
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

function writeBytes(mem, baseAddr, bytes) {
	for (let i = 0; i < bytes.length; i++) {
		mem.write8(baseAddr + i, bytes[i]);
	}
}

function emitRel32(fromNextEip, targetEip) {
	const rel = (targetEip - fromNextEip) | 0;
	return [
		rel & 0xFF,
		(rel >>> 8) & 0xFF,
		(rel >>> 16) & 0xFF,
		(rel >>> 24) & 0xFF,
	];
}

function installMultiBlockProgram(mem, virtBase, physBase) {
	// Layout (offsets from base):
	//   +0x000 entry:    4 ALU/MOV insns + CALL subA
	//   +0x020 afterCall: TEST/ADD/XOR + JNZ branchB
	//   +0x040 fallthru:  4 insns + JMP mergeC
	//   +0x080 subA:      5 insns + RET
	//   +0x0C0 branchB:   4 insns + JMP mergeC
	//   +0x100 mergeC:    4 insns + self-loop + HLT
	//   +0x200 idtStub:   PUSH 0; JMP idtBody (tests short stub walk)
	//   +0x240 idtBody:   5 insns + RET
	//   +0x300 stackRet:  preceded by CALL rel32 at +0x2FB, 5 insns + RET
	const entry = [
		0xB8, 0x10, 0x00, 0x00, 0x00, // MOV EAX, 16
		0xBB, 0x20, 0x00, 0x00, 0x00, // MOV EBX, 32
		0xB9, 0x08, 0x00, 0x00, 0x00, // MOV ECX, 8
		0x01, 0xD8,                   // ADD EAX, EBX
		0xE8, ...emitRel32(virtBase + 0x16, virtBase + 0x80), // CALL subA
		// afterCall at +0x16:
		0x83, 0xC0, 0x05,             // ADD EAX, 5
		0x31, 0xD8,                   // XOR EAX, EBX
		0x40,                         // INC EAX
		0x85, 0xC0,                   // TEST EAX, EAX
		0x0F, 0x85, ...emitRel32(virtBase + 0x24, virtBase + 0xC0), // JNZ branchB
		// fallthrough at +0x24:
		0x05, 0x11, 0x00, 0x00, 0x00, // ADD EAX, 0x11
		0x83, 0xC3, 0x01,             // ADD EBX, 1
		0x43,                         // INC EBX
		0x42,                         // INC EDX
		0xE9, ...emitRel32(virtBase + 0x33, virtBase + 0x100), // JMP mergeC
	];

	const subA = [
		0x83, 0xC0, 0x07,             // ADD EAX, 7
		0xC1, 0xE0, 0x02,             // SHL EAX, 2
		0x31, 0xCA,                   // XOR EDX, ECX
		0x42,                         // INC EDX
		0x01, 0xD0,                   // ADD EAX, EDX
		0xC3,                         // RET
	];

	const branchB = [
		0x83, 0xC3, 0x03,             // ADD EBX, 3
		0x01, 0xD8,                   // ADD EAX, EBX
		0xC1, 0xE8, 0x01,             // SHR EAX, 1
		0x35, 0x55, 0x00, 0x00, 0x00, // XOR EAX, 0x55
		0xE9, ...emitRel32(virtBase + 0xD2, virtBase + 0x100), // JMP mergeC
	];

	const mergeC = [
		0xBA, 0x00, 0x00, 0x00, 0x00, // MOV EDX, 0
		0x01, 0xCA,                   // ADD EDX, ECX
		0x01, 0xC8,                   // ADD EAX, ECX
		0x49,                         // DEC ECX
		0x75, 0xF9,                   // JNZ -7 (loops back to ADD EDX, ECX at +0x105)
		0xF4,                         // HLT
	];

	const idtStub = [
		0x6A, 0x00,                   // PUSH 0
		0xE9, ...emitRel32(virtBase + 0x207, virtBase + 0x240), // JMP idtBody
	];

	const idtBody = [
		0x40,                         // INC EAX
		0x43,                         // INC EBX
		0x42,                         // INC EDX
		0x01, 0xD8,                   // ADD EAX, EBX
		0x58,                         // POP EAX
		0xC3,                         // RET
	];

	const stackRetCaller = [
		0xE8, 0x00, 0x00, 0x00, 0x00, // CALL +0 (so +0x300 looks like a return address)
		// +0x300:
		0x40,                         // INC EAX
		0x43,                         // INC EBX
		0x41,                         // INC ECX
		0x42,                         // INC EDX
		0xC3,                         // RET
	];

	writeBytes(mem, physBase + 0x000, entry);
	writeBytes(mem, physBase + 0x080, subA);
	writeBytes(mem, physBase + 0x0C0, branchB);
	writeBytes(mem, physBase + 0x100, mergeC);
	writeBytes(mem, physBase + 0x200, idtStub);
	writeBytes(mem, physBase + 0x240, idtBody);
	writeBytes(mem, physBase + 0x2FB, stackRetCaller);
}

test('1. AOT BFS walks CALL/JMP/Jcc/IDT/stack seeds, hits JIT on run #1 without hot threshold, matches interpreter', () => {
	const memInterp = new DosMemory({ memoryMb: 4 });
	const cpuInterp = new Cpu16(memInterp);
	cpuInterp.jit.enabled = false;
	setupFlatPmode(memInterp, cpuInterp, false);

	const memJit = new DosMemory({ memoryMb: 4 });
	const cpuJit = new Cpu16(memJit);
	cpuJit.jit.enabled = true;
	// Keep default hotThreshold (96) to prove AOT hits on run #1 without warmup.
	assert.equal(cpuJit.jit.hotThreshold, 96);
	setupFlatPmode(memJit, cpuJit, false);

	for (const [mem, cpu] of [[memInterp, cpuInterp], [memJit, cpuJit]]) {
		installMultiBlockProgram(mem, 0x20000, 0x20000);
		cpu.idtr = { base: 0x2000, limit: 0x7FF };
		writeIdtGate32(mem, 0x2000, 0x08, 0x08, 0x20200);
		cpu.eip = 0x20000;
		cpu.regs[4] = 0x40000; // ESP
		// Push a fake return address on stack (at ESP+4 so CALL/RET at ESP doesn't clobber it)
		mem.write32(0x40004, 0x20300);
	}

	const aot = cpuJit.jit.aotCompileReachable(cpuJit, { maxTimeMs: 500 });
	const statsBefore = cpuJit.jit.getStats();
	assert.ok(
		aot.compiledBlocks >= 6,
		`Expected AOT to compile >= 6 reachable blocks (entry, afterCall, fallthru, subA, branchB, mergeC, idtBody, stackRet), got ${aot.compiledBlocks}`,
	);
	assert.equal(statsBefore.aotBlocksCompiled, aot.compiledBlocks);
	assert.equal(statsBefore.compiledBlocks, aot.compiledBlocks);
	assert.equal(statsBefore.jitExecutions, 0);
	assert.ok(statsBefore.aotTimeMs >= 0);

	// Execute run #1: must hit pre-compiled WASM blocks immediately!
	cpuInterp.run(500);
	cpuJit.run(500);

	const statsAfter = cpuJit.jit.getStats();
	assert.ok(
		statsAfter.jitExecutions >= 4,
		`Expected immediate JIT hits across multiple AOT blocks on run #1, got jitExecutions=${statsAfter.jitExecutions}`,
	);
	assert.ok(statsAfter.jitInstructions > 20, `Expected >20 JIT instructions on run #1, got ${statsAfter.jitInstructions}`);
	assertCpuEqual(cpuInterp, cpuJit, 'PM32 unpaged AOT vs Interpreter');
});

test('2. AOT handles 2-level paged PM32 cleanly without mutating CR2 and hits on instruction #1 after TLB flush', () => {
	const memInterp = new DosMemory({ memoryMb: 4 });
	const cpuInterp = new Cpu16(memInterp);
	cpuInterp.jit.enabled = false;
	setupFlatPmode(memInterp, cpuInterp, true);

	const memJit = new DosMemory({ memoryMb: 4 });
	const cpuJit = new Cpu16(memJit);
	cpuJit.jit.enabled = true;
	setupFlatPmode(memJit, cpuJit, true);

	for (const [mem, cpu] of [[memInterp, cpuInterp], [memJit, cpuJit]]) {
		installMultiBlockProgram(mem, 0x80020000, 0x20000);
		cpu.eip = 0x80020000;
		cpu.regs[4] = 0x80040000;
		cpu.mmu.cr2 = 0xDEADBEEF;
		cpu.mmu.flushTlb(true);
	}

	// Pass an unmapped address as an extra seed to verify AOT never faults or corrupts CR2.
	const aot = cpuJit.jit.aotCompileReachable(cpuJit, { seeds: [0xC0FFEE00], maxTimeMs: 500 });
	assert.equal(cpuJit.mmu.cr2 >>> 0, 0xDEADBEEF, 'AOT must not corrupt CR2 on unmapped seed');
	assert.ok(aot.compiledBlocks >= 5, `Expected >= 5 paged AOT blocks, got ${aot.compiledBlocks}`);

	cpuInterp.run(500);
	cpuJit.run(500);

	const stats = cpuJit.jit.getStats();
	assert.ok(stats.jitExecutions >= 4, `Expected immediate paged JIT hits on run #1, got ${stats.jitExecutions}`);
	assertCpuEqual(cpuInterp, cpuJit, 'PM32 paged AOT vs Interpreter');
});

test('3. AOT walks 16-bit Real Mode JMP into LOOP self-loop and executes via WASM on run #1', () => {
	// 0100: MOV CX, 50   (B9 32 00)
	// 0103: XOR AX, AX   (31 C0)
	// 0105: JMP +2       (EB 02) -> jumps to 0109
	// 0107: NOP; NOP     (90 90)
	// 0109: ADD AX, CX   (01 C8)
	// 010B: LOOP 0109    (E2 FC)
	// 010D: HLT          (F4)
	const code = [
		0xB9, 0x32, 0x00,
		0x31, 0xC0,
		0xEB, 0x02,
		0x90, 0x90,
		0x01, 0xC8,
		0xE2, 0xFC,
		0xF4,
	];

	const memInterp = new DosMemory({ memoryMb: 2 });
	const cpuInterp = new Cpu16(memInterp);
	cpuInterp.jit.enabled = false;

	const memJit = new DosMemory({ memoryMb: 2 });
	const cpuJit = new Cpu16(memJit);
	cpuJit.jit.enabled = true;

	for (const [mem, cpu] of [[memInterp, cpuInterp], [memJit, cpuJit]]) {
		cpu.cs = 0x1000;
		cpu.ds = 0x1000;
		cpu.ss = 0x1000;
		cpu.sp = 0xFFFE;
		cpu.ip = 0x0100;
		writeBytes(mem, 0x10100, code);
	}

	const aot = cpuJit.jit.aotCompileReachable(cpuJit, { maxTimeMs: 500 });
	assert.ok(aot.compiledBlocks >= 1, `Expected RM16 AOT to pre-compile reachable self-loop, got ${aot.compiledBlocks}`);

	cpuInterp.run(500);
	cpuJit.run(500);

	assert.ok(cpuJit.jit.getStats().jitExecutions >= 1, 'Expected RM16 AOT self-loop to execute on run #1');
	assertCpuEqual(cpuInterp, cpuJit, 'RM16 AOT vs Interpreter');
});

test('4. AOT respects maxBlocks cap and auto-runs inside VibeDosMachine.restoreState()', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 4 });
	vm1.cpu.jit.enabled = false;
	setupFlatPmode(vm1.memory, vm1.cpu, true);
	installMultiBlockProgram(vm1.memory, 0x80020000, 0x20000);
	vm1.cpu.eip = 0x80020000;
	vm1.cpu.regs[4] = 0x80040000;

	const snap = vm1.saveState();

	const vm2 = new VibeDosMachine({ memoryMb: 4 });
	vm2.restoreState(snap);

	const restoredStats = vm2.cpu.jit.getStats();
	assert.ok(
		restoredStats.aotBlocksCompiled >= 5,
		`Expected restoreState() to auto-AOT >= 5 blocks, got ${restoredStats.aotBlocksCompiled}`,
	);

	// Verify maxBlocks budget cap on a fresh cache.
	vm2.cpu.jit.clearCache();
	const capped = vm2.cpu.jit.aotCompileReachable(vm2.cpu, { maxBlocks: 2, maxTimeMs: 15 });
	assert.equal(capped.compiledBlocks, 2, `Expected maxBlocks=2 cap, got ${capped.compiledBlocks}`);

	// Re-run full AOT and verify execution parity with vm1.
	vm2.cpu.jit.clearCache();
	vm2.cpu.jit.aotCompileReachable(vm2.cpu);
	vm1.cpu.run(500);
	vm2.cpu.run(500);
	assert.ok(vm2.cpu.jit.getStats().jitExecutions >= 4);
	assertCpuEqual(vm1.cpu, vm2.cpu, 'restoreState() AOT vs Interpreter');
});

test('5. 32-bit Windows JIT: FS: KPCR, 0x66, LOCK, ROL/ROR/RCL/RCR, BSWAP, FF /2,/4,/6, and PAE AOT match interpreter', () => {
	const codeAddr = 0x20000;
	const iatSlot = 0x28000;
	const calleeAddr = 0x20200;
	const jmpTarget = 0x20240;
	const fsBase = 0x30000;
	const lockMem = 0x29000;

	// Main program at 0x20000:
	//   64 A1 18 00 00 00        mov eax, fs:[0x18]
	//   64 8B 58 04              mov ebx, fs:[eax + 4]
	//   0F C8                    bswap eax
	//   C1 C0 05                 rol eax, 5
	//   C1 C8 03                 ror eax, 3
	//   C1 D0 01                 rcl eax, 1
	//   C1 D8 02                 rcr eax, 2
	//   66 B9 34 12              mov cx, 0x1234
	//   66 01 D9                 add cx, bx
	//   F0 FF 05 <lockMem>       lock inc dword ptr [lockMem]
	//   FF 35 <lockMem>          push dword ptr [lockMem]
	//   5A                       pop edx
	//   FF 15 <iatSlot>          call dword ptr [iatSlot]  -> calleeAddr
	//   F4                       hlt
	const mainCode = [
		0x64, 0xA1, 0x18, 0x00, 0x00, 0x00,
		0x64, 0x8B, 0x58, 0x04,
		0x0F, 0xC8,
		0xC1, 0xC0, 0x05,
		0xC1, 0xC8, 0x03,
		0xC1, 0xD0, 0x01,
		0xC1, 0xD8, 0x02,
		0x66, 0xB9, 0x34, 0x12,
		0x66, 0x01, 0xD9,
		0xF0, 0xFF, 0x05, lockMem & 0xFF, (lockMem >> 8) & 0xFF, (lockMem >> 16) & 0xFF, (lockMem >> 24) & 0xFF,
		0xFF, 0x35, lockMem & 0xFF, (lockMem >> 8) & 0xFF, (lockMem >> 16) & 0xFF, (lockMem >> 24) & 0xFF,
		0x5A,
		0xFF, 0x15, iatSlot & 0xFF, (iatSlot >> 8) & 0xFF, (iatSlot >> 16) & 0xFF, (iatSlot >> 24) & 0xFF,
		0xF4,
	];

	// Callee at 0x20200:
	//   05 11 22 33 44   add eax, 0x44332211
	//   FF 25 <iatSlot+4> jmp dword ptr [iatSlot+4] -> jmpTarget
	const calleeCode = [
		0x05, 0x11, 0x22, 0x33, 0x44,
		0xFF, 0x25, (iatSlot + 4) & 0xFF, ((iatSlot + 4) >> 8) & 0xFF, ((iatSlot + 4) >> 16) & 0xFF, ((iatSlot + 4) >> 24) & 0xFF,
	];

	// Jmp target at 0x20240:
	//   01 D0  add eax, edx
	//   31 DB  xor ebx, ebx
	//   43     inc ebx
	//   C3     ret
	const jmpTargetCode = [0x01, 0xD0, 0x31, 0xDB, 0x43, 0xC3];

	const setupCase = (enableJit) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, false);
		cpu.setSegmentCache(4, {
			selector: 0x30,
			base: fsBase,
			limit: 0xFFFF,
			access: 0x93,
			granularity: 0x40,
			is32: true,
			present: true,
			dpl: 0,
			type: 0x13,
		});
		mem.write32(fsBase + 0x18, 0x00000100);
		mem.write32(fsBase + 0x104, 0xDEADBEEF);
		mem.write32(lockMem, 41);
		mem.write32(iatSlot, calleeAddr);
		mem.write32(iatSlot + 4, jmpTarget);
		writeBytes(mem, codeAddr, mainCode);
		writeBytes(mem, calleeAddr, calleeCode);
		writeBytes(mem, jmpTarget, jmpTargetCode);
		cpu.eip = codeAddr;
		cpu.regs[4] = 0x40000;
		return { mem, cpu };
	};

	const interp = setupCase(false);
	const jit = setupCase(true);
	jit.cpu.jit.aotCompileReachable(jit.cpu, { seeds: [codeAddr, calleeAddr, jmpTarget], maxTimeMs: 500 });

	interp.cpu.run(100);
	jit.cpu.run(100);

	assert.ok(jit.cpu.jit.getStats().jitExecutions >= 1, 'Expected JIT to execute Windows 32-bit block');
	assert.equal(jit.mem.read32(lockMem), 42);
	assertCpuEqual(interp.cpu, jit.cpu, 'Win32 JIT opcodes vs Interpreter');

	// Verify 3-level PAE paging works in DosWasmJit.peekLinearToPhys / AOT (CR4.PAE = 1)
	const paeMem = new DosMemory({ memoryMb: 4 });
	const paeCpu = new Cpu16(paeMem);
	setupFlatPmode(paeMem, paeCpu, false);
	const pdpt = 0x10000;
	const pd = 0x11000;
	const pt = 0x12000;
	// Identity-map 0..2 MiB via 2 MiB PAE PDE + 0x80000000..0x80001000 via 4 KiB PAE PTE -> 0x20000
	paeMem.write32(pdpt + 0, pd | 0x01);
	paeMem.write32(pdpt + 4, 0);
	paeMem.write32(pdpt + 2 * 8, pd | 0x01); // 0x80000000 -> PDPT[2]
	paeMem.write32(pdpt + 2 * 8 + 4, 0);
	// PD[0] = 2 MiB page at 0x0
	paeMem.write32(pd + 0, 0x00000000 | 0x83);
	paeMem.write32(pd + 4, 0);
	// PD[1] -> PT for 4 KiB page at offset 0x200000 (linear 0x80200000)
	paeMem.write32(pd + 8, pt | 0x03);
	paeMem.write32(pd + 12, 0);
	paeMem.write32(pt + 0, 0x20000 | 0x23);
	paeMem.write32(pt + 4, 0);
	writeBytes(paeMem, 0x20000, [0xB8, 0x01, 0x00, 0x00, 0x00, 0x40, 0x40, 0x40, 0xF4]);
	paeCpu.mmu.setCr4(0x20); // CR4.PAE
	paeCpu.mmu.setCr3(pdpt);
	paeCpu.mmu.setCr0(paeCpu.mmu.cr0 | 0x80000000);
	paeCpu.eip = 0x80200000;
	const paeAot = paeCpu.jit.aotCompileReachable(paeCpu, { maxTimeMs: 500 });
	assert.ok(paeAot.compiledBlocks >= 1, 'Expected PAE AOT to translate 3-level PAE code page');
});

test('6. Wired Hypervisor WASM, HPET, ACPI 2.0, modern CPUID, and SMP AP mailbox integration', async () => {
	const {
		AP_CMD_INIT,
		AP_CMD_SIPI,
		AP_SLOT_CMD,
		AP_SLOT_STATE,
		AP_SLOT_VECTOR,
		SMP_AP_MAILBOX_INTS,
		applyApMailboxCommand,
		createApCpuOnSharedRam,
	} = await import('./vibeDosApWorker.ts');
	const { ACPI2_RSDP_ROM_PHYS } = await import('./bios.ts');
	const { HV_X64_MSR_APIC_ASSIST_PAGE, HV_X64_MSR_REFERENCE_TSC } = await import('./hypervisorWasm.ts');

	const vm = new VibeDosMachine({ memoryMb: 4, cpuCount: 4 });
	// Verify ACPI 2.0 RSDP at 0xE0000 alongside ACPI 1.0 at 0xFE100
	let sig = '';
	for (let i = 0; i < 8; i++) sig += String.fromCharCode(vm.memory.read8(ACPI2_RSDP_ROM_PHYS + i));
	assert.equal(sig, 'RSD PTR ');
	assert.equal(vm.memory.read8(ACPI2_RSDP_ROM_PHYS + 15), 2, 'ACPI 2.0 RSDP revision should be 2');

	// Verify HPET MMIO responds at 0xFED00000
	assert.notEqual(vm.memory.read32(0xFED00000), 0);

	// Verify HLT warp advances guest cycles via HltIdleWarper
	vm.cpu.halted = true;
	const beforeWarps = vm.hltWarper.totalWarps;
	vm.stepFrame(10000);
	assert.ok(vm.hltWarper.totalWarps > beforeWarps, 'Expected HltIdleWarper to warp halted frame');

	// Verify Hyper-V Reference TSC & APIC Assist MSRs populate guest RAM pages
	vm.hvRefTscPage.writeMsr(0x00030001, 0, vm.memory.ram);
	assert.equal(vm.hvRefTscPage.enabled, true);
	assert.notEqual(vm.memory.read32(0x30000), 0);
	assert.equal(vm.cpu.hvRefTscPage, vm.hvRefTscPage);
	assert.equal(vm.cpu.hvApicAssistPage, vm.hvApicAssistPage);
	assert.equal(HV_X64_MSR_REFERENCE_TSC, 0x40000021);
	assert.equal(HV_X64_MSR_APIC_ASSIST_PAGE, 0x40000073);

	// Verify SMP AP shared-RAM mailbox INIT + SIPI transitions
	const sharedRam = new SharedArrayBuffer(2 * 1024 * 1024);
	const mailbox = new Int32Array(new SharedArrayBuffer(SMP_AP_MAILBOX_INTS * 4));
	const { apic, cpu } = createApCpuOnSharedRam(sharedRam, 1, 4);
	assert.equal(cpu.halted, true);
	Atomics.store(mailbox, AP_SLOT_CMD, AP_CMD_INIT);
	assert.equal(applyApMailboxCommand(cpu, apic, mailbox, 0, 1, 4), true);
	assert.equal(cpu.halted, true);
	Atomics.store(mailbox, AP_SLOT_VECTOR, 0x08);
	Atomics.store(mailbox, AP_SLOT_CMD, AP_CMD_SIPI);
	assert.equal(applyApMailboxCommand(cpu, apic, mailbox, 0, 1, 4), true);
	assert.equal(cpu.halted, false);
	assert.equal(cpu.cs, 0x0800);
	assert.equal(cpu.ip, 0);
	assert.equal(Atomics.load(mailbox, AP_SLOT_STATE), 1);
});

test('7. 16-bit Protected Mode (Win98 USER/GDI/VGA) JIT + byte-range SMC + 32-bit LEAVE/IMUL/SETcc match interpreter', () => {
	const setupPm16 = (jitEnabled) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		setupFlatPmode(mem, cpu, jitEnabled);
		cpu.jit.hotThreshold = 1;

		// Configure 16-bit Protected Mode segments with non-zero bases (like Win98 USER.EXE/GDI.EXE/VGA.DRV)
		const csBase = 0x20000;
		const dsBase = 0x22000;
		const ssBase = 0x24000;
		const esBase = 0x26000;
		cpu.setSegmentCache(1, { selector: 0x08, base: csBase, limit: 0x0FFF, access: 0x9A, type: 0x0A, dpl: 0, s: 1, is32: false, isLong: false, present: true });
		cpu.setSegmentCache(3, { selector: 0x10, base: dsBase, limit: 0xFFFF, access: 0x92, type: 0x02, dpl: 0, s: 1, is32: false, isLong: false, present: true });
		cpu.setSegmentCache(2, { selector: 0x18, base: ssBase, limit: 0xFFFF, access: 0x92, type: 0x02, dpl: 0, s: 1, is32: false, isLong: false, present: true });
		cpu.setSegmentCache(0, { selector: 0x20, base: esBase, limit: 0xFFFF, access: 0x92, type: 0x02, dpl: 0, s: 1, is32: false, isLong: false, present: true });

		// Populate source buffer at DS:0x0010 (4 words)
		for (let i = 0; i < 4; i++) {
			mem.write16(dsBase + 0x10 + i * 2, 0x1234 + i * 0x1111);
		}

		// 16-bit PM program exercising VGA.DRV-style ROR + LODSW + STOSW self-loop, CALL/RET/LEAVE, SS: override:
		// 0000: BE 10 00        MOV SI, 0x0010
		// 0003: BF 20 00        MOV DI, 0x0020
		// 0006: B9 04 00        MOV CX, 4
		// 0009: B5 04           MOV CH, 4   (wait: keep CX=4 -> use BP=8 for loop counter, CL=4 for rotate)
		// Actually:
		// 0000: BE 10 00        MOV SI, 0x0010
		// 0003: BF 20 00        MOV DI, 0x0020
		// 0006: B1 04           MOV CL, 4
		// 0008: BD 08 00        MOV BP, 8
		// loop (000B):
		// 000B: AD              LODSW
		// 000C: D3 C8           ROR AX, CL
		// 000E: AB              STOSW
		// 000F: 83 ED 02        SUB BP, 2
		// 0012: 75 F7           JNZ 000B (-9)
		// 0014: 6A 07           PUSH 7
		// 0016: E8 01 00        CALL 001A (+1)
		// 0019: F4              HLT
		// callee (001A):
		// 001A: 55              PUSH BP
		// 001B: 89 E5           MOV BP, SP
		// 001D: 36 8B 46 04     MOV AX, SS:[BP+4]
		// 0021: 05 23 00        ADD AX, 0x0023
		// 0024: C9              LEAVE
		// 0025: C2 02 00        RET 2
		const code16 = [
			0xBE, 0x10, 0x00,
			0xBF, 0x20, 0x00,
			0xB1, 0x04,
			0xBD, 0x08, 0x00,
			0xAD,
			0xD3, 0xC8,
			0xAB,
			0x83, 0xED, 0x02,
			0x75, 0xF7,
			0x6A, 0x07,
			0xE8, 0x01, 0x00,
			0xF4,
			0x55,
			0x89, 0xE5,
			0x36, 0x8B, 0x46, 0x04,
			0x05, 0x23, 0x00,
			0xC9,
			0xC2, 0x02, 0x00,
		];
		writeBytes(mem, csBase, code16);
		cpu.eip = 0;
		cpu.regs[4] = 0x1000;
		return { mem, cpu, csBase, esBase };
	};

	const interp16 = setupPm16(false);
	const jit16 = setupPm16(true);
	interp16.cpu.run(200);
	jit16.cpu.run(200);

	assert.ok(jit16.cpu.jit.getStats().jitExecutions >= 2, 'Expected PM16 JIT to execute compiled blocks');
	assert.equal(jit16.cpu.regs[0] & 0xFFFF, 42);
	assertCpuEqual(interp16.cpu, jit16.cpu, 'PM16 JIT vs Interpreter');
	for (let i = 0; i < 4; i++) {
		assert.equal(
			jit16.mem.read16(jit16.esBase + 0x20 + i * 2),
			interp16.mem.read16(interp16.esBase + 0x20 + i * 2),
			`PM16 ES:DI word ${i} mismatch`,
		);
	}

	// Verify byte-range SMC invalidation: writing to data on the same 4KB page does NOT flush unrelated code blocks
	const flushesBefore = jit16.cpu.jit.getStats().cacheFlushes;
	jit16.mem.writePhysFast32(jit16.csBase + 0x800, 0x12345678);
	assert.equal(jit16.cpu.jit.getStats().cacheFlushes, flushesBefore, 'Data write on same 4KB page must not flush code block');
	jit16.mem.writePhysFast8(jit16.csBase + 0x00, 0x90);
	assert.ok(jit16.cpu.jit.getStats().cacheFlushes > flushesBefore, 'Overlapping code write must invalidate block');
});

test('8. PM32 JIT REP string loops (MOVSD/STOSD/CMPSD/SCASB), CMOVcc, BSF/BSR, BT/BTS/BTR/BTC, SHLD/SHRD, CMPXCHG/XADD, PUSHAD/POPAD, DIV/IDIV match interpreter', () => {
	const codeAddr = 0x20000;
	const bufSrc = 0x28000;
	const bufDst = 0x28100;
	const memScratch = 0x28200;

	const u32 = (v) => [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];

	// Program exercising all newly JIT-compiled PM32 opcodes in paged mode:
	const prog = [
		// CLD; REP STOSD (4 dwords of 0xCAFEBABE at bufSrc)
		0xFC,
		0xB8, ...u32(0xCAFEBABE),
		0xBF, ...u32(bufSrc),
		0xB9, ...u32(4),
		0xF3, 0xAB,
		// REP MOVSD (4 dwords bufSrc -> bufDst)
		0xBE, ...u32(bufSrc),
		0xBF, ...u32(bufDst),
		0xB9, ...u32(4),
		0xF3, 0xA5,
		// REPE CMPSD (compare bufSrc vs bufDst, 4 dwords -> all equal, ECX=0, ZF=1)
		0xBE, ...u32(bufSrc),
		0xBF, ...u32(bufDst),
		0xB9, ...u32(4),
		0xF3, 0xA7,
		// CMOVZ EAX, EBX (ZF=1 -> EAX = EBX); CMOVNZ EDX, EBX (ZF=1 -> EDX unchanged)
		0xBB, ...u32(0x11223344),
		0xBA, ...u32(0x55667788),
		0x0F, 0x44, 0xC3, // CMOVE EAX, EBX
		0x0F, 0x45, 0xD3, // CMOVNE EDX, EBX
		// BSWAP EAX -> 0x44332211
		0x0F, 0xC8,
		// BSF ECX, EAX (bit 0 -> 0); BSR ESI, EAX (bit 30 -> 30)
		0x0F, 0xBC, 0xC8,
		0x0F, 0xBD, 0xF0,
		// BSF with zero (ZF=1, ECX unchanged)
		0x31, 0xFF, // XOR EDI, EDI
		0x0F, 0xBC, 0xCF, // BSF ECX, EDI
		// BT / BTS / BTR / BTC on register and memory (including negative bit index!)
		0xC7, 0x05, ...u32(memScratch), ...u32(0x00000010), // mov dword [memScratch], 0x10
		0x0F, 0xBA, 0x25, ...u32(memScratch), 4,            // BT [memScratch], 4 -> CF=1
		0x0F, 0xBA, 0x2D, ...u32(memScratch), 7,            // BTS [memScratch], 7 -> CF=0, sets bit 7
		0x0F, 0xBA, 0x35, ...u32(memScratch), 4,            // BTR [memScratch], 4 -> CF=1, clears bit 4
		0x0F, 0xBA, 0x3D, ...u32(memScratch), 7,            // BTC [memScratch], 7 -> CF=1, flips bit 7
		0x0F, 0xAB, 0xD0,                                   // BTS EAX, EDX (reg-reg)
		// SHLD EAX, EDX, 5; SHRD EAX, EBX, 1
		0x0F, 0xA4, 0xD0, 5,
		0x0F, 0xAC, 0xD8, 1,
		// LOCK CMPXCHG [memScratch+4], EBX (equal case then unequal case)
		0xC7, 0x05, ...u32(memScratch + 4), ...u32(0x12345678),
		0xB8, ...u32(0x12345678),
		0xF0, 0x0F, 0xB1, 0x1D, ...u32(memScratch + 4),     // equal: [memScratch+4] = EBX, ZF=1
		0xF0, 0x0F, 0xB1, 0x15, ...u32(memScratch + 4),     // unequal: EAX = [memScratch+4], ZF=0
		// LOCK XADD [memScratch+4], EAX
		0xF0, 0x0F, 0xC1, 0x05, ...u32(memScratch + 4),
		// XCHG EAX, [memScratch+4]
		0x87, 0x05, ...u32(memScratch + 4),
		// PUSHAD; POPAD; PUSHFD; POP [memScratch+8]
		0x60,
		0x61,
		0x9C,
		0x8F, 0x05, ...u32(memScratch + 8),
		// 66 FF /0 (INC word ptr [memScratch+12]), 66 0F B6 C0 (MOVZX AX, AL), C0 E0 02 (SHL AL, 2)
		0x66, 0xC7, 0x05, ...u32(memScratch + 12), 0xFE, 0xFF,
		0x66, 0xFF, 0x05, ...u32(memScratch + 12),
		0x66, 0x0F, 0xB6, 0xC0,
		0xC0, 0xE0, 0x02,
		// DIV & IDIV (32-bit)
		0xB8, ...u32(100000),
		0xBA, ...u32(0),
		0xB9, ...u32(37),
		0xF7, 0xF1, // DIV ECX -> EAX=2702, EDX=26
		0xB8, ...u32((-1000) >>> 0),
		0x99,       // CDQ
		0xB9, ...u32(13),
		0xF7, 0xF9, // IDIV ECX -> EAX=-76, EDX=-12
		// REPNE SCASB (find 0x00 in "Hi\0" at memScratch+16)
		0xC7, 0x05, ...u32(memScratch + 16), 0x48, 0x69, 0x00, 0x21,
		0xBF, ...u32(memScratch + 16),
		0x31, 0xC0,
		0xB9, ...u32(8),
		0xF2, 0xAE,
		0xF4, // HLT
	];

	const runCase = (enableJit) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, true);
		writeBytes(mem, codeAddr, prog);
		cpu.eip = codeAddr;
		cpu.regs[4] = 0x30000;
		cpu.run(200);
		return { mem, cpu };
	};

	const interp = runCase(false);
	const jit = runCase(true);

	assert.ok(jit.cpu.jit.getStats().jitExecutions >= 1, 'Expected PM32 JIT to execute expanded opcodes');
	assert.ok(jit.cpu.jit.getStats().jitInstructions >= 40, `Expected >=40 JIT insns, got ${jit.cpu.jit.getStats().jitInstructions}`);
	assertCpuEqual(interp.cpu, jit.cpu, 'PM32 expanded opcodes JIT vs Interpreter');
	for (let off = 0; off < 16; off += 4) {
		assert.equal(
			jit.mem.read32(bufDst + off),
			interp.mem.read32(bufDst + off),
			`REP MOVSD bufDst+${off} mismatch`,
		);
	}
	assert.equal(jit.mem.read32(memScratch), interp.mem.read32(memScratch), 'BT* memScratch mismatch');
	assert.equal(jit.mem.read32(memScratch + 4), interp.mem.read32(memScratch + 4), 'CMPXCHG/XADD/XCHG mismatch');
	assert.equal(jit.mem.read16(memScratch + 12), interp.mem.read16(memScratch + 12), '66 FF /0 mismatch');
});

test('9. V86 mode (EFLAGS.VM=1) paged JIT + 16-bit REPNE SCASB & REP MOVSB + PM16 small ss.limit match interpreter', () => {
	const codeSeg = 0x2000;
	const codeBase = codeSeg << 4;
	const dataSeg = 0x2100;
	const dataBase = dataSeg << 4;

	// V86 program:
	//   FC                CLD
	//   BE 00 00          MOV SI, 0
	//   BF 20 00          MOV DI, 0x20
	//   B9 06 00          MOV CX, 6
	//   F3 A4             REP MOVSB
	//   BF 20 00          MOV DI, 0x20
	//   B0 00             MOV AL, 0
	//   B9 10 00          MOV CX, 16
	//   F2 AE             REPNE SCASB
	//   FE 0E 40 00       DEC byte ptr [0x40]
	//   C0 C0 03          ROL AL, 3
	//   F4                HLT (note: in V86, HLT raises #GP, so stop with JMP $)
	// Use a counted LOOP then stop on an unsupported opcode (0x9B WAIT) after work completes.
	const v86Code = [
		0xFC,
		0xBE, 0x00, 0x00,
		0xBF, 0x20, 0x00,
		0xB9, 0x06, 0x00,
		0xF3, 0xA4,
		0xBF, 0x20, 0x00,
		0xB0, 0x00,
		0xB9, 0x10, 0x00,
		0xF2, 0xAE,
		0xFE, 0x0E, 0x40, 0x00,
		0xB0, 0x5A,
		0xC0, 0xC0, 0x03,
		0x9B, // WAIT (terminates JIT block cleanly at 12 insns)
	];

	const runV86 = (enableJit) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, true);
		// Make page table user-accessible (PTE_US = 0x04) for V86 Ring 3!
		const pdAddr = 0x10000;
		const pt0Addr = 0x11000;
		mem.write32(pdAddr + 0, pt0Addr | 0x27);
		for (let i = 0; i < 1024; i++) {
			mem.write32(pt0Addr + i * 4, (i << 12) | 0x27);
		}
		cpu.mmu.flushTlb();
		// Enter V86 mode (CPL=3, EFLAGS.VM=1)
		cpu.cpl = 3;
		cpu.eflags = 0x00020002; // VM=1
		cpu.sregs[1] = codeSeg;
		cpu.sregs[3] = dataSeg;
		cpu.sregs[0] = dataSeg;
		cpu.sregs[2] = dataSeg;
		for (const idx of [0, 1, 2, 3]) {
			const sel = cpu.sregs[idx];
			cpu.setSegmentCache(idx, {
				selector: sel,
				base: sel << 4,
				limit: 0xFFFF,
				access: 0xF3,
				granularity: 0,
				is32: false,
				dpl: 3,
				present: true,
				type: 0x03,
			});
		}
		writeBytes(mem, codeBase, v86Code);
		writeBytes(mem, dataBase, [0x56, 0x69, 0x62, 0x65, 0x00, 0x21]); // "Vibe\0!"
		mem.write8(dataBase + 0x40, 10);
		cpu.eip = 0;
		cpu.regs[4] = 0x0800;
		cpu.run(12);
		return { mem, cpu };
	};

	const v86Interp = runV86(false);
	const v86Jit = runV86(true);
	assert.ok(v86Jit.cpu.jit.getStats().jitExecutions >= 1, 'Expected V86 JIT to execute compiled block');
	assertCpuEqual(v86Interp.cpu, v86Jit.cpu, 'V86 JIT vs Interpreter');
	assert.equal(v86Jit.mem.read8(dataBase + 0x40), 9);
	assert.equal(v86Jit.mem.read8(dataBase + 0x23), 0x65);

	// Also verify RM16 unconditional self-loop (EB FE = JMP $-2) executes via WASM JIT
	const memRm = new DosMemory({ memoryMb: 4 });
	const cpuRm = new Cpu16(memRm);
	cpuRm.jit.enabled = true;
	cpuRm.jit.hotThreshold = 1;
	cpuRm.sregs[1] = 0x1000;
	cpuRm.eip = 0;
	writeBytes(memRm, 0x10000, [0xEB, 0xFE]);
	const ran = cpuRm.run(1000);
	assert.equal(ran, 1000);
	assert.ok(cpuRm.jit.getStats().jitInstructions >= 999, 'Expected RM16 EB FE self-loop to run in WASM JIT');
});

test('10. PM32 kernel optimizations: CLI/STI/POPFD, CMPXCHG8B, SSE XORPS/MOVNTPS/SFENCE self-loop, and cross-page bridge match interpreter', () => {
	// Program at 0x20FFE (crosses 0x21000 page boundary on 3-byte instruction at 0x20FFF):
	//   0x20FFE: 90                 NOP
	//   0x20FFF: 83 C0 05           ADD EAX, 5 (crosses 0x20FFF -> 0x21002!)
	//   0x21002: FA                 CLI
	//   0x21003: 9C                 PUSHFD
	//   0x21004: FB                 STI
	//   0x21005: 9D                 POPFD (restores IF=0)
	//   0x21006: FB                 STI   (sets IF=1)
	//   0x21007: F0 0F C7 4D 00     LOCK CMPXCHG8B [EBP+0] (matches EAX:EDX -> writes EBX:ECX, ZF=1)
	//   0x2100C: 0F 57 C0           XORPS XMM0, XMM0
	//   0x2100F: B9 04 00 00 00     MOV ECX, 4
	//   0x21014: 0F 2B 07           MOVNTPS [EDI], XMM0   (loop head)
	//   0x21017: 83 C7 10           ADD EDI, 16
	//   0x2101A: 49                 DEC ECX
	//   0x2101B: 75 F7              JNZ 0x21014
	//   0x2101D: 0F AE F8           SFENCE
	//   0x21020: F4                 HLT
	const code = [
		0x90,
		0x83, 0xC0, 0x05,
		0xFA,
		0x9C,
		0xFB,
		0x9D,
		0xFB,
		0xF0, 0x0F, 0xC7, 0x4D, 0x00,
		0x0F, 0x57, 0xC0,
		0xB9, 0x04, 0x00, 0x00, 0x00,
		0x0F, 0x2B, 0x07,
		0x83, 0xC7, 0x10,
		0x49,
		0x75, 0xF7,
		0x0F, 0xAE, 0xF8,
		0xF4,
	];

	const runCase = (enableJit) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, true);
		writeBytes(mem, 0x20FFE, code);
		// Set up CMPXCHG8B target at 0x30000 = { lo=0x15, hi=0x22222222 }
		mem.write32(0x30000, 0x00000015);
		mem.write32(0x30004, 0x22222222);
		// Fill 64-byte zero target at 0x30100 with 0xAA
		for (let i = 0; i < 64; i++) mem.write8(0x30100 + i, 0xAA);
		// Put non-zero data in XMM0 so XORPS must actually zero it
		cpu.simd.xmmBytes.fill(0x55, 0, 16);

		cpu.eip = 0x20FFE;
		cpu.regs[0] = 0x10;        // EAX -> +5 = 0x15 (matches [0x30000])
		cpu.regs[2] = 0x22222222;  // EDX (matches [0x30004])
		cpu.regs[3] = 0xCAFEBABE;  // EBX (new lo)
		cpu.regs[1] = 0xDEADBEEF;  // ECX (new hi)
		cpu.regs[4] = 0x00040000;  // ESP
		cpu.regs[5] = 0x00030000;  // EBP
		cpu.regs[7] = 0x00030100;  // EDI
		cpu.eflags = 0x00000202;   // IF=1
		cpu.run(200);
		return { mem, cpu };
	};

	const interp = runCase(false);
	const jit = runCase(true);
	assertCpuEqual(interp.cpu, jit.cpu, 'PM32 kernel ops JIT vs Interpreter');
	assert.equal(jit.mem.read32(0x30000), 0xCAFEBABE);
	assert.equal(jit.mem.read32(0x30004), 0xDEADBEEF);
	for (let i = 0; i < 64; i++) {
		assert.equal(jit.mem.read8(0x30100 + i), 0, `Zero-page byte ${i} should be 0`);
	}
	assert.ok(jit.cpu.jit.getStats().jitInstructions >= 20, 'Expected kernel ops + SSE self-loop to execute in WASM JIT');
});

test('11. PM32 superblock chaining (multi-Jcc loop) + WASM SIMD v128 REP MOVSD/STOSD match interpreter', () => {
	// Multi-branch superblock loop at 0x20000:
	//   loop_head:
	//     cmp eax, 0x000003E8   ; 3D E8 03 00 00 (5 bytes) -> exit early when EAX == 1000
	//     je early_exit         ; 74 0B          (2 bytes) -> +11 -> 0x20012
	//     add ebx, eax          ; 01 C3          (2 bytes)
	//     inc eax               ; 40             (1 byte)
	//     cmp eax, ecx          ; 39 C8          (2 bytes)
	//     jl loop_head          ; 7C F2          (2 bytes) -> -14 -> 0x20000
	//     mov edx, 0x11111111   ; BA 11 11 11 11 (5 bytes) -> fallthrough
	//     hlt                   ; F4             (1 byte)
	//   early_exit (0x20012):
	//     mov edx, 0x22222222   ; BA 22 22 22 22 (5 bytes)
	//     hlt                   ; F4             (1 byte)
	const superCode = [
		0x3D, 0xE8, 0x03, 0x00, 0x00,
		0x74, 0x0D, // +13 -> skips 01 C3 (2) + 40 (1) + 39 C8 (2) + 7C F2 (2) + BA .. (5) + F4 (1) = 13
		0x01, 0xC3,
		0x40,
		0x39, 0xC8,
		0x7C, 0xF2,
		0xBA, 0x11, 0x11, 0x11, 0x11,
		0xF4,
		0xBA, 0x22, 0x22, 0x22, 0x22,
		0xF4,
	];

	const runSuper = (enableJit, limit) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, true);
		writeBytes(mem, 0x20000, superCode);
		cpu.eip = 0x20000;
		cpu.regs[0] = 0;     // EAX = 0
		cpu.regs[1] = limit; // ECX = limit
		cpu.regs[3] = 0;     // EBX = 0
		cpu.regs[2] = 0;     // EDX = 0
		cpu.run(50000);
		return cpu;
	};

	// Case A: hits early_exit at EAX == 1000
	const interpEarly = runSuper(false, 2000);
	const jitEarly = runSuper(true, 2000);
	assertCpuEqual(interpEarly, jitEarly, 'Superblock early-exit JIT vs Interpreter');
	assert.equal(jitEarly.regs[2], 0x22222222);
	assert.equal(jitEarly.regs[0], 1000);
	// Superblock loop must execute in a small number of WASM calls (not 1000+ bounces!)
	assert.ok(jitEarly.jit.getStats().jitExecutions <= 5, `Expected superblock to stay inside WASM, got ${jitEarly.jit.getStats().jitExecutions} executions`);

	// Case B: completes full loop without taking early_exit (limit = 500)
	const interpFull = runSuper(false, 500);
	const jitFull = runSuper(true, 500);
	assertCpuEqual(interpFull, jitFull, 'Superblock normal-exit JIT vs Interpreter');
	assert.equal(jitFull.regs[2], 0x11111111);
	assert.equal(jitFull.regs[0], 500);

	// Case C: WASM SIMD v128 REP STOSD + REP MOVSD (non-overlapping + overlapping + tail) in paged mode
	//   cld               ; FC
	//   rep stosd         ; F3 AB (fills 103 dwords = 412 bytes at 0x30000 with 0xA55A1234)
	//   mov esi, 0x30000  ; BE 00 00 03 00
	//   mov edi, 0x31000  ; BF 00 10 03 00
	//   mov ecx, 103      ; B9 67 00 00 00
	//   rep movsd         ; F3 A5 (non-overlapping bulk SIMD copy + 3-dword scalar tail)
	//   mov esi, 0x31000  ; BE 00 10 03 00
	//   mov edi, 0x31004  ; BF 04 10 03 00 (overlapping forward by 4 bytes -> must fall back to scalar!)
	//   mov ecx, 10       ; B9 0A 00 00 00
	//   rep movsd         ; F3 A5
	//   hlt               ; F4
	const simdCode = [
		0xFC,
		0xF3, 0xAB,
		0xBE, 0x00, 0x00, 0x03, 0x00,
		0xBF, 0x00, 0x10, 0x03, 0x00,
		0xB9, 0x67, 0x00, 0x00, 0x00,
		0xF3, 0xA5,
		0xBE, 0x00, 0x10, 0x03, 0x00,
		0xBF, 0x04, 0x10, 0x03, 0x00,
		0xB9, 0x0A, 0x00, 0x00, 0x00,
		0xF3, 0xA5,
		0xF4,
	];
	const runSimd = (enableJit) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, true);
		writeBytes(mem, 0x20000, simdCode);
		cpu.eip = 0x20000;
		cpu.regs[0] = 0xA55A1234; // EAX
		cpu.regs[1] = 103;        // ECX (25*4 + 3 tail)
		cpu.regs[7] = 0x30000;    // EDI
		cpu.run(500);
		return { mem, cpu };
	};
	const interpSimd = runSimd(false);
	const jitSimd = runSimd(true);
	assertCpuEqual(interpSimd.cpu, jitSimd.cpu, 'SIMD REP STOSD/MOVSD JIT vs Interpreter');
	for (let i = 0; i < 103 * 4; i += 4) {
		assert.equal(jitSimd.mem.read32(0x30000 + i), interpSimd.mem.read32(0x30000 + i), `STOSD mismatch at +${i}`);
		assert.equal(jitSimd.mem.read32(0x31000 + i), interpSimd.mem.read32(0x31000 + i), `MOVSD mismatch at +${i}`);
	}
});

test('12. Paged SIMD REP STOSD/MOVSD to mapped MMIO/LFB falls back to scalar without WASM OOB', () => {
	// Map linear 0x00080000 (slot 0x80) to physical 0xE0000000 (SVGA LFB MMIO, outside RAM).
	// Also pre-populate TLB slot 0x200 (0x80 * 4) with a direct-RAM writable dirty page so that
	// the old buggy tlbFlags[slot << 2] i32.load would falsely pass TLB_FLAG_DIRECT_RAM and
	// execute v128.store at 0xE0000000 (RuntimeError: memory access out of bounds).
	const runMmioRep = (enableJit) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const lfb = new Uint8Array(0x2000);
		const lfbView = new DataView(lfb.buffer);
		mem.registerMmio(0xE0000000, 0xE0002000, {
			read8: (off) => lfb[off],
			write8: (off, val) => { lfb[off] = val & 0xFF; },
			read16: (off) => lfbView.getUint16(off, true),
			write16: (off, val) => { lfbView.setUint16(off, val & 0xFFFF, true); },
			read32: (off) => lfbView.getUint32(off, true),
			write32: (off, val) => { lfbView.setUint32(off, val >>> 0, true); },
		});
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, true);

		// pt0Addr is 0x11000 in setupFlatPmode. Map linear 0x00080000 -> phys 0xE0000000 (Present|RW|Accessed|Dirty).
		mem.write32(0x11000 + 0x80 * 4, 0xE0000063);
		// Map linear 0x00200000 (slot 0x200 = 0x80 * 4) -> phys 0x00200000 (direct RAM, Present|RW|Accessed|Dirty).
		mem.write32(0x11000 + 0x200 * 4, 0x00200063);
		// Flush TLB so new PTEs take effect.
		cpu.mmu.flushTlb(true);

		// Prime TLB slot 0x200 (direct RAM) and slot 0x80 (MMIO LFB) via normal accesses, then run REP STOSD + REP MOVSD.
		//   mov dword [0x00200000], 0x11223344  ; C7 05 00 00 20 00 44 33 22 11
		//   mov dword [0x00080000], 0x55667788  ; C7 05 00 00 08 00 88 77 66 55
		//   cld                                 ; FC
		//   mov eax, 0xCAFEBABE                 ; B8 BE BA FE CA
		//   mov edi, 0x00080000                 ; BF 00 00 08 00
		//   mov ecx, 16                         ; B9 10 00 00 00
		//   rep stosd                           ; F3 AB
		//   mov esi, 0x00080000                 ; BE 00 00 08 00
		//   mov edi, 0x00200000                 ; BF 00 00 20 00
		//   mov ecx, 16                         ; B9 10 00 00 00
		//   rep movsd                           ; F3 A5
		//   hlt                                 ; F4
		const code = [
			0xC7, 0x05, 0x00, 0x00, 0x20, 0x00, 0x44, 0x33, 0x22, 0x11,
			0xC7, 0x05, 0x00, 0x00, 0x08, 0x00, 0x88, 0x77, 0x66, 0x55,
			0xFC,
			0xB8, 0xBE, 0xBA, 0xFE, 0xCA,
			0xBF, 0x00, 0x00, 0x08, 0x00,
			0xB9, 0x10, 0x00, 0x00, 0x00,
			0xF3, 0xAB,
			0xBE, 0x00, 0x00, 0x08, 0x00,
			0xBF, 0x00, 0x00, 0x20, 0x00,
			0xB9, 0x10, 0x00, 0x00, 0x00,
			0xF3, 0xA5,
			0xF4,
		];
		writeBytes(mem, 0x20000, code);
		cpu.eip = 0x20000;
		cpu.run(500);
		return { mem, cpu, lfbView };
	};

	const interp = runMmioRep(false);
	const jit = runMmioRep(true);
	assertCpuEqual(interp.cpu, jit.cpu, 'Paged MMIO REP STOSD/MOVSD JIT vs Interpreter');
	assert.ok(jit.cpu.jit.getStats().jitExecutions > 0, 'Expected JIT to execute MMIO REP block');
	for (let i = 0; i < 16 * 4; i += 4) {
		assert.equal(jit.lfbView.getUint32(i, true), 0xCAFEBABE, `LFB dword mismatch at +${i}`);
		assert.equal(jit.mem.read32(0x200000 + i), 0xCAFEBABE, `Copied RAM dword mismatch at +${i}`);
	}
});

test('13. Paged SIMD REP STOSD/MOVSD rejects VGA hole (0xA0000..0xFFFFF) and >=ramSize without WASM OOB', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const vgaHole = new Uint8Array(0x1000);
	const vgaView = new DataView(vgaHole.buffer);
	mem.registerMmio(0xB8000, 0x1000, {
		read8: (off) => vgaHole[off],
		write8: (off, val) => { vgaHole[off] = val & 0xFF; },
		read16: (off) => vgaView.getUint16(off, true),
		write16: (off, val) => { vgaView.setUint16(off, val & 0xFFFF, true); },
		read32: (off) => vgaView.getUint32(off, true),
		write32: (off, val) => { vgaView.setUint32(off, val >>> 0, true); },
	});
	const cpu = new Cpu16(mem);
	cpu.jit.enabled = true;
	cpu.jit.hotThreshold = 1;
	setupFlatPmode(mem, cpu, true);

	// Map linear 0x00090000 -> phys 0xB8000 (VGA hole, outside direct RAM).
	mem.write32(0x11000 + 0x90 * 4, 0x000B8063);
	// Map linear 0x00210000 -> phys 0x00210000 (direct RAM).
	mem.write32(0x11000 + 0x210 * 4, 0x00210063);
	cpu.mmu.flushTlb(true);

	// Run three iterations of a loop so the block is guaranteed to compile and run via WASM JIT.
	//   cld                                 ; FC
	//   mov ebx, 3                          ; BB 03 00 00 00
	// loop:
	//   mov eax, 0x12345678                 ; B8 78 56 34 12
	//   mov edi, 0x00090000                 ; BF 00 00 09 00
	//   mov ecx, 8                          ; B9 08 00 00 00
	//   rep stosd                           ; F3 AB
	//   mov esi, 0x00090000                 ; BE 00 00 09 00
	//   mov edi, 0x00210000                 ; BF 00 00 21 00
	//   mov ecx, 8                          ; B9 08 00 00 00
	//   rep movsd                           ; F3 A5
	//   dec ebx                             ; 4B
	//   jnz loop                            ; 75 DB (-37 bytes back to mov eax)
	//   hlt                                 ; F4
	const code = [
		0xFC,
		0xBB, 0x03, 0x00, 0x00, 0x00,
		0xB8, 0x78, 0x56, 0x34, 0x12,
		0xBF, 0x00, 0x00, 0x09, 0x00,
		0xB9, 0x08, 0x00, 0x00, 0x00,
		0xF3, 0xAB,
		0xBE, 0x00, 0x00, 0x09, 0x00,
		0xBF, 0x00, 0x00, 0x21, 0x00,
		0xB9, 0x08, 0x00, 0x00, 0x00,
		0xF3, 0xA5,
		0x4B,
		0x75, 0xDB,
		0xF4,
	];
	writeBytes(mem, 0x20000, code);
	cpu.eip = 0x20000;
	cpu.run(500);

	assert.ok(cpu.jit.getStats().jitExecutions > 0, 'Expected JIT to execute');
	for (let i = 0; i < 8 * 4; i += 4) {
		assert.equal(vgaView.getUint32(i, true), 0x12345678, `VGA MMIO dword mismatch at +${i}`);
		assert.equal(mem.read32(0x210000 + i), 0x12345678, `Copied RAM dword mismatch at +${i}`);
	}
});

test('14. PM32 JIT XMM syncs with cpu.simd and does not miscompile MOVSS/MOVSD as 16-byte MOVUPS', () => {
	// Loop 3 times so JIT compiles and executes the XMM blocks:
	//   mov ebx, 3                      ; BB 03 00 00 00
	// loop:
	//   movdqu xmm0, [esi]              ; F3 0F 6F 06       (interpreter loads cpu.simd XMM0)
	//   movups [edi], xmm0              ; 0F 11 07          (JIT stores XMM0 from cpu.simd)
	//   nop                             ; 90                (2-insn linear JIT block before MOVSS)
	//   movss  xmm1, [esi+0x10]         ; F3 0F 10 4E 10    (must NOT be miscompiled as 16-byte MOVUPS)
	//   movss  [edi+0x20], xmm1         ; F3 0F 11 4F 20    (must write only 4 bytes, leaving +0x24..+0x2F intact)
	//   movsd  xmm2, [esi+0x20]         ; F2 0F 10 56 20    (must NOT be miscompiled as 16-byte MOVUPS)
	//   movsd  [edi+0x30], xmm2         ; F2 0F 11 57 30    (must write only 8 bytes, leaving +0x38..+0x3F intact)
	//   dec ebx                         ; 4B
	//   jnz loop                        ; 75 E2 (-30 bytes back to movdqu)
	//   hlt                             ; F4
	const code = [
		0xBB, 0x03, 0x00, 0x00, 0x00,
		0xF3, 0x0F, 0x6F, 0x06,
		0x0F, 0x11, 0x07,
		0x90,
		0xF3, 0x0F, 0x10, 0x4E, 0x10,
		0xF3, 0x0F, 0x11, 0x4F, 0x20,
		0xF2, 0x0F, 0x10, 0x56, 0x20,
		0xF2, 0x0F, 0x11, 0x57, 0x30,
		0x4B,
		0x75, 0xE2,
		0xF4,
	];

	const runCase = (enableJit) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, true);
		writeBytes(mem, 0x20000, code);

		// Source at 0x30000
		mem.write32(0x30000, 0x11223344);
		mem.write32(0x30004, 0x55667788);
		mem.write32(0x30008, 0x99AABBCC);
		mem.write32(0x3000C, 0xDDEEFF00);
		mem.write32(0x30010, 0x3F800000); // 1.0f
		mem.write32(0x30014, 0x00300030); // sentinel that MOVSS must NOT load
		mem.write32(0x30020, 0xAAAAAAAA);
		mem.write32(0x30024, 0xBBBBBBBB);
		mem.write32(0x30028, 0x00300030); // sentinel that MOVSD must NOT load

		// Destination at 0x30100 filled with 0xCC sentinels
		for (let i = 0; i < 0x40; i += 4) {
			mem.write32(0x30100 + i, 0xCCCCCCCC);
		}
		// Poison xsaveState.xmm with 0x00300030 to prove JIT reads cpu.simd, not xsaveState.xmm
		cpu.xsaveState.xmm.fill(0x30);

		cpu.eip = 0x20000;
		cpu.regs[6] = 0x30000; // ESI
		cpu.regs[7] = 0x30100; // EDI
		cpu.run(500);
		return { mem, cpu };
	};

	const interp = runCase(false);
	const jit = runCase(true);
	assertCpuEqual(interp.cpu, jit.cpu, 'PM32 XMM sync & MOVSS/MOVSD JIT vs Interpreter');
	assert.equal(jit.mem.read32(0x30100), 0x11223344);
	assert.equal(jit.mem.read32(0x30104), 0x55667788);
	assert.equal(jit.mem.read32(0x30108), 0x99AABBCC);
	assert.equal(jit.mem.read32(0x3010C), 0xDDEEFF00);
	// MOVSS wrote exactly 4 bytes at +0x20, leaving +0x24..+0x2C untouched
	assert.equal(jit.mem.read32(0x30120), 0x3F800000);
	assert.equal(jit.mem.read32(0x30124), 0xCCCCCCCC);
	assert.equal(jit.mem.read32(0x30128), 0xCCCCCCCC);
	assert.equal(jit.mem.read32(0x3012C), 0xCCCCCCCC);
	// MOVSD wrote exactly 8 bytes at +0x30, leaving +0x38..+0x3C untouched
	assert.equal(jit.mem.read32(0x30130), 0xAAAAAAAA);
	assert.equal(jit.mem.read32(0x30134), 0xBBBBBBBB);
	assert.equal(jit.mem.read32(0x30138), 0xCCCCCCCC);
	assert.equal(jit.mem.read32(0x3013C), 0xCCCCCCCC);
	assert.deepEqual(
		Array.from(jit.cpu.simd.xmmU32.subarray(0, 12)),
		Array.from(interp.cpu.simd.xmmU32.subarray(0, 12)),
		'cpu.simd XMM0-XMM2 must match interpreter',
	);
	assert.ok(jit.cpu.jit.getStats().jitExecutions > 0, 'Expected JIT to execute MOVUPS block');
});

test('15. PM32 idle loop with a two-instruction STI window takes a pending interrupt under the JIT', () => {
	// The multiprocessor XP idle loop polls with interrupts open for two NOPs:
	//   0x21000: FA           CLI
	//   0x21001: F3 90        PAUSE           (loop head)
	//   0x21003: FB           STI
	//   0x21004: 90 90        NOP; NOP
	//   0x21006: FA           CLI
	//   0x21007: EB F8        JMP 0x21001
	// IRQ 0 (vector 0x20) is pending the whole time; its handler loads EAX and halts.
	const runCase = (enableJit) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, true);
		writeBytes(mem, 0x21000, [0xFA, 0xF3, 0x90, 0xFB, 0x90, 0x90, 0xFA, 0xEB, 0xF8]);
		writeBytes(mem, 0x22000, [0xB8, 0x34, 0x12, 0x00, 0x00, 0xF4]);
		cpu.idtr = { base: 0x2000, limit: 0x7FF };
		writeIdtGate32(mem, 0x2000, 0x20, 0x08, 0x22000);
		mem.picMaster.vectorBase = 0x20;
		mem.picMaster.imr = 0xFE;
		mem.picSlave.imr = 0xFF;
		cpu.eip = 0x21000;
		cpu.regs[4] = 0x00040000;
		cpu.eflags = 0x00000002;
		// let the loop get hot before the interrupt arrives, so the JIT owns it
		cpu.run(400);
		mem.picMaster.raiseIrq(0);
		cpu.run(2000);
		return cpu;
	};
	const interp = runCase(false);
	const jit = runCase(true);
	assert.equal(interp.eax >>> 0, 0x1234, 'interpreter takes the interrupt in the STI window');
	assert.equal(jit.eax >>> 0, 0x1234, 'JIT takes the interrupt in the STI window');
	assert.equal(jit.halted, true);
	assert.ok(jit.jit.getStats().jitInstructions > 100, 'the loop ran in WASM before the interrupt');
});

test('16. Direct WASM hleCall executes 0xFE 0x38 0xC0 inside JIT blocks (register return, EIP update, restartable fault)', async () => {
	const { CpuException } = await import('./pmode.ts');

	// Case A: 32-bit flat paged mode, caller invokes HLE-trapped function at 0x22000:
	//   0x21000: B8 10 00 00 00   MOV EAX, 0x10
	//   0x21005: B9 25 00 00 00   MOV ECX, 0x25
	//   0x2100A: E8 F1 0F 00 00   CALL 0x22000
	//   0x2100F: 83 C0 07         ADD EAX, 7        (returns here directly from HLE trap)
	//   0x21012: F4               HLT
	//   0x22000: FE 38 C0         CB_GUEST_HLE      (direct WASM call $hleCall)
	const mem = new DosMemory({ memoryMb: 4 });
	const cpu = new Cpu16(mem);
	cpu.jit.enabled = true;
	cpu.jit.hotThreshold = 1;
	setupFlatPmode(mem, cpu, true);

	let hleCalls = 0;
	let sawEipAfterTrap = 0;
	mem.registerCallback(0xC0, (c) => {
		hleCalls++;
		sawEipAfterTrap = c.eip >>> 0;
		const retAddr = c.mmu.readLinear32(c.regs[4] >>> 0, false);
		c.regs[4] = (c.regs[4] + 4) >>> 0;
		c.regs[0] = ((c.regs[0] >>> 0) + (c.regs[1] >>> 0)) >>> 0; // EAX = EAX + ECX = 0x35
		c.eip = retAddr >>> 0;
	}, 'retf');

	writeBytes(mem, 0x21000, [
		0xB8, 0x10, 0x00, 0x00, 0x00,
		0xB9, 0x25, 0x00, 0x00, 0x00,
		0xE8, ...emitRel32(0x2100F, 0x22000),
		0x83, 0xC0, 0x07,
		0x83, 0xC0, 0x01,
		0xF4,
	]);
	writeBytes(mem, 0x22000, [0xFE, 0x38, 0xC0]);

	cpu.eip = 0x21000;
	cpu.regs[4] = 0x00040000;
	cpu.eflags = 0x00000002;
	cpu.run(500);

	assert.equal(cpu.halted, true);
	assert.equal(hleCalls, 1, 'direct WASM hleCall must invoke CB_GUEST_HLE once');
	assert.equal(sawEipAfterTrap, 0x22003, 'hleCall must receive nextEip = trapEip + 3');
	assert.equal(cpu.regs[0] >>> 0, 0x3D, 'EAX must carry HLE return value (0x35) + post-call ADD 7 + ADD 1 = 0x3D');
	assert.equal(cpu.regs[4] >>> 0, 0x00040000, 'ESP must be restored by HLE pop');
	assert.ok(cpu.jit.getStats().compiledBlocks >= 3, 'caller, HLE trap block, and continuation must compile into WASM');

	// Case B: Restartable page fault inside HLE handler raises #PF (vec 14) at exact trap EIP 0x23005.
	const memPf = new DosMemory({ memoryMb: 4 });
	const cpuPf = new Cpu16(memPf);
	cpuPf.jit.enabled = true;
	cpuPf.jit.hotThreshold = 1;
	setupFlatPmode(memPf, cpuPf, true);
	cpuPf.idtr = { base: 0x2000, limit: 0x7FF };
	writeIdtGate32(memPf, 0x2000, 14, 0x08, 0x24000);

	//   0x23000: B8 AA 00 00 00   MOV EAX, 0xAA
	//   0x23005: FE 38 C0         CB_GUEST_HLE (throws restartable #PF)
	//   0x24000: 5B               POP EBX (error code)
	//   0x24001: 5A               POP EDX (faulting EIP)
	//   0x24002: F4               HLT
	writeBytes(memPf, 0x23000, [0xB8, 0xAA, 0x00, 0x00, 0x00, 0xFE, 0x38, 0xC0]);
	writeBytes(memPf, 0x24000, [0x5B, 0x5A, 0xF4]);

	memPf.registerCallback(0xC0, () => {
		throw new CpuException(14, 0x02);
	}, 'retf');

	cpuPf.eip = 0x23000;
	cpuPf.regs[4] = 0x00040000;
	cpuPf.eflags = 0x00000002;
	cpuPf.run(500);

	assert.equal(cpuPf.halted, true);
	assert.equal(cpuPf.regs[0] >>> 0, 0xAA, 'pre-trap register EAX must remain intact across restartable HLE fault');
	assert.equal(cpuPf.regs[3] >>> 0, 0x02, 'IDT #PF handler must receive exact error code 0x02');
	assert.equal(cpuPf.regs[2] >>> 0, 0x23005, 'IDT #PF handler must receive exact restartable trap EIP 0x23005');
});

test('17. DosWasmJit asyncCompile installs hot blocks via WebAssembly.instantiate without sync stall and discards on clearCache', async () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const cpu = new Cpu16(mem);
	setupFlatPmode(mem, cpu, false);
	cpu.jit.hotThreshold = 1;
	cpu.jit.asyncCompile = true;

	// Simple PM32 block at 0x26000: inc eax; inc eax; ret
	writeBytes(mem, 0x26000, [0x40, 0x40, 0xC3]);

	// First execution triggers async WebAssembly.instantiate and returns via interpreter immediately.
	let syncModuleCalls = 0;
	const OrigMod = WebAssembly.Module;
	WebAssembly.Module = function (...args) {
		syncModuleCalls++;
		return new OrigMod(...args);
	};
	try {
		cpu.eip = 0x26000;
		cpu.regs[0] = 10;
		cpu.regs[4] = 0x40000;
		mem.write32(0x40000, 0x26010);
		mem.write8(0x26010, 0xF4); // hlt
		cpu.run(10);
	} finally {
		WebAssembly.Module = OrigMod;
	}
	assert.equal(syncModuleCalls, 0, 'asyncCompile must not invoke synchronous WebAssembly.Module');
	assert.equal(cpu.regs[0] >>> 0, 12);

	// Wait for background WebAssembly.instantiate promise to install the block.
	await new Promise((r) => setTimeout(r, 25));
	assert.ok(cpu.jit.stats.compiledBlocks >= 1, 'async compiled block should be installed in cache');

	// Next execution hits the installed WASM JIT block directly.
	cpu.halted = false;
	cpu.eip = 0x26000;
	cpu.regs[0] = 100;
	cpu.regs[4] = 0x40000;
	mem.write32(0x40000, 0x26010);
	cpu.run(10);
	assert.equal(cpu.regs[0] >>> 0, 102);
	assert.ok(cpu.jit.stats.jitInstructions >= 3, 'second execution must hit async-installed JIT block');

	// clearCache() while compile is pending safely discards stale async result.
	cpu.jit.clearCache();
	const beforeCount = cpu.jit.stats.compiledBlocks;
	cpu.halted = false;
	cpu.eip = 0x26000;
	cpu.regs[4] = 0x40000;
	mem.write32(0x40000, 0x26010);
	cpu.run(10);
	cpu.jit.clearCache();
	await new Promise((r) => setTimeout(r, 25));
	assert.equal(cpu.jit.stats.compiledBlocks, beforeCount, 'stale async compile must be discarded after clearCache');
});

test('18. PM32 JIT Wave 6C: seg overrides (ES/CS/SS/DS), RDTSC, LDMXCSR/STMXCSR, MOVDQU, 8-bit MUL/IMUL/DIV/IDIV, 0x8C/PUSH Sreg, and jitCodeLines match interpreter', () => {
	const memInterp = new DosMemory({ memoryMb: 4 });
	const cpuInterp = new Cpu16(memInterp);
	cpuInterp.jit.enabled = false;

	const memJit = new DosMemory({ memoryMb: 4 });
	const cpuJit = new Cpu16(memJit);
	cpuJit.jit.enabled = true;
	cpuJit.jit.hotThreshold = 1;

	for (const [mem, cpu] of [[memInterp, cpuInterp], [memJit, cpuJit]]) {
		setupFlatPmode(mem, cpu, true);
		const fsDesc = {
			selector: 0x30, base: 0x51000, limit: 0xFFF,
			access: 0x93, granularity: 0x40, is32: true, dpl: 0, present: true, type: 0x03,
		};
		const gsDesc = {
			selector: 0x38, base: 0x52000, limit: 0xFFF,
			access: 0x93, granularity: 0x40, is32: true, dpl: 0, present: true, type: 0x03,
		};
		cpu.setSegmentCache(4, fsDesc);
		cpu.setSegmentCache(5, gsDesc);
		cpu.idtr = { base: 0x2000, limit: 0x7FF };
		writeIdtGate32(mem, 0x2000, 13, 0x08, 0x29000); // #GP handler

		// Scratch data at 0x60000 and 0x28400 (same 4 KiB page 0x28000 as code!)
		mem.write32(0x60000, 0x11223344);
		mem.write32(0x60004, 0x55667788);
		mem.write32(0x60008, 0x99AABBCC);
		mem.write32(0x6000C, 0xDDEEFF00);
		mem.write32(0x60010, 0x00001F80); // valid MXCSR
		mem.write32(0x60014, 0x12345678);

		// Program at 0x28000 (paged):
		// - DS:/SS:/ES:/CS: overrides on loads/stores/branches
		// - MOVDQU load (F3 0F 6F), LDMXCSR/STMXCSR (0F AE /2, /3), MOVDQU store (F3 0F 7F)
		// - MOV reg/mem, Sreg (8C), PUSH ES/CS/SS/DS/FS/GS
		// - 8-bit MUL/IMUL/DIV/IDIV (F6 /4../7)
		// - RDTSC (0F 31) before and inside a loop + CALL/RET to helper
		// - Same-page write to 0x28400 (non-code cache line on code page 0x28000)
		const code = [
			// DS: MOV EAX, [0x60000]
			0x3E, 0xA1, 0x00, 0x00, 0x06, 0x00,
			// SS: ADD EAX, [0x60014]
			0x36, 0x03, 0x05, 0x14, 0x00, 0x06, 0x00,
			// ES: MOV [0x60020], EAX
			0x26, 0xA3, 0x20, 0x00, 0x06, 0x00,
			// CS: MOV EBX, [0x60004]
			0x2E, 0x8B, 0x1D, 0x04, 0x00, 0x06, 0x00,
			// MOVDQU XMM0, [0x60000]
			0xF3, 0x0F, 0x6F, 0x05, 0x00, 0x00, 0x06, 0x00,
			// MOVDQU [0x60030], XMM0
			0xF3, 0x0F, 0x7F, 0x05, 0x30, 0x00, 0x06, 0x00,
			// LDMXCSR [0x60010] -> set 0x1F80; STMXCSR [0x60040]
			0x0F, 0xAE, 0x15, 0x10, 0x00, 0x06, 0x00,
			0x0F, 0xAE, 0x1D, 0x40, 0x00, 0x06, 0x00,
			// MOV ECX, FS (8C E1); MOV [0x60044], GS (8C 2D ...)
			0x8C, 0xE1,
			0x8C, 0x2D, 0x44, 0x00, 0x06, 0x00,
			// PUSH ES, PUSH CS, PUSH SS, PUSH DS, PUSH FS, PUSH GS
			0x06, 0x0E, 0x16, 0x1E, 0x0F, 0xA0, 0x0F, 0xA8,
			// 8-bit MUL/IMUL/DIV/IDIV: AL=0x80, BL=0x03 -> MUL BL (AX=0x0180, CF=OF=1)
			0xB0, 0x80, 0xB3, 0x03, 0xF6, 0xE3,
			// IMUL BL: AL=-5 (0xFB), BL=4 -> AX=-20 (0xFFEC), CF=OF=0
			0xB0, 0xFB, 0xB3, 0x04, 0xF6, 0xEB,
			// DIV BL: AX=0x0105 (261), BL=10 -> AL=26, AH=1
			0x66, 0xB8, 0x05, 0x01, 0xB3, 0x0A, 0xF6, 0xF3,
			// IDIV BL: AX=-100 (0xFF9C), BL=9 -> AL=-11 (0xF5), AH=-1 (0xFF)
			0x66, 0xB8, 0x9C, 0xFF, 0xB3, 0x09, 0xF6, 0xFB,
			// Save AX in ESI, then write same-page data at 0x28400 (tests jitCodeLines)
			0x8B, 0xF0,
			0xC7, 0x05, 0x00, 0x84, 0x02, 0x00, 0xAA, 0xBB, 0xCC, 0xDD,
			// RDTSC -> store EAX, EDX into [0x60050], [0x60054]
			0x0F, 0x31,
			0x89, 0x05, 0x50, 0x00, 0x06, 0x00,
			0x89, 0x15, 0x54, 0x00, 0x06, 0x00,
			// CS-hinted JNZ forward +3 (taken since ECX=0x30 != 0)
			0x85, 0xC9,
			0x2E, 0x75, 0x02,
			0xEB, 0x00,
			// CALL 0x28200 twice (tests monomorphic RET chaining)
			0xE8, 0x00, 0x00, 0x00, 0x00, // patched below
			0xE8, 0x00, 0x00, 0x00, 0x00, // patched below
			// Loop 3 times with RDTSC inside loop body
			0xB9, 0x03, 0x00, 0x00, 0x00,
			// loop_head (offset L):
			0x0F, 0x31,
			0x01, 0xC6, // ADD ESI, EAX
			0x49,       // DEC ECX
			0x75, 0xFA, // JNZ -6 (back to 0F 31)
			0xF4,       // HLT
		];
		// Patch the two CALL rel32s to 0x28200
		const call1Pos = code.length - 22;
		const call2Pos = code.length - 17;
		const rel1 = (0x28200 - (0x28000 + call1Pos + 4)) | 0;
		const rel2 = (0x28200 - (0x28000 + call2Pos + 4)) | 0;
		for (let i = 0; i < 4; i++) {
			code[call1Pos + i] = (rel1 >>> (i * 8)) & 0xFF;
			code[call2Pos + i] = (rel2 >>> (i * 8)) & 0xFF;
		}
		writeBytes(mem, 0x28000, code);

		// Helper at 0x28200: INC EDI; RET
		writeBytes(mem, 0x28200, [0x47, 0xC3]);

		cpu.eip = 0x28000;
		cpu.regs[4] = 0x00040000;
		cpu.regs[7] = 10; // EDI
		cpu.eflags = 0x00000002;
		cpu.cycles = 1000;
	}

	cpuInterp.run(500);
	cpuJit.run(500);

	assert.equal(cpuInterp.halted, true);
	assert.equal(cpuJit.halted, true);
	assertCpuEqual(cpuInterp, cpuJit, 'PM32 Wave 6C parity');
	assert.equal(cpuJit.regs[7] >>> 0, 12, 'EDI must increment twice via CALL/RET');
	assert.equal(cpuJit.cycles, cpuInterp.cycles, 'Cycle count including RDTSC must match');
	assert.equal(memJit.read32(0x60050), memInterp.read32(0x60050), 'RDTSC EAX must match');
	assert.equal(memJit.read32(0x60054), memInterp.read32(0x60054), 'RDTSC EDX must match');
	assert.equal(memJit.read32(0x60040), 0x00001F80, 'STMXCSR must write MXCSR');
	assert.equal(memJit.read32(0x60030), 0x11223344, 'MOVDQU lane 0 must match');
	assert.equal(memJit.read32(0x6003C), 0xDDEEFF00, 'MOVDQU lane 3 must match');
	assert.equal(memJit.read32(0x28400) >>> 0, 0xDDCCBBAA, 'same-page non-code write must succeed');
	assert.equal(memJit.read16(0x60044), 0x0038, 'MOV m16, GS must store selector 0x38');
	assert.equal(memJit.read32(0x3FFE8), 0x0038, 'PUSH GS must push 0x38');
	assert.ok(cpuJit.jit.getStats().jitExecutions >= 4, 'JIT must execute main, helper, and RDTSC loop');

	// Verify SMC write to compiled code line at 0x28200 still invalidates the JIT block!
	cpuJit.halted = false;
	cpuJit.eip = 0x28200;
	cpuJit.regs[4] = 0x00040000;
	memJit.write32(0x40000, 0x28210);
	memJit.write8(0x28210, 0xF4);
	// Write code at 0x281F8 that patches 0x28200 from INC EDI (0x47) to DEC EDI (0x4F) then jumps to 0x28200
	writeBytes(memJit, 0x281F0, [
		0xC6, 0x05, 0x00, 0x82, 0x02, 0x00, 0x4F, // MOV BYTE [0x28200], 0x4F (DEC EDI)
		0xEB, 0x07,                               // JMP 0x28200
	]);
	cpuJit.eip = 0x281F0;
	cpuJit.run(50);
	assert.equal(cpuJit.halted, true);
	assert.equal(cpuJit.regs[7] >>> 0, 11, 'SMC write to compiled code line must invalidate 0x28200 and execute DEC EDI');

	// Verify CS: write (2E 89 ...) bails out cleanly to interpreter so #GP(0) fires
	cpuJit.halted = false;
	cpuJit.eip = 0x28300;
	cpuJit.regs[0] = 0x12345678;
	writeBytes(memJit, 0x28300, [0x2E, 0x89, 0x05, 0x20, 0x00, 0x06, 0x00]); // MOV CS:[0x60020], EAX -> #GP(0)
	writeBytes(memJit, 0x29000, [0x58, 0xF4]); // #GP handler: POP EAX (err=0); HLT
	cpuJit.run(20);
	assert.equal(cpuJit.halted, true);
	assert.equal(cpuJit.regs[0] >>> 0, 0, 'CS: write must raise #GP(0) via interpreter bailout');
});

test('19. PM32 JIT Wave 13C: v128 SSE2/SSSE3 ops, cross-page unaligned MOVDQU, multi-byte NOPs, dirty spill on loop #PF, and stepColdBurst32 match interpreter', () => {
	const memInterp = new DosMemory({ memoryMb: 4 });
	const cpuInterp = new Cpu16(memInterp);
	cpuInterp.jit.enabled = false;

	const memJit = new DosMemory({ memoryMb: 4 });
	const cpuJit = new Cpu16(memJit);
	cpuJit.jit.enabled = true;
	cpuJit.jit.hotThreshold = 1;

	for (const [mem, cpu] of [[memInterp, cpuInterp], [memJit, cpuJit]]) {
		setupFlatPmode(mem, cpu, true);
		cpu.cr4 |= 0x200; // CR4.OSFXSR=1 for SSE

		// Source vectors at 0x61000 & cross-page 0x62FF8..0x63008
		writeBytes(mem, 0x61000, [
			0x01, 0x80, 0x03, 0xFE, 0x10, 0x90, 0x7F, 0xFF,
			0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88,
		]);
		writeBytes(mem, 0x61010, [
			0x01, 0x00, 0x03, 0x00, 0x10, 0x00, 0x7F, 0x00,
			0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11,
		]);
		// PSHUFB shuffle mask (sets lane with bit 7 set to 0)
		writeBytes(mem, 0x61020, [
			0x03, 0x02, 0x80, 0x00, 0x07, 0xFF, 0x05, 0x04,
			0x0F, 0x0E, 0x0D, 0x0C, 0x81, 0x01, 0x02, 0x03,
		]);
		// Cross-page 16-byte buffer at 0x62FF8..0x63007
		writeBytes(mem, 0x62FF8, [
			0xA1, 0xB2, 0xC3, 0xD4, 0xE5, 0xF6, 0x07, 0x18,
			0x29, 0x3A, 0x4B, 0x5C, 0x6D, 0x7E, 0x8F, 0x90,
		]);

		const code = [
			// Multi-byte NOPs: 0F 1F 44 00 00, 66 0F 1F 84 00 00 00 00 00
			0x0F, 0x1F, 0x44, 0x00, 0x00,
			0x66, 0x0F, 0x1F, 0x84, 0x00, 0x00, 0x00, 0x00, 0x00,
			// MOVDQA xmm0, [0x61000] (66 0F 6F 05 ...)
			0x66, 0x0F, 0x6F, 0x05, 0x00, 0x10, 0x06, 0x00,
			// MOVUPS xmm1, [0x61010] (0F 10 0D ...)
			0x0F, 0x10, 0x0D, 0x10, 0x10, 0x06, 0x00,
			// MOVAPS xmm2, xmm0 (0F 28 D0)
			0x0F, 0x28, 0xD0,
			// PCMPEQB xmm2, xmm1 (66 0F 74 D1)
			0x66, 0x0F, 0x74, 0xD1,
			// PMOVMSKB eax, xmm2 (66 0F D7 C2)
			0x66, 0x0F, 0xD7, 0xC2,
			// PSHUFD xmm3, xmm0, 0x1B (66 0F 70 D8 1B)
			0x66, 0x0F, 0x70, 0xD8, 0x1B,
			// PSHUFB xmm3, [0x61020] (66 0F 38 00 1D ...)
			0x66, 0x0F, 0x38, 0x00, 0x1D, 0x20, 0x10, 0x06, 0x00,
			// PANDN xmm2, xmm0 (66 0F DF D0 -> xmm0 & ~xmm2)
			0x66, 0x0F, 0xDF, 0xD0,
			// POR xmm2, xmm1 (66 0F EB D1)
			0x66, 0x0F, 0xEB, 0xD1,
			// PUNPCKLBW xmm2, xmm1 (66 0F 60 D1)
			0x66, 0x0F, 0x60, 0xD1,
			// PSLLDQ xmm2, 3 (66 0F 73 FA 03)
			0x66, 0x0F, 0x73, 0xFA, 0x03,
			// PSRAW xmm2, 20 (clamped to 15) (66 0F 71 E2 14)
			0x66, 0x0F, 0x71, 0xE2, 0x14,
			// MOVD xmm4, eax (66 0F 6E E0)
			0x66, 0x0F, 0x6E, 0xE0,
			// PSRLD xmm4, 32 (zeros) (66 0F 72 D4 20)
			0x66, 0x0F, 0x72, 0xD4, 0x20,
			// MOVD ecx, xmm4 (66 0F 7E E1)
			0x66, 0x0F, 0x7E, 0xE1,
			// MOVDQU xmm5, [0x62FF8] cross-page (F3 0F 6F 2D ...)
			0xF3, 0x0F, 0x6F, 0x2D, 0xF8, 0x2F, 0x06, 0x00,
			// MOVDQU [0x61040], xmm3 (F3 0F 7F 1D ...)
			0xF3, 0x0F, 0x7F, 0x1D, 0x40, 0x10, 0x06, 0x00,
			// MOVQ xmm6, [0x62FF8] (F3 0F 7E 35 ...)
			0xF3, 0x0F, 0x7E, 0x35, 0xF8, 0x2F, 0x06, 0x00,
			// MOVQ [0x61050], xmm6 (66 0F D6 35 ...)
			0x66, 0x0F, 0xD6, 0x35, 0x50, 0x10, 0x06, 0x00,
			// MOVDQU [0x633F8], xmm5 cross-page store test? Keep inside 0x63FF8 cross-page store!
			0xF3, 0x0F, 0x7F, 0x2D, 0xF8, 0x3F, 0x06, 0x00,
			// HLT
			0xF4,
		];
		writeBytes(mem, 0x2A000, code);
		cpu.eip = 0x2A000;
		cpu.regs[4] = 0x00040000;
		cpu.eflags = 0x00000002;
	}

	cpuInterp.run(200);
	cpuJit.run(200);

	assert.equal(cpuInterp.halted, true);
	assert.equal(cpuJit.halted, true);
	assertCpuEqual(cpuInterp, cpuJit, 'Wave 13C SSE2/SSSE3 parity');
	for (let off = 0; off < 16; off += 4) {
		assert.equal(memJit.read32(0x61040 + off), memInterp.read32(0x61040 + off), `0x61040+${off} mismatch`);
		assert.equal(memJit.read32(0x63FF8 + off), memInterp.read32(0x63FF8 + off), `0x63FF8+${off} mismatch`);
	}
	assert.equal(memJit.read32(0x61050), memInterp.read32(0x61050), 'MOVQ low mismatch');
	assert.equal(memJit.read32(0x61054), memInterp.read32(0x61054), 'MOVQ high mismatch');

	// Verify 2-pass dirty-register spill inside a self-loop on #PF + stepColdBurst32 parity
	for (const useJit of [false, true]) {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = useJit;
		cpu.jit.hotThreshold = useJit ? 1 : 96;
		setupFlatPmode(mem, cpu, true);

		// Unmap linear page 0x90000 in page table (PDE/PTE index for 0x90000 = 0x90)
		// Page directory at 0x10000, first PT at 0x11000 -> PTE 0x90 at 0x11000 + 0x90*4 = 0x11240
		mem.write32(0x11240, 0);
		cpu.mmu.flushTlb(true);

		// Loop at 0x2B000:
		//   8B 06       MOV EAX, [ESI]    ; faults on iter 2 when ESI becomes 0x90000
		//   83 C3 07    ADD EBX, 7        ; dirties EBX and EFLAGS AFTER the memory read!
		//   81 C6 00 10 00 00 ADD ESI, 0x1000
		//   EB F3       JMP 0x2B000 (rel8 = -13 = 0xF3)
		writeBytes(mem, 0x2B000, [
			0x8B, 0x06,
			0x83, 0xC3, 0x07,
			0x81, 0xC6, 0x00, 0x10, 0x00, 0x00,
			0xEB, 0xF3,
		]);
		// #PF handler at 0x29000 (IDT 14 set by setupFlatPmode): F4 HLT
		writeBytes(mem, 0x29000, [0xF4]);

		cpu.eip = 0x2B000;
		cpu.regs[0] = 0;
		cpu.regs[3] = 100; // EBX starts at 100 -> must become 114 after 2 iterations before #PF
		cpu.regs[6] = 0x8E000; // ESI -> 0x8E000 -> 0x8F000 -> 0x90000 (fault!)
		cpu.regs[4] = 0x40000;
		mem.write32(0x8E000, 0x12345678);
		mem.write32(0x8F000, 0x9ABCDEF0);

		cpu.run(50);
		assert.equal(cpu.halted, true);
		assert.equal(cpu.regs[3] >>> 0, 114, `EBX dirty across loop iterations must spill on #PF (jit=${useJit})`);
		assert.equal(cpu.regs[0] >>> 0, 0x9ABCDEF0, `EAX must hold iter 1 value before iter 2 #PF (jit=${useJit})`);
		assert.equal(cpu.mmu.cr2 >>> 0, 0x90000, `CR2 must be 0x90000 (jit=${useJit})`);
	}

	// Verify stepColdBurst32 (hotThreshold=96, jit enabled) matches interpreter on multi-instruction cold sequence + branchRel
	const memColdRef = new DosMemory({ memoryMb: 4 });
	const cpuColdRef = new Cpu16(memColdRef);
	cpuColdRef.jit.enabled = false;

	const memCold = new DosMemory({ memoryMb: 4 });
	const cpuCold = new Cpu16(memCold);
	cpuCold.jit.enabled = true;
	cpuCold.jit.hotThreshold = 96;

	for (const [mem, cpu] of [[memColdRef, cpuColdRef], [memCold, cpuCold]]) {
		setupFlatPmode(mem, cpu, true);
		// Cold function at 0x2C000:
		// 0x2C000: B8 05 00 00 00   MOV EAX, 5
		// 0x2C005: BB 00 00 00 00   MOV EBX, 0
		// 0x2C00A: 01 C3            ADD EBX, EAX   <-- intra-page loop
		// 0x2C00C: 48               DEC EAX
		// 0x2C00D: 75 FB            JNZ 0x2C00A
		// 0x2C00F: E8 06 00 00 00   CALL 0x2C01A
		// 0x2C014: 89 1D 00 10 06 00 MOV [0x61000], EBX
		// 0x2C01A_prev... F4        HLT
		// 0x2C01B: 83 C3 2A         ADD EBX, 42
		// 0x2C01E: C3               RET
		writeBytes(mem, 0x2C000, [
			0xB8, 0x05, 0x00, 0x00, 0x00,
			0xBB, 0x00, 0x00, 0x00, 0x00,
			0x01, 0xC3,
			0x48,
			0x75, 0xFB,
			0xE8, 0x07, 0x00, 0x00, 0x00, // CALL 0x2C01B (0x2C014 + 7 = 0x2C01B)
			0x89, 0x1D, 0x00, 0x10, 0x06, 0x00,
			0xF4,
			0x83, 0xC3, 0x2A,
			0xC3,
		]);
		cpu.eip = 0x2C000;
		cpu.regs[4] = 0x40000;
		cpu.eflags = 0x00000002;
	}
	cpuColdRef.run(200);
	cpuCold.run(200);
	assert.equal(cpuCold.halted, true);
	assertCpuEqual(cpuColdRef, cpuCold, 'stepColdBurst32 parity');
	assert.equal(memCold.read32(0x61000), 57, '5+4+3+2+1 + 42 must equal 57');
});

test('20. PM32 JIT Wave 16B: scalar FP, packed FP, CMP, SSE3, NaN/MXCSR/unaligned/#NM/#UD bailouts match Cpu16 bit-for-bit', () => {
	const f32Bits = (v) => {
		const b = new ArrayBuffer(4);
		new Float32Array(b)[0] = v;
		return new Uint32Array(b)[0] >>> 0;
	};
	const f64Words = (v) => {
		const b = new ArrayBuffer(8);
		new Float64Array(b)[0] = v;
		const u = new Uint32Array(b);
		return [u[0] >>> 0, u[1] >>> 0];
	};
	const writeF32 = (mem, addr, v) => mem.write32(addr, f32Bits(v));
	const writeF64 = (mem, addr, v) => {
		const [lo, hi] = f64Words(v);
		mem.write32(addr, lo);
		mem.write32(addr + 4, hi);
	};
	const modrmMem32 = (reg, disp32) => [
		(reg << 3) | 5,
		disp32 & 0xFF,
		(disp32 >>> 8) & 0xFF,
		(disp32 >>> 16) & 0xFF,
		(disp32 >>> 24) & 0xFF,
	];

	// Part A: Differential parity of all scalar FP, packed FP, conversions, comparisons, SSE3, and string MOVSD.
	const memInterp = new DosMemory({ memoryMb: 4 });
	const cpuInterp = new Cpu16(memInterp);
	cpuInterp.jit.enabled = false;

	const memJit = new DosMemory({ memoryMb: 4 });
	const cpuJit = new Cpu16(memJit);
	cpuJit.jit.enabled = true;
	cpuJit.jit.hotThreshold = 1;

	for (const [mem, cpu] of [[memInterp, cpuInterp], [memJit, cpuJit]]) {
		setupFlatPmode(mem, cpu, true);

		// Aligned 16-byte vectors & scalars at 0x62000..
		// 0x62000: f32[4] = [1.5, -2.25, 4.0, -0.0]
		writeF32(mem, 0x62000, 1.5);
		writeF32(mem, 0x62004, -2.25);
		writeF32(mem, 0x62008, 4.0);
		writeF32(mem, 0x6200C, -0.0);
		// 0x62010: f32[4] = [2.5, 3.0, 0.5, +0.0]
		writeF32(mem, 0x62010, 2.5);
		writeF32(mem, 0x62014, 3.0);
		writeF32(mem, 0x62018, 0.5);
		writeF32(mem, 0x6201C, +0.0);
		// 0x62020: f64[2] = [9.0, -0.0]
		writeF64(mem, 0x62020, 9.0);
		writeF64(mem, 0x62028, -0.0);
		// 0x62030: f64[2] = [3.0, +0.0]
		writeF64(mem, 0x62030, 3.0);
		writeF64(mem, 0x62038, +0.0);
		// 0x62040: f32 3.75 (for MOVSS / CVTTSS2SI)
		writeF32(mem, 0x62040, 3.75);
		// 0x62048: f64 -7.75 (for MOVSD / CVTTSD2SI)
		writeF64(mem, 0x62048, -7.75);
		// 0x62050: i32 -1234567 (for CVTSI2SS / CVTSI2SD)
		mem.write32(0x62050, (-1234567) >>> 0);
		// 0x62058..0x62068: special f32/f64 values for CVTT*2SI sentinel tests
		writeF32(mem, 0x62058, 2147483648.0);  // overflow -> 0x80000000
		writeF64(mem, 0x62060, 2147483647.9);  // trunc -> 2147483647, nearest -> 0x80000000
		writeF64(mem, 0x62068, -2147483649.0); // underflow -> 0x80000000
		mem.write32(0x62070, 0x7FC00001);      // f32 QNaN
		mem.write32(0x62074, 0x00000001);      // f32 denormal (UCOMISS bailout test)
		writeF64(mem, 0x62078, Infinity);      // f64 +Inf
		// 0x62080: sentinel output buffer
		for (let i = 0; i < 0x80; i += 4) mem.write32(0x62080 + i, 0xDEADBEEF);
		// 0x62100: string MOVSD source
		mem.write32(0x62100, 0xCAFEBABE);
		// 0x62FF8: cross-page buffer for LDDQU
		for (let i = 0; i < 16; i++) mem.write8(0x62FF8 + i, 0x10 + i);

		// Pre-seed XMM0..XMM7 with distinct bit patterns to verify upper-lane preservation vs zeroing.
		for (let r = 0; r < 8; r++) {
			for (let l = 0; l < 4; l++) {
				cpu.simd.xmmU32[r * 4 + l] = ((0xA0 + r) << 24) | ((l + 1) << 16) | 0x5A5A;
			}
		}

		const code = [
			// MOVAPS xmm0, [0x62000]
			0x0F, 0x28, ...modrmMem32(0, 0x62000),
			// MOVAPS xmm1, [0x62010]
			0x0F, 0x28, ...modrmMem32(1, 0x62010),
			// MOVSS xmm2, [0x62040] (must zero bits 32..127)
			0xF3, 0x0F, 0x10, ...modrmMem32(2, 0x62040),
			// MOVSS xmm3, xmm2 (reg-reg 0x10: must preserve bits 32..127 of xmm3)
			0xF3, 0x0F, 0x10, 0xDA,
			// MOVSS xmm4, xmm0 (reg-reg 0x11: F3 0F 11 C4 -> rm=4, reg=0 -> preserves bits 32..127 of xmm4)
			0xF3, 0x0F, 0x11, 0xC4,
			// MOVSS [0x62080], xmm2
			0xF3, 0x0F, 0x11, ...modrmMem32(2, 0x62080),
			// MOVSD xmm5, [0x62048] (must zero bits 64..127)
			0xF2, 0x0F, 0x10, ...modrmMem32(5, 0x62048),
			// MOVSD xmm6, xmm5 (reg-reg 0x10: must preserve bits 64..127 of xmm6)
			0xF2, 0x0F, 0x10, 0xF5,
			// MOVSD xmm7, xmm5 (reg-reg 0x11: F2 0F 11 EF -> rm=7, reg=5 -> preserves bits 64..127 of xmm7)
			0xF2, 0x0F, 0x11, 0xEF,
			// MOVSD [0x62090], xmm5
			0xF2, 0x0F, 0x11, ...modrmMem32(5, 0x62090),

			// Scalar f32 arithmetic on xmm3 (upper 96 bits must remain preserved):
			// ADDSS xmm3, xmm1; SUBSS xmm3, [0x62014]; MULSS xmm3, xmm0; DIVSS xmm3, [0x62008]
			0xF3, 0x0F, 0x58, 0xD9,
			0xF3, 0x0F, 0x5C, ...modrmMem32(3, 0x62014),
			0xF3, 0x0F, 0x59, 0xD8,
			0xF3, 0x0F, 0x5E, ...modrmMem32(3, 0x62008),
			// SQRTSS xmm3, [0x62008]
			0xF3, 0x0F, 0x51, ...modrmMem32(3, 0x62008),
			// MINSS xmm3, [0x6200C] (-0.0) & MAXSS xmm3, [0x6201C] (+0.0)
			0xF3, 0x0F, 0x5D, ...modrmMem32(3, 0x6200C),
			0xF3, 0x0F, 0x5F, ...modrmMem32(3, 0x6201C),
			// MINSS xmm4, [0x6200C] (-0.0) when xmm4 has 1.5; then test MINSS(-0.0, +0.0)
			0xF3, 0x0F, 0x10, ...modrmMem32(2, 0x6200C), // xmm2 = -0.0
			0xF3, 0x0F, 0x5D, ...modrmMem32(2, 0x6201C), // minss(-0.0, +0.0) -> +0.0

			// Scalar f64 arithmetic on xmm6 (upper 64 bits must remain preserved):
			// ADDSD xmm6, [0x62020]; SUBSD xmm6, [0x62030]; MULSD xmm6, [0x62020]; DIVSD xmm6, [0x62030]
			0xF2, 0x0F, 0x58, ...modrmMem32(6, 0x62020),
			0xF2, 0x0F, 0x5C, ...modrmMem32(6, 0x62030),
			0xF2, 0x0F, 0x59, ...modrmMem32(6, 0x62020),
			0xF2, 0x0F, 0x5E, ...modrmMem32(6, 0x62030),
			// SQRTSD xmm6, [0x62020]
			0xF2, 0x0F, 0x51, ...modrmMem32(6, 0x62020),
			// MINSD xmm6, [0x62038] (+0.0); MAXSD xmm6, [0x62028] (-0.0)
			0xF2, 0x0F, 0x5D, ...modrmMem32(6, 0x62038),
			0xF2, 0x0F, 0x5F, ...modrmMem32(6, 0x62028),

			// Conversions:
			// CVTSI2SS xmm3, [0x62050] & CVTSI2SD xmm6, eax (eax=42)
			0xB8, 0x2A, 0x00, 0x00, 0x00,
			0xF3, 0x0F, 0x2A, ...modrmMem32(3, 0x62050),
			0xF2, 0x0F, 0x2A, 0xF0,
			// CVTSS2SD xmm7, xmm3 & CVTSD2SS xmm4, xmm6
			0xF3, 0x0F, 0x5A, 0xFB,
			0xF2, 0x0F, 0x5A, 0xE6,
			// CVTTSS2SI ecx, [0x62040] (3.75 -> 3)
			0xF3, 0x0F, 0x2C, ...modrmMem32(1, 0x62040),
			// CVTTSD2SI edx, [0x62048] (-7.75 -> -7)
			0xF2, 0x0F, 0x2C, ...modrmMem32(2, 0x62048),
			// CVTTSS2SI ebx, [0x62058] (2^31 -> 0x80000000 sentinel)
			0xF3, 0x0F, 0x2C, ...modrmMem32(3, 0x62058),
			// CVTTSD2SI eax, [0x62060] (2147483647.9 -> 2147483647)
			0xF2, 0x0F, 0x2C, ...modrmMem32(0, 0x62060),
			// PUSH EAX
			0x50,
			// CVTSD2SI eax, [0x62060] (nearest 2147483647.9 -> 2147483648 -> 0x80000000 sentinel)
			0xF2, 0x0F, 0x2D, ...modrmMem32(0, 0x62060),
			0x50,
			// CVTTSD2SI eax, [0x62068] (-2147483649.0 -> 0x80000000)
			0xF2, 0x0F, 0x2C, ...modrmMem32(0, 0x62068),
			0x50,
			// CVTTSS2SI eax, [0x62070] (QNaN -> 0x80000000)
			0xF3, 0x0F, 0x2C, ...modrmMem32(0, 0x62070),
			0x50,
			// CVTTSD2SI eax, [0x62078] (+Inf -> 0x80000000)
			0xF2, 0x0F, 0x2C, ...modrmMem32(0, 0x62078),
			0x50,

			// Comparisons (push EFLAGS after each):
			// UCOMISS xmm0, xmm1 (1.5 < 2.5 -> CF=1)
			0x0F, 0x2E, 0xC1, 0x9C,
			// COMISS xmm2, [0x6200C] (+0.0 == -0.0 -> ZF=1)
			0x0F, 0x2F, ...modrmMem32(2, 0x6200C), 0x9C,
			// UCOMISD xmm5, [0x62020] (-7.75 < 9.0 -> CF=1)
			0x66, 0x0F, 0x2E, ...modrmMem32(5, 0x62020), 0x9C,
			// COMISD xmm6, xmm6 (42.0 == 42.0 -> ZF=1)
			0x66, 0x0F, 0x2F, 0xF6, 0x9C,
			// UCOMISS xmm0, [0x62070] (QNaN -> bailout -> ZF=PF=CF=1)
			0x0F, 0x2E, ...modrmMem32(0, 0x62070), 0x9C,
			// UCOMISS xmm0, [0x62074] (denormal -> bailout)
			0x0F, 0x2E, ...modrmMem32(0, 0x62074), 0x9C,

			// Packed FP PS: ADDPS, SUBPS, MULPS, DIVPS, SQRTPS, MINPS, MAXPS
			0x0F, 0x58, ...modrmMem32(0, 0x62010), // ADDPS xmm0, [0x62010]
			0x0F, 0x5C, 0xC1,                      // SUBPS xmm0, xmm1
			0x0F, 0x59, 0xC1,                      // MULPS xmm0, xmm1
			0x0F, 0x5E, ...modrmMem32(0, 0x62010), // DIVPS xmm0, [0x62010]
			0x0F, 0x51, ...modrmMem32(2, 0x62000), // SQRTPS xmm2, [0x62000]
			0x0F, 0x5D, ...modrmMem32(2, 0x62010), // MINPS xmm2, [0x62010]
			0x0F, 0x5F, ...modrmMem32(2, 0x62000), // MAXPS xmm2, [0x62000]

			// Packed FP PD: ADDPD, SUBPD, MULPD, DIVPD, SQRTPD, MINPD, MAXPD
			0x66, 0x0F, 0x28, ...modrmMem32(4, 0x62020), // MOVAPD xmm4, [0x62020]
			0x66, 0x0F, 0x58, ...modrmMem32(4, 0x62030), // ADDPD xmm4, [0x62030]
			0x66, 0x0F, 0x5C, ...modrmMem32(4, 0x62030), // SUBPD xmm4, [0x62030]
			0x66, 0x0F, 0x59, ...modrmMem32(4, 0x62030), // MULPD xmm4, [0x62030]
			0x66, 0x0F, 0x5E, ...modrmMem32(4, 0x62030), // DIVPD xmm4, [0x62030]
			0x66, 0x0F, 0x51, ...modrmMem32(5, 0x62020), // SQRTPD xmm5, [0x62020]
			0x66, 0x0F, 0x5D, ...modrmMem32(5, 0x62030), // MINPD xmm5, [0x62030]
			0x66, 0x0F, 0x5F, ...modrmMem32(5, 0x62020), // MAXPD xmm5, [0x62020]

			// CMPSS, CMPSD, CMPPS, CMPPD
			0xF3, 0x0F, 0xC2, 0xC1, 0x01,          // CMPSS xmm0, xmm1, 1 (LT)
			0xF2, 0x0F, 0xC2, 0xE5, 0x02,          // CMPSD xmm4, xmm5, 2 (LE)
			0x0F, 0xC2, ...modrmMem32(0, 0x62010), 0x04, // CMPPS xmm0, [0x62010], 4 (NEQ)
			0x66, 0x0F, 0xC2, ...modrmMem32(4, 0x62030), 0x00, // CMPPD xmm4, [0x62030], 0 (EQ)

			// SSE3: LDDQU, MOVDDUP, MOVSLDUP, MOVSHDUP
			0xF2, 0x0F, 0xF0, ...modrmMem32(1, 0x62FF8), // LDDQU xmm1, [0x62FF8]
			0xF2, 0x0F, 0x12, ...modrmMem32(2, 0x62048), // MOVDDUP xmm2, [0x62048]
			0xF3, 0x0F, 0x12, 0xC9,                      // MOVSLDUP xmm1, xmm1
			0xF3, 0x0F, 0x16, ...modrmMem32(3, 0x62000), // MOVSHDUP xmm3, [0x62000]

			// String MOVSD (0xA5) in the same block must still copy 4 bytes [ESI]->[EDI]
			0xBE, 0x00, 0x21, 0x06, 0x00, // MOV ESI, 0x62100
			0xBF, 0xA0, 0x20, 0x06, 0x00, // MOV EDI, 0x620A0
			0xA5,                         // MOVSD

			// NaN-output bailout: DIVSS(0.0, 0.0) -> 0xFFC00000; SQRTSS(-1.0) -> 0xFFC00000
			0xF3, 0x0F, 0x10, ...modrmMem32(7, 0x6201C), // MOVSS xmm7, +0.0
			0xF3, 0x0F, 0x5E, ...modrmMem32(7, 0x6201C), // DIVSS xmm7, +0.0 (NaN bailout)
			0xF3, 0x0F, 0x51, ...modrmMem32(6, 0x62004), // SQRTSS xmm6, -2.25 (NaN bailout)
			0xF4,
		];

		writeBytes(mem, 0x2D000, code);
		cpu.eip = 0x2D000;
		cpu.regs[4] = 0x00040000;
		cpu.eflags = 0x00000002;
	}

	cpuInterp.run(500);
	cpuJit.run(500);

	assert.equal(cpuInterp.halted, true);
	assert.equal(cpuJit.halted, true);
	assertCpuEqual(cpuInterp, cpuJit, 'Wave 16B scalar/packed FP parity');
	assert.deepEqual(
		Array.from(cpuJit.simd.xmmU32.subarray(0, 32)),
		Array.from(cpuInterp.simd.xmmU32.subarray(0, 32)),
		'Wave 16B XMM0..XMM7 must match Cpu16 bit-for-bit',
	);
	assert.equal(memJit.read32(0x62080), memInterp.read32(0x62080), 'MOVSS store dword');
	assert.equal(memJit.read32(0x62084), 0xDEADBEEF, 'MOVSS store must not overwrite +4');
	assert.equal(memJit.read32(0x62090), memInterp.read32(0x62090), 'MOVSD store lo');
	assert.equal(memJit.read32(0x62094), memInterp.read32(0x62094), 'MOVSD store hi');
	assert.equal(memJit.read32(0x62098), 0xDEADBEEF, 'MOVSD store must not overwrite +8');
	assert.equal(memJit.read32(0x620A0), 0xCAFEBABE, 'string MOVSD 0xA5 must still copy dword');
	for (let sp = cpuJit.regs[4]; sp < 0x40000; sp += 4) {
		assert.equal(memJit.read32(sp), memInterp.read32(sp), `stack push parity at 0x${sp.toString(16)}`);
	}
	assert.ok(cpuJit.jit.getStats().jitExecutions >= 1, 'Wave 16B block must execute via WASM JIT');

	// Part B: Non-default MXCSR bailout (RC=RD 0x3F80 -> floor rounding) + unaligned ADDPS #GP(0) + #NM/#UD guards.
	const runSpecialCase = (useJit, setupFn) => {
		const mem = new DosMemory({ memoryMb: 4 });
		const cpu = new Cpu16(mem);
		cpu.jit.enabled = useJit;
		cpu.jit.hotThreshold = 1;
		setupFlatPmode(mem, cpu, true);
		cpu.idtr = { base: 0x2000, limit: 0x7FF };
		writeIdtGate32(mem, 0x2000, 6, 0x08, 0x2E100);  // #UD
		writeIdtGate32(mem, 0x2000, 7, 0x08, 0x2E200);  // #NM
		writeIdtGate32(mem, 0x2000, 13, 0x08, 0x2E300); // #GP
		writeBytes(mem, 0x2E100, [0xB8, 0x06, 0x00, 0x00, 0x00, 0xF4]); // MOV EAX, 6; HLT
		writeBytes(mem, 0x2E200, [0xB8, 0x07, 0x00, 0x00, 0x00, 0xF4]); // MOV EAX, 7; HLT
		writeBytes(mem, 0x2E300, [0x5B, 0xB8, 0x0D, 0x00, 0x00, 0x00, 0xF4]); // POP EBX; MOV EAX, 13; HLT
		setupFn(mem, cpu);
		cpu.eip = 0x2E000;
		cpu.regs[4] = 0x40000;
		cpu.run(100);
		return cpu;
	};

	// B1: Non-default MXCSR (RC=RD = 0x2000 -> 0x3F80) changes CVTT/CVTSD2SI(-1.25) -> -2
	const b1Setup = (mem, cpu) => {
		mem.write32(0x62200, 0x3F80);
		writeF64(mem, 0x62208, -1.25);
		writeBytes(mem, 0x2E000, [
			0x0F, 0xAE, ...modrmMem32(2, 0x62200), // LDMXCSR [0x62200]
			0xF2, 0x0F, 0x2D, ...modrmMem32(0, 0x62208), // CVTSD2SI EAX, [0x62208] (-2 under RC=RD)
			0xF4,
		]);
	};
	const b1Interp = runSpecialCase(false, b1Setup);
	const b1Jit = runSpecialCase(true, b1Setup);
	assert.equal(b1Jit.regs[0] | 0, -2, 'RC=RD must round -1.25 to -2');
	assertCpuEqual(b1Interp, b1Jit, 'non-default MXCSR bailout parity');

	// B2: Unaligned 16-byte memory operand on ADDPS must raise #GP(0)
	const b2Setup = (mem) => {
		writeBytes(mem, 0x2E000, [
			0x0F, 0x58, ...modrmMem32(0, 0x62204), // ADDPS xmm0, [0x62204] (unaligned!)
			0xF4,
		]);
	};
	const b2Interp = runSpecialCase(false, b2Setup);
	const b2Jit = runSpecialCase(true, b2Setup);
	assert.equal(b2Jit.regs[0] >>> 0, 13, 'unaligned ADDPS must raise #GP');
	assert.equal(b2Jit.regs[3] >>> 0, 0, 'unaligned ADDPS error code must be 0');
	assertCpuEqual(b2Interp, b2Jit, 'unaligned ADDPS #GP(0) parity');

	// B3: CR0.TS=1 raises #NM (vec 7); CR0.EM=1 raises #UD (vec 6)
	const b3NmSetup = (mem, cpu) => {
		cpu.cr0 = (cpu.cr0 | 0x08) >>> 0;
		writeBytes(mem, 0x2E000, [0xF3, 0x0F, 0x58, 0xC1, 0xF4]); // ADDSS xmm0, xmm1
	};
	assertCpuEqual(runSpecialCase(false, b3NmSetup), runSpecialCase(true, b3NmSetup), 'CR0.TS=1 #NM parity');

	const b3UdSetup = (mem, cpu) => {
		cpu.cr0 = (cpu.cr0 | 0x04) >>> 0;
		writeBytes(mem, 0x2E000, [0xF2, 0x0F, 0x58, 0xC1, 0xF4]); // ADDSD xmm0, xmm1
	};
	assertCpuEqual(runSpecialCase(false, b3UdSetup), runSpecialCase(true, b3UdSetup), 'CR0.EM=1 #UD parity');
});
